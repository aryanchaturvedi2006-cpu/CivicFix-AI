import {
  ComplaintModel,
  EscalationRecordModel,
} from '../models/index.js';
import {
  ComplaintStatus,
  EscalationLevel,
} from '../constants/status.js';
import { AuditService } from './audit.service.js';
import { logger } from '../utils/logger.util.js';

export interface EscalationEvent {
  complaintId: string;
  trackingNumber: string;
  level: EscalationLevel;
  overdueHours: number;
  reason: string;
  departmentId?: string | null;
  escalatedAt: Date;
}

export type EscalationListener = (event: EscalationEvent) => Promise<void> | void;

export interface EscalationProcessingResult {
  asOfDate: Date;
  candidatesEvaluated: number;
  escalatedCount: number;
  skippedCount: number;
  details: Array<{
    complaintId: string;
    trackingNumber: string;
    level: EscalationLevel;
    overdueHours: number;
  }>;
}

/**
 * Service managing SLA breach detection, progressive escalation levels,
 * audit logging, and notification boundary integration.
 */
export class EscalationService {
  private static listeners: Set<EscalationListener> = new Set();

  /**
   * Registers a callback listener for future notification service integration (Part F).
   */
  public static addListener(listener: EscalationListener): void {
    this.listeners.add(listener);
  }

  /**
   * Removes a registered escalation listener.
   */
  public static removeListener(listener: EscalationListener): void {
    this.listeners.delete(listener);
  }

  /**
   * Clears all registered escalation listeners (useful in tests).
   */
  public static clearListeners(): void {
    this.listeners.clear();
  }

  /**
   * Dispatches an escalation event to all registered notification subscribers.
   */
  private static async emitEscalationEvent(event: EscalationEvent): Promise<void> {
    for (const listener of this.listeners) {
      try {
        await listener(event);
      } catch (listenerErr) {
        logger.error('Error in escalation event listener', listenerErr as Error, {
          complaintId: event.complaintId,
        });
      }
    }
  }

  /**
   * Determines the target escalation level for an overdue complaint based on overdue duration.
   *
   * Escalation Policy:
   * - Level 1: Overdue by > 0 hours (initial breach), unescalated.
   * - Level 2: Overdue by >= 24 hours, currently at Level 1.
   * - Level 3: Overdue by >= 48 hours, currently at Level 2.
   * - Level 3 complaints are at the maximum level and do not escalate further.
   */
  public static determineTargetLevel(
    currentLevel: EscalationLevel | null | undefined,
    overdueHours: number
  ): EscalationLevel | null {
    if (!currentLevel) {
      return EscalationLevel.LEVEL_1;
    }

    if (currentLevel === EscalationLevel.LEVEL_1 && overdueHours >= 24) {
      return EscalationLevel.LEVEL_2;
    }

    if (currentLevel === EscalationLevel.LEVEL_2 && overdueHours >= 48) {
      return EscalationLevel.LEVEL_3;
    }

    // Already at target level or threshold for next level not met
    return null;
  }

  /**
   * Evaluates all active, overdue complaints and applies progressive escalations.
   *
   * Guarantees:
   * - Ignores terminal states: RESOLVED, VERIFIED, REJECTED.
   * - Decoupled: NEVER silently mutates the complaint's lifecycle status.
   * - Compound unique index prevents duplicate escalation records at the same level.
   * - Synchronizes duplicate complaints to match primary complaint's escalation state.
   */
  public static async processOverdueComplaints(
    asOfDate: Date = new Date()
  ): Promise<EscalationProcessingResult> {
    const result: EscalationProcessingResult = {
      asOfDate,
      candidatesEvaluated: 0,
      escalatedCount: 0,
      skippedCount: 0,
      details: [],
    };

    if (!ComplaintModel || typeof ComplaintModel.find !== 'function') {
      return result;
    }

    // Find all primary, active complaints whose SLA deadline is in the past
    const overdueComplaints = await ComplaintModel.find({
      status: {
        $nin: [
          ComplaintStatus.RESOLVED,
          ComplaintStatus.VERIFIED,
          ComplaintStatus.REJECTED,
        ],
      },
      slaDeadline: { $ne: null, $lte: asOfDate },
      isDuplicate: false, // Primary complaints are escalated; duplicates synchronize with primary
    }).sort({ slaDeadline: 1 });

    result.candidatesEvaluated = overdueComplaints.length;

    for (const complaint of overdueComplaints) {
      if (!complaint.slaDeadline) continue;

      const overdueMs = asOfDate.getTime() - complaint.slaDeadline.getTime();
      const overdueHours = Math.max(0, Math.floor(overdueMs / (3600 * 1000)));

      const targetLevel = this.determineTargetLevel(complaint.escalationLevel, overdueHours);

      if (!targetLevel) {
        result.skippedCount++;
        continue;
      }

      const reason =
        targetLevel === EscalationLevel.LEVEL_1
          ? `SLA deadline breached by ${overdueHours}h (Target deadline: ${complaint.slaDeadline.toISOString()})`
          : targetLevel === EscalationLevel.LEVEL_2
          ? `SLA breach persistent beyond 24h grace period (${overdueHours}h overdue)`
          : `Critical SLA breach unresolved after 48h (${overdueHours}h overdue). Escalated to Executive Admin`;

      try {
        // Step 1: Create escalation record (protected by compound unique index)
        let recordCreated = false;
        try {
          await EscalationRecordModel.create({
            complaintId: complaint._id,
            level: targetLevel,
            overdueHours,
            reason,
            departmentId: complaint.departmentId ?? null,
            escalatedAt: asOfDate,
          });
          recordCreated = true;
        } catch (dbErr: any) {
          if (
            dbErr.code === 11000 ||
            (dbErr.message && dbErr.message.includes('duplicate key'))
          ) {
            // Already escalated to this level by a concurrent run
            result.skippedCount++;
            continue;
          }
          throw dbErr;
        }

        if (recordCreated) {
          // Step 2: Atomically update primary complaint
          // NOTE: Status is NEVER modified here — lifecycle status is decoupled from SLA escalation
          await ComplaintModel.findByIdAndUpdate(complaint._id, {
            $set: {
              slaBreached: true,
              breachedAt: complaint.breachedAt ?? asOfDate,
              isEscalated: true,
              escalatedAt: asOfDate,
              escalationLevel: targetLevel,
            },
          });

          // Step 3: Synchronize any duplicate complaints linked to this primary complaint
          await ComplaintModel.updateMany(
            { primaryComplaintId: complaint._id, isDuplicate: true },
            {
              $set: {
                slaBreached: true,
                breachedAt: complaint.breachedAt ?? asOfDate,
                isEscalated: true,
                escalatedAt: asOfDate,
                escalationLevel: targetLevel,
              },
            }
          );

          // Step 4: Write audit log
          await AuditService.log({
            action: 'COMPLAINT_ESCALATED',
            entity: 'Complaint',
            entityId: complaint._id.toString(),
            newValues: {
              trackingNumber: complaint.trackingNumber,
              escalationLevel: targetLevel,
              overdueHours,
              reason,
            },
          });

          // Step 5: Notify external listeners (Part F boundary)
          await this.emitEscalationEvent({
            complaintId: complaint._id.toString(),
            trackingNumber: complaint.trackingNumber,
            level: targetLevel,
            overdueHours,
            reason,
            departmentId: complaint.departmentId ? complaint.departmentId.toString() : null,
            escalatedAt: asOfDate,
          });

          result.escalatedCount++;
          result.details.push({
            complaintId: complaint._id.toString(),
            trackingNumber: complaint.trackingNumber,
            level: targetLevel,
            overdueHours,
          });
        }
      } catch (err) {
        logger.error(`Failed to escalate complaint ${complaint.trackingNumber}`, err as Error, {
          complaintId: complaint._id.toString(),
        });
      }
    }

    return result;
  }
}

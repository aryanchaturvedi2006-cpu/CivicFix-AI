import mongoose from 'mongoose';
import {
  NotificationModel,
  NotificationType,
  UserModel,
  ComplaintModel,
} from '../models/index.js';
import { ComplaintStatus } from '../constants/status.js';
import { Role } from '../constants/roles.js';
import { EscalationEvent, EscalationService } from './escalation.service.js';
import {
  NotFoundError,
  ForbiddenError,
  ValidationError,
} from '../utils/errors.js';
import { logger } from '../utils/logger.util.js';

export interface CreateNotificationParams {
  userId: string | mongoose.Types.ObjectId;
  complaintId?: string | mongoose.Types.ObjectId | null;
  type: NotificationType;
  title: string;
  message: string;
  idempotencyKey?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface NotificationResult {
  id: string;
  userId: string;
  complaintId: string | null;
  type: NotificationType;
  title: string;
  message: string;
  isRead: boolean;
  readAt: Date | null;
  createdAt: Date;
}

export interface ListNotificationsResult {
  notifications: NotificationResult[];
  total: number;
  page: number;
  limit: number;
}

export class NotificationService {
  private static isInitialized = false;

  /**
   * Initializes event listeners, such as the M5.3 EscalationService event hook.
   */
  public static init(): void {
    if (this.isInitialized) return;

    EscalationService.addListener(async (event: EscalationEvent) => {
      try {
        const service = new NotificationService();
        await service.notifyEscalation(event);
      } catch (err) {
        logger.error('Failed to process escalation notification event', err as Error, {
          complaintId: event.complaintId,
        });
      }
    });

    this.isInitialized = true;
    logger.info('NotificationService initialized with EscalationService hook.');
  }

  /**
   * Maps an internal Mongoose INotification document to a clean NotificationResult DTO.
   */
  public static mapDocToResult(doc: any): NotificationResult {
    return {
      id: doc._id?.toString ? doc._id.toString() : String(doc._id),
      userId: doc.userId?.toString ? doc.userId.toString() : String(doc.userId),
      complaintId: doc.complaintId
        ? doc.complaintId.toString
          ? doc.complaintId.toString()
          : String(doc.complaintId)
        : null,
      type: doc.type ?? NotificationType.SYSTEM,
      title: doc.title,
      message: doc.message,
      isRead: doc.isRead ?? false,
      readAt: doc.readAt ? (doc.readAt instanceof Date ? doc.readAt : new Date(doc.readAt)) : null,
      createdAt: doc.createdAt instanceof Date ? doc.createdAt : new Date(doc.createdAt),
    };
  }

  /**
   * Core persistent notification creator with database-level idempotency protection.
   * If a duplicate idempotency key is encountered, it gracefully handles E11000 without failing.
   * All failures are logged and non-blocking to prevent corrupting primary business operations.
   */
  public async createNotification(
    params: CreateNotificationParams
  ): Promise<NotificationResult | null> {
    try {
      const userObjId =
        params.userId instanceof mongoose.Types.ObjectId
          ? params.userId
          : new mongoose.Types.ObjectId(String(params.userId));

      const complaintObjId = params.complaintId
        ? params.complaintId instanceof mongoose.Types.ObjectId
          ? params.complaintId
          : new mongoose.Types.ObjectId(String(params.complaintId))
        : null;

      const doc = await NotificationModel.create({
        userId: userObjId,
        complaintId: complaintObjId,
        type: params.type,
        title: params.title.trim(),
        message: params.message.trim(),
        isRead: false,
        readAt: null,
        idempotencyKey: params.idempotencyKey ?? null,
        metadata: params.metadata ?? null,
        createdAt: new Date(),
      });

      return NotificationService.mapDocToResult(doc);
    } catch (err: any) {
      if (
        err.code === 11000 ||
        (err.message && err.message.includes('duplicate key')) ||
        (err.message && err.message.includes('E11000'))
      ) {
        logger.debug('Duplicate notification ignored via idempotencyKey', {
          idempotencyKey: params.idempotencyKey,
          userId: String(params.userId),
        });
        return null;
      }

      logger.error('Failed to persist notification', err as Error, {
        userId: String(params.userId),
        type: params.type,
      });
      return null;
    }
  }

  /**
   * Event 1: Complaint Submitted
   * Notifies the submitting citizen of successful intake.
   */
  public async notifyComplaintSubmitted(complaint: any): Promise<void> {
    if (!complaint || !complaint.citizenId) return;

    const citizenId = complaint.citizenId._id
      ? complaint.citizenId._id.toString()
      : complaint.citizenId.toString();

    const trackingNumber = complaint.trackingNumber ?? 'UNKNOWN';

    await this.createNotification({
      userId: citizenId,
      complaintId: complaint._id ?? complaint.id,
      type: NotificationType.COMPLAINT_SUBMITTED,
      title: 'Complaint Submitted',
      message: `Your complaint #${trackingNumber} has been received and is being processed.`,
      idempotencyKey: `sub_${complaint._id ?? complaint.id}_${citizenId}`,
    });
  }

  /**
   * Event 2: Complaint Assigned
   * Notifies the assigned worker (new task) and the citizen (worker assigned).
   */
  public async notifyComplaintAssigned(
    complaint: any,
    workerId: string,
    notes?: string | null
  ): Promise<void> {
    if (!complaint) return;

    const complaintId = complaint._id ?? complaint.id;
    const trackingNumber = complaint.trackingNumber ?? 'UNKNOWN';
    const category = complaint.category ?? 'General';

    // 1. Notify Assigned Worker
    if (workerId) {
      await this.createNotification({
        userId: workerId,
        complaintId,
        type: NotificationType.COMPLAINT_ASSIGNED,
        title: 'New Task Assigned',
        message: `Complaint #${trackingNumber} (${category}) has been assigned to you.${notes ? ` Notes: ${notes}` : ''}`,
        idempotencyKey: `asgn_w_${complaintId}_${workerId}`,
      });
    }

    // 2. Notify Citizen
    if (complaint.citizenId) {
      const citizenId = complaint.citizenId._id
        ? complaint.citizenId._id.toString()
        : complaint.citizenId.toString();

      await this.createNotification({
        userId: citizenId,
        complaintId,
        type: NotificationType.COMPLAINT_ASSIGNED,
        title: 'Worker Assigned',
        message: `A municipal field worker has been assigned to your complaint #${trackingNumber}.`,
        idempotencyKey: `asgn_c_${complaintId}_${citizenId}_${workerId}`,
      });
    }
  }

  /**
   * Event 3: Complaint Status Changed
   * Notifies the citizen of lifecycle progression.
   */
  public async notifyStatusChanged(
    complaint: any,
    fromStatus: ComplaintStatus,
    toStatus: ComplaintStatus
  ): Promise<void> {
    if (!complaint || !complaint.citizenId) return;

    const complaintId = complaint._id ?? complaint.id;
    const trackingNumber = complaint.trackingNumber ?? 'UNKNOWN';
    const citizenId = complaint.citizenId._id
      ? complaint.citizenId._id.toString()
      : complaint.citizenId.toString();

    const isResolved = toStatus === ComplaintStatus.RESOLVED || toStatus === ComplaintStatus.VERIFIED;
    const type = isResolved ? NotificationType.COMPLAINT_RESOLVED : NotificationType.STATUS_CHANGED;
    const title = isResolved ? 'Complaint Resolved' : `Status Updated: ${toStatus}`;
    const message = isResolved
      ? `Your complaint #${trackingNumber} has been resolved.`
      : `Your complaint #${trackingNumber} status changed from ${fromStatus} to ${toStatus}.`;

    await this.createNotification({
      userId: citizenId,
      complaintId,
      type,
      title,
      message,
      idempotencyKey: `stat_${complaintId}_${toStatus}`,
    });
  }

  /**
   * Event 4: Resolution Proof Uploaded
   * Notifies the citizen that the worker submitted photographic resolution proof.
   */
  public async notifyProofUploaded(complaint: any, _workerId: string): Promise<void> {
    if (!complaint || !complaint.citizenId) return;

    const complaintId = complaint._id ?? complaint.id;
    const trackingNumber = complaint.trackingNumber ?? 'UNKNOWN';
    const citizenId = complaint.citizenId._id
      ? complaint.citizenId._id.toString()
      : complaint.citizenId.toString();

    await this.createNotification({
      userId: citizenId,
      complaintId,
      type: NotificationType.PROOF_SUBMITTED,
      title: 'Resolution Proof Uploaded',
      message: `Resolution photograph has been submitted for complaint #${trackingNumber}.`,
      idempotencyKey: `proof_${complaintId}`,
    });
  }

  /**
   * Event 5: SLA Breach & Escalation (Part F Boundary)
   * Dispatches alerts to citizen, assigned worker, and department authority.
   */
  public async notifyEscalation(event: EscalationEvent): Promise<void> {
    if (!event || !event.complaintId) return;

    // Fetch complaint to identify citizen and active worker
    const complaint = await ComplaintModel.findById(event.complaintId);
    if (!complaint) return;

    const complaintId = complaint._id.toString();
    const trackingNumber = complaint.trackingNumber;

    // 1. Notify Citizen
    if (complaint.citizenId) {
      await this.createNotification({
        userId: complaint.citizenId.toString(),
        complaintId,
        type: NotificationType.SLA_ESCALATED,
        title: `Complaint Escalated (${event.level})`,
        message: `Your complaint #${trackingNumber} has been escalated to ${event.level} due to SLA deadline breach.`,
        idempotencyKey: `esc_c_${complaintId}_${event.level}`,
      });
    }

    // 2. Notify Assigned Worker (if any)
    const activeAssignment = complaint.assignments?.find((a) => a.isActive);
    if (activeAssignment?.workerId) {
      await this.createNotification({
        userId: activeAssignment.workerId.toString(),
        complaintId,
        type: NotificationType.SLA_ESCALATED,
        title: `Task Escalated (${event.level})`,
        message: `Complaint #${trackingNumber} assigned to you has breached SLA and escalated to ${event.level}.`,
        idempotencyKey: `esc_w_${complaintId}_${event.level}_${activeAssignment.workerId.toString()}`,
      });
    }

    // 3. Notify Department Authority / Supervisors
    if (complaint.departmentId) {
      try {
        const authorities = await UserModel.find({
          role: Role.AUTHORITY,
          departmentId: complaint.departmentId,
          isActive: true,
        }).limit(10);

        for (const authUser of authorities) {
          await this.createNotification({
            userId: authUser._id.toString(),
            complaintId,
            type: NotificationType.SLA_ESCALATED,
            title: `Department Escalation (${event.level})`,
            message: `Complaint #${trackingNumber} in your department breached SLA and escalated to ${event.level}.`,
            idempotencyKey: `esc_a_${complaintId}_${event.level}_${authUser._id.toString()}`,
          });
        }
      } catch (authLookupErr) {
        logger.error('Failed to query department authorities for escalation notification', authLookupErr as Error);
      }
    }
  }

  /**
   * Retrieves a paginated list of notifications belonging to the authenticated user.
   */
  public async listUserNotifications(
    userId: string,
    query: { page?: number; limit?: number; isRead?: boolean }
  ): Promise<ListNotificationsResult> {
    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      throw new ValidationError('Invalid user ID format', 'INVALID_USER_ID');
    }

    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const skip = (page - 1) * limit;

    const userObjId = new mongoose.Types.ObjectId(userId);
    const filter: any = { userId: userObjId };

    if (typeof query.isRead === 'boolean') {
      filter.isRead = query.isRead;
    }

    const [docs, total] = await Promise.all([
      NotificationModel.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      NotificationModel.countDocuments(filter),
    ]);

    return {
      notifications: docs.map(NotificationService.mapDocToResult),
      total,
      page,
      limit,
    };
  }

  /**
   * Marks a single notification as read, enforcing strict ownership by the authenticated user.
   */
  public async markAsRead(notificationId: string, userId: string): Promise<NotificationResult> {
    if (!notificationId || !mongoose.Types.ObjectId.isValid(notificationId)) {
      throw new ValidationError('Invalid notification ID format', 'INVALID_NOTIFICATION_ID');
    }

    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      throw new ValidationError('Invalid user ID format', 'INVALID_USER_ID');
    }

    const notifObjId = new mongoose.Types.ObjectId(notificationId);
    const userObjId = new mongoose.Types.ObjectId(userId);

    // Look up the notification to verify existence and check ownership
    const existing = await NotificationModel.findById(notifObjId);
    if (!existing) {
      throw new NotFoundError(`Notification with ID '${notificationId}' not found`, 'NOTIFICATION_NOT_FOUND');
    }

    if (!existing.userId.equals(userObjId)) {
      throw new ForbiddenError('Access denied. You do not own this notification.', 'FORBIDDEN');
    }

    if (!existing.isRead) {
      existing.isRead = true;
      existing.readAt = new Date();
      await existing.save();
    }

    return NotificationService.mapDocToResult(existing);
  }

  /**
   * Marks all unread notifications belonging to the authenticated user as read.
   */
  public async markAllAsRead(userId: string): Promise<{ markedReadCount: number }> {
    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      throw new ValidationError('Invalid user ID format', 'INVALID_USER_ID');
    }

    const userObjId = new mongoose.Types.ObjectId(userId);
    const now = new Date();

    const updateResult = await NotificationModel.updateMany(
      { userId: userObjId, isRead: false },
      { $set: { isRead: true, readAt: now } }
    );

    return {
      markedReadCount: updateResult.modifiedCount ?? 0,
    };
  }

  /**
   * Returns the count of unread notifications for the authenticated user.
   */
  public async getUnreadCount(userId: string): Promise<number> {
    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      throw new ValidationError('Invalid user ID format', 'INVALID_USER_ID');
    }

    const userObjId = new mongoose.Types.ObjectId(userId);
    return NotificationModel.countDocuments({ userId: userObjId, isRead: false });
  }
}

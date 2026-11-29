import { describe, it, expect, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import {
  EscalationService,
  EscalationEvent,
} from '../../src/services/escalation.service.js';
import {
  ComplaintModel,
  EscalationRecordModel,
} from '../../src/models/index.js';
import {
  ComplaintCategory,
  ComplaintStatus,
  EscalationLevel,
} from '../../src/constants/status.js';
import { AuditService } from '../../src/services/audit.service.js';

vi.mock('../../src/models/index.js', () => ({
  ComplaintModel: {
    find: vi.fn(),
    findByIdAndUpdate: vi.fn(),
    updateMany: vi.fn(),
  },
  EscalationRecordModel: {
    create: vi.fn(),
  },
  AuditLogModel: {
    create: vi.fn(),
  },
}));

vi.mock('../../src/services/audit.service.js', () => ({
  AuditService: {
    log: vi.fn().mockResolvedValue(undefined),
  },
}));

describe('EscalationService Unit Tests — M5.3', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    EscalationService.clearListeners();
  });

  describe('determineTargetLevel Escalation Policy', () => {
    it('1. should escalate unescalated complaint to LEVEL_1 if overdue by > 0 hours', () => {
      expect(EscalationService.determineTargetLevel(null, 1)).toBe(EscalationLevel.LEVEL_1);
      expect(EscalationService.determineTargetLevel(undefined, 5)).toBe(EscalationLevel.LEVEL_1);
    });

    it('2. should keep LEVEL_1 complaint at LEVEL_1 if overdue by less than 24 hours', () => {
      expect(EscalationService.determineTargetLevel(EscalationLevel.LEVEL_1, 10)).toBeNull();
      expect(EscalationService.determineTargetLevel(EscalationLevel.LEVEL_1, 23)).toBeNull();
    });

    it('3. should graduate LEVEL_1 complaint to LEVEL_2 when overdue by >= 24 hours', () => {
      expect(EscalationService.determineTargetLevel(EscalationLevel.LEVEL_1, 24)).toBe(
        EscalationLevel.LEVEL_2
      );
      expect(EscalationService.determineTargetLevel(EscalationLevel.LEVEL_1, 36)).toBe(
        EscalationLevel.LEVEL_2
      );
    });

    it('4. should keep LEVEL_2 complaint at LEVEL_2 if overdue by less than 48 hours', () => {
      expect(EscalationService.determineTargetLevel(EscalationLevel.LEVEL_2, 30)).toBeNull();
      expect(EscalationService.determineTargetLevel(EscalationLevel.LEVEL_2, 47)).toBeNull();
    });

    it('5. should graduate LEVEL_2 complaint to LEVEL_3 when overdue by >= 48 hours', () => {
      expect(EscalationService.determineTargetLevel(EscalationLevel.LEVEL_2, 48)).toBe(
        EscalationLevel.LEVEL_3
      );
      expect(EscalationService.determineTargetLevel(EscalationLevel.LEVEL_2, 72)).toBe(
        EscalationLevel.LEVEL_3
      );
    });

    it('6. should return null for LEVEL_3 complaints as maximum escalation level is reached', () => {
      expect(EscalationService.determineTargetLevel(EscalationLevel.LEVEL_3, 100)).toBeNull();
    });
  });

  describe('Notification Boundary (Part F)', () => {
    it('7. should register, invoke, and unregister notification event listeners', async () => {
      const listener = vi.fn();
      EscalationService.addListener(listener);

      const mockComplaintId = new mongoose.Types.ObjectId();
      const mockComplaint = {
        _id: mockComplaintId,
        trackingNumber: 'TRK-ESC-001',
        category: ComplaintCategory.GARBAGE,
        status: ComplaintStatus.IN_PROGRESS,
        slaDeadline: new Date(Date.now() - 2 * 3600 * 1000), // 2h overdue
        isDuplicate: false,
        escalationLevel: null,
        departmentId: null,
      };

      vi.mocked(ComplaintModel.find).mockReturnValue({
        sort: vi.fn().mockResolvedValue([mockComplaint]),
      } as any);

      vi.mocked(EscalationRecordModel.create).mockResolvedValue({} as any);
      vi.mocked(ComplaintModel.findByIdAndUpdate).mockResolvedValue({} as any);
      vi.mocked(ComplaintModel.updateMany).mockResolvedValue({} as any);

      const result = await EscalationService.processOverdueComplaints();

      expect(result.escalatedCount).toBe(1);
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({
          complaintId: mockComplaintId.toString(),
          trackingNumber: 'TRK-ESC-001',
          level: EscalationLevel.LEVEL_1,
          overdueHours: 2,
        })
      );

      // Verify removeListener
      EscalationService.removeListener(listener);
      listener.mockClear();

      await EscalationService.processOverdueComplaints();
      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe('processOverdueComplaints Lifecycle & Decoupling', () => {
    it('8. should never modify complaint status during escalation', async () => {
      const mockComplaintId = new mongoose.Types.ObjectId();
      const mockComplaint = {
        _id: mockComplaintId,
        trackingNumber: 'TRK-ESC-002',
        category: ComplaintCategory.ROAD_DAMAGE,
        status: ComplaintStatus.ASSIGNED, // Must remain ASSIGNED!
        slaDeadline: new Date(Date.now() - 5 * 3600 * 1000),
        isDuplicate: false,
        escalationLevel: null,
      };

      vi.mocked(ComplaintModel.find).mockReturnValue({
        sort: vi.fn().mockResolvedValue([mockComplaint]),
      } as any);

      vi.mocked(EscalationRecordModel.create).mockResolvedValue({} as any);
      vi.mocked(ComplaintModel.findByIdAndUpdate).mockResolvedValue({} as any);
      vi.mocked(ComplaintModel.updateMany).mockResolvedValue({} as any);

      await EscalationService.processOverdueComplaints();

      // Verify findByIdAndUpdate was called without touching status
      expect(ComplaintModel.findByIdAndUpdate).toHaveBeenCalledWith(
        mockComplaintId,
        expect.objectContaining({
          $set: expect.not.objectContaining({ status: expect.anything() }),
        })
      );

      // Verify $set only updated escalation fields
      expect(ComplaintModel.findByIdAndUpdate).toHaveBeenCalledWith(
        mockComplaintId,
        expect.objectContaining({
          $set: expect.objectContaining({
            isEscalated: true,
            slaBreached: true,
            escalationLevel: EscalationLevel.LEVEL_1,
          }),
        })
      );
    });

    it('9. should handle duplicate key collision gracefully without throwing (idempotent)', async () => {
      const mockComplaintId = new mongoose.Types.ObjectId();
      const mockComplaint = {
        _id: mockComplaintId,
        trackingNumber: 'TRK-ESC-003',
        category: ComplaintCategory.ROAD_DAMAGE,
        status: ComplaintStatus.IN_PROGRESS,
        slaDeadline: new Date(Date.now() - 5 * 3600 * 1000),
        isDuplicate: false,
        escalationLevel: null,
      };

      vi.mocked(ComplaintModel.find).mockReturnValue({
        sort: vi.fn().mockResolvedValue([mockComplaint]),
      } as any);

      // Simulate MongoDB E11000 duplicate key error
      const dupError = new Error('E11000 duplicate key error collection: escalations');
      (dupError as any).code = 11000;
      vi.mocked(EscalationRecordModel.create).mockRejectedValue(dupError);

      const result = await EscalationService.processOverdueComplaints();

      expect(result.skippedCount).toBe(1);
      expect(result.escalatedCount).toBe(0);
      expect(ComplaintModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });
  });
});

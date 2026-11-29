import { describe, it, expect, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import {
  NotificationService,
} from '../../src/services/notification.service.js';
import {
  NotificationModel,
  NotificationType,
  UserModel,
  ComplaintModel,
} from '../../src/models/index.js';
import { ComplaintStatus, EscalationLevel } from '../../src/constants/status.js';
import { Role } from '../../src/constants/roles.js';
import { NotFoundError, ForbiddenError, ValidationError } from '../../src/utils/errors.js';

vi.mock('../../src/models/index.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    NotificationModel: {
      create: vi.fn(),
      find: vi.fn(),
      findById: vi.fn(),
      updateMany: vi.fn(),
      countDocuments: vi.fn(),
    },
    UserModel: {
      find: vi.fn(),
    },
    ComplaintModel: {
      findById: vi.fn(),
    },
  };
});

describe('NotificationService Unit Tests — M5.4', () => {
  let service: NotificationService;
  const mockUserId = new mongoose.Types.ObjectId().toString();
  const mockOtherUserId = new mongoose.Types.ObjectId().toString();
  const mockComplaintId = new mongoose.Types.ObjectId().toString();
  const mockNotificationId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    vi.clearAllMocks();
    service = new NotificationService();
  });

  describe('createNotification & Idempotency', () => {
    it('1. should create a notification and return clean DTO', async () => {
      const mockDoc = {
        _id: new mongoose.Types.ObjectId(mockNotificationId),
        userId: new mongoose.Types.ObjectId(mockUserId),
        complaintId: new mongoose.Types.ObjectId(mockComplaintId),
        type: NotificationType.COMPLAINT_SUBMITTED,
        title: 'Complaint Submitted',
        message: 'Your complaint has been received.',
        isRead: false,
        readAt: null,
        createdAt: new Date(),
      };

      vi.mocked(NotificationModel.create).mockResolvedValue(mockDoc as any);

      const result = await service.createNotification({
        userId: mockUserId,
        complaintId: mockComplaintId,
        type: NotificationType.COMPLAINT_SUBMITTED,
        title: 'Complaint Submitted',
        message: 'Your complaint has been received.',
        idempotencyKey: 'idemp-001',
      });

      expect(result).not.toBeNull();
      expect(result?.id).toBe(mockNotificationId);
      expect(result?.title).toBe('Complaint Submitted');
      expect(result?.isRead).toBe(false);
      expect(NotificationModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: NotificationType.COMPLAINT_SUBMITTED,
          idempotencyKey: 'idemp-001',
        })
      );
    });

    it('2. should gracefully handle E11000 duplicate key error and return null without throwing', async () => {
      const dupError = new Error('E11000 duplicate key error collection: notifications');
      (dupError as any).code = 11000;
      vi.mocked(NotificationModel.create).mockRejectedValue(dupError);

      const result = await service.createNotification({
        userId: mockUserId,
        type: NotificationType.COMPLAINT_SUBMITTED,
        title: 'Duplicate Event',
        message: 'Duplicate event should not throw.',
        idempotencyKey: 'duplicate-key',
      });

      expect(result).toBeNull();
    });

    it('3. should isolate database errors and return null to prevent breaking caller business operations', async () => {
      vi.mocked(NotificationModel.create).mockRejectedValue(new Error('Connection lost'));

      const result = await service.createNotification({
        userId: mockUserId,
        type: NotificationType.SYSTEM,
        title: 'System Notice',
        message: 'System test notice.',
      });

      expect(result).toBeNull();
    });
  });

  describe('Domain Event Handlers', () => {
    it('4. should notify citizen on complaint submission', async () => {
      vi.mocked(NotificationModel.create).mockResolvedValue({} as any);

      await service.notifyComplaintSubmitted({
        _id: new mongoose.Types.ObjectId(mockComplaintId),
        citizenId: new mongoose.Types.ObjectId(mockUserId),
        trackingNumber: 'TRK-2026-001',
      });

      expect(NotificationModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: expect.any(mongoose.Types.ObjectId),
          type: NotificationType.COMPLAINT_SUBMITTED,
          title: 'Complaint Submitted',
          idempotencyKey: expect.stringContaining('sub_'),
        })
      );
    });

    it('5. should notify worker and citizen on worker assignment', async () => {
      vi.mocked(NotificationModel.create).mockResolvedValue({} as any);
      const workerId = new mongoose.Types.ObjectId().toString();

      await service.notifyComplaintAssigned(
        {
          _id: new mongoose.Types.ObjectId(mockComplaintId),
          citizenId: new mongoose.Types.ObjectId(mockUserId),
          trackingNumber: 'TRK-2026-002',
          category: 'ROAD_DAMAGE',
        },
        workerId,
        'Urgent repair'
      );

      // Verify two notifications were created (1 for worker, 1 for citizen)
      expect(NotificationModel.create).toHaveBeenCalledTimes(2);
      expect(NotificationModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: NotificationType.COMPLAINT_ASSIGNED,
          title: 'New Task Assigned',
        })
      );
      expect(NotificationModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: NotificationType.COMPLAINT_ASSIGNED,
          title: 'Worker Assigned',
        })
      );
    });

    it('6. should notify citizen on status progression to IN_PROGRESS and RESOLVED', async () => {
      vi.mocked(NotificationModel.create).mockResolvedValue({} as any);

      // Transition to IN_PROGRESS
      await service.notifyStatusChanged(
        {
          _id: new mongoose.Types.ObjectId(mockComplaintId),
          citizenId: new mongoose.Types.ObjectId(mockUserId),
          trackingNumber: 'TRK-2026-003',
        },
        ComplaintStatus.SUBMITTED,
        ComplaintStatus.IN_PROGRESS
      );

      expect(NotificationModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: NotificationType.STATUS_CHANGED,
          title: 'Status Updated: IN_PROGRESS',
        })
      );

      // Transition to RESOLVED
      await service.notifyStatusChanged(
        {
          _id: new mongoose.Types.ObjectId(mockComplaintId),
          citizenId: new mongoose.Types.ObjectId(mockUserId),
          trackingNumber: 'TRK-2026-003',
        },
        ComplaintStatus.IN_PROGRESS,
        ComplaintStatus.RESOLVED
      );

      expect(NotificationModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: NotificationType.COMPLAINT_RESOLVED,
          title: 'Complaint Resolved',
        })
      );
    });

    it('7. should notify citizen when resolution proof is uploaded', async () => {
      vi.mocked(NotificationModel.create).mockResolvedValue({} as any);

      await service.notifyProofUploaded(
        {
          _id: new mongoose.Types.ObjectId(mockComplaintId),
          citizenId: new mongoose.Types.ObjectId(mockUserId),
          trackingNumber: 'TRK-2026-004',
        },
        new mongoose.Types.ObjectId().toString()
      );

      expect(NotificationModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          type: NotificationType.PROOF_SUBMITTED,
          title: 'Resolution Proof Uploaded',
        })
      );
    });

    it('8. should notify citizen, worker, and authorities on SLA breach escalation', async () => {
      const workerId = new mongoose.Types.ObjectId();
      const authorityId = new mongoose.Types.ObjectId();
      const departmentId = new mongoose.Types.ObjectId();

      vi.mocked(ComplaintModel.findById).mockResolvedValue({
        _id: new mongoose.Types.ObjectId(mockComplaintId),
        trackingNumber: 'TRK-2026-ESC',
        citizenId: new mongoose.Types.ObjectId(mockUserId),
        departmentId,
        assignments: [{ workerId, isActive: true }],
      } as any);

      vi.mocked(UserModel.find).mockReturnValue({
        limit: vi.fn().mockResolvedValue([{ _id: authorityId, role: Role.AUTHORITY }]),
      } as any);

      vi.mocked(NotificationModel.create).mockResolvedValue({} as any);

      await service.notifyEscalation({
        complaintId: mockComplaintId,
        trackingNumber: 'TRK-2026-ESC',
        level: EscalationLevel.LEVEL_1,
        overdueHours: 4,
        reason: 'SLA breached',
        departmentId: departmentId.toString(),
        escalatedAt: new Date(),
      });

      // 3 notifications: citizen, worker, authority
      expect(NotificationModel.create).toHaveBeenCalledTimes(3);
    });
  });

  describe('Query & Mutation APIs', () => {
    it('9. should list user notifications with pagination and isRead filtering', async () => {
      const mockDocs = [
        {
          _id: new mongoose.Types.ObjectId(),
          userId: new mongoose.Types.ObjectId(mockUserId),
          type: NotificationType.SYSTEM,
          title: 'Notice 1',
          message: 'Msg 1',
          isRead: false,
          createdAt: new Date(),
        },
      ];

      vi.mocked(NotificationModel.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          skip: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue(mockDocs),
          }),
        }),
      } as any);

      vi.mocked(NotificationModel.countDocuments).mockResolvedValue(1);

      const result = await service.listUserNotifications(mockUserId, {
        page: 1,
        limit: 10,
        isRead: false,
      });

      expect(result.notifications).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.page).toBe(1);
      expect(result.limit).toBe(10);
      expect(NotificationModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: new mongoose.Types.ObjectId(mockUserId),
          isRead: false,
        })
      );
    });

    it('10. should mark user notification as read successfully', async () => {
      const mockDoc = {
        _id: new mongoose.Types.ObjectId(mockNotificationId),
        userId: new mongoose.Types.ObjectId(mockUserId),
        type: NotificationType.SYSTEM,
        title: 'Notice',
        message: 'Msg',
        isRead: false,
        readAt: null,
        createdAt: new Date(),
        save: vi.fn().mockResolvedValue(true),
      };

      vi.mocked(NotificationModel.findById).mockResolvedValue(mockDoc as any);

      const result = await service.markAsRead(mockNotificationId, mockUserId);

      expect(result.isRead).toBe(true);
      expect(result.readAt).not.toBeNull();
      expect(mockDoc.save).toHaveBeenCalled();
    });

    it('11. should throw ForbiddenError when user attempts to mark another user notification as read', async () => {
      const mockDoc = {
        _id: new mongoose.Types.ObjectId(mockNotificationId),
        userId: new mongoose.Types.ObjectId(mockOtherUserId), // Belongs to other user!
        save: vi.fn(),
      };

      vi.mocked(NotificationModel.findById).mockResolvedValue(mockDoc as any);

      await expect(
        service.markAsRead(mockNotificationId, mockUserId)
      ).rejects.toThrow(ForbiddenError);

      expect(mockDoc.save).not.toHaveBeenCalled();
    });

    it('12. should throw NotFoundError when notification does not exist', async () => {
      vi.mocked(NotificationModel.findById).mockResolvedValue(null);

      await expect(
        service.markAsRead(mockNotificationId, mockUserId)
      ).rejects.toThrow(NotFoundError);
    });

    it('13. should mark all notifications as read for authenticated user', async () => {
      vi.mocked(NotificationModel.updateMany).mockResolvedValue({
        modifiedCount: 5,
      } as any);

      const result = await service.markAllAsRead(mockUserId);

      expect(result.markedReadCount).toBe(5);
      expect(NotificationModel.updateMany).toHaveBeenCalledWith(
        { userId: new mongoose.Types.ObjectId(mockUserId), isRead: false },
        expect.objectContaining({
          $set: expect.objectContaining({ isRead: true }),
        })
      );
    });

    it('14. should return accurate unread notification count', async () => {
      vi.mocked(NotificationModel.countDocuments).mockResolvedValue(3);

      const count = await service.getUnreadCount(mockUserId);

      expect(count).toBe(3);
      expect(NotificationModel.countDocuments).toHaveBeenCalledWith({
        userId: new mongoose.Types.ObjectId(mockUserId),
        isRead: false,
      });
    });

    it('15. should validate user ID format and reject invalid IDs with ValidationError', async () => {
      await expect(
        service.listUserNotifications('invalid-hex-id', {})
      ).rejects.toThrow(ValidationError);

      await expect(
        service.markAsRead('invalid-notif-id', mockUserId)
      ).rejects.toThrow(ValidationError);

      await expect(
        service.markAllAsRead('invalid-user-id')
      ).rejects.toThrow(ValidationError);

      await expect(
        service.getUnreadCount('invalid-user-id')
      ).rejects.toThrow(ValidationError);
    });
  });
});

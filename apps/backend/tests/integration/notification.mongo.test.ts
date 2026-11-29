import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { env } from '../../src/config/env.js';
import {
  UserModel,
  DepartmentModel,
  ComplaintModel,
  AuditLogModel,
  NotificationModel,
  NotificationType,
  EscalationRecordModel,
} from '../../src/models/index.js';
import { ComplaintService } from '../../src/services/complaint.service.js';
import { NotificationService } from '../../src/services/notification.service.js';
import { EscalationService } from '../../src/services/escalation.service.js';
import {
  ComplaintCategory,
  ComplaintStatus,
  SeverityLevel,
  MediaType,
  EscalationLevel,
} from '../../src/constants/status.js';
import { Role } from '../../src/constants/roles.js';
import { IStorageProvider, StoredFile } from '../../src/services/storage/storage.interface.js';
import { ForbiddenError, NotFoundError } from '../../src/utils/errors.js';

describe('Real MongoDB Integration Tests (Replica Set rs0) — Notifications M5.4', () => {
  const baseUri = env.MONGODB_URI;
  const testDbUri = baseUri.replace(/\/[a-zA-Z0-9_-]+(\?|$)/, '/civicfix_test_notification$1');

  let mockStorage: IStorageProvider;
  let complaintService: ComplaintService;
  let notificationService: NotificationService;
  let citizen: any;
  let otherCitizen: any;
  let worker: any;
  let authority: any;
  let department: any;

  beforeAll(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }

    await mongoose.connect(testDbUri);

    await NotificationModel.syncIndexes();
    await ComplaintModel.syncIndexes();
    await EscalationRecordModel.syncIndexes();
    await UserModel.syncIndexes();
    await DepartmentModel.syncIndexes();
    await AuditLogModel.syncIndexes();

    // Initialize notification service event subscriber hook
    NotificationService.init();
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.db?.dropDatabase();
      await mongoose.disconnect();
    }
  });

  beforeEach(async () => {
    vi.restoreAllMocks();

    await NotificationModel.deleteMany({});
    await ComplaintModel.deleteMany({});
    await EscalationRecordModel.deleteMany({});
    await UserModel.deleteMany({});
    await DepartmentModel.deleteMany({});
    await AuditLogModel.deleteMany({});

    mockStorage = {
      upload: vi.fn().mockImplementation(async (file: { buffer: Buffer; originalName: string; mimeType: string }) => {
        const id = `proof-${Date.now()}-${Math.random().toString(36).substring(2, 7)}.jpg`;
        return {
          url: `/uploads/${id}`,
          publicId: id,
          filename: id,
          originalName: file.originalName,
          mimeType: file.mimeType,
          size: file.buffer.length,
        } as StoredFile;
      }),
      delete: vi.fn().mockResolvedValue(true),
    };

    complaintService = new ComplaintService(mockStorage);
    notificationService = new NotificationService();

    department = await DepartmentModel.create({
      name: 'Sanitation Dept',
      code: 'SANITATION',
      description: 'Department of Sanitation',
      isActive: true,
      slaPolicies: [],
    });

    citizen = await UserModel.create({
      email: 'citizen-notif@example.com',
      passwordHash: 'hashed-pw',
      fullName: 'Citizen Tester',
      role: Role.CITIZEN,
      isActive: true,
    });

    otherCitizen = await UserModel.create({
      email: 'other-notif@example.com',
      passwordHash: 'hashed-pw',
      fullName: 'Other Citizen',
      role: Role.CITIZEN,
      isActive: true,
    });

    worker = await UserModel.create({
      email: 'worker-notif@example.com',
      passwordHash: 'hashed-pw',
      fullName: 'Field Worker',
      role: Role.WORKER,
      departmentId: department._id,
      isActive: true,
    });

    authority = await UserModel.create({
      email: 'authority-notif@example.com',
      passwordHash: 'hashed-pw',
      fullName: 'Dept Authority',
      role: Role.AUTHORITY,
      departmentId: department._id,
      isActive: true,
    });
  });

  describe('Part 1: Lifecycle Event Notification Persistence', () => {
    it('1. should persist notification in MongoDB when a complaint is submitted', async () => {
      const complaint = await complaintService.submitComplaint(
        {
          title: 'Overflowing dump in residential street',
          description: 'Garbage bins overflowing and spreading smell everywhere',
          category: ComplaintCategory.GARBAGE,
          latitude: 12.9716,
          longitude: 77.5946,
        },
        { citizenId: citizen._id.toString() }
      );

      const notifs = await NotificationModel.find({ userId: citizen._id });
      expect(notifs).toHaveLength(1);
      expect(notifs[0].type).toBe(NotificationType.COMPLAINT_SUBMITTED);
      expect(notifs[0].title).toBe('Complaint Submitted');
      expect(notifs[0].message).toContain(complaint.trackingNumber);
      expect(notifs[0].complaintId?.toString()).toBe(complaint.id);
      expect(notifs[0].isRead).toBe(false);
    });

    it('2. should persist notifications for both worker and citizen when assigned', async () => {
      const complaint = await ComplaintModel.create({
        trackingNumber: 'TRK-NOTIF-02',
        citizenId: citizen._id,
        departmentId: department._id,
        title: 'Road repair required',
        description: 'Road damage requiring urgent patch work on crossroad',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.PENDING_REVIEW,
        latitude: 12.9716,
        longitude: 77.5946,
        location: { type: 'Point', coordinates: [77.5946, 12.9716] },
      });

      await complaintService.assignComplaint(complaint._id.toString(), {
        workerId: worker._id.toString(),
        assignedById: authority._id.toString(),
        notes: 'Take safety cones',
        departmentId: department._id.toString(),
      });

      // Worker notification
      const workerNotifs = await NotificationModel.find({ userId: worker._id });
      expect(workerNotifs).toHaveLength(1);
      expect(workerNotifs[0].type).toBe(NotificationType.COMPLAINT_ASSIGNED);
      expect(workerNotifs[0].title).toBe('New Task Assigned');
      expect(workerNotifs[0].message).toContain('Take safety cones');

      // Citizen notification
      const citizenNotifs = await NotificationModel.find({ userId: citizen._id });
      expect(citizenNotifs).toHaveLength(1);
      expect(citizenNotifs[0].type).toBe(NotificationType.COMPLAINT_ASSIGNED);
      expect(citizenNotifs[0].title).toBe('Worker Assigned');
    });

    it('3. should persist notification for citizen when status transitions', async () => {
      const complaint = await ComplaintModel.create({
        trackingNumber: 'TRK-NOTIF-03',
        citizenId: citizen._id,
        departmentId: department._id,
        title: 'Water pipe leak on main street',
        description: 'Potable water leaking onto road creating puddles',
        category: ComplaintCategory.WATER_LEAKAGE,
        severity: SeverityLevel.HIGH,
        status: ComplaintStatus.ASSIGNED,
        latitude: 12.9716,
        longitude: 77.5946,
        location: { type: 'Point', coordinates: [77.5946, 12.9716] },
        assignments: [
          {
            workerId: worker._id,
            assignedById: authority._id,
            assignedAt: new Date(),
            isActive: true,
          },
        ],
      });

      // Transition to IN_PROGRESS by assigned worker
      await complaintService.updateComplaintStatus(
        complaint._id.toString(),
        ComplaintStatus.IN_PROGRESS,
        {
          actorId: worker._id.toString(),
          actorRole: Role.WORKER,
          actorDepartmentId: department._id.toString(),
          comment: 'Team on site',
        }
      );

      const notifs = await NotificationModel.find({
        userId: citizen._id,
        type: NotificationType.STATUS_CHANGED,
      });
      expect(notifs).toHaveLength(1);
      expect(notifs[0].title).toContain('IN_PROGRESS');
      expect(notifs[0].message).toContain('ASSIGNED to IN_PROGRESS');
    });

    it('4. should persist notification for citizen when resolution proof is uploaded', async () => {
      const complaint = await ComplaintModel.create({
        trackingNumber: 'TRK-NOTIF-04',
        citizenId: citizen._id,
        departmentId: department._id,
        title: 'Streetlight out on 4th block',
        description: 'Complete blackout causing pedestrian safety issues',
        category: ComplaintCategory.STREETLIGHT,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.IN_PROGRESS,
        latitude: 12.9716,
        longitude: 77.5946,
        location: { type: 'Point', coordinates: [77.5946, 12.9716] },
        assignments: [
          {
            workerId: worker._id,
            assignedById: authority._id,
            assignedAt: new Date(),
            isActive: true,
          },
        ],
      });

      const validJpeg = Buffer.from([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
        0x01, 0x01, 0x00, 0x60, 0x00, 0x60, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43,
      ]);

      await complaintService.uploadResolutionProof(
        complaint._id.toString(),
        {
          buffer: validJpeg,
          originalname: 'fixed.jpg',
          mimetype: 'image/jpeg',
          size: validJpeg.length,
        },
        { workerId: worker._id.toString() }
      );

      const notifs = await NotificationModel.find({
        userId: citizen._id,
        type: NotificationType.PROOF_SUBMITTED,
      });
      expect(notifs).toHaveLength(1);
      expect(notifs[0].title).toBe('Resolution Proof Uploaded');
    });

    it('5. should persist notifications for citizen, worker, and authorities on SLA breach escalation', async () => {
      const pastDeadline = new Date(Date.now() - 3 * 3600 * 1000);

      const complaint = await ComplaintModel.create({
        trackingNumber: 'TRK-NOTIF-ESC',
        citizenId: citizen._id,
        departmentId: department._id,
        title: 'Overdue garbage cleanup',
        description: 'Garbage pile not cleared within the committed SLA window',
        category: ComplaintCategory.GARBAGE,
        severity: SeverityLevel.HIGH,
        status: ComplaintStatus.IN_PROGRESS,
        latitude: 12.9716,
        longitude: 77.5946,
        location: { type: 'Point', coordinates: [77.5946, 12.9716] },
        slaDeadline: pastDeadline,
        isEscalated: false,
        assignments: [
          {
            workerId: worker._id,
            assignedById: authority._id,
            assignedAt: new Date(),
            isActive: true,
          },
        ],
      });

      await EscalationService.processOverdueComplaints();

      // Citizen notification
      const citizenNotifs = await NotificationModel.find({
        userId: citizen._id,
        type: NotificationType.SLA_ESCALATED,
      });
      expect(citizenNotifs).toHaveLength(1);
      expect(citizenNotifs[0].title).toContain('LEVEL_1');

      // Worker notification
      const workerNotifs = await NotificationModel.find({
        userId: worker._id,
        type: NotificationType.SLA_ESCALATED,
      });
      expect(workerNotifs).toHaveLength(1);
      expect(workerNotifs[0].title).toContain('Task Escalated');

      // Department Authority notification
      const authorityNotifs = await NotificationModel.find({
        userId: authority._id,
        type: NotificationType.SLA_ESCALATED,
      });
      expect(authorityNotifs).toHaveLength(1);
      expect(authorityNotifs[0].title).toContain('Department Escalation');
    });

    it('6. should enforce database-level idempotency via compound unique index on { userId, idempotencyKey }', async () => {
      const idempKey = 'test-idemp-key-01';

      // First insertion succeeds
      const notif1 = await notificationService.createNotification({
        userId: citizen._id,
        type: NotificationType.SYSTEM,
        title: 'Idempotency Test 1',
        message: 'First attempt',
        idempotencyKey: idempKey,
      });
      expect(notif1).not.toBeNull();

      // Second insertion with identical idempotencyKey and userId returns null without throwing E11000
      const notif2 = await notificationService.createNotification({
        userId: citizen._id,
        type: NotificationType.SYSTEM,
        title: 'Idempotency Test 2',
        message: 'Second attempt with same key',
        idempotencyKey: idempKey,
      });
      expect(notif2).toBeNull();

      // Total documents in MongoDB must be exactly 1
      const count = await NotificationModel.countDocuments({
        userId: citizen._id,
        idempotencyKey: idempKey,
      });
      expect(count).toBe(1);
    });
  });

  describe('Part 2: Notification Management APIs & Ownership Security', () => {
    it('7. should mark single notification as read and persist readAt timestamp', async () => {
      const notif = await NotificationModel.create({
        userId: citizen._id,
        type: NotificationType.SYSTEM,
        title: 'Unread Alert',
        message: 'Please check your portal',
        isRead: false,
      });

      const updated = await notificationService.markAsRead(
        notif._id.toString(),
        citizen._id.toString()
      );

      expect(updated.isRead).toBe(true);
      expect(updated.readAt).not.toBeNull();

      const freshDoc = await NotificationModel.findById(notif._id);
      expect(freshDoc?.isRead).toBe(true);
      expect(freshDoc?.readAt).not.toBeNull();
    });

    it('8. should enforce user ownership and reject marking another user notification as read with 403 Forbidden', async () => {
      // Notification belongs to otherCitizen
      const notif = await NotificationModel.create({
        userId: otherCitizen._id,
        type: NotificationType.SYSTEM,
        title: 'Private Notice',
        message: 'Only for otherCitizen',
        isRead: false,
      });

      // citizen attempts to mark it as read
      await expect(
        notificationService.markAsRead(notif._id.toString(), citizen._id.toString())
      ).rejects.toThrow(ForbiddenError);

      // Verify document remains unread
      const freshDoc = await NotificationModel.findById(notif._id);
      expect(freshDoc?.isRead).toBe(false);
    });

    it('9. should mark all notifications as read for the authenticated user only', async () => {
      // 3 notifications for citizen
      await NotificationModel.create([
        { userId: citizen._id, type: NotificationType.SYSTEM, title: 'N1', message: 'M1', isRead: false },
        { userId: citizen._id, type: NotificationType.SYSTEM, title: 'N2', message: 'M2', isRead: false },
        { userId: citizen._id, type: NotificationType.SYSTEM, title: 'N3', message: 'M3', isRead: false },
      ]);

      // 1 notification for otherCitizen
      await NotificationModel.create({
        userId: otherCitizen._id,
        type: NotificationType.SYSTEM,
        title: 'Other',
        message: 'Other msg',
        isRead: false,
      });

      const result = await notificationService.markAllAsRead(citizen._id.toString());
      expect(result.markedReadCount).toBe(3);

      // Verify citizen notifications are all read
      const unreadCitizen = await NotificationModel.countDocuments({
        userId: citizen._id,
        isRead: false,
      });
      expect(unreadCitizen).toBe(0);

      // Verify otherCitizen notification remains unread
      const unreadOther = await NotificationModel.countDocuments({
        userId: otherCitizen._id,
        isRead: false,
      });
      expect(unreadOther).toBe(1);
    });

    it('10. should return accurate unread count for authenticated user', async () => {
      await NotificationModel.create([
        { userId: citizen._id, type: NotificationType.SYSTEM, title: 'N1', message: 'M1', isRead: false },
        { userId: citizen._id, type: NotificationType.SYSTEM, title: 'N2', message: 'M2', isRead: false },
        { userId: citizen._id, type: NotificationType.SYSTEM, title: 'N3', message: 'M3', isRead: true },
      ]);

      const count = await notificationService.getUnreadCount(citizen._id.toString());
      expect(count).toBe(2);
    });
  });
});

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { env } from '../../src/config/env.js';
import {
  UserModel,
  DepartmentModel,
  ComplaintModel,
  AuditLogModel,
  UpvoteModel,
  EscalationRecordModel,
} from '../../src/models/index.js';
import { ComplaintService } from '../../src/services/complaint.service.js';
import { EscalationService } from '../../src/services/escalation.service.js';
import {
  ComplaintCategory,
  ComplaintStatus,
  SeverityLevel,
  EscalationLevel,
} from '../../src/constants/status.js';
import { Role } from '../../src/constants/roles.js';
import { IStorageProvider } from '../../src/services/storage/storage.interface.js';
import { ConflictError } from '../../src/utils/errors.js';

describe('Real MongoDB Integration Tests (Replica Set rs0) — SLA Tracking & Escalation M5.3', () => {
  const baseUri = env.MONGODB_URI;
  const testDbUri = baseUri.replace(/\/[a-zA-Z0-9_-]+(\?|$)/, '/civicfix_test_escalation$1');

  let mockStorage: IStorageProvider;
  let service: ComplaintService;
  let citizen1: any;
  let citizen2: any;
  let citizen3: any;
  let worker: any;
  let department: any;

  beforeAll(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }

    await mongoose.connect(testDbUri);

    await ComplaintModel.syncIndexes();
    await UpvoteModel.syncIndexes();
    await EscalationRecordModel.syncIndexes();
    await UserModel.syncIndexes();
    await DepartmentModel.syncIndexes();
    await AuditLogModel.syncIndexes();
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.db?.dropDatabase();
      await mongoose.disconnect();
    }
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    EscalationService.clearListeners();

    await ComplaintModel.deleteMany({});
    await UpvoteModel.deleteMany({});
    await EscalationRecordModel.deleteMany({});
    await UserModel.deleteMany({});
    await DepartmentModel.deleteMany({});
    await AuditLogModel.deleteMany({});

    mockStorage = {
      upload: vi.fn(),
      delete: vi.fn().mockResolvedValue(true),
    };

    service = new ComplaintService(mockStorage);

    department = await DepartmentModel.create({
      name: 'Road Infrastructure Dept',
      code: 'ROAD_INFRA',
      description: 'Department of Roads',
      isActive: true,
      slaPolicies: [
        {
          category: ComplaintCategory.ROAD_DAMAGE,
          severity: SeverityLevel.CRITICAL,
          targetHours: 24, // Expedited to 24h
        },
      ],
    });

    citizen1 = await UserModel.create({
      email: 'citizen1-sla@example.com',
      passwordHash: 'hashed-secret-pw',
      fullName: 'Citizen One',
      role: Role.CITIZEN,
      isActive: true,
    });

    citizen2 = await UserModel.create({
      email: 'citizen2-sla@example.com',
      passwordHash: 'hashed-secret-pw',
      fullName: 'Citizen Two',
      role: Role.CITIZEN,
      isActive: true,
    });

    citizen3 = await UserModel.create({
      email: 'citizen3-sla@example.com',
      passwordHash: 'hashed-secret-pw',
      fullName: 'Citizen Three',
      role: Role.CITIZEN,
      isActive: true,
    });

    worker = await UserModel.create({
      email: 'worker-sla@example.com',
      passwordHash: 'hashed-secret-pw',
      fullName: 'Field Worker',
      role: Role.WORKER,
      departmentId: department._id,
      isActive: true,
    });
  });

  describe('Part B & C: SLA Deadline Calculation and Persistence', () => {
    it('1. should calculate and persist 24h SLA deadline for GARBAGE complaint', async () => {
      const before = Date.now();
      const complaint = await service.submitComplaint(
        {
          title: 'Overflowing garbage bin near market',
          description: 'Waste has been scattered across the road for two days',
          category: ComplaintCategory.GARBAGE,
          latitude: 12.9716,
          longitude: 77.5946,
          address: 'Commercial Street',
        },
        { citizenId: citizen1._id.toString() }
      );
      const after = Date.now();

      expect(complaint.slaDeadline).not.toBeNull();
      const deadline = new Date(complaint.slaDeadline!).getTime();
      expect(deadline).toBeGreaterThanOrEqual(before + 24 * 3600 * 1000 - 1000);
      expect(deadline).toBeLessThanOrEqual(after + 24 * 3600 * 1000 + 1000);

      const dbDoc = await ComplaintModel.findById(complaint.id);
      expect(dbDoc?.slaDeadline).not.toBeNull();
      expect(dbDoc?.slaBreached).toBe(false);
      expect(dbDoc?.isEscalated).toBe(false);
      expect(dbDoc?.escalationLevel).toBeNull();
    });

    it('2. should calculate and persist 72h SLA deadline for ROAD_DAMAGE (Pothole) complaint', async () => {
      const before = Date.now();
      const complaint = await service.submitComplaint(
        {
          title: 'Massive pothole on outer ring road',
          description: 'Deep crater causing vehicles to swerve into oncoming traffic',
          category: ComplaintCategory.ROAD_DAMAGE,
          latitude: 12.9352,
          longitude: 77.6245,
          address: 'Outer Ring Road, Bellandur',
        },
        { citizenId: citizen1._id.toString() }
      );
      const after = Date.now();

      expect(complaint.slaDeadline).not.toBeNull();
      const deadline = new Date(complaint.slaDeadline!).getTime();
      expect(deadline).toBeGreaterThanOrEqual(before + 72 * 3600 * 1000 - 1000);
      expect(deadline).toBeLessThanOrEqual(after + 72 * 3600 * 1000 + 1000);
    });

    it('3. should ensure duplicate complaint inherits primary complaint SLA deadline', async () => {
      // Primary complaint
      const primary = await service.submitComplaint(
        {
          title: 'Dangerous trench across main road',
          description: 'Uncovered municipal excavation causing serious hazard',
          category: ComplaintCategory.ROAD_DAMAGE,
          latitude: 12.971598,
          longitude: 77.594562,
          address: 'Trinity Metro',
        },
        { citizenId: citizen1._id.toString(), autoDetectDuplicates: true }
      );

      // Duplicate complaint submitted 30m away
      const duplicate = await service.submitComplaint(
        {
          title: 'Open ditch on main street',
          description: 'Trench dug up across pedestrian crossing area',
          category: ComplaintCategory.ROAD_DAMAGE,
          latitude: 12.971868,
          longitude: 77.594562,
          address: 'Trinity Metro North',
        },
        { citizenId: citizen2._id.toString(), autoDetectDuplicates: true }
      );

      expect(duplicate.isDuplicate).toBe(true);
      expect(duplicate.primaryComplaintId).toBe(primary.id);

      // Both should have identical SLA deadlines
      expect(duplicate.slaDeadline).toEqual(primary.slaDeadline);
    });
  });

  describe('Part D: Automatic Escalation Engine', () => {
    it('4. should escalate overdue complaint to LEVEL_1 and record EscalationRecord in MongoDB', async () => {
      // Create overdue complaint: SLA deadline was 2 hours ago
      const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000);
      const complaint = await ComplaintModel.create({
        trackingNumber: 'TRK-OVERDUE-01',
        citizenId: citizen1._id,
        departmentId: department._id,
        title: 'Overdue garbage heap',
        description: 'Garbage pile not cleared within the committed SLA window',
        category: ComplaintCategory.GARBAGE,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.IN_PROGRESS, // Decoupled lifecycle status
        latitude: 12.9716,
        longitude: 77.5946,
        location: { type: 'Point', coordinates: [77.5946, 12.9716] },
        slaDeadline: twoHoursAgo,
        slaBreached: false,
        isEscalated: false,
        escalationLevel: null,
      });

      const result = await EscalationService.processOverdueComplaints();

      expect(result.escalatedCount).toBe(1);
      expect(result.details[0].level).toBe(EscalationLevel.LEVEL_1);

      // Verify Complaint document updated
      const updatedDoc = await ComplaintModel.findById(complaint._id);
      expect(updatedDoc?.slaBreached).toBe(true);
      expect(updatedDoc?.isEscalated).toBe(true);
      expect(updatedDoc?.escalationLevel).toBe(EscalationLevel.LEVEL_1);
      expect(updatedDoc?.status).toBe(ComplaintStatus.IN_PROGRESS); // Decoupled status preserved!

      // Verify EscalationRecord document created in MongoDB
      const record = await EscalationRecordModel.findOne({
        complaintId: complaint._id,
        level: EscalationLevel.LEVEL_1,
      });
      expect(record).not.toBeNull();
      expect(record?.overdueHours).toBeGreaterThanOrEqual(2);

      // Verify AuditLog document created in MongoDB
      const audit = await AuditLogModel.findOne({
        action: 'COMPLAINT_ESCALATED',
        entityId: complaint._id.toString(),
      });
      expect(audit).not.toBeNull();
      expect(audit?.newValues?.escalationLevel).toBe(EscalationLevel.LEVEL_1);
    });

    it('5. should graduate LEVEL_1 complaint to LEVEL_2 when overdue by >= 24 hours', async () => {
      const twentySixHoursAgo = new Date(Date.now() - 26 * 3600 * 1000);
      const complaint = await ComplaintModel.create({
        trackingNumber: 'TRK-OVERDUE-24H',
        citizenId: citizen1._id,
        departmentId: department._id,
        title: 'Persistent road damage',
        description: 'Pothole remains unrepaired 26 hours past original SLA deadline',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.HIGH,
        status: ComplaintStatus.ASSIGNED,
        latitude: 12.9716,
        longitude: 77.5946,
        location: { type: 'Point', coordinates: [77.5946, 12.9716] },
        slaDeadline: twentySixHoursAgo,
        slaBreached: true,
        isEscalated: true,
        escalationLevel: EscalationLevel.LEVEL_1,
      });

      // Existing Level 1 record in database
      await EscalationRecordModel.create({
        complaintId: complaint._id,
        level: EscalationLevel.LEVEL_1,
        overdueHours: 2,
        reason: 'Initial breach',
        escalatedAt: twentySixHoursAgo,
      });

      const result = await EscalationService.processOverdueComplaints();

      expect(result.escalatedCount).toBe(1);
      expect(result.details[0].level).toBe(EscalationLevel.LEVEL_2);

      const updatedDoc = await ComplaintModel.findById(complaint._id);
      expect(updatedDoc?.escalationLevel).toBe(EscalationLevel.LEVEL_2);
      expect(updatedDoc?.status).toBe(ComplaintStatus.ASSIGNED);

      // Verify distinct Level 2 record created in MongoDB
      const records = await EscalationRecordModel.find({ complaintId: complaint._id });
      expect(records).toHaveLength(2);
      expect(records.map((r) => r.level)).toContain(EscalationLevel.LEVEL_1);
      expect(records.map((r) => r.level)).toContain(EscalationLevel.LEVEL_2);
    });

    it('6. should graduate LEVEL_2 complaint to LEVEL_3 when overdue by >= 48 hours', async () => {
      const fiftyHoursAgo = new Date(Date.now() - 50 * 3600 * 1000);
      const complaint = await ComplaintModel.create({
        trackingNumber: 'TRK-OVERDUE-48H',
        citizenId: citizen1._id,
        departmentId: department._id,
        title: 'Critical drainage overflow',
        description: 'Raw sewage flooding streets 50 hours past SLA deadline',
        category: ComplaintCategory.DRAINAGE,
        severity: SeverityLevel.CRITICAL,
        status: ComplaintStatus.IN_PROGRESS,
        latitude: 12.9716,
        longitude: 77.5946,
        location: { type: 'Point', coordinates: [77.5946, 12.9716] },
        slaDeadline: fiftyHoursAgo,
        slaBreached: true,
        isEscalated: true,
        escalationLevel: EscalationLevel.LEVEL_2,
      });

      await EscalationRecordModel.create({
        complaintId: complaint._id,
        level: EscalationLevel.LEVEL_1,
        overdueHours: 1,
        reason: 'Initial breach',
      });
      await EscalationRecordModel.create({
        complaintId: complaint._id,
        level: EscalationLevel.LEVEL_2,
        overdueHours: 25,
        reason: '24h breach',
      });

      const result = await EscalationService.processOverdueComplaints();

      expect(result.escalatedCount).toBe(1);
      expect(result.details[0].level).toBe(EscalationLevel.LEVEL_3);

      const updatedDoc = await ComplaintModel.findById(complaint._id);
      expect(updatedDoc?.escalationLevel).toBe(EscalationLevel.LEVEL_3);

      const records = await EscalationRecordModel.find({ complaintId: complaint._id });
      expect(records).toHaveLength(3);
    });

    it('7. should NOT escalate resolved, verified, or rejected complaints', async () => {
      const pastDeadline = new Date(Date.now() - 10 * 3600 * 1000);

      // Resolved complaint
      await ComplaintModel.create({
        trackingNumber: 'TRK-RESOLVED-SLA',
        citizenId: citizen1._id,
        title: 'Resolved streetlight issue',
        description: 'Light replaced and verified by authority successfully',
        category: ComplaintCategory.STREETLIGHT,
        severity: SeverityLevel.LOW,
        status: ComplaintStatus.RESOLVED,
        latitude: 12.9716,
        longitude: 77.5946,
        location: { type: 'Point', coordinates: [77.5946, 12.9716] },
        slaDeadline: pastDeadline,
        isEscalated: false,
      });

      // Rejected complaint
      await ComplaintModel.create({
        trackingNumber: 'TRK-REJECTED-SLA',
        citizenId: citizen1._id,
        title: 'Rejected invalid complaint',
        description: 'Marked invalid as it belongs to private property boundary',
        category: ComplaintCategory.OTHER,
        severity: SeverityLevel.LOW,
        status: ComplaintStatus.REJECTED,
        latitude: 12.9716,
        longitude: 77.5946,
        location: { type: 'Point', coordinates: [77.5946, 12.9716] },
        slaDeadline: pastDeadline,
        isEscalated: false,
      });

      const result = await EscalationService.processOverdueComplaints();

      expect(result.candidatesEvaluated).toBe(0);
      expect(result.escalatedCount).toBe(0);
      expect(await EscalationRecordModel.countDocuments({})).toBe(0);
    });

    it('8. should be completely idempotent across repeated execution cycles', async () => {
      const pastDeadline = new Date(Date.now() - 3 * 3600 * 1000);
      const complaint = await ComplaintModel.create({
        trackingNumber: 'TRK-IDEM-01',
        citizenId: citizen1._id,
        title: 'Idempotency test complaint',
        description: 'Testing multiple consecutive scheduler runs on overdue issue',
        category: ComplaintCategory.GARBAGE,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.SUBMITTED,
        latitude: 12.9716,
        longitude: 77.5946,
        location: { type: 'Point', coordinates: [77.5946, 12.9716] },
        slaDeadline: pastDeadline,
        isEscalated: false,
      });

      // Run 1: escalates to LEVEL_1
      const res1 = await EscalationService.processOverdueComplaints();
      expect(res1.escalatedCount).toBe(1);

      // Run 2: already at LEVEL_1 (< 24h), should skip
      const res2 = await EscalationService.processOverdueComplaints();
      expect(res2.escalatedCount).toBe(0);
      expect(res2.skippedCount).toBe(1);

      // Run 3: still skipped
      const res3 = await EscalationService.processOverdueComplaints();
      expect(res3.escalatedCount).toBe(0);

      // Total records in database must still be exactly 1
      const count = await EscalationRecordModel.countDocuments({ complaintId: complaint._id });
      expect(count).toBe(1);
    });

    it('9. should synchronize duplicate complaints when primary complaint is escalated', async () => {
      const pastDeadline = new Date(Date.now() - 4 * 3600 * 1000);

      const primary = await ComplaintModel.create({
        trackingNumber: 'TRK-SYNC-PRI',
        citizenId: citizen1._id,
        title: 'Primary road crater',
        description: 'Dangerous pothole requiring municipal repair urgently',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.HIGH,
        status: ComplaintStatus.IN_PROGRESS,
        latitude: 12.9716,
        longitude: 77.5946,
        location: { type: 'Point', coordinates: [77.5946, 12.9716] },
        slaDeadline: pastDeadline,
        isDuplicate: false,
        isEscalated: false,
      });

      const duplicate = await ComplaintModel.create({
        trackingNumber: 'TRK-SYNC-DUP',
        citizenId: citizen2._id,
        title: 'Duplicate road crater',
        description: 'Duplicate report of the dangerous road crater nearby',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.HIGH,
        status: ComplaintStatus.SUBMITTED,
        latitude: 12.9718,
        longitude: 77.5946,
        location: { type: 'Point', coordinates: [77.5946, 12.9718] },
        slaDeadline: pastDeadline,
        isDuplicate: true,
        primaryComplaintId: primary._id,
        isEscalated: false,
      });

      await EscalationService.processOverdueComplaints();

      const freshPrimary = await ComplaintModel.findById(primary._id);
      const freshDup = await ComplaintModel.findById(duplicate._id);

      expect(freshPrimary?.isEscalated).toBe(true);
      expect(freshPrimary?.escalationLevel).toBe(EscalationLevel.LEVEL_1);

      // Duplicate must be synchronized with primary
      expect(freshDup?.isEscalated).toBe(true);
      expect(freshDup?.escalationLevel).toBe(EscalationLevel.LEVEL_1);
      expect(freshDup?.slaBreached).toBe(true);
    });
  });

  describe('Part A1 & A2 Concurrency Regressions', () => {
    it('10. should safely resolve simultaneous duplicate submissions near the same location (cold-start race condition)', async () => {
      // Two citizens submit complaints at the exact same coordinates simultaneously
      // when no complaint exists yet in the database.
      const [res1, res2] = await Promise.all([
        service.submitComplaint(
          {
            title: 'Simultaneous Pothole Report A',
            description: 'Reported at the exact same location by citizen one',
            category: ComplaintCategory.ROAD_DAMAGE,
            latitude: 12.971598,
            longitude: 77.594562,
            address: 'MG Road Junction',
          },
          { citizenId: citizen1._id.toString(), autoDetectDuplicates: true }
        ),
        service.submitComplaint(
          {
            title: 'Simultaneous Pothole Report B',
            description: 'Reported at the exact same location by citizen two',
            category: ComplaintCategory.ROAD_DAMAGE,
            latitude: 12.971598,
            longitude: 77.594562,
            address: 'MG Road Junction',
          },
          { citizenId: citizen2._id.toString(), autoDetectDuplicates: true }
        ),
      ]);

      // Exactly ONE must be the primary, and ONE must be the duplicate!
      const results = [res1, res2];
      const primaries = results.filter((r) => !r.isDuplicate);
      const duplicates = results.filter((r) => r.isDuplicate);

      expect(primaries).toHaveLength(1);
      expect(duplicates).toHaveLength(1);

      const primary = primaries[0];
      const duplicate = duplicates[0];

      expect(duplicate.primaryComplaintId).toBe(primary.id);

      // Primary complaint should have received an upvote
      const freshPrimary = await ComplaintModel.findById(primary.id);
      expect(freshPrimary?.upvoteCount).toBe(1);
    });

    it('11. should handle simultaneous upvotes from the SAME citizen safely inside MongoDB transaction', async () => {
      const complaint = await ComplaintModel.create({
        trackingNumber: 'TRK-UPV-CONCUR',
        title: 'Open drain hazard',
        description: 'Immediate pedestrian hazard requiring municipal attention',
        category: ComplaintCategory.DRAINAGE,
        severity: SeverityLevel.CRITICAL,
        status: ComplaintStatus.SUBMITTED,
        citizenId: citizen1._id,
        latitude: 12.9716,
        longitude: 77.5946,
        location: { type: 'Point', coordinates: [77.5946, 12.9716] },
        upvoteCount: 0,
      });

      const promises = [
        service.upvoteComplaint(complaint._id.toString(), citizen2._id.toString()),
        service.upvoteComplaint(complaint._id.toString(), citizen2._id.toString()),
      ];

      const settled = await Promise.allSettled(promises);
      const fulfilled = settled.filter((s) => s.status === 'fulfilled');
      const rejected = settled.filter((s) => s.status === 'rejected');

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);

      const fresh = await ComplaintModel.findById(complaint._id);
      expect(fresh?.upvoteCount).toBe(1);

      const upvoteDocs = await UpvoteModel.find({ complaintId: complaint._id });
      expect(upvoteDocs).toHaveLength(1);
    });

    it('12. should handle simultaneous upvotes from DIFFERENT citizens safely inside MongoDB transaction', async () => {
      const complaint = await ComplaintModel.create({
        trackingNumber: 'TRK-UPV-DIFF',
        title: 'Garbage heap on walkway',
        description: 'Large pile of garbage blocking the public walkway',
        category: ComplaintCategory.GARBAGE,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.SUBMITTED,
        citizenId: citizen1._id,
        latitude: 12.9716,
        longitude: 77.5946,
        location: { type: 'Point', coordinates: [77.5946, 12.9716] },
        upvoteCount: 0,
      });

      const promises = [
        service.upvoteComplaint(complaint._id.toString(), citizen2._id.toString()),
        service.upvoteComplaint(complaint._id.toString(), citizen3._id.toString()),
      ];

      const settled = await Promise.allSettled(promises);
      expect(settled.every((s) => s.status === 'fulfilled')).toBe(true);

      const fresh = await ComplaintModel.findById(complaint._id);
      expect(fresh?.upvoteCount).toBe(2);

      const upvoteDocs = await UpvoteModel.find({ complaintId: complaint._id });
      expect(upvoteDocs).toHaveLength(2);
    });
  });
});

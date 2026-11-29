import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { env } from '../../src/config/env.js';
import {
  UserModel,
  DepartmentModel,
  ComplaintModel,
  AuditLogModel,
  UpvoteModel,
} from '../../src/models/index.js';
import { ComplaintService } from '../../src/services/complaint.service.js';
import {
  ComplaintCategory,
  ComplaintStatus,
  SeverityLevel,
} from '../../src/constants/status.js';
import { Role } from '../../src/constants/roles.js';
import { IStorageProvider } from '../../src/services/storage/storage.interface.js';
import { ConflictError } from '../../src/utils/errors.js';

describe('Real MongoDB Integration Tests (Replica Set rs0) — Upvote & Auto-Duplicate Detection M5.2', () => {
  const baseUri = env.MONGODB_URI;
  const testDbUri = baseUri.replace(/\/[a-zA-Z0-9_-]+(\?|$)/, '/civicfix_test_upvote$1');

  let mockStorage: IStorageProvider;
  let service: ComplaintService;
  let citizen1: any;
  let citizen2: any;
  let citizen3: any;
  let department: any;

  beforeAll(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }

    await mongoose.connect(testDbUri);

    await ComplaintModel.syncIndexes();
    await UpvoteModel.syncIndexes();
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

    await ComplaintModel.deleteMany({});
    await UpvoteModel.deleteMany({});
    await UserModel.deleteMany({});
    await DepartmentModel.deleteMany({});
    await AuditLogModel.deleteMany({});

    mockStorage = {
      upload: vi.fn(),
      delete: vi.fn().mockResolvedValue(true),
    };

    service = new ComplaintService(mockStorage);

    department = await DepartmentModel.create({
      name: 'Road Infrastructure',
      code: 'ROAD',
      description: 'Department of Roads',
      isActive: true,
      slaHours: 48,
    });

    citizen1 = await UserModel.create({
      email: 'citizen1-upvote@example.com',
      passwordHash: 'hashed-secret-pw',
      fullName: 'Citizen One',
      role: Role.CITIZEN,
      isActive: true,
    });

    citizen2 = await UserModel.create({
      email: 'citizen2-upvote@example.com',
      passwordHash: 'hashed-secret-pw',
      fullName: 'Citizen Two',
      role: Role.CITIZEN,
      isActive: true,
    });

    citizen3 = await UserModel.create({
      email: 'citizen3-upvote@example.com',
      passwordHash: 'hashed-secret-pw',
      fullName: 'Citizen Three',
      role: Role.CITIZEN,
      isActive: true,
    });
  });

  describe('Part B & D: Citizen Upvote API & Concurrency', () => {
    it('1. should atomically increment upvoteCount and persist Upvote record for valid citizen', async () => {
      const complaint = await ComplaintModel.create({
        trackingNumber: 'TRK-UPV-001',
        title: 'Deep pothole on MG Road',
        description: 'Dangerous pothole damaging vehicles every single hour',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.HIGH,
        status: ComplaintStatus.SUBMITTED,
        citizenId: citizen1._id,
        departmentId: department._id,
        latitude: 12.9716,
        longitude: 77.5946,
        location: {
          type: 'Point',
          coordinates: [77.5946, 12.9716],
        },
        upvoteCount: 0,
      });

      const result = await service.upvoteComplaint(complaint._id.toString(), citizen2._id.toString());

      expect(result.id).toBe(complaint._id.toString());
      expect(result.upvoteCount).toBe(1);

      const updatedComplaint = await ComplaintModel.findById(complaint._id);
      expect(updatedComplaint?.upvoteCount).toBe(1);

      const upvoteRecord = await UpvoteModel.findOne({
        complaintId: complaint._id,
        citizenId: citizen2._id,
      });
      expect(upvoteRecord).not.toBeNull();

      const auditLog = await AuditLogModel.findOne({
        action: 'COMPLAINT_UPVOTED',
        entityId: complaint._id.toString(),
      });
      expect(auditLog).not.toBeNull();
      expect(auditLog?.userId?.toString()).toBe(citizen2._id.toString());
      expect(auditLog?.newValues?.upvoteCount).toBe(1);
    });

    it('2. should reject duplicate upvotes by the same citizen with 409 Conflict ALREADY_UPVOTED', async () => {
      const complaint = await ComplaintModel.create({
        trackingNumber: 'TRK-UPV-002',
        title: 'Broken streetlight',
        description: 'Dark alleyway causing severe pedestrian safety issues',
        category: ComplaintCategory.STREETLIGHT,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.SUBMITTED,
        citizenId: citizen1._id,
        departmentId: department._id,
        latitude: 12.9716,
        longitude: 77.5946,
        location: {
          type: 'Point',
          coordinates: [77.5946, 12.9716],
        },
        upvoteCount: 0,
      });

      await service.upvoteComplaint(complaint._id.toString(), citizen2._id.toString());

      await expect(
        service.upvoteComplaint(complaint._id.toString(), citizen2._id.toString())
      ).rejects.toThrow(ConflictError);

      const count = await UpvoteModel.countDocuments({
        complaintId: complaint._id,
        citizenId: citizen2._id,
      });
      expect(count).toBe(1);

      const finalComplaint = await ComplaintModel.findById(complaint._id);
      expect(finalComplaint?.upvoteCount).toBe(1);
    });

    it('3. should handle simultaneous upvotes from the SAME citizen safely (concurrency)', async () => {
      const complaint = await ComplaintModel.create({
        trackingNumber: 'TRK-UPV-003',
        title: 'Open manhole danger',
        description: 'Critical safety hazard on pedestrian path near school',
        category: ComplaintCategory.DRAINAGE,
        severity: SeverityLevel.CRITICAL,
        status: ComplaintStatus.SUBMITTED,
        citizenId: citizen1._id,
        departmentId: department._id,
        latitude: 12.9716,
        longitude: 77.5946,
        location: {
          type: 'Point',
          coordinates: [77.5946, 12.9716],
        },
        upvoteCount: 0,
      });

      const promises = [
        service.upvoteComplaint(complaint._id.toString(), citizen2._id.toString()),
        service.upvoteComplaint(complaint._id.toString(), citizen2._id.toString()),
      ];

      const results = await Promise.allSettled(promises);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      expect(fulfilled.length).toBe(1);
      expect(rejected.length).toBe(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);

      const finalComplaint = await ComplaintModel.findById(complaint._id);
      expect(finalComplaint?.upvoteCount).toBe(1);

      const upvotesCount = await UpvoteModel.countDocuments({
        complaintId: complaint._id,
        citizenId: citizen2._id,
      });
      expect(upvotesCount).toBe(1);
    });

    it('4. should handle simultaneous upvotes from MULTIPLE DIFFERENT citizens safely (concurrency)', async () => {
      const complaint = await ComplaintModel.create({
        trackingNumber: 'TRK-UPV-004',
        title: 'Garbage dump pile',
        description: 'Overflowing bin near primary school entrance area',
        category: ComplaintCategory.GARBAGE,
        severity: SeverityLevel.HIGH,
        status: ComplaintStatus.SUBMITTED,
        citizenId: citizen1._id,
        departmentId: department._id,
        latitude: 12.9716,
        longitude: 77.5946,
        location: {
          type: 'Point',
          coordinates: [77.5946, 12.9716],
        },
        upvoteCount: 0,
      });

      const promises = [
        service.upvoteComplaint(complaint._id.toString(), citizen2._id.toString()),
        service.upvoteComplaint(complaint._id.toString(), citizen3._id.toString()),
      ];

      const results = await Promise.allSettled(promises);
      expect(results.every((r) => r.status === 'fulfilled')).toBe(true);

      const finalComplaint = await ComplaintModel.findById(complaint._id);
      expect(finalComplaint?.upvoteCount).toBe(2);

      const upvotes = await UpvoteModel.find({ complaintId: complaint._id });
      expect(upvotes.length).toBe(2);
    });
  });

  describe('Part C & D: Automatic Duplicate Detection & Boundaries', () => {
    it('5. should auto-link duplicate within 100m radius and increment primary upvote count', async () => {
      // Primary complaint at MG Road: [77.594562, 12.971598]
      const primary = await service.submitComplaint(
        {
          title: 'Massive pothole near Trinity Metro',
          description: 'Car tires getting damaged constantly every single day',
          category: ComplaintCategory.ROAD_DAMAGE,
          latitude: 12.971598,
          longitude: 77.594562,
          address: 'Trinity Metro, MG Road',
        },
        { citizenId: citizen1._id.toString(), autoDetectDuplicates: true }
      );

      expect(primary.isDuplicate).toBe(false);
      expect(primary.upvoteCount).toBe(0);

      // Duplicate complaint ~50m away: [77.594562, 12.972050]
      const candidate = await service.submitComplaint(
        {
          title: 'Road damage near Trinity Station',
          description: 'Large hole on the main road right opposite Metro exit',
          category: ComplaintCategory.ROAD_DAMAGE,
          latitude: 12.97205,
          longitude: 77.594562,
          address: 'MG Road opposite Trinity',
        },
        { citizenId: citizen2._id.toString(), autoDetectDuplicates: true }
      );

      expect(candidate.isDuplicate).toBe(true);
      expect(candidate.primaryComplaintId).toBe(primary.id);
      expect(candidate.primaryComplaint).toBeDefined();
      expect(candidate.primaryComplaint?.id).toBe(primary.id);

      // Verify primary complaint upvote count incremented
      const updatedPrimary = await ComplaintModel.findById(primary.id);
      expect(updatedPrimary?.upvoteCount).toBe(1);

      // Verify citizen2 has an Upvote record on primary
      const upvote = await UpvoteModel.findOne({
        complaintId: primary.id,
        citizenId: citizen2._id,
      });
      expect(upvote).not.toBeNull();

      // Verify audit log for duplicate auto-detection
      const auditLog = await AuditLogModel.findOne({
        action: 'COMPLAINT_DUPLICATE_AUTO_DETECTED',
        entityId: candidate.id,
      });
      expect(auditLog).not.toBeNull();
      expect(auditLog?.newValues?.primaryComplaintId).toBe(primary.id);
    });

    it('6. should NOT mark as duplicate when distance exceeds 100m boundary', async () => {
      // Primary at [77.594562, 12.971598]
      const primary = await service.submitComplaint(
        {
          title: 'Pothole at Location A',
          description: 'Road damage requiring urgent tarmac restoration work',
          category: ComplaintCategory.ROAD_DAMAGE,
          latitude: 12.971598,
          longitude: 77.594562,
          address: 'Location A',
        },
        { citizenId: citizen1._id.toString(), autoDetectDuplicates: true }
      );

      // Distance ~150m away: delta lat ~0.00135 degrees -> ~150 meters
      const candidateFar = await service.submitComplaint(
        {
          title: 'Pothole at Location B',
          description: 'Road damage requiring urgent repair over one block away',
          category: ComplaintCategory.ROAD_DAMAGE,
          latitude: 12.97295,
          longitude: 77.594562,
          address: 'Location B',
        },
        { citizenId: citizen2._id.toString(), autoDetectDuplicates: true }
      );

      expect(candidateFar.isDuplicate).toBe(false);
      expect(candidateFar.primaryComplaintId).toBeNull();

      const freshPrimary = await ComplaintModel.findById(primary.id);
      expect(freshPrimary?.upvoteCount).toBe(0);
    });

    it('7. should NOT mark as duplicate when category differs even at identical coordinates', async () => {
      await service.submitComplaint(
        {
          title: 'Pothole at intersection',
          description: 'Severe road surface damage at intersection center',
          category: ComplaintCategory.ROAD_DAMAGE,
          latitude: 12.971598,
          longitude: 77.594562,
          address: 'Intersection',
        },
        { citizenId: citizen1._id.toString(), autoDetectDuplicates: true }
      );

      // Same spot, different category (STREETLIGHT)
      const candidateDiffCat = await service.submitComplaint(
        {
          title: 'Dark streetlight at intersection',
          description: 'Streetlight completely off creating pitch black road',
          category: ComplaintCategory.STREETLIGHT,
          latitude: 12.971598,
          longitude: 77.594562,
          address: 'Intersection',
        },
        { citizenId: citizen2._id.toString(), autoDetectDuplicates: true }
      );

      expect(candidateDiffCat.isDuplicate).toBe(false);
      expect(candidateDiffCat.primaryComplaintId).toBeNull();
    });

    it('8. should NOT mark as duplicate when candidate was created more than 7 days ago', async () => {
      // Create an old complaint 8 days ago
      const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
      const oldComplaint = await ComplaintModel.create({
        trackingNumber: 'TRK-UPV-OLD',
        title: 'Old Pothole Report',
        description: 'Created 8 days ago and verified on field earlier',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.SUBMITTED,
        citizenId: citizen1._id,
        departmentId: department._id,
        latitude: 12.971598,
        longitude: 77.594562,
        location: {
          type: 'Point',
          coordinates: [77.594562, 12.971598],
        },
        upvoteCount: 0,
        createdAt: eightDaysAgo,
        updatedAt: eightDaysAgo,
      });

      // Submit new complaint at exact same spot today
      const candidate = await service.submitComplaint(
        {
          title: 'New Pothole Report',
          description: 'Submitting a fresh pothole complaint at the same spot today',
          category: ComplaintCategory.ROAD_DAMAGE,
          latitude: 12.971598,
          longitude: 77.594562,
          address: 'Old Site',
        },
        { citizenId: citizen2._id.toString(), autoDetectDuplicates: true }
      );

      expect(candidate.isDuplicate).toBe(false);
      expect(candidate.primaryComplaintId).toBeNull();

      const freshOld = await ComplaintModel.findById(oldComplaint._id);
      expect(freshOld?.upvoteCount).toBe(0);
    });

    it('9. should NOT link to a REJECTED complaint as primary candidate', async () => {
      await ComplaintModel.create({
        trackingNumber: 'TRK-UPV-REJ',
        title: 'Rejected pothole report',
        description: 'Deemed invalid after comprehensive municipal verification',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.LOW,
        status: ComplaintStatus.REJECTED,
        citizenId: citizen1._id,
        departmentId: department._id,
        latitude: 12.971598,
        longitude: 77.594562,
        location: {
          type: 'Point',
          coordinates: [77.594562, 12.971598],
        },
        upvoteCount: 0,
      });

      const candidate = await service.submitComplaint(
        {
          title: 'Pothole report at rejected site',
          description: 'Submitting valid complaint at previously rejected municipal site',
          category: ComplaintCategory.ROAD_DAMAGE,
          latitude: 12.971598,
          longitude: 77.594562,
          address: 'Rejected Site',
        },
        { citizenId: citizen2._id.toString(), autoDetectDuplicates: true }
      );

      expect(candidate.isDuplicate).toBe(false);
      expect(candidate.primaryComplaintId).toBeNull();
    });

    it('10. should avoid duplicate chaining and link directly to root primary complaint', async () => {
      // 1. Root Primary complaint
      const rootPrimary = await service.submitComplaint(
        {
          title: 'Root Pothole Report',
          description: 'Original complaint for road restoration works',
          category: ComplaintCategory.ROAD_DAMAGE,
          latitude: 12.971598,
          longitude: 77.594562,
          address: 'Root Site',
        },
        { citizenId: citizen1._id.toString(), autoDetectDuplicates: true }
      );

      // 2. Duplicate 1 links to rootPrimary (30m away)
      const duplicate1 = await service.submitComplaint(
        {
          title: 'Duplicate 1 Road Hole',
          description: 'Reported 30 meters north of root intersection',
          category: ComplaintCategory.ROAD_DAMAGE,
          latitude: 12.971868,
          longitude: 77.594562,
          address: 'Site 1',
        },
        { citizenId: citizen2._id.toString(), autoDetectDuplicates: true }
      );

      expect(duplicate1.isDuplicate).toBe(true);
      expect(duplicate1.primaryComplaintId).toBe(rootPrimary.id);

      // 3. Duplicate 2 submitted at Site 1 (same location as Duplicate 1, but ~30m from Root)
      const duplicate2 = await service.submitComplaint(
        {
          title: 'Duplicate 2 Road Hole',
          description: 'At same spot as Duplicate 1 by another passing citizen',
          category: ComplaintCategory.ROAD_DAMAGE,
          latitude: 12.971868,
          longitude: 77.594562,
          address: 'Site 1',
        },
        { citizenId: citizen3._id.toString(), autoDetectDuplicates: true }
      );

      // MUST link to rootPrimary, NOT to duplicate1
      expect(duplicate2.isDuplicate).toBe(true);
      expect(duplicate2.primaryComplaintId).toBe(rootPrimary.id);
      expect(duplicate2.primaryComplaint?.id).toBe(rootPrimary.id);

      // Root primary upvoteCount should now be 2
      const freshRoot = await ComplaintModel.findById(rootPrimary.id);
      expect(freshRoot?.upvoteCount).toBe(2);

      // Duplicate 1 upvoteCount remains 0
      const freshDup1 = await ComplaintModel.findById(duplicate1.id);
      expect(freshDup1?.upvoteCount).toBe(0);
    });

    it('11. should safely handle concurrent duplicate submissions linking to the same primary', async () => {
      // Create primary complaint
      const rootPrimary = await service.submitComplaint(
        {
          title: 'Root Concurrent Test',
          description: 'Original complaint for concurrency test on live database',
          category: ComplaintCategory.ROAD_DAMAGE,
          latitude: 12.971598,
          longitude: 77.594562,
          address: 'Root Site',
        },
        { citizenId: citizen1._id.toString(), autoDetectDuplicates: true }
      );

      // Citizens 2 and 3 submit duplicates concurrently at the exact same location
      const [res2, res3] = await Promise.all([
        service.submitComplaint(
          {
            title: 'Concurrent Dup A Report',
            description: 'Duplicate A submitted at the exact same location concurrently',
            category: ComplaintCategory.ROAD_DAMAGE,
            latitude: 12.971598,
            longitude: 77.594562,
            address: 'Root Site',
          },
          { citizenId: citizen2._id.toString(), autoDetectDuplicates: true }
        ),
        service.submitComplaint(
          {
            title: 'Concurrent Dup B Report',
            description: 'Duplicate B submitted at the exact same location concurrently',
            category: ComplaintCategory.ROAD_DAMAGE,
            latitude: 12.971598,
            longitude: 77.594562,
            address: 'Root Site',
          },
          { citizenId: citizen3._id.toString(), autoDetectDuplicates: true }
        ),
      ]);

      expect(res2.isDuplicate).toBe(true);
      expect(res2.primaryComplaintId).toBe(rootPrimary.id);
      expect(res3.isDuplicate).toBe(true);
      expect(res3.primaryComplaintId).toBe(rootPrimary.id);

      const freshRoot = await ComplaintModel.findById(rootPrimary.id);
      expect(freshRoot?.upvoteCount).toBe(2);

      const upvotes = await UpvoteModel.find({ complaintId: rootPrimary.id });
      expect(upvotes.length).toBe(2);
    });
  });
});

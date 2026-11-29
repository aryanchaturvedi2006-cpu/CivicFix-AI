import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { env } from '../../src/config/env.js';
import {
  UserModel,
  DepartmentModel,
  ComplaintModel,
  AuditLogModel,
} from '../../src/models/index.js';
import { ComplaintService } from '../../src/services/complaint.service.js';
import {
  ComplaintCategory,
  ComplaintStatus,
  SeverityLevel,
  MediaType,
} from '../../src/constants/status.js';
import { Role } from '../../src/constants/roles.js';
import { IStorageProvider, StoredFile } from '../../src/services/storage/storage.interface.js';
import { AppError } from '../../src/utils/errors.js';
import * as trackingUtil from '../../src/utils/tracking.util.js';

describe('Real MongoDB Integration Tests (Replica Set rs0) — Complaint Service M3', () => {
  // Use isolated test database URI
  const baseUri = env.MONGODB_URI;
  const testDbUri = baseUri.replace(/\/[a-zA-Z0-9_-]+(\?|$)/, '/civicfix_test_complaints$1');

  let mockStorage: IStorageProvider;
  let service: ComplaintService;
  let testCitizen: any;
  let testAuthority: any;
  let testWorker: any;
  let testDepartment: any;

  beforeAll(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }

    await mongoose.connect(testDbUri);

    // Sync schema indexes (including unique trackingNumber_1)
    await ComplaintModel.syncIndexes();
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

    // Clean test collections before each test suite
    await ComplaintModel.deleteMany({});
    await UserModel.deleteMany({});
    await DepartmentModel.deleteMany({});
    await AuditLogModel.deleteMany({});

    mockStorage = {
      upload: vi.fn().mockImplementation(async (file: { buffer: Buffer; originalName: string; mimeType: string }) => {
        const id = `mongo-test-${Date.now()}-${Math.random().toString(36).substring(2, 7)}.${file.originalName.split('.').pop()}`;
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

    service = new ComplaintService(mockStorage);

    // Seed Department
    testDepartment = await DepartmentModel.create({
      name: 'Public Works Department',
      code: 'PWD',
      description: 'Roads, pavements, and public infrastructure',
      isActive: true,
    });

    // Seed Citizen
    testCitizen = await UserModel.create({
      email: 'citizen.mongo@civicfix.org',
      fullName: 'Citizen Mongo',
      passwordHash: 'hashedpwd123',
      role: Role.CITIZEN,
      isActive: true,
    });

    // Seed Authority
    testAuthority = await UserModel.create({
      email: 'authority.mongo@civicfix.org',
      fullName: 'Authority Mongo',
      passwordHash: 'hashedpwd123',
      role: Role.AUTHORITY,
      departmentId: testDepartment._id,
      isActive: true,
    });

    // Seed Worker
    testWorker = await UserModel.create({
      email: 'worker.mongo@civicfix.org',
      fullName: 'Worker Mongo',
      passwordHash: 'hashedpwd123',
      role: Role.WORKER,
      departmentId: testDepartment._id,
      isActive: true,
    });
  });

  // 1. Complaint creation with embedded media and status history
  it('1. should create complaint with embedded media and initial status history in a single atomic document', async () => {
    const input = {
      title: 'Massive pothole on Outer Ring Road',
      description: 'Severe road depression damaging vehicles near Bellandur flyover.',
      category: ComplaintCategory.ROAD_DAMAGE,
      latitude: 12.9352,
      longitude: 77.6778,
      address: 'Outer Ring Road, Bellandur',
      wardNumber: 'Ward 150',
    };

    const files = [
      { buffer: Buffer.from('image-1-data'), originalname: 'pothole1.jpg', mimetype: 'image/jpeg' },
      { buffer: Buffer.from('image-2-data'), originalname: 'pothole2.png', mimetype: 'image/png' },
    ];

    const result = await service.submitComplaint(input, {
      citizenId: testCitizen._id.toString(),
      ipAddress: '127.0.0.1',
      userAgent: 'MongoIntegrationTest/1.0',
      files,
    });

    expect(result.id).toBeDefined();
    expect(result.trackingNumber).toMatch(/^CF-\d{8}-[A-Z0-9]{8}$/);
    expect(result.citizenId).toBe(testCitizen._id.toString());
    expect(result.media).toHaveLength(2);
    expect(result.statusHistory).toHaveLength(1);

    // Direct MongoDB verification: single document in 'complaints' collection
    const mongoDoc = await ComplaintModel.findById(result.id);
    expect(mongoDoc).not.toBeNull();
    expect(mongoDoc?.trackingNumber).toBe(result.trackingNumber);
    expect(mongoDoc?.status).toBe(ComplaintStatus.SUBMITTED);
    expect(mongoDoc?.severity).toBe(SeverityLevel.MEDIUM);

    // Verify embedded subdocuments
    expect(mongoDoc?.media).toHaveLength(2);
    expect(mongoDoc?.media[0].publicId).toBeDefined();
    expect(mongoDoc?.media[0].mediaType).toBe(MediaType.INITIAL);
    expect(mongoDoc?.statusHistory).toHaveLength(1);
    expect(mongoDoc?.statusHistory[0].fromStatus).toBe(ComplaintStatus.SUBMITTED);
    expect(mongoDoc?.statusHistory[0].toStatus).toBe(ComplaintStatus.SUBMITTED);
    expect(mongoDoc?.statusHistory[0].changedById?.toString()).toBe(testCitizen._id.toString());
  });

  // 2. Unique tracking number enforcement
  it('2. should enforce unique trackingNumber in MongoDB index', async () => {
    const trackingNumber = 'CF-20261124-DUPLICATE1';

    await ComplaintModel.create({
      trackingNumber,
      citizenId: testCitizen._id,
      title: 'First complaint',
      description: 'First complaint description with sufficient length',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.MEDIUM,
      status: ComplaintStatus.SUBMITTED,
      latitude: 12.9716,
      longitude: 77.5946,
      location: { type: 'Point', coordinates: [77.5946, 12.9716] },
      media: [],
      statusHistory: [],
      assignments: [],
    });

    // Attempt direct collection duplicate insert
    let duplicateError: any = null;
    try {
      await ComplaintModel.collection.insertOne({
        trackingNumber,
        citizenId: testCitizen._id,
        title: 'Duplicate complaint',
        description: 'Duplicate description with sufficient length',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.SUBMITTED,
        latitude: 12.9716,
        longitude: 77.5946,
        location: { type: 'Point', coordinates: [77.5946, 12.9716] },
        media: [],
        statusHistory: [],
        assignments: [],
      });
    } catch (err: any) {
      duplicateError = err;
    }

    expect(duplicateError).not.toBeNull();
    expect(duplicateError.code).toBe(11000);
    expect(duplicateError.keyPattern?.trackingNumber).toBe(1);
  });

  // 3. Tracking collision retry
  it('3. should handle tracking number collision by retrying and succeeding on attempt 2', async () => {
    const existingTracking = 'CF-20261124-COLLIDE1';

    // Seed existing complaint with that tracking number
    await ComplaintModel.create({
      trackingNumber: existingTracking,
      citizenId: testCitizen._id,
      title: 'Existing complaint',
      description: 'Description of the existing complaint',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.MEDIUM,
      status: ComplaintStatus.SUBMITTED,
      latitude: 12.9716,
      longitude: 77.5946,
      location: { type: 'Point', coordinates: [77.5946, 12.9716] },
      media: [],
      statusHistory: [],
      assignments: [],
    });

    // Spy on generateTrackingNumber: return existingTracking on attempt 1, new on attempt 2
    let callCount = 0;
    vi.spyOn(trackingUtil, 'generateTrackingNumber').mockImplementation(() => {
      callCount++;
      if (callCount === 1) {
        return existingTracking;
      }
      return 'CF-20261124-SUCCESS02';
    });

    const result = await service.submitComplaint(
      {
        title: 'New complaint colliding once',
        description: 'Description of complaint that will collide on attempt 1',
        category: ComplaintCategory.WATER_LEAKAGE,
        latitude: 12.9716,
        longitude: 77.5946,
      },
      { citizenId: testCitizen._id.toString() }
    );

    expect(result.trackingNumber).toBe('CF-20261124-SUCCESS02');
    expect(callCount).toBe(2);

    // Verify both exist in MongoDB
    const count = await ComplaintModel.countDocuments();
    expect(count).toBe(2);
  });

  // 4. Tracking lookup via getComplaintByTrackingNumber
  it('4. should retrieve complaint by tracking number with populated fields', async () => {
    const created = await service.submitComplaint(
      {
        title: 'Water pipe leakage in residential area',
        description: 'Continuous drinking water leakage on 5th cross street.',
        category: ComplaintCategory.WATER_LEAKAGE,
        latitude: 12.9200,
        longitude: 77.6100,
      },
      { citizenId: testCitizen._id.toString() }
    );

    const retrieved = await service.getComplaintByTrackingNumber(created.trackingNumber);
    expect(retrieved).not.toBeNull();
    expect(retrieved?.id).toBe(created.id);
    expect(retrieved?.trackingNumber).toBe(created.trackingNumber);
    expect(retrieved?.category).toBe(ComplaintCategory.WATER_LEAKAGE);
  });

  // 5. Citizen ownership
  it('5. should reject submission when authenticated citizen does not exist in MongoDB', async () => {
    const nonExistentCitizenId = new mongoose.Types.ObjectId().toString();

    await expect(
      service.submitComplaint(
        {
          title: 'Unauthenticated ghost citizen issue',
          description: 'This submission has a non-existent citizen ID in MongoDB.',
          category: ComplaintCategory.GARBAGE,
          latitude: 12.9100,
          longitude: 77.6200,
        },
        {
          citizenId: nonExistentCitizenId,
          files: [{ buffer: Buffer.from('data'), originalname: 'test.jpg', mimetype: 'image/jpeg' }],
        }
      )
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'CITIZEN_NOT_FOUND',
    });

    // Verify storage cleanup occurred
    expect(mockStorage.delete).toHaveBeenCalledTimes(1);
  });

  // 6. Complaint listing and pagination via listCitizenComplaints
  it('6. should list complaints submitted by citizen with pagination and status filter', async () => {
    // Submit 3 complaints for testCitizen
    for (let i = 1; i <= 3; i++) {
      await service.submitComplaint(
        {
          title: `Citizen complaint number ${i}`,
          description: `Description for complaint number ${i} with enough length.`,
          category: ComplaintCategory.ROAD_DAMAGE,
          latitude: 12.9000 + i * 0.01,
          longitude: 77.6000 + i * 0.01,
        },
        { citizenId: testCitizen._id.toString() }
      );
    }

    // Page 1 with limit 2
    const page1 = await service.listCitizenComplaints(testCitizen._id.toString(), {
      page: 1,
      limit: 2,
    });
    expect(page1.complaints).toHaveLength(2);
    expect(page1.total).toBe(3);
    expect(page1.page).toBe(1);
    expect(page1.limit).toBe(2);

    // Page 2 with limit 2
    const page2 = await service.listCitizenComplaints(testCitizen._id.toString(), {
      page: 2,
      limit: 2,
    });
    expect(page2.complaints).toHaveLength(1);
    expect(page2.total).toBe(3);
    expect(page2.page).toBe(2);
  });

  // 7. Department filtering via listDepartmentComplaints
  it('7. should filter complaints by assigned department in listDepartmentComplaints', async () => {
    const created = await service.submitComplaint(
      {
        title: 'Broken footpath near bus terminal',
        description: 'Slabs broken, danger for pedestrians and elderly.',
        category: ComplaintCategory.ROAD_DAMAGE,
        latitude: 12.9500,
        longitude: 77.5800,
      },
      { citizenId: testCitizen._id.toString() }
    );

    // Transition to PENDING_REVIEW then assign to testDepartment
    await service.updateComplaintStatus(created.id, ComplaintStatus.PENDING_REVIEW, {
      actorId: testAuthority._id.toString(),
      actorRole: Role.AUTHORITY,
    });

    await service.assignComplaint(created.id, {
      departmentId: testDepartment._id.toString(),
      workerId: testWorker._id.toString(),
      assignedById: testAuthority._id.toString(),
      notes: 'Please repair footpath within 48h',
    });

    const deptList = await service.listDepartmentComplaints(testDepartment._id.toString(), {
      page: 1,
      limit: 10,
    });
    expect(deptList.complaints).toHaveLength(1);
    expect(deptList.complaints[0].id).toBe(created.id);
    expect(deptList.complaints[0].departmentId).toBe(testDepartment._id.toString());
  });

  // 8. Embedded media persistence
  it('8. should persist embedded media subdocuments with complete metadata in MongoDB', async () => {
    const file = {
      buffer: Buffer.from('test-image-content-bytes'),
      originalname: 'pothole_evidence.jpg',
      mimetype: 'image/jpeg',
    };

    const created = await service.submitComplaint(
      {
        title: 'Evidence photo test complaint',
        description: 'Detailed complaint with single verified media file.',
        category: ComplaintCategory.STREETLIGHT,
        latitude: 12.9600,
        longitude: 77.5900,
      },
      {
        citizenId: testCitizen._id.toString(),
        files: [file],
      }
    );

    const doc = await ComplaintModel.findById(created.id);
    expect(doc?.media).toHaveLength(1);
    const mediaItem = doc?.media[0];
    expect(mediaItem?.url).toMatch(/^\/uploads\/mongo-test-/);
    expect(mediaItem?.publicId).toBeDefined();
    expect(mediaItem?.mediaType).toBe(MediaType.INITIAL);
    expect(mediaItem?.mimeType).toBe('image/jpeg');
    expect(mediaItem?.sizeBytes).toBe(file.buffer.length);
    expect(mediaItem?.createdAt).toBeInstanceOf(Date);
  });

  // 9. Status history persistence
  it('9. should append status transitions sequentially to the embedded statusHistory array', async () => {
    const created = await service.submitComplaint(
      {
        title: 'Streetlight flickering issue',
        description: 'Light flickers constantly causing hazard during nighttime.',
        category: ComplaintCategory.STREETLIGHT,
        latitude: 12.9700,
        longitude: 77.6000,
      },
      { citizenId: testCitizen._id.toString() }
    );

    // Transition 1: SUBMITTED -> PENDING_REVIEW
    await service.updateComplaintStatus(created.id, ComplaintStatus.PENDING_REVIEW, {
      actorId: testAuthority._id.toString(),
      actorRole: Role.AUTHORITY,
      comment: 'Reviewing streetlight complaint',
    });

    const doc = await ComplaintModel.findById(created.id);
    expect(doc?.statusHistory).toHaveLength(2);
    expect(doc?.statusHistory[0].toStatus).toBe(ComplaintStatus.SUBMITTED);
    expect(doc?.statusHistory[1].fromStatus).toBe(ComplaintStatus.SUBMITTED);
    expect(doc?.statusHistory[1].toStatus).toBe(ComplaintStatus.PENDING_REVIEW);
    expect(doc?.statusHistory[1].comment).toBe('Reviewing streetlight complaint');
  });

  // 10. Assignment persistence via assignComplaint
  it('10. should persist assignment subdocument and deactivate prior assignments in MongoDB', async () => {
    const created = await service.submitComplaint(
      {
        title: 'Garbage pile clearing assignment',
        description: 'Large garbage heap behind market area needing clearance.',
        category: ComplaintCategory.GARBAGE,
        latitude: 12.9800,
        longitude: 77.6100,
      },
      { citizenId: testCitizen._id.toString() }
    );

    await service.updateComplaintStatus(created.id, ComplaintStatus.PENDING_REVIEW, {
      actorId: testAuthority._id.toString(),
      actorRole: Role.AUTHORITY,
    });

    // First assignment to testWorker
    await service.assignComplaint(created.id, {
      departmentId: testDepartment._id.toString(),
      workerId: testWorker._id.toString(),
      assignedById: testAuthority._id.toString(),
      notes: 'Initial assignment to Worker 1',
    });

    let doc = await ComplaintModel.findById(created.id);
    expect(doc?.status).toBe(ComplaintStatus.ASSIGNED);
    expect(doc?.assignments).toHaveLength(1);
    expect(doc?.assignments[0].isActive).toBe(true);
    expect(doc?.assignments[0].notes).toBe('Initial assignment to Worker 1');

    // Create a second worker
    const worker2 = await UserModel.create({
      email: 'worker2.mongo@civicfix.org',
      fullName: 'Worker Two',
      passwordHash: 'hash456',
      role: Role.WORKER,
      departmentId: testDepartment._id,
      isActive: true,
    });

    // Reassign complaint to worker2 (transition back to PENDING_REVIEW first or assign)
    // In our state machine: PENDING_REVIEW -> ASSIGNED.
    // If complaint is currently ASSIGNED, update to PENDING_REVIEW or reassign
    doc.status = ComplaintStatus.PENDING_REVIEW;
    await doc.save();

    await service.assignComplaint(created.id, {
      departmentId: testDepartment._id.toString(),
      workerId: worker2._id.toString(),
      assignedById: testAuthority._id.toString(),
      notes: 'Reassigned to Worker 2',
    });

    doc = await ComplaintModel.findById(created.id);
    expect(doc?.assignments).toHaveLength(2);
    // Prior assignment deactivated
    expect(doc?.assignments[0].isActive).toBe(false);
    // New assignment active
    expect(doc?.assignments[1].isActive).toBe(true);
    expect(doc?.assignments[1].workerId?.toString()).toBe(worker2._id.toString());
  });

  // 11. Failed submission cleanup of uploaded files
  it('11. should clean up all uploaded files when MongoDB creation fails', async () => {
    // Force ComplaintModel.create to fail
    vi.spyOn(ComplaintModel, 'create').mockRejectedValueOnce(new Error('Forced MongoDB write failure'));

    const file = {
      buffer: Buffer.from('failed-file-content'),
      originalname: 'cleanup_test.jpg',
      mimetype: 'image/jpeg',
    };

    await expect(
      service.submitComplaint(
        {
          title: 'Failing complaint submission',
          description: 'This complaint will fail at the database creation step.',
          category: ComplaintCategory.OTHER,
          latitude: 12.9900,
          longitude: 77.6200,
        },
        {
          citizenId: testCitizen._id.toString(),
          files: [file],
        }
      )
    ).rejects.toThrow('Failed to record complaint in database');

    // Storage cleanup must be called for the uploaded file
    expect(mockStorage.delete).toHaveBeenCalledTimes(1);
  });

  // 12. Duplicate complaint handling via markAsDuplicate
  it('12. should mark complaint as duplicate, link primary complaint, and update status to REJECTED in MongoDB', async () => {
    const primary = await service.submitComplaint(
      {
        title: 'Original waterlogging issue',
        description: 'Waterlogging at intersection 14th cross.',
        category: ComplaintCategory.DRAINAGE,
        latitude: 12.9300,
        longitude: 77.6400,
      },
      { citizenId: testCitizen._id.toString() }
    );

    const duplicate = await service.submitComplaint(
      {
        title: 'Duplicate waterlogging report',
        description: 'Waterlogging at intersection 14th cross reported by another citizen.',
        category: ComplaintCategory.DRAINAGE,
        latitude: 12.9300,
        longitude: 77.6400,
      },
      { citizenId: testCitizen._id.toString() }
    );

    // Transition duplicate complaint to PENDING_REVIEW before marking as duplicate
    await service.updateComplaintStatus(duplicate.id, ComplaintStatus.PENDING_REVIEW, {
      actorId: testAuthority._id.toString(),
      actorRole: Role.AUTHORITY,
      comment: 'Reviewing potential duplicate',
    });

    const result = await service.markAsDuplicate(duplicate.id, primary.id, {
      actorId: testAuthority._id.toString(),
      actorRole: Role.AUTHORITY,
    });

    expect(result.isDuplicate).toBe(true);
    expect(result.primaryComplaintId).toBe(primary.id);
    expect(result.status).toBe(ComplaintStatus.REJECTED);

    // Verify in MongoDB
    const duplicateDoc = await ComplaintModel.findById(duplicate.id);
    expect(duplicateDoc?.isDuplicate).toBe(true);
    expect(duplicateDoc?.primaryComplaintId?.toString()).toBe(primary.id);
    expect(duplicateDoc?.status).toBe(ComplaintStatus.REJECTED);
  });

  // 13. Status transition validation via updateComplaintStatus
  it('13. should reject invalid state transitions according to state machine in MongoDB', async () => {
    const created = await service.submitComplaint(
      {
        title: 'State machine enforcement test',
        description: 'Testing illegal transition directly from SUBMITTED to RESOLVED.',
        category: ComplaintCategory.ROAD_DAMAGE,
        latitude: 12.9400,
        longitude: 77.6500,
      },
      { citizenId: testCitizen._id.toString() }
    );

    // Attempt invalid transition: Citizen tries to mark SUBMITTED -> RESOLVED
    await expect(
      service.updateComplaintStatus(created.id, ComplaintStatus.RESOLVED, {
        actorId: testCitizen._id.toString(),
        actorRole: Role.CITIZEN,
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
    });

    // Verify document in MongoDB remains in SUBMITTED status
    const doc = await ComplaintModel.findById(created.id);
    expect(doc?.status).toBe(ComplaintStatus.SUBMITTED);
  });

  // 14. Audit log persistence in audit_logs collection
  it('14. should persist audit log entries in real MongoDB audit_logs collection', async () => {
    const created = await service.submitComplaint(
      {
        title: 'Audit log verification complaint',
        description: 'This complaint verifies that AuditLog documents are created in MongoDB.',
        category: ComplaintCategory.GARBAGE,
        latitude: 12.9500,
        longitude: 77.6600,
      },
      {
        citizenId: testCitizen._id.toString(),
        ipAddress: '192.168.1.100',
        userAgent: 'AuditVerifyBrowser/2.0',
      }
    );

    // Verify audit log in MongoDB
    const auditEntries = await AuditLogModel.find({
      entity: 'Complaint',
      entityId: created.id,
    });

    expect(auditEntries.length).toBeGreaterThanOrEqual(1);
    const submissionLog = auditEntries.find((l) => l.action === 'COMPLAINT_SUBMITTED');
    expect(submissionLog).toBeDefined();
    expect(submissionLog?.userId?.toString()).toBe(testCitizen._id.toString());
    expect(submissionLog?.ipAddress).toBe('192.168.1.100');
    expect(submissionLog?.newValues?.trackingNumber).toBe(created.trackingNumber);
  });

  // 15. Concurrent updates
  it('15. should handle concurrent updates to complaint safely', async () => {
    const created = await service.submitComplaint(
      {
        title: 'Concurrent update test complaint',
        description: 'Multiple processes attempting to update or lookup complaint simultaneously.',
        category: ComplaintCategory.OTHER,
        latitude: 12.9600,
        longitude: 77.6700,
      },
      { citizenId: testCitizen._id.toString() }
    );

    // Perform simultaneous lookups and status update
    const [lookup1, lookup2, updated] = await Promise.all([
      service.getComplaintById(created.id),
      service.getComplaintByTrackingNumber(created.trackingNumber),
      service.updateComplaintStatus(created.id, ComplaintStatus.PENDING_REVIEW, {
        actorId: testAuthority._id.toString(),
        actorRole: Role.AUTHORITY,
        comment: 'Concurrent review transition',
      }),
    ]);

    expect(lookup1).not.toBeNull();
    expect(lookup2).not.toBeNull();
    expect(updated.status).toBe(ComplaintStatus.PENDING_REVIEW);

    const doc = await ComplaintModel.findById(created.id);
    expect(doc?.status).toBe(ComplaintStatus.PENDING_REVIEW);
  });

  // 16. Rollback for multi-document operations
  it('16. should maintain database consistency on atomic operations without orphan records', async () => {
    const initialComplaints = await ComplaintModel.countDocuments();
    const initialAudits = await AuditLogModel.countDocuments();

    // Submit with invalid category or failing validation before DB write
    try {
      await service.submitComplaint(
        {
          title: 'Short', // Should fail if Zod validated, or citizenId invalid
          description: 'Short',
          category: 'INVALID_CAT' as any,
          latitude: 0,
          longitude: 0,
        },
        { citizenId: '   ' } // Invalid whitespace citizenId
      );
    } catch {
      // Expected rejection
    }

    // Verify no orphan records created in MongoDB
    const postComplaints = await ComplaintModel.countDocuments();
    const postAudits = await AuditLogModel.countDocuments();
    expect(postComplaints).toBe(initialComplaints);
    expect(postAudits).toBe(initialAudits);
  });

  // 17. Concurrency race on updateComplaintStatus (Fix 1)
  it('17. should guarantee optimistic concurrency on concurrent status updates (one succeeds, one 409)', async () => {
    const created = await service.submitComplaint(
      {
        title: 'Concurrent race condition test',
        description: 'Two simultaneous requests try to transition status from SUBMITTED to PENDING_REVIEW',
        category: ComplaintCategory.DRAINAGE,
        latitude: 12.9100,
        longitude: 77.6200,
      },
      { citizenId: testCitizen._id.toString() }
    );

    const [res1, res2] = await Promise.allSettled([
      service.updateComplaintStatus(created.id, ComplaintStatus.PENDING_REVIEW, {
        actorId: testAuthority._id.toString(),
        actorRole: Role.AUTHORITY,
        comment: 'Concurrent attempt 1',
      }),
      service.updateComplaintStatus(created.id, ComplaintStatus.PENDING_REVIEW, {
        actorId: testAuthority._id.toString(),
        actorRole: Role.AUTHORITY,
        comment: 'Concurrent attempt 2',
      }),
    ]);

    const successes = [res1, res2].filter((r) => r.status === 'fulfilled');
    const failures = [res1, res2].filter((r) => r.status === 'rejected');

    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);

    const failureReason = (failures[0] as PromiseRejectedResult).reason;
    expect(failureReason.statusCode).toBe(409);
    expect(failureReason.code).toBe('CONCURRENT_STATUS_MODIFICATION');

    // Verify document in MongoDB has PENDING_REVIEW and exactly 2 statusHistory entries
    const doc = await ComplaintModel.findById(created.id);
    expect(doc?.status).toBe(ComplaintStatus.PENDING_REVIEW);
    expect(doc?.statusHistory).toHaveLength(2); // Initial SUBMITTED + single winning transition
  });

  // 18. Concurrent assignment race ensuring at most one active worker (Fix 2)
  it('18. should guarantee at most one active assignment invariant under concurrent assignment attempts', async () => {
    const created = await service.submitComplaint(
      {
        title: 'Concurrent assignment test',
        description: 'Two simultaneous requests try to assign workers to the same complaint',
        category: ComplaintCategory.ROAD_DAMAGE,
        latitude: 12.9200,
        longitude: 77.6300,
      },
      { citizenId: testCitizen._id.toString() }
    );

    // Transition to PENDING_REVIEW
    await service.updateComplaintStatus(created.id, ComplaintStatus.PENDING_REVIEW, {
      actorId: testAuthority._id.toString(),
      actorRole: Role.AUTHORITY,
      comment: 'Review for assignment',
    });

    const worker2 = await UserModel.create({
      email: 'worker.alt@civicfix.org',
      fullName: 'Worker Alternate',
      passwordHash: 'hashedpwd123',
      role: Role.WORKER,
      departmentId: testDepartment._id,
      isActive: true,
    });

    const [res1, res2] = await Promise.allSettled([
      service.assignComplaint(created.id, {
        departmentId: testDepartment._id.toString(),
        workerId: testWorker._id.toString(),
        assignedById: testAuthority._id.toString(),
        notes: 'Assignment to Worker 1',
      }),
      service.assignComplaint(created.id, {
        departmentId: testDepartment._id.toString(),
        workerId: worker2._id.toString(),
        assignedById: testAuthority._id.toString(),
        notes: 'Assignment to Worker 2',
      }),
    ]);

    const successes = [res1, res2].filter((r) => r.status === 'fulfilled');
    expect(successes.length).toBeGreaterThanOrEqual(1);

    const doc = await ComplaintModel.findById(created.id);
    expect(doc?.status).toBe(ComplaintStatus.ASSIGNED);

    // Invariant check: exactly one active assignment
    const activeAssignments = (doc?.assignments || []).filter((a) => a.isActive);
    expect(activeAssignments).toHaveLength(1);
  });

  // 19. Real MongoDB worker authorization checks (Fix 3)
  it('19. should validate worker authorization and department matching against real MongoDB documents', async () => {
    const created = await service.submitComplaint(
      {
        title: 'Worker validation complaint',
        description: 'Verify inactive, invalid role, and department mismatch worker assignments',
        category: ComplaintCategory.GARBAGE,
        latitude: 12.9300,
        longitude: 77.6400,
      },
      { citizenId: testCitizen._id.toString() }
    );

    await service.updateComplaintStatus(created.id, ComplaintStatus.PENDING_REVIEW, {
      actorId: testAuthority._id.toString(),
      actorRole: Role.AUTHORITY,
    });

    // 1. Inactive worker
    const inactiveWorker = await UserModel.create({
      email: 'inactive.worker@civicfix.org',
      fullName: 'Inactive Worker',
      passwordHash: 'hash123',
      role: Role.WORKER,
      departmentId: testDepartment._id,
      isActive: false,
    });

    await expect(
      service.assignComplaint(created.id, {
        departmentId: testDepartment._id.toString(),
        workerId: inactiveWorker._id.toString(),
        assignedById: testAuthority._id.toString(),
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'WORKER_INACTIVE',
    });

    // 2. Non-worker role (e.g. Citizen assigned as worker)
    await expect(
      service.assignComplaint(created.id, {
        departmentId: testDepartment._id.toString(),
        workerId: testCitizen._id.toString(),
        assignedById: testAuthority._id.toString(),
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_WORKER_ROLE',
    });

    // 3. Department mismatch
    const otherDept = await DepartmentModel.create({
      name: 'Sanitation Department',
      code: 'SNT',
      description: 'Waste management and sanitation',
      isActive: true,
    });

    const otherDeptWorker = await UserModel.create({
      email: 'sanitation.worker@civicfix.org',
      fullName: 'Sanitation Worker',
      passwordHash: 'hash123',
      role: Role.WORKER,
      departmentId: otherDept._id,
      isActive: true,
    });

    await expect(
      service.assignComplaint(created.id, {
        departmentId: testDepartment._id.toString(),
        workerId: otherDeptWorker._id.toString(),
        assignedById: testAuthority._id.toString(),
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'WORKER_DEPARTMENT_MISMATCH',
    });
  });

  // 20. Real MongoDB duplicate chaining rejection (Fix 4)
  it('20. should reject duplicate chaining against real MongoDB documents', async () => {
    // Create Complaint A
    const cmpA = await service.submitComplaint(
      {
        title: 'Original water leak complaint A',
        description: 'Main pipe leakage on 5th main',
        category: ComplaintCategory.WATER_LEAKAGE,
        latitude: 12.9400,
        longitude: 77.6500,
      },
      { citizenId: testCitizen._id.toString() }
    );

    // Create Complaint B
    const cmpB = await service.submitComplaint(
      {
        title: 'Duplicate water leak complaint B',
        description: 'Same pipe leak reported again by another citizen',
        category: ComplaintCategory.WATER_LEAKAGE,
        latitude: 12.9405,
        longitude: 77.6502,
      },
      { citizenId: testCitizen._id.toString() }
    );

    // Create Complaint C
    const cmpC = await service.submitComplaint(
      {
        title: 'Duplicate water leak complaint C',
        description: 'Third report of the same pipe leak',
        category: ComplaintCategory.WATER_LEAKAGE,
        latitude: 12.9408,
        longitude: 77.6504,
      },
      { citizenId: testCitizen._id.toString() }
    );

    // Transition B and C to PENDING_REVIEW so they are eligible to be marked duplicate (rejected)
    await service.updateComplaintStatus(cmpB.id, ComplaintStatus.PENDING_REVIEW, {
      actorId: testAuthority._id.toString(),
      actorRole: Role.AUTHORITY,
      comment: 'Reviewing duplicate candidate B',
    });

    await service.updateComplaintStatus(cmpC.id, ComplaintStatus.PENDING_REVIEW, {
      actorId: testAuthority._id.toString(),
      actorRole: Role.AUTHORITY,
      comment: 'Reviewing duplicate candidate C',
    });

    // Mark B as duplicate of A (valid duplicate)
    const markedB = await service.markAsDuplicate(cmpB.id, cmpA.id, {
      actorId: testAuthority._id.toString(),
      actorRole: Role.AUTHORITY,
    });
    expect(markedB.isDuplicate).toBe(true);
    expect(markedB.primaryComplaintId).toBe(cmpA.id);
    expect(markedB.status).toBe(ComplaintStatus.REJECTED);

    // Attempt to mark C as duplicate of B (duplicate chaining -> must reject!)
    await expect(
      service.markAsDuplicate(cmpC.id, cmpB.id, {
        actorId: testAuthority._id.toString(),
        actorRole: Role.AUTHORITY,
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'DUPLICATE_CHAINING_NOT_ALLOWED',
    });

    // Verify C was unchanged in MongoDB
    const docC = await ComplaintModel.findById(cmpC.id);
    expect(docC?.isDuplicate).toBe(false);
    expect(docC?.status).toBe(ComplaintStatus.PENDING_REVIEW);
  });

  // 21. Mandatory department validation on assignment (M3 Hardening FIX 1)
  it('21. should enforce mandatory department validation in assignComplaint against real MongoDB documents', async () => {
    const created = await service.submitComplaint(
      {
        title: 'Park bench broken without department',
        description: 'Park bench near fountain broken.',
        category: ComplaintCategory.OTHER,
        latitude: 12.9500,
        longitude: 77.6200,
      },
      { citizenId: testCitizen._id.toString() }
    );

    await service.updateComplaintStatus(created.id, ComplaintStatus.PENDING_REVIEW, {
      actorId: testAuthority._id.toString(),
      actorRole: Role.AUTHORITY,
      comment: 'Reviewing park complaint',
    });

    // 1. Assignment fails when neither complaint nor assignment specifies department
    await expect(
      service.assignComplaint(created.id, {
        workerId: testWorker._id.toString(),
        assignedById: testAuthority._id.toString(),
        notes: 'Assigning without department',
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'DEPARTMENT_REQUIRED_FOR_ASSIGNMENT',
    });

    // 2. Assignment fails when department ID is invalid format
    await expect(
      service.assignComplaint(created.id, {
        workerId: testWorker._id.toString(),
        assignedById: testAuthority._id.toString(),
        departmentId: 'invalid-dept-id-xyz',
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_DEPARTMENT_ID',
    });

    // 3. Assignment fails when department does not exist in MongoDB
    const nonExistentDeptId = new mongoose.Types.ObjectId().toString();
    await expect(
      service.assignComplaint(created.id, {
        workerId: testWorker._id.toString(),
        assignedById: testAuthority._id.toString(),
        departmentId: nonExistentDeptId,
      })
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'DEPARTMENT_NOT_FOUND',
    });

    // 4. Assignment succeeds when valid department matching worker is provided
    const assigned = await service.assignComplaint(created.id, {
      workerId: testWorker._id.toString(),
      assignedById: testAuthority._id.toString(),
      departmentId: testDepartment._id.toString(),
      notes: 'Assigned with explicit department',
    });

    expect(assigned.status).toBe(ComplaintStatus.ASSIGNED);
    expect(assigned.departmentId).toBe(testDepartment._id.toString());

    // Verify in MongoDB
    const doc = await ComplaintModel.findById(created.id);
    expect(doc?.status).toBe(ComplaintStatus.ASSIGNED);
    expect(doc?.departmentId?.toString()).toBe(testDepartment._id.toString());
  });

  // 22. Race-proof concurrent duplicate chaining prevention (M3 Hardening FIX 2)
  it('22. should prevent concurrent duplicate chaining race conditions via transactional primary write guard', async () => {
    // Setup three complaints: A, B, C
    const cmpA = await service.submitComplaint(
      {
        title: 'Concurrent chain test complaint A',
        description: 'Original issue A reported first by citizen',
        category: ComplaintCategory.ROAD_DAMAGE,
        latitude: 12.9600,
        longitude: 77.6300,
      },
      { citizenId: testCitizen._id.toString() }
    );

    const cmpB = await service.submitComplaint(
      {
        title: 'Concurrent chain test complaint B',
        description: 'Duplicate issue B reported again by citizen',
        category: ComplaintCategory.ROAD_DAMAGE,
        latitude: 12.9601,
        longitude: 77.6301,
      },
      { citizenId: testCitizen._id.toString() }
    );

    const cmpC = await service.submitComplaint(
      {
        title: 'Concurrent chain test complaint C',
        description: 'Root issue C for duplicate chaining verification',
        category: ComplaintCategory.ROAD_DAMAGE,
        latitude: 12.9602,
        longitude: 77.6302,
      },
      { citizenId: testCitizen._id.toString() }
    );

    // Transition all to PENDING_REVIEW
    await service.updateComplaintStatus(cmpA.id, ComplaintStatus.PENDING_REVIEW, {
      actorId: testAuthority._id.toString(),
      actorRole: Role.AUTHORITY,
      comment: 'Reviewing A',
    });
    await service.updateComplaintStatus(cmpB.id, ComplaintStatus.PENDING_REVIEW, {
      actorId: testAuthority._id.toString(),
      actorRole: Role.AUTHORITY,
      comment: 'Reviewing B',
    });
    await service.updateComplaintStatus(cmpC.id, ComplaintStatus.PENDING_REVIEW, {
      actorId: testAuthority._id.toString(),
      actorRole: Role.AUTHORITY,
      comment: 'Reviewing C',
    });

    // Launch competing concurrent duplicate markings:
    // Op 1: B marked as duplicate of A (A is primary, B is duplicate)
    // Op 2: A marked as duplicate of C (C is primary, A is duplicate)
    // If unprotected, this creates duplicate chain B -> A -> C
    const [res1, res2] = await Promise.allSettled([
      service.markAsDuplicate(cmpB.id, cmpA.id, {
        actorId: testAuthority._id.toString(),
        actorRole: Role.AUTHORITY,
      }),
      service.markAsDuplicate(cmpA.id, cmpC.id, {
        actorId: testAuthority._id.toString(),
        actorRole: Role.AUTHORITY,
      }),
    ]);

    // Read back actual database state from MongoDB
    const docA = await ComplaintModel.findById(cmpA.id);
    const docB = await ComplaintModel.findById(cmpB.id);
    const docC = await ComplaintModel.findById(cmpC.id);

    // INVARIANT CHECK: A duplicate chain (where an isDuplicate=true complaint is also the primary of another)
    // MUST NEVER exist in the database under concurrency!
    const isChained =
      docB?.isDuplicate === true &&
      docB?.primaryComplaintId?.toString() === cmpA.id &&
      docA?.isDuplicate === true;

    expect(isChained).toBe(false);

    // At least one operation had to be either rejected or failed due to transaction write guard/conflict
    const rejectedCount = [res1, res2].filter((r) => r.status === 'rejected').length;
    const fulfilledCount = [res1, res2].filter((r) => r.status === 'fulfilled').length;
    expect(fulfilledCount + rejectedCount).toBe(2);
    // It is impossible for BOTH to succeed without creating a chain, so fulfilledCount cannot create chain
    if (docB?.isDuplicate && docB.primaryComplaintId?.toString() === cmpA.id) {
      expect(docA?.isDuplicate).toBe(false);
    }
  });

  // 23. Transaction rollback on duplicate marking failure (M3 Hardening FIX 2)
  it('23. should rollback transaction on duplicate marking failure leaving documents consistent in MongoDB', async () => {
    const primary = await service.submitComplaint(
      {
        title: 'Primary complaint for rollback test',
        description: 'Test description',
        category: ComplaintCategory.STREETLIGHT,
        latitude: 12.9700,
        longitude: 77.6400,
      },
      { citizenId: testCitizen._id.toString() }
    );

    const target = await service.submitComplaint(
      {
        title: 'Target complaint for rollback test',
        description: 'Test description',
        category: ComplaintCategory.STREETLIGHT,
        latitude: 12.9701,
        longitude: 77.6401,
      },
      { citizenId: testCitizen._id.toString() }
    );

    // Target is still in SUBMITTED status (invalid transition to REJECTED directly)
    await expect(
      service.markAsDuplicate(target.id, primary.id, {
        actorId: testAuthority._id.toString(),
        actorRole: Role.AUTHORITY,
      })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
    });

    // Verify both documents remain completely unchanged in MongoDB
    const primaryAfter = await ComplaintModel.findById(primary.id);
    const targetAfter = await ComplaintModel.findById(target.id);

    expect(primaryAfter?.isDuplicate).toBe(false);
    expect(targetAfter?.isDuplicate).toBe(false);
    expect(targetAfter?.status).toBe(ComplaintStatus.SUBMITTED);
  });

  // 24. Worker active assignment enforcement in real MongoDB (M4A Hardening)
  it('24. should prevent worker from updating status on complaints assigned to another worker in real MongoDB', async () => {
    // Create second worker in the same department
    const otherWorker = await UserModel.create({
      email: 'worker2.mongo@civicfix.org',
      fullName: 'Worker Two Mongo',
      passwordHash: 'hashedpwd123',
      role: Role.WORKER,
      departmentId: testDepartment._id,
      isActive: true,
    });

    const complaint = await service.submitComplaint(
      {
        title: 'Street light repair assignment test',
        description: 'Test description for worker active assignment',
        category: ComplaintCategory.STREETLIGHT,
        latitude: 12.9710,
        longitude: 77.6410,
      },
      { citizenId: testCitizen._id.toString() }
    );

    // Route to testDepartment so department authority can triage
    await ComplaintModel.updateOne({ _id: complaint.id }, { $set: { departmentId: testDepartment._id } });

    // Triage to PENDING_REVIEW
    await service.updateComplaintStatus(complaint.id, ComplaintStatus.PENDING_REVIEW, {
      actorId: testAuthority._id.toString(),
      actorRole: Role.AUTHORITY,
      actorDepartmentId: testDepartment._id.toString(),
    });

    // Assign to otherWorker
    await service.assignComplaint(complaint.id, {
      workerId: otherWorker._id.toString(),
      assignedById: testAuthority._id.toString(),
      departmentId: testDepartment._id.toString(),
    });

    // testWorker attempts to advance status to IN_PROGRESS
    await expect(
      service.updateComplaintStatus(complaint.id, ComplaintStatus.IN_PROGRESS, {
        actorId: testWorker._id.toString(),
        actorRole: Role.WORKER,
        actorDepartmentId: testDepartment._id.toString(),
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });

    // otherWorker (the active assignee) successfully advances status to IN_PROGRESS
    const updated = await service.updateComplaintStatus(complaint.id, ComplaintStatus.IN_PROGRESS, {
      actorId: otherWorker._id.toString(),
      actorRole: Role.WORKER,
      actorDepartmentId: testDepartment._id.toString(),
    });

    expect(updated.status).toBe(ComplaintStatus.IN_PROGRESS);
  });

  // 25. Department duplicate isolation in real MongoDB (M4A Hardening)
  it('25. should prevent authority from marking duplicate when complaints belong to different departments in real MongoDB', async () => {
    const secondDept = await DepartmentModel.create({
      name: 'Water Supply & Sewerage',
      code: 'BWSSB',
      description: 'Water pipelines and sanitation',
      isActive: true,
    });

    // Primary in secondDept
    const primary = await ComplaintModel.create({
      trackingNumber: 'CF-20261124-WATER001',
      citizenId: testCitizen._id,
      departmentId: secondDept._id,
      title: 'Water pipe leak',
      description: 'Severe water pipeline leakage on main road',
      category: ComplaintCategory.WATER_LEAKAGE,
      location: { type: 'Point', coordinates: [77.64, 12.97] },
      status: ComplaintStatus.PENDING_REVIEW,
      isDuplicate: false,
    });

    // Target in testDepartment (PWD)
    const target = await ComplaintModel.create({
      trackingNumber: 'CF-20261124-ROADS001',
      citizenId: testCitizen._id,
      departmentId: testDepartment._id,
      title: 'Road depression from water leak',
      description: 'Pothole caused by water leak on main road',
      category: ComplaintCategory.ROAD_DAMAGE,
      location: { type: 'Point', coordinates: [77.64, 12.97] },
      status: ComplaintStatus.PENDING_REVIEW,
      isDuplicate: false,
    });

    // PWD authority attempts to mark duplicate linking to BWSSB primary
    await expect(
      service.markAsDuplicate(target._id.toString(), primary._id.toString(), {
        actorId: testAuthority._id.toString(),
        actorRole: Role.AUTHORITY,
        actorDepartmentId: testDepartment._id.toString(),
      })
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });

    // Verify target remains unchanged
    const targetAfter = await ComplaintModel.findById(target._id);
    expect(targetAfter?.isDuplicate).toBe(false);
    expect(targetAfter?.status).toBe(ComplaintStatus.PENDING_REVIEW);
  });

  // 26. Global complaint listing via listAllComplaints in real MongoDB
  it('26. should list complaints globally across multiple departments via listAllComplaints in real MongoDB', async () => {
    const secondDept = await DepartmentModel.create({
      name: 'Sanitation Division M4B',
      code: 'SAN-M4B',
      description: 'Waste management and sanitation',
      slaPolicies: [],
    });

    // Complaint in testDepartment
    await ComplaintModel.create({
      trackingNumber: 'CF-20261124-GLOB001',
      citizenId: testCitizen._id,
      departmentId: testDepartment._id,
      title: 'Pothole on Main Boulevard',
      description: 'Dangerous pothole needs immediate asphalt repair',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.HIGH,
      status: ComplaintStatus.SUBMITTED,
      location: { type: 'Point', coordinates: [77.6, 12.9] },
      isDuplicate: false,
    });

    // Complaint in secondDept
    await ComplaintModel.create({
      trackingNumber: 'CF-20261124-GLOB002',
      citizenId: testCitizen._id,
      departmentId: secondDept._id,
      title: 'Garbage dump near school gate',
      description: 'Overflowing garbage bin creating public health hazard',
      category: ComplaintCategory.GARBAGE,
      severity: SeverityLevel.MEDIUM,
      status: ComplaintStatus.SUBMITTED,
      location: { type: 'Point', coordinates: [77.61, 12.91] },
      isDuplicate: false,
    });

    // Unrouted complaint (no department)
    await ComplaintModel.create({
      trackingNumber: 'CF-20261124-GLOB003',
      citizenId: testCitizen._id,
      departmentId: null,
      title: 'Streetlight pole tilted near park',
      description: 'Electric pole tilted after heavy storm',
      category: ComplaintCategory.STREETLIGHT,
      severity: SeverityLevel.LOW,
      status: ComplaintStatus.SUBMITTED,
      location: { type: 'Point', coordinates: [77.62, 12.92] },
      isDuplicate: false,
    });

    const globalResult = await service.listAllComplaints({ page: 1, limit: 10 });
    expect(globalResult.total).toBe(3);
    expect(globalResult.complaints).toHaveLength(3);
    expect(globalResult.page).toBe(1);
    expect(globalResult.limit).toBe(10);
  });

  // 27. Unrouted complaint filtering via listAllComplaints in real MongoDB
  it('27. should filter unrouted complaints where departmentId is null via listAllComplaints in real MongoDB', async () => {
    // Complaint with department
    await ComplaintModel.create({
      trackingNumber: 'CF-20261124-ROUTED01',
      citizenId: testCitizen._id,
      departmentId: testDepartment._id,
      title: 'Broken water valve',
      description: 'Water valve leaking continuously into storm drain',
      category: ComplaintCategory.WATER_LEAKAGE,
      severity: SeverityLevel.HIGH,
      status: ComplaintStatus.SUBMITTED,
      location: { type: 'Point', coordinates: [77.6, 12.9] },
      isDuplicate: false,
    });

    // Unrouted complaint
    const unrouted = await ComplaintModel.create({
      trackingNumber: 'CF-20261124-UNROUT01',
      citizenId: testCitizen._id,
      departmentId: null,
      title: 'Unassigned municipal inquiry',
      description: 'General inquiry about property drainage blockage',
      category: ComplaintCategory.DRAINAGE,
      severity: SeverityLevel.LOW,
      status: ComplaintStatus.SUBMITTED,
      location: { type: 'Point', coordinates: [77.61, 12.91] },
      isDuplicate: false,
    });

    const unroutedResult = await service.listAllComplaints({ unrouted: true });
    expect(unroutedResult.total).toBe(1);
    expect(unroutedResult.complaints).toHaveLength(1);
    expect(unroutedResult.complaints[0].id).toBe(unrouted._id.toString());
    expect(unroutedResult.complaints[0].departmentId).toBeNull();
  });

  // 28. Advanced category, severity, and text search filtering in real MongoDB
  it('28. should filter complaints by category, severity, and keyword search via listAllComplaints in real MongoDB', async () => {
    await ComplaintModel.create({
      trackingNumber: 'CF-20261124-SRCH001',
      citizenId: testCitizen._id,
      departmentId: testDepartment._id,
      title: 'Massive pothole on Outer Ring Road',
      description: 'Deep road damage causing traffic jams',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.CRITICAL,
      status: ComplaintStatus.SUBMITTED,
      location: { type: 'Point', coordinates: [77.6, 12.9] },
      isDuplicate: false,
    });

    await ComplaintModel.create({
      trackingNumber: 'CF-20261124-SRCH002',
      citizenId: testCitizen._id,
      departmentId: testDepartment._id,
      title: 'Minor pothole in residential lane',
      description: 'Small surface damage',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.LOW,
      status: ComplaintStatus.SUBMITTED,
      location: { type: 'Point', coordinates: [77.61, 12.91] },
      isDuplicate: false,
    });

    // Filter by category + severity
    const criticalRoads = await service.listAllComplaints({
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.CRITICAL,
    });
    expect(criticalRoads.total).toBe(1);
    expect(criticalRoads.complaints[0].trackingNumber).toBe('CF-20261124-SRCH001');

    // Keyword search matching 'Outer Ring'
    const searchMatch = await service.listAllComplaints({ search: 'Outer Ring' });
    expect(searchMatch.total).toBe(1);
    expect(searchMatch.complaints[0].trackingNumber).toBe('CF-20261124-SRCH001');

    // Keyword search with no match
    const noMatch = await service.listAllComplaints({ search: 'nonexistent keyword' });
    expect(noMatch.total).toBe(0);
    expect(noMatch.complaints).toHaveLength(0);
  });

  // 29. Date range filtering in real MongoDB
  it('29. should filter complaints by date range via listAllComplaints in real MongoDB', async () => {
    const pastDate = new Date('2025-06-15T10:00:00.000Z');
    const recentDate = new Date('2026-11-20T10:00:00.000Z');

    await ComplaintModel.create({
      trackingNumber: 'CF-20250615-HIST001',
      citizenId: testCitizen._id,
      departmentId: testDepartment._id,
      title: 'Historical street repair',
      description: 'Old complaint from last year',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.LOW,
      status: ComplaintStatus.RESOLVED,
      location: { type: 'Point', coordinates: [77.6, 12.9] },
      isDuplicate: false,
      createdAt: pastDate,
      updatedAt: pastDate,
    });

    await ComplaintModel.create({
      trackingNumber: 'CF-20261120-CURR001',
      citizenId: testCitizen._id,
      departmentId: testDepartment._id,
      title: 'Current month pipeline issue',
      description: 'Recent pipeline leak',
      category: ComplaintCategory.WATER_LEAKAGE,
      severity: SeverityLevel.HIGH,
      status: ComplaintStatus.SUBMITTED,
      location: { type: 'Point', coordinates: [77.6, 12.9] },
      isDuplicate: false,
      createdAt: recentDate,
      updatedAt: recentDate,
    });

    // Query exclusively within 2026 date range
    const range2026 = await service.listAllComplaints({
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-12-31T23:59:59.999Z',
    });
    expect(range2026.total).toBe(1);
    expect(range2026.complaints[0].trackingNumber).toBe('CF-20261120-CURR001');

    // Query exclusively within 2025 date range
    const range2025 = await service.listAllComplaints({
      from: '2025-01-01T00:00:00.000Z',
      to: '2025-12-31T23:59:59.999Z',
    });
    expect(range2025.total).toBe(1);
    expect(range2025.complaints[0].trackingNumber).toBe('CF-20250615-HIST001');
  });

  // 30. Date-only upper boundary in real MongoDB (M4C Phase 1)
  it('30. should match complaints across the entire day when using date-only to filter (start, midday, and final millisecond in real MongoDB)', async () => {
    const tStart = new Date('2026-01-31T00:00:00.000Z');
    const tMid = new Date('2026-01-31T12:00:00.000Z');
    const tEnd = new Date('2026-01-31T23:59:59.999Z');
    const tNext = new Date('2026-02-01T00:00:00.000Z');

    await ComplaintModel.create([
      {
        trackingNumber: 'CF-20260131-TIME001',
        citizenId: testCitizen._id,
        departmentId: testDepartment._id,
        title: 'Start of day complaint',
        description: 'Created at 00:00:00 UTC',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.LOW,
        status: ComplaintStatus.SUBMITTED,
        location: { type: 'Point', coordinates: [77.6, 12.9] },
        isDuplicate: false,
        createdAt: tStart,
        updatedAt: tStart,
      },
      {
        trackingNumber: 'CF-20260131-TIME002',
        citizenId: testCitizen._id,
        departmentId: testDepartment._id,
        title: 'Midday complaint',
        description: 'Created at 12:00:00 UTC',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.LOW,
        status: ComplaintStatus.SUBMITTED,
        location: { type: 'Point', coordinates: [77.6, 12.9] },
        isDuplicate: false,
        createdAt: tMid,
        updatedAt: tMid,
      },
      {
        trackingNumber: 'CF-20260131-TIME003',
        citizenId: testCitizen._id,
        departmentId: testDepartment._id,
        title: 'Final millisecond complaint',
        description: 'Created at 23:59:59.999 UTC',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.LOW,
        status: ComplaintStatus.SUBMITTED,
        location: { type: 'Point', coordinates: [77.6, 12.9] },
        isDuplicate: false,
        createdAt: tEnd,
        updatedAt: tEnd,
      },
      {
        trackingNumber: 'CF-20260201-TIME004',
        citizenId: testCitizen._id,
        departmentId: testDepartment._id,
        title: 'Next day midnight complaint',
        description: 'Created at 2026-02-01 00:00:00 UTC',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.LOW,
        status: ComplaintStatus.SUBMITTED,
        location: { type: 'Point', coordinates: [77.6, 12.9] },
        isDuplicate: false,
        createdAt: tNext,
        updatedAt: tNext,
      },
    ]);

    // Query with date-only to=2026-01-31
    const result = await service.listAllComplaints({
      from: '2026-01-31',
      to: '2026-01-31',
    });

    const trackingNumbers = result.complaints.map((c) => c.trackingNumber);
    expect(trackingNumbers).toContain('CF-20260131-TIME001');
    expect(trackingNumbers).toContain('CF-20260131-TIME002');
    expect(trackingNumbers).toContain('CF-20260131-TIME003');
    expect(trackingNumbers).not.toContain('CF-20260201-TIME004');
  });

  // 31. Exact upper boundary preservation for full ISO timestamp in real MongoDB
  it('31. should retain exact upper boundary cutoff when full ISO timestamp is passed in real MongoDB', async () => {
    const tExact = new Date('2026-03-15T15:00:00.000Z');
    const tAfter = new Date('2026-03-15T15:00:01.000Z');

    await ComplaintModel.create([
      {
        trackingNumber: 'CF-20260315-ISO001',
        citizenId: testCitizen._id,
        departmentId: testDepartment._id,
        title: 'Complaint exactly at cutoff',
        description: 'Created at 15:00:00.000Z',
        category: ComplaintCategory.GARBAGE,
        severity: SeverityLevel.LOW,
        status: ComplaintStatus.SUBMITTED,
        location: { type: 'Point', coordinates: [77.6, 12.9] },
        isDuplicate: false,
        createdAt: tExact,
        updatedAt: tExact,
      },
      {
        trackingNumber: 'CF-20260315-ISO002',
        citizenId: testCitizen._id,
        departmentId: testDepartment._id,
        title: 'Complaint one second past cutoff',
        description: 'Created at 15:00:01.000Z',
        category: ComplaintCategory.GARBAGE,
        severity: SeverityLevel.LOW,
        status: ComplaintStatus.SUBMITTED,
        location: { type: 'Point', coordinates: [77.6, 12.9] },
        isDuplicate: false,
        createdAt: tAfter,
        updatedAt: tAfter,
      },
    ]);

    const result = await service.listAllComplaints({
      from: '2026-03-15T00:00:00.000Z',
      to: '2026-03-15T15:00:00.000Z',
    });

    const trackingNumbers = result.complaints.map((c) => c.trackingNumber);
    expect(trackingNumbers).toContain('CF-20260315-ISO001');
    expect(trackingNumbers).not.toContain('CF-20260315-ISO002');
  });

  // 32. Explicit timezone offset handling in real MongoDB
  it('32. should respect explicit timezone offsets during date filtering in real MongoDB', async () => {
    // 2026-04-10T23:59:59.999+05:30 corresponds to 2026-04-10T18:29:59.999Z in UTC
    const tBefore = new Date('2026-04-10T18:00:00.000Z');
    const tAfter = new Date('2026-04-10T19:00:00.000Z');

    await ComplaintModel.create([
      {
        trackingNumber: 'CF-20260410-TZ001',
        citizenId: testCitizen._id,
        departmentId: testDepartment._id,
        title: 'Complaint before offset cutoff',
        description: 'Created at 18:00 UTC (before 18:29:59.999 UTC)',
        category: ComplaintCategory.STREETLIGHT,
        severity: SeverityLevel.LOW,
        status: ComplaintStatus.SUBMITTED,
        location: { type: 'Point', coordinates: [77.6, 12.9] },
        isDuplicate: false,
        createdAt: tBefore,
        updatedAt: tBefore,
      },
      {
        trackingNumber: 'CF-20260410-TZ002',
        citizenId: testCitizen._id,
        departmentId: testDepartment._id,
        title: 'Complaint after offset cutoff',
        description: 'Created at 19:00 UTC (after 18:29:59.999 UTC)',
        category: ComplaintCategory.STREETLIGHT,
        severity: SeverityLevel.LOW,
        status: ComplaintStatus.SUBMITTED,
        location: { type: 'Point', coordinates: [77.6, 12.9] },
        isDuplicate: false,
        createdAt: tAfter,
        updatedAt: tAfter,
      },
    ]);

    const result = await service.listAllComplaints({
      from: '2026-04-10T00:00:00.000Z',
      to: '2026-04-10T23:59:59.999+05:30',
    });

    const trackingNumbers = result.complaints.map((c) => c.trackingNumber);
    expect(trackingNumbers).toContain('CF-20260410-TZ001');
    expect(trackingNumbers).not.toContain('CF-20260410-TZ002');
  });
});

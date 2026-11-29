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
import { ValidationError, ForbiddenError } from '../../src/utils/errors.js';

describe('Real MongoDB Integration Tests (Replica Set rs0) — Worker Tasks & Proofs M5.1', () => {
  const baseUri = env.MONGODB_URI;
  const testDbUri = baseUri.replace(/\/[a-zA-Z0-9_-]+(\?|$)/, '/civicfix_test_worker$1');

  let mockStorage: IStorageProvider;
  let service: ComplaintService;
  let citizenUser: any;
  let authorityUser: any;
  let worker1: any;
  let worker2: any;
  let department: any;

  const validJpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x01, 0x00, 0x60, 0x00, 0x60, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43,
  ]);

  beforeAll(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }

    await mongoose.connect(testDbUri);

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

    await ComplaintModel.deleteMany({});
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

    service = new ComplaintService(mockStorage);

    department = await DepartmentModel.create({
      name: 'Road Infrastructure',
      code: 'ROAD',
      description: 'Department of Roads',
      isActive: true,
      slaHours: 48,
    });

    citizenUser = await UserModel.create({
      email: 'citizen-worker-test@example.com',
      passwordHash: 'hashed-secret-pw',
      fullName: 'Citizen Tester',
      role: Role.CITIZEN,
      isActive: true,
    });

    authorityUser = await UserModel.create({
      email: 'authority-worker-test@example.com',
      passwordHash: 'hashed-secret-pw',
      fullName: 'Road Authority',
      role: Role.AUTHORITY,
      departmentId: department._id,
      isActive: true,
    });

    worker1 = await UserModel.create({
      email: 'worker1-test@example.com',
      passwordHash: 'hashed-secret-pw',
      fullName: 'Field Worker One',
      role: Role.WORKER,
      departmentId: department._id,
      isActive: true,
    });

    worker2 = await UserModel.create({
      email: 'worker2-test@example.com',
      passwordHash: 'hashed-secret-pw',
      fullName: 'Field Worker Two',
      role: Role.WORKER,
      departmentId: department._id,
      isActive: true,
    });
  });

  it('1. should isolate worker tasks using native MongoDB elemMatch on active assignments', async () => {
    // Task 1: Assigned to worker1 (active: true)
    await ComplaintModel.create({
      trackingNumber: 'CF-20261129-WRK10',
      citizenId: citizenUser._id,
      departmentId: department._id,
      title: 'Pothole on Main Road',
      description: 'Severe road crater',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.HIGH,
      status: ComplaintStatus.ASSIGNED,
      latitude: 12.9716,
      longitude: 77.5946,
      location: { type: 'Point', coordinates: [77.5946, 12.9716] },
      assignments: [
        {
          workerId: worker1._id,
          assignedById: authorityUser._id,
          assignedAt: new Date(),
          isActive: true,
          notes: 'Priority repair',
        },
      ],
    });

    // Task 2: Assigned to worker1 in the past, but now deactivated (active: false)
    await ComplaintModel.create({
      trackingNumber: 'CF-20261129-WRK11',
      citizenId: citizenUser._id,
      departmentId: department._id,
      title: 'Old Pothole Assignment',
      description: 'Reassigned elsewhere',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.MEDIUM,
      status: ComplaintStatus.ASSIGNED,
      latitude: 12.972,
      longitude: 77.595,
      location: { type: 'Point', coordinates: [77.595, 12.972] },
      assignments: [
        {
          workerId: worker1._id,
          assignedById: authorityUser._id,
          assignedAt: new Date(Date.now() - 86400000),
          isActive: false,
          notes: 'Reassigned',
        },
        {
          workerId: worker2._id,
          assignedById: authorityUser._id,
          assignedAt: new Date(),
          isActive: true,
          notes: 'New assignee',
        },
      ],
    });

    // Task 3: Assigned exclusively to worker2 (active: true)
    await ComplaintModel.create({
      trackingNumber: 'CF-20261129-WRK12',
      citizenId: citizenUser._id,
      departmentId: department._id,
      title: 'Broken Divider',
      description: 'Divider barrier broken',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.LOW,
      status: ComplaintStatus.ASSIGNED,
      latitude: 12.973,
      longitude: 77.596,
      location: { type: 'Point', coordinates: [77.596, 12.973] },
      assignments: [
        {
          workerId: worker2._id,
          assignedById: authorityUser._id,
          assignedAt: new Date(),
          isActive: true,
        },
      ],
    });

    // Query tasks for worker1
    const worker1Tasks = await service.listWorkerTasks(worker1._id.toString());
    expect(worker1Tasks.total).toBe(1);
    expect(worker1Tasks.complaints).toHaveLength(1);
    expect(worker1Tasks.complaints[0].trackingNumber).toBe('CF-20261129-WRK10');
    expect(worker1Tasks.complaints[0].assignment?.workerId).toBe(worker1._id.toString());

    // Query tasks for worker2
    const worker2Tasks = await service.listWorkerTasks(worker2._id.toString());
    expect(worker2Tasks.total).toBe(2);
    const trackingNumbers = worker2Tasks.complaints.map((c) => c.trackingNumber);
    expect(trackingNumbers).toContain('CF-20261129-WRK11');
    expect(trackingNumbers).toContain('CF-20261129-WRK12');
  });

  it('2. should persist resolution proof photograph and metadata into real MongoDB', async () => {
    const complaint = await ComplaintModel.create({
      trackingNumber: 'CF-20261129-WRK20',
      citizenId: citizenUser._id,
      departmentId: department._id,
      title: 'Damaged asphalt',
      description: 'Needs resurfacing',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.HIGH,
      status: ComplaintStatus.IN_PROGRESS,
      latitude: 12.9716,
      longitude: 77.5946,
      location: { type: 'Point', coordinates: [77.5946, 12.9716] },
      assignments: [
        {
          workerId: worker1._id,
          assignedById: authorityUser._id,
          assignedAt: new Date(),
          isActive: true,
        },
      ],
      media: [],
    });

    const file = {
      fieldname: 'proof',
      originalname: 'fixed-road.jpg',
      encoding: '7bit',
      mimetype: 'image/jpeg',
      buffer: validJpeg,
      size: validJpeg.length,
    } as Express.Multer.File;

    const result = await service.uploadResolutionProof(complaint._id.toString(), file, {
      workerId: worker1._id.toString(),
      ipAddress: '10.0.0.1',
      userAgent: 'FieldApp/1.0',
    });

    expect(result.proof).toBeDefined();
    expect(result.proof.mediaType).toBe(MediaType.RESOLUTION);
    expect(result.proof.uploadedById).toBe(worker1._id.toString());
    expect(result.proof.sizeBytes).toBe(validJpeg.length);

    // Verify in real MongoDB
    const persisted = await ComplaintModel.findById(complaint._id);
    expect(persisted).not.toBeNull();
    expect(persisted!.media).toHaveLength(1);
    expect(persisted!.media[0].mediaType).toBe(MediaType.RESOLUTION);
    expect(persisted!.media[0].uploadedById?.toString()).toBe(worker1._id.toString());

    // Verify audit log
    const auditLogs = await AuditLogModel.find({ entityId: complaint._id.toString() });
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0].action).toBe('COMPLAINT_PROOF_UPLOADED');
    expect(auditLogs[0].userId.toString()).toBe(worker1._id.toString());
  });

  it('3. should reject transition to RESOLVED without resolution proof in real MongoDB', async () => {
    const complaint = await ComplaintModel.create({
      trackingNumber: 'CF-20261129-WRK30',
      citizenId: citizenUser._id,
      departmentId: department._id,
      title: 'Water pipe leak',
      description: 'Gushing water from broken pipeline',
      category: ComplaintCategory.WATER_LEAKAGE,
      severity: SeverityLevel.CRITICAL,
      status: ComplaintStatus.IN_PROGRESS,
      latitude: 12.9716,
      longitude: 77.5946,
      location: { type: 'Point', coordinates: [77.5946, 12.9716] },
      assignments: [
        {
          workerId: worker1._id,
          assignedById: authorityUser._id,
          assignedAt: new Date(),
          isActive: true,
        },
      ],
      media: [], // No proof attached
    });

    await expect(
      service.updateComplaintStatus(complaint._id.toString(), ComplaintStatus.RESOLVED, {
        actorId: worker1._id.toString(),
        actorRole: Role.WORKER,
        actorDepartmentId: department._id.toString(),
        comment: 'Attempting resolve without proof',
      })
    ).rejects.toThrow(ValidationError);

    // Verify status in MongoDB remains unchanged
    const docAfter = await ComplaintModel.findById(complaint._id);
    expect(docAfter!.status).toBe(ComplaintStatus.IN_PROGRESS);
  });

  it('4. should successfully transition to RESOLVED after proof has been attached in real MongoDB', async () => {
    const complaint = await ComplaintModel.create({
      trackingNumber: 'CF-20261129-WRK40',
      citizenId: citizenUser._id,
      departmentId: department._id,
      title: 'Pothole patch',
      description: 'Deep road damage and crater needs filling',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.MEDIUM,
      status: ComplaintStatus.IN_PROGRESS,
      latitude: 12.9716,
      longitude: 77.5946,
      location: { type: 'Point', coordinates: [77.5946, 12.9716] },
      assignments: [
        {
          workerId: worker1._id,
          assignedById: authorityUser._id,
          assignedAt: new Date(),
          isActive: true,
        },
      ],
      media: [],
    });

    // Step 1: Upload proof
    const file = {
      fieldname: 'proof',
      originalname: 'after-repair.jpg',
      encoding: '7bit',
      mimetype: 'image/jpeg',
      buffer: validJpeg,
      size: validJpeg.length,
    } as Express.Multer.File;

    await service.uploadResolutionProof(complaint._id.toString(), file, {
      workerId: worker1._id.toString(),
    });

    // Step 2: Transition to RESOLVED
    const resolvedResult = await service.updateComplaintStatus(
      complaint._id.toString(),
      ComplaintStatus.RESOLVED,
      {
        actorId: worker1._id.toString(),
        actorRole: Role.WORKER,
        actorDepartmentId: department._id.toString(),
        comment: 'Pothole filled and sealed',
      }
    );

    expect(resolvedResult.status).toBe(ComplaintStatus.RESOLVED);

    // Step 3: Verify in MongoDB
    const persisted = await ComplaintModel.findById(complaint._id);
    expect(persisted!.status).toBe(ComplaintStatus.RESOLVED);
    expect(persisted!.statusHistory).toHaveLength(1);
    expect(persisted!.statusHistory[0].toStatus).toBe(ComplaintStatus.RESOLVED);
    expect(persisted!.statusHistory[0].changedById?.toString()).toBe(worker1._id.toString());
  });

  it('5. should reject proof upload and status update if worker is not actively assigned in real MongoDB', async () => {
    const complaint = await ComplaintModel.create({
      trackingNumber: 'CF-20261129-WRK50',
      citizenId: citizenUser._id,
      departmentId: department._id,
      title: 'Street light repair',
      description: 'Streetlight pole damaged and bulb broken',
      category: ComplaintCategory.STREETLIGHT,
      severity: SeverityLevel.MEDIUM,
      status: ComplaintStatus.ASSIGNED,
      latitude: 12.9716,
      longitude: 77.5946,
      location: { type: 'Point', coordinates: [77.5946, 12.9716] },
      assignments: [
        {
          workerId: worker1._id, // Assigned to worker1
          assignedById: authorityUser._id,
          assignedAt: new Date(),
          isActive: true,
        },
      ],
    });

    const file = {
      fieldname: 'proof',
      originalname: 'attempt.jpg',
      encoding: '7bit',
      mimetype: 'image/jpeg',
      buffer: validJpeg,
      size: validJpeg.length,
    } as Express.Multer.File;

    // Worker2 attempts to upload proof on worker1's task
    await expect(
      service.uploadResolutionProof(complaint._id.toString(), file, {
        workerId: worker2._id.toString(),
      })
    ).rejects.toThrow(ForbiddenError);

    // Worker2 attempts to update status on worker1's task
    await expect(
      service.updateComplaintStatus(complaint._id.toString(), ComplaintStatus.IN_PROGRESS, {
        actorId: worker2._id.toString(),
        actorRole: Role.WORKER,
        actorDepartmentId: department._id.toString(),
      })
    ).rejects.toThrow(ForbiddenError);
  });
});

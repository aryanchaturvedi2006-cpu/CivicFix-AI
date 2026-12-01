import { describe, it, expect, vi, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import {
  ComplaintService,
  SubmitComplaintServiceInput,
  SubmitComplaintContext,
  ComplaintMediaFileInput,
} from '../../src/services/complaint.service.js';
import {
  ComplaintCategory,
  ComplaintStatus,
  SeverityLevel,
  MediaType,
} from '../../src/constants/status.js';
import { Role } from '../../src/constants/roles.js';
import { IStorageProvider, StoredFile } from '../../src/services/storage/storage.interface.js';
import { getStorageProvider } from '../../src/services/storage/index.js';
import { AuditService } from '../../src/services/audit.service.js';
import { NotificationService } from '../../src/services/notification.service.js';
import { AppError } from '../../src/utils/errors.js';
import {
  ComplaintModel,
  UserModel,
  DepartmentModel,
  UpvoteModel,
} from '../../src/models/index.js';

// Helper to create mock chainable Mongoose queries
function createMockQuery(resolvedValue: any) {
  const query: any = {
    _resolvedValue: resolvedValue,
    populate: vi.fn().mockImplementation(() => query),
    sort: vi.fn().mockImplementation(() => query),
    skip: vi.fn().mockImplementation(() => query),
    limit: vi.fn().mockImplementation(() => query),
    exec: vi.fn().mockResolvedValue(resolvedValue),
    then(resolve: any, reject: any) {
      return Promise.resolve(resolvedValue).then(resolve, reject);
    },
    catch(reject: any) {
      return Promise.resolve(resolvedValue).catch(reject);
    },
  };
  return query;
}

// Mock Mongoose models
vi.mock('../../src/models/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/models/index.js')>();
  return {
    ...actual,
    ComplaintModel: {
      create: vi.fn(),
      findOne: vi.fn(),
      findById: vi.fn(),
      find: vi.fn(),
      countDocuments: vi.fn(),
      updateOne: vi.fn(),
      findOneAndUpdate: vi.fn(),
      findByIdAndUpdate: vi.fn(),
    },
    UpvoteModel: {
      ...actual.UpvoteModel,
      updateOne: vi.fn().mockResolvedValue({ matchedCount: 0, modifiedCount: 0, upsertedCount: 1 }),
    },
    UserModel: {
      findById: vi.fn(),
      findOne: vi.fn(),
    },
    DepartmentModel: {
      findById: vi.fn(),
    },
    NotificationModel: {
      create: vi.fn().mockImplementation((dto) =>
        Promise.resolve({
          _id: new mongoose.Types.ObjectId(),
          createdAt: new Date(),
          isRead: false,
          ...dto,
        })
      ),
      find: vi.fn(),
      findById: vi.fn(),
      updateMany: vi.fn(),
      countDocuments: vi.fn(),
    },
  };
});

describe('ComplaintService.mapDocToResult citizen privacy', () => {
  it('hides dismissed suggestions and review state only for citizen responses', () => {
    const complaintId = new mongoose.Types.ObjectId();
    const candidateIds = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    const doc = {
      _id: complaintId,
      citizenId: new mongoose.Types.ObjectId(),
      title: 'Pothole on Main Road',
      description: 'A deep pothole needs repair.',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.MEDIUM,
      status: ComplaintStatus.SUBMITTED,
      latitude: 12.9716,
      longitude: 77.5946,
      isDuplicate: false,
      duplicateReviewStatus: 'PENDING_REVIEW',
      createdAt: new Date(),
      updatedAt: new Date(),
      media: [],
      statusHistory: [],
      assignments: [],
      ai: {
        confidence: 0.9,
        keywords: [],
        duplicateScore: 0,
        modelVersion: 'test',
        isProcessed: true,
        attemptedAt: new Date(),
        candidateSimilarities: candidateIds.map((candidateId, index) => ({
          candidateId,
          similarityScore: 0.8,
          lexicalScore: 0.8,
          sharedKeywords: ['pothole'],
          confidenceBand: 'HIGH' as const,
          reviewStatus: ['PENDING', 'DISMISSED', 'CONFIRMED'][index] as 'PENDING' | 'DISMISSED' | 'CONFIRMED',
        })),
      },
    };

    const citizenResult = ComplaintService.mapDocToResult(doc, Role.CITIZEN);
    expect(citizenResult.duplicateReviewStatus).toBeUndefined();
    expect(citizenResult.ai?.candidateSimilarities).toHaveLength(2);
    expect(citizenResult.ai?.candidateSimilarities?.map((candidate) => candidate.candidateId)).toEqual([
      candidateIds[0].toString(),
      candidateIds[2].toString(),
    ]);
    expect(citizenResult.ai?.candidateSimilarities?.every((candidate) => !('reviewStatus' in candidate))).toBe(true);

    const internalResult = ComplaintService.mapDocToResult(doc, Role.AUTHORITY);
    expect(internalResult.duplicateReviewStatus).toBe('PENDING_REVIEW');
    expect(internalResult.ai?.candidateSimilarities).toHaveLength(3);
    expect(internalResult.ai?.candidateSimilarities?.[1].reviewStatus).toBe('DISMISSED');
  });
});

describe('Complaint priority query behavior', () => {
  it('filters stored priority scores by the selected priority band', () => {
    expect(ComplaintService.buildFilterQuery({}, { priority: 'CRITICAL' })).toEqual({
      priorityScore: { $gte: 80 },
    });
  });

  it('sorts the administrator complaint list by score before creation time', async () => {
    const query = createMockQuery([]);
    vi.mocked(ComplaintModel.find).mockReturnValue(query as any);
    vi.mocked(ComplaintModel.countDocuments).mockResolvedValue(0 as any);

    await new ComplaintService({} as IStorageProvider).listAllComplaints({ sort: 'priority' });

    expect(query.sort).toHaveBeenCalledWith({ priorityScore: -1, createdAt: -1 });
  });
});

describe('ComplaintService — Phase 2B.2b Core Submission Unit Tests (Mongoose M3)', () => {
  let mockStorage: IStorageProvider;
  let mockSession: {
    startTransaction: ReturnType<typeof vi.fn>;
    commitTransaction: ReturnType<typeof vi.fn>;
    abortTransaction: ReturnType<typeof vi.fn>;
    endSession: ReturnType<typeof vi.fn>;
  };

  const validCitizenObjectId = '65f1a1a1a1a1a1a1a1a1a1a1';

  const sampleInput: SubmitComplaintServiceInput = {
    title: 'Severe pothole causing traffic slowdown',
    description: 'A deep pothole has formed in the middle lane causing dangerous slowdowns.',
    category: ComplaintCategory.ROAD_DAMAGE,
    latitude: 12.9716,
    longitude: 77.5946,
    address: '100 Feet Road, Indiranagar',
    wardNumber: 'Ward 80',
  };

  const sampleContext: SubmitComplaintContext = {
    citizenId: validCitizenObjectId,
    ipAddress: '127.0.0.1',
    userAgent: 'Mozilla/5.0 TestBrowser',
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(UpvoteModel.updateOne).mockReset().mockResolvedValue({
      matchedCount: 0,
      modifiedCount: 0,
      upsertedCount: 1,
    } as any);

    Object.defineProperty(mongoose.connection, 'readyState', {
      value: 1,
      configurable: true,
    });

    mockStorage = {
      upload: vi.fn().mockImplementation(async (file: { buffer: Buffer; originalName: string; mimeType: string }) => {
        const id = `mock-${Date.now()}-${Math.random().toString(36).substring(2, 7)}.jpg`;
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

    // Default mock behavior for ComplaintModel.create
    vi.mocked(ComplaintModel.create).mockImplementation(async (data: any) => {
      const now = new Date();
      return {
        _id: new mongoose.Types.ObjectId(validCitizenObjectId),
        id: validCitizenObjectId,
        trackingNumber: data.trackingNumber || 'CF-20261124-ABCDEFGH',
        citizenId: data.citizenId,
        departmentId: data.departmentId ?? null,
        title: data.title,
        description: data.description,
        category: data.category,
        severity: data.severity ?? SeverityLevel.MEDIUM,
        status: data.status ?? ComplaintStatus.SUBMITTED,
        latitude: data.latitude,
        longitude: data.longitude,
        address: data.address ?? null,
        wardNumber: data.wardNumber ?? null,
        media: (data.media || []).map((m: any, idx: number) => ({
          _id: new mongoose.Types.ObjectId(),
          id: `med-${idx + 1}`,
          ...m,
          createdAt: now,
        })),
        statusHistory: (data.statusHistory || []).map((h: any, idx: number) => ({
          _id: new mongoose.Types.ObjectId(),
          id: `hist-${idx + 1}`,
          ...h,
          createdAt: now,
        })),
        assignments: (data.assignments || []).map((a: any, idx: number) => ({
          _id: new mongoose.Types.ObjectId(),
          id: `asgn-${idx + 1}`,
          ...a,
          assignedAt: now,
        })),
        isDuplicate: false,
        primaryComplaintId: null,
        slaDeadline: null,
        slaBreached: false,
        isEscalated: false,
        escalationLevel: null,
        createdAt: now,
        updatedAt: now,
      } as any;
    });

    // Default mock behavior for UserModel.findById
    vi.mocked(UserModel.findById).mockResolvedValue({
      _id: new mongoose.Types.ObjectId(validCitizenObjectId),
      email: 'citizen@example.com',
      fullName: 'Test Citizen',
      role: Role.CITIZEN,
      isActive: true,
    } as any);

    // Default mock behavior for DepartmentModel.findById
    vi.mocked(DepartmentModel.findById).mockResolvedValue({
      _id: new mongoose.Types.ObjectId('65f1a2a2a2a2a2a2a2a2a2a2'),
      name: 'Road Infrastructure',
      code: 'ROAD',
      isActive: true,
    } as any);

    mockSession = {
      startTransaction: vi.fn(),
      commitTransaction: vi.fn().mockResolvedValue(undefined),
      abortTransaction: vi.fn().mockResolvedValue(undefined),
      endSession: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(mongoose, 'startSession').mockResolvedValue(mockSession as any);

    vi.spyOn(AuditService, 'log').mockResolvedValue();
    vi.spyOn(NotificationService.prototype, 'notifyComplaintSubmitted').mockResolvedValue();
    vi.spyOn(NotificationService.prototype, 'notifyComplaintAssigned').mockResolvedValue();
    vi.spyOn(NotificationService.prototype, 'notifyStatusChanged').mockResolvedValue();
    vi.spyOn(NotificationService.prototype, 'notifyProofUploaded').mockResolvedValue();
  });

  describe('Constructor & Dependency Injection', () => {
    it('should instantiate ComplaintService with default storage instance', () => {
      const service = new ComplaintService();
      expect(service).toBeInstanceOf(ComplaintService);
      expect(service.getStorageProvider()).toBe(getStorageProvider());
    });

    it('should instantiate with injected mock storage', () => {
      const service = new ComplaintService(mockStorage);
      expect(service.getStorageProvider()).toBe(mockStorage);
    });

    it('should maintain isolation between independent service instances', () => {
      const storageA = { upload: vi.fn(), delete: vi.fn() };
      const storageB = { upload: vi.fn(), delete: vi.fn() };
      const serviceA = new ComplaintService(storageA);
      const serviceB = new ComplaintService(storageB);

      expect(serviceA.getStorageProvider()).toBe(storageA);
      expect(serviceB.getStorageProvider()).toBe(storageB);
      expect(serviceA.getStorageProvider()).not.toBe(serviceB.getStorageProvider());
    });
  });

  describe('Citizen Context Validation (Finding L-01)', () => {
    it('should reject submission when citizenId is empty string without calling storage or database', async () => {
      const service = new ComplaintService(mockStorage);

      const invalidContext = {
        ...sampleContext,
        citizenId: '',
        files: [{ buffer: Buffer.from('data'), originalname: 'test.jpg', mimetype: 'image/jpeg' }],
      };

      try {
        await service.submitComplaint(sampleInput, invalidContext);
        expect.unreachable('Should have thrown AppError');
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(AppError);
        const appErr = err as AppError;
        expect(appErr.statusCode).toBe(400);
        expect(appErr.code).toBe('INVALID_CITIZEN_ID');
        expect(appErr.message).toContain('Valid citizenId is required');
      }

      // Storage upload and DB operations must NOT be called
      expect(mockStorage.upload).not.toHaveBeenCalled();
      expect(mockStorage.delete).not.toHaveBeenCalled();
      expect(ComplaintModel.create).not.toHaveBeenCalled();
    });

    it('should reject submission when citizenId is whitespace-only without calling storage or database', async () => {
      const service = new ComplaintService(mockStorage);

      const invalidContext = {
        ...sampleContext,
        citizenId: '   \t\n  ',
        files: [{ buffer: Buffer.from('data'), originalname: 'test.jpg', mimetype: 'image/jpeg' }],
      };

      await expect(service.submitComplaint(sampleInput, invalidContext)).rejects.toMatchObject({
        statusCode: 400,
        code: 'INVALID_CITIZEN_ID',
      });

      expect(mockStorage.upload).not.toHaveBeenCalled();
      expect(mockStorage.delete).not.toHaveBeenCalled();
      expect(ComplaintModel.create).not.toHaveBeenCalled();
    });

    it('should reject submission when citizenId is undefined or non-string without calling storage or database', async () => {
      const service = new ComplaintService(mockStorage);

      const invalidContext = {
        ...sampleContext,
        citizenId: undefined as unknown as string,
        files: [{ buffer: Buffer.from('data'), originalname: 'test.jpg', mimetype: 'image/jpeg' }],
      };

      await expect(service.submitComplaint(sampleInput, invalidContext)).rejects.toMatchObject({
        statusCode: 400,
        code: 'INVALID_CITIZEN_ID',
      });

      expect(mockStorage.upload).not.toHaveBeenCalled();
      expect(ComplaintModel.create).not.toHaveBeenCalled();
    });
  });

  describe('Successful Submission Flow', () => {
    it('should submit complaint without media files successfully', async () => {
      const service = new ComplaintService(mockStorage);

      const result = await service.submitComplaint(sampleInput, sampleContext);

      expect(result).toBeDefined();
      expect(result.id).toBe(validCitizenObjectId);
      expect(result.trackingNumber).toMatch(/^CF-\d{8}-[A-Z0-9]{8}$/);
      expect(result.media).toEqual([]);

      // Verify no storage upload or delete occurred
      expect(mockStorage.upload).not.toHaveBeenCalled();
      expect(mockStorage.delete).not.toHaveBeenCalled();

      // Verify ComplaintModel.create was called
      expect(ComplaintModel.create).toHaveBeenCalledTimes(1);
      expect(ComplaintModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          citizenId: expect.any(Object),
          title: sampleInput.title,
          description: sampleInput.description,
          category: sampleInput.category,
          severity: SeverityLevel.MEDIUM,
          status: ComplaintStatus.SUBMITTED,
        })
      );

      // Verify audit logging called post-transaction
      expect(AuditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: sampleContext.citizenId,
          action: 'COMPLAINT_SUBMITTED',
          entity: 'Complaint',
          entityId: validCitizenObjectId,
          newValues: expect.objectContaining({
            mediaCount: 0,
            category: sampleInput.category,
            title: sampleInput.title,
          }),
        })
      );
    });

    it('should submit complaint with a single media file successfully', async () => {
      const mockFile: ComplaintMediaFileInput = {
        buffer: Buffer.from('jpeg-image-content'),
        originalname: 'pothole.jpg',
        mimetype: 'image/jpeg',
        size: 18,
      };

      const service = new ComplaintService(mockStorage);
      const result = await service.submitComplaint(sampleInput, {
        ...sampleContext,
        files: [mockFile],
      });

      expect(result.media).toHaveLength(1);
      expect(result.media[0].id).toBeDefined();
      expect(mockStorage.upload).toHaveBeenCalledTimes(1);
      expect(mockStorage.delete).not.toHaveBeenCalled();
      expect(ComplaintModel.create).toHaveBeenCalledTimes(1);
      expect(AuditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          newValues: expect.objectContaining({ mediaCount: 1 }),
        })
      );
    });

    it('should submit complaint with multiple media files sequentially', async () => {
      const mockFiles: ComplaintMediaFileInput[] = [
        { buffer: Buffer.from('img1'), originalname: 'pothole1.jpg', mimetype: 'image/jpeg' },
        { buffer: Buffer.from('img2'), originalname: 'pothole2.jpg', mimetype: 'image/jpeg' },
        { buffer: Buffer.from('img3'), originalname: 'pothole3.png', mimetype: 'image/png' },
      ];

      const service = new ComplaintService(mockStorage);
      await service.submitComplaint(sampleInput, {
        ...sampleContext,
        files: mockFiles,
      });

      expect(mockStorage.upload).toHaveBeenCalledTimes(3);
      expect(mockStorage.delete).not.toHaveBeenCalled();
      expect(ComplaintModel.create).toHaveBeenCalledTimes(1);
    });

    it('should default nullable address and wardNumber to null when omitted', async () => {
      const inputWithoutOptionals: SubmitComplaintServiceInput = {
        title: 'Garbage dump on street corner',
        description: 'Large pile of uncollected garbage left near residential apartments.',
        category: ComplaintCategory.GARBAGE,
        latitude: 12.9100,
        longitude: 77.6000,
      };

      const service = new ComplaintService(mockStorage);
      await service.submitComplaint(inputWithoutOptionals, sampleContext);

      expect(ComplaintModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          address: null,
          wardNumber: null,
        })
      );
    });
  });

  describe('Storage Behavior & Rollback on Upload Failure', () => {
    it('should fail immediately on first file failure and not call database', async () => {
      mockStorage.upload = vi.fn().mockRejectedValue(new Error('Disk write error'));

      const mockFile: ComplaintMediaFileInput = {
        buffer: Buffer.from('bad'),
        originalname: 'fail.jpg',
        mimetype: 'image/jpeg',
      };

      const service = new ComplaintService(mockStorage);

      await expect(
        service.submitComplaint(sampleInput, {
          ...sampleContext,
          files: [mockFile],
        })
      ).rejects.toThrow('Failed to persist uploaded media file');

      expect(ComplaintModel.create).not.toHaveBeenCalled();
      expect(mockStorage.delete).not.toHaveBeenCalled();
    });

    it('should halt uploads and clean up previously uploaded files when a subsequent file fails', async () => {
      const storedFirst: StoredFile = {
        url: '/uploads/first.jpg',
        publicId: 'first.jpg',
        filename: 'first.jpg',
        originalName: 'first.jpg',
        mimeType: 'image/jpeg',
        size: 100,
      };

      mockStorage.upload = vi
        .fn()
        .mockResolvedValueOnce(storedFirst)
        .mockRejectedValueOnce(new Error('ENOSPC: no space left on device'));

      const files: ComplaintMediaFileInput[] = [
        { buffer: Buffer.from('file1'), originalname: 'first.jpg', mimetype: 'image/jpeg' },
        { buffer: Buffer.from('file2'), originalname: 'second.jpg', mimetype: 'image/jpeg' },
        { buffer: Buffer.from('file3'), originalname: 'third.jpg', mimetype: 'image/jpeg' },
      ];

      const service = new ComplaintService(mockStorage);

      await expect(
        service.submitComplaint(sampleInput, {
          ...sampleContext,
          files,
        })
      ).rejects.toThrow('Failed to persist uploaded media file');

      // Upload called only for file 1 and 2; file 3 was halted
      expect(mockStorage.upload).toHaveBeenCalledTimes(2);

      // Cleaned up file 1
      expect(mockStorage.delete).toHaveBeenCalledTimes(1);
      expect(mockStorage.delete).toHaveBeenCalledWith('first.jpg');

      // Database creation never attempted
      expect(ComplaintModel.create).not.toHaveBeenCalled();
    });

    it('should not mask upload error if storage cleanup fails during rollback', async () => {
      const storedFirst: StoredFile = {
        url: '/uploads/first.jpg',
        publicId: 'first.jpg',
        filename: 'first.jpg',
        originalName: 'first.jpg',
        mimeType: 'image/jpeg',
        size: 100,
      };

      mockStorage.upload = vi
        .fn()
        .mockResolvedValueOnce(storedFirst)
        .mockRejectedValueOnce(new AppError('Quota exceeded', 413, 'QUOTA_EXCEEDED'));

      // Storage delete fails during cleanup
      mockStorage.delete = vi.fn().mockRejectedValue(new Error('EPERM: unlink failed'));

      const files: ComplaintMediaFileInput[] = [
        { buffer: Buffer.from('file1'), originalname: 'first.jpg', mimetype: 'image/jpeg' },
        { buffer: Buffer.from('file2'), originalname: 'second.jpg', mimetype: 'image/jpeg' },
      ];

      const service = new ComplaintService(mockStorage);

      // The original AppError(413) must be thrown, NOT the unlink error
      await expect(
        service.submitComplaint(sampleInput, {
          ...sampleContext,
          files,
        })
      ).rejects.toThrow('Quota exceeded');
    });
  });

  describe('Database Behavior & Rollback on Transaction / Document Failure', () => {
    it('should clean up all stored files when the database document creation fails', async () => {
      const storedFile: StoredFile = {
        url: '/uploads/uploaded.jpg',
        publicId: 'uploaded.jpg',
        filename: 'uploaded.jpg',
        originalName: 'uploaded.jpg',
        mimeType: 'image/jpeg',
        size: 50,
      };
      mockStorage.upload = vi.fn().mockResolvedValue(storedFile);

      vi.mocked(ComplaintModel.create).mockRejectedValue(new Error('Database connection lost'));

      const service = new ComplaintService(mockStorage);

      await expect(
        service.submitComplaint(sampleInput, {
          ...sampleContext,
          files: [{ buffer: Buffer.from('data'), originalname: 'uploaded.jpg', mimetype: 'image/jpeg' }],
        })
      ).rejects.toThrow('Failed to record complaint in database');

      // Confirms storage was cleaned up
      expect(mockStorage.delete).toHaveBeenCalledWith('uploaded.jpg');
      expect(AuditService.log).not.toHaveBeenCalled();
    });

    it('should propagate operational AppError thrown within creation and clean up files', async () => {
      const storedFile: StoredFile = {
        url: '/uploads/uploaded.jpg',
        publicId: 'uploaded.jpg',
        filename: 'uploaded.jpg',
        originalName: 'uploaded.jpg',
        mimeType: 'image/jpeg',
        size: 50,
      };
      mockStorage.upload = vi.fn().mockResolvedValue(storedFile);

      vi.mocked(ComplaintModel.create).mockRejectedValue(new AppError('Citizen account is suspended', 403, 'FORBIDDEN'));

      const service = new ComplaintService(mockStorage);

      await expect(
        service.submitComplaint(sampleInput, {
          ...sampleContext,
          files: [{ buffer: Buffer.from('data'), originalname: 'uploaded.jpg', mimetype: 'image/jpeg' }],
        })
      ).rejects.toThrow('Citizen account is suspended');

      expect(mockStorage.delete).toHaveBeenCalledWith('uploaded.jpg');
    });

    it('should not mask database error if storage cleanup fails during rollback', async () => {
      const storedFile: StoredFile = {
        url: '/uploads/uploaded.jpg',
        publicId: 'uploaded.jpg',
        filename: 'uploaded.jpg',
        originalName: 'uploaded.jpg',
        mimeType: 'image/jpeg',
        size: 50,
      };
      mockStorage.upload = vi.fn().mockResolvedValue(storedFile);

      vi.mocked(ComplaintModel.create).mockRejectedValue(new AppError('Database write conflict', 409, 'CONFLICT'));
      mockStorage.delete = vi.fn().mockRejectedValue(new Error('Unlink failed'));

      const service = new ComplaintService(mockStorage);

      await expect(
        service.submitComplaint(sampleInput, {
          ...sampleContext,
          files: [{ buffer: Buffer.from('data'), originalname: 'uploaded.jpg', mimetype: 'image/jpeg' }],
        })
      ).rejects.toThrow('Database write conflict');
    });
  });

  describe('Tracking Number Collision & Bounded Retry Handling', () => {
    const makeMongo11000Error = () => {
      const err: any = new Error('E11000 duplicate key error collection: complaints index: trackingNumber_1 dup key');
      err.code = 11000;
      err.keyPattern = { trackingNumber: 1 };
      return err;
    };

    it('should retry on tracking number MongoDB 11000 collision and succeed on attempt 2 without re-uploading files', async () => {
      const storedFile: StoredFile = {
        url: '/uploads/photo.jpg',
        publicId: 'photo.jpg',
        filename: 'photo.jpg',
        originalName: 'photo.jpg',
        mimeType: 'image/jpeg',
        size: 100,
      };
      mockStorage.upload = vi.fn().mockResolvedValue(storedFile);

      const tracking11000 = makeMongo11000Error();

      let attemptCount = 0;
      vi.mocked(ComplaintModel.create).mockImplementation(async (data: any) => {
        attemptCount++;
        if (attemptCount === 1) {
          throw tracking11000;
        }
        return {
          _id: new mongoose.Types.ObjectId(validCitizenObjectId),
          id: validCitizenObjectId,
          trackingNumber: data.trackingNumber,
          citizenId: data.citizenId,
          departmentId: null,
          title: data.title,
          description: data.description,
          category: data.category,
          severity: SeverityLevel.MEDIUM,
          status: ComplaintStatus.SUBMITTED,
          latitude: data.latitude,
          longitude: data.longitude,
          address: null,
          wardNumber: null,
          media: [],
          statusHistory: [],
          assignments: [],
          isDuplicate: false,
          primaryComplaintId: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as any;
      });

      const service = new ComplaintService(mockStorage);
      const result = await service.submitComplaint(sampleInput, {
        ...sampleContext,
        files: [{ buffer: Buffer.from('data'), originalname: 'photo.jpg', mimetype: 'image/jpeg' }],
      });

      expect(result).toBeDefined();
      expect(attemptCount).toBe(2);

      // Verify files were uploaded only once
      expect(mockStorage.upload).toHaveBeenCalledTimes(1);

      // Verify files were not deleted
      expect(mockStorage.delete).not.toHaveBeenCalled();

      // Verify creation was called twice
      expect(ComplaintModel.create).toHaveBeenCalledTimes(2);
    });

    it('should retry on tracking number collision detected via message string and succeed on attempt 2 without re-uploading files', async () => {
      const storedFile: StoredFile = {
        url: '/uploads/photo.jpg',
        publicId: 'photo.jpg',
        filename: 'photo.jpg',
        originalName: 'photo.jpg',
        mimeType: 'image/jpeg',
        size: 100,
      };
      mockStorage.upload = vi.fn().mockResolvedValue(storedFile);

      // MongoDB 11000 error identified by message string when keyPattern is omitted
      const trackingMsg11000: any = new Error('E11000 duplicate key error collection: complaints index: trackingNumber_1 dup key');
      trackingMsg11000.code = 11000;

      let attemptCount = 0;
      vi.mocked(ComplaintModel.create).mockImplementation(async (data: any) => {
        attemptCount++;
        if (attemptCount === 1) {
          throw trackingMsg11000;
        }
        return {
          _id: new mongoose.Types.ObjectId(validCitizenObjectId),
          id: validCitizenObjectId,
          trackingNumber: data.trackingNumber,
          citizenId: data.citizenId,
          departmentId: null,
          title: data.title,
          description: data.description,
          category: data.category,
          severity: SeverityLevel.MEDIUM,
          status: ComplaintStatus.SUBMITTED,
          latitude: data.latitude,
          longitude: data.longitude,
          address: null,
          wardNumber: null,
          media: [],
          statusHistory: [],
          assignments: [],
          isDuplicate: false,
          primaryComplaintId: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as any;
      });

      const service = new ComplaintService(mockStorage);
      const result = await service.submitComplaint(sampleInput, {
        ...sampleContext,
        files: [{ buffer: Buffer.from('data'), originalname: 'photo.jpg', mimetype: 'image/jpeg' }],
      });

      expect(result).toBeDefined();
      expect(attemptCount).toBe(2);
      expect(mockStorage.upload).toHaveBeenCalledTimes(1);
      expect(mockStorage.delete).not.toHaveBeenCalled();
      expect(ComplaintModel.create).toHaveBeenCalledTimes(2);
    });

    it('should retry up to 2 times and succeed on attempt 3', async () => {
      const tracking11000 = makeMongo11000Error();

      let attemptCount = 0;
      vi.mocked(ComplaintModel.create).mockImplementation(async (data: any) => {
        attemptCount++;
        if (attemptCount < 3) {
          throw tracking11000;
        }
        return {
          _id: new mongoose.Types.ObjectId(validCitizenObjectId),
          id: validCitizenObjectId,
          trackingNumber: data.trackingNumber,
          citizenId: data.citizenId,
          departmentId: null,
          title: data.title,
          description: data.description,
          category: data.category,
          severity: SeverityLevel.MEDIUM,
          status: ComplaintStatus.SUBMITTED,
          latitude: data.latitude,
          longitude: data.longitude,
          address: null,
          wardNumber: null,
          media: [],
          statusHistory: [],
          assignments: [],
          isDuplicate: false,
          primaryComplaintId: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as any;
      });

      const service = new ComplaintService(mockStorage);
      const result = await service.submitComplaint(sampleInput, sampleContext);

      expect(result).toBeDefined();
      expect(attemptCount).toBe(3);
      expect(ComplaintModel.create).toHaveBeenCalledTimes(3);
    });

    it('should fail after 3 tracking number collision attempts, clean up files, and throw 500 error', async () => {
      const storedFile: StoredFile = {
        url: '/uploads/photo.jpg',
        publicId: 'photo.jpg',
        filename: 'photo.jpg',
        originalName: 'photo.jpg',
        mimeType: 'image/jpeg',
        size: 100,
      };
      mockStorage.upload = vi.fn().mockResolvedValue(storedFile);

      const tracking11000 = makeMongo11000Error();
      vi.mocked(ComplaintModel.create).mockRejectedValue(tracking11000);

      const service = new ComplaintService(mockStorage);

      try {
        await service.submitComplaint(sampleInput, {
          ...sampleContext,
          files: [{ buffer: Buffer.from('data'), originalname: 'photo.jpg', mimetype: 'image/jpeg' }],
        });
        expect.unreachable('Should have thrown AppError');
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(AppError);
        const appErr = err as AppError;
        expect(appErr.statusCode).toBe(500);
        expect(appErr.code).toBe('TRACKING_COLLISION_EXHAUSTED');
        expect(appErr.message).toContain('Unable to generate a unique tracking number');
      }

      // Exactly 3 attempts made
      expect(ComplaintModel.create).toHaveBeenCalledTimes(3);

      // Files were cleaned up after exhaustion
      expect(mockStorage.delete).toHaveBeenCalledWith('photo.jpg');

      // Audit log must not be emitted
      expect(AuditService.log).not.toHaveBeenCalled();
    });

    it('should NOT retry on non-tracking unique constraint collisions (keeps generic 500)', async () => {
      const nonTracking11000: any = new Error('E11000 duplicate key error collection: complaints index: email_1 dup key');
      nonTracking11000.code = 11000;
      nonTracking11000.keyPattern = { email: 1 };

      vi.mocked(ComplaintModel.create).mockRejectedValue(nonTracking11000);

      const service = new ComplaintService(mockStorage);

      await expect(service.submitComplaint(sampleInput, sampleContext)).rejects.toMatchObject({
        statusCode: 500,
        code: 'INTERNAL_SERVER_ERROR',
      });

      // Must NOT retry
      expect(ComplaintModel.create).toHaveBeenCalledTimes(1);
    });

    it('should NOT retry on generic non-duplicate database errors', async () => {
      vi.mocked(ComplaintModel.create).mockRejectedValue(new Error('Connection timed out'));

      const service = new ComplaintService(mockStorage);

      await expect(service.submitComplaint(sampleInput, sampleContext)).rejects.toMatchObject({
        statusCode: 500,
        code: 'INTERNAL_SERVER_ERROR',
      });

      // Must NOT retry
      expect(ComplaintModel.create).toHaveBeenCalledTimes(1);
    });

    it('should verify exponential backoff is NOT used (immediate bounded retry with new identifier)', async () => {
      const tracking11000 = makeMongo11000Error();

      let attempts = 0;
      const attemptTimestamps: number[] = [];

      vi.mocked(ComplaintModel.create).mockImplementation(async (data: any) => {
        attempts++;
        attemptTimestamps.push(Date.now());
        if (attempts < 2) {
          throw tracking11000;
        }
        return {
          _id: new mongoose.Types.ObjectId(validCitizenObjectId),
          id: validCitizenObjectId,
          trackingNumber: data.trackingNumber,
          citizenId: data.citizenId,
          departmentId: null,
          title: data.title,
          description: data.description,
          category: data.category,
          severity: SeverityLevel.MEDIUM,
          status: ComplaintStatus.SUBMITTED,
          latitude: data.latitude,
          longitude: data.longitude,
          address: null,
          wardNumber: null,
          media: [],
          statusHistory: [],
          assignments: [],
          isDuplicate: false,
          primaryComplaintId: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as any;
      });

      const service = new ComplaintService(mockStorage);
      await service.submitComplaint(sampleInput, sampleContext);

      expect(attempts).toBe(2);
      // Interval between retries should be near-instant (less than 50ms)
      const diff = attemptTimestamps[1] - attemptTimestamps[0];
      expect(diff).toBeLessThan(50);
    });
  });

  describe('Citizen Validation & Reference Integrity Handling', () => {
    it('should map missing/nonexistent citizen lookup to 400 CITIZEN_NOT_FOUND and clean up files', async () => {
      mockStorage.upload = vi.fn().mockResolvedValue({
        url: '/uploads/photo.jpg',
        publicId: 'photo.jpg',
        filename: 'photo.jpg',
        originalName: 'photo.jpg',
        mimeType: 'image/jpeg',
        size: 100,
      });

      // Citizen does not exist in UserModel
      vi.mocked(UserModel.findById).mockResolvedValueOnce(null);

      const service = new ComplaintService(mockStorage);

      try {
        await service.submitComplaint(sampleInput, {
          ...sampleContext,
          files: [{ buffer: Buffer.from('data'), originalname: 'photo.jpg', mimetype: 'image/jpeg' }],
        });
        expect.unreachable('Should have thrown AppError');
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(AppError);
        const appErr = err as AppError;
        expect(appErr.statusCode).toBe(400);
        expect(appErr.code).toBe('CITIZEN_NOT_FOUND');
        expect(appErr.message).toContain('authenticated citizen account does not exist');
      }

      // Cleanup must occur
      expect(mockStorage.delete).toHaveBeenCalledWith('photo.jpg');
      // Document creation not attempted
      expect(ComplaintModel.create).not.toHaveBeenCalled();
    });

    it('should map nonexistent citizen to 400 CITIZEN_NOT_FOUND without files', async () => {
      vi.mocked(UserModel.findById).mockResolvedValueOnce(null);

      const service = new ComplaintService(mockStorage);

      await expect(service.submitComplaint(sampleInput, sampleContext)).rejects.toMatchObject({
        statusCode: 400,
        code: 'CITIZEN_NOT_FOUND',
      });
    });

    it('should NOT map unrelated database errors during complaint creation to 400; keeps generic 500', async () => {
      vi.mocked(ComplaintModel.create).mockRejectedValue(new Error('Connection terminated unexpectedly'));

      const service = new ComplaintService(mockStorage);

      await expect(service.submitComplaint(sampleInput, sampleContext)).rejects.toMatchObject({
        statusCode: 500,
        code: 'INTERNAL_SERVER_ERROR',
      });
    });

    it('should not mask CITIZEN_NOT_FOUND error if storage cleanup fails during rollback', async () => {
      mockStorage.upload = vi.fn().mockResolvedValue({
        url: '/uploads/photo.jpg',
        publicId: 'photo.jpg',
        filename: 'photo.jpg',
        originalName: 'photo.jpg',
        mimeType: 'image/jpeg',
        size: 100,
      });

      vi.mocked(UserModel.findById).mockResolvedValueOnce(null);
      mockStorage.delete = vi.fn().mockRejectedValue(new Error('EPERM: unlink failed'));

      const service = new ComplaintService(mockStorage);

      // Must throw 400 CITIZEN_NOT_FOUND, not the unlink error
      await expect(
        service.submitComplaint(sampleInput, {
          ...sampleContext,
          files: [{ buffer: Buffer.from('data'), originalname: 'photo.jpg', mimetype: 'image/jpeg' }],
        })
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'CITIZEN_NOT_FOUND',
      });
    });
  });

  describe('Post-Transaction Audit Logging Behavior', () => {
    it('should not fail submission or delete files if AuditService.log fails', async () => {
      const storedFile: StoredFile = {
        url: '/uploads/photo.jpg',
        publicId: 'photo.jpg',
        filename: 'photo.jpg',
        originalName: 'photo.jpg',
        mimeType: 'image/jpeg',
        size: 100,
      };
      mockStorage.upload = vi.fn().mockResolvedValue(storedFile);

      // Audit service throws an error
      vi.spyOn(AuditService, 'log').mockRejectedValue(new Error('Audit log database error'));

      const service = new ComplaintService(mockStorage);

      const result = await service.submitComplaint(sampleInput, {
        ...sampleContext,
        files: [{ buffer: Buffer.from('data'), originalname: 'photo.jpg', mimetype: 'image/jpeg' }],
      });

      // Submission still succeeds
      expect(result).toBeDefined();
      expect(result.id).toBe(validCitizenObjectId);

      // Files were NOT cleaned up
      expect(mockStorage.delete).not.toHaveBeenCalled();
    });

    it('should omit sensitive fields and coordinates from audit log payload', async () => {
      const service = new ComplaintService(mockStorage);

      await service.submitComplaint(sampleInput, sampleContext);

      expect(AuditService.log).toHaveBeenCalledWith({
        userId: sampleContext.citizenId,
        action: 'COMPLAINT_SUBMITTED',
        entity: 'Complaint',
        entityId: validCitizenObjectId,
        newValues: {
          trackingNumber: expect.any(String),
          category: sampleInput.category,
          title: sampleInput.title,
          mediaCount: 0,
        },
        ipAddress: sampleContext.ipAddress,
        userAgent: sampleContext.userAgent,
      });

      // Assert sensitive fields are NOT in newValues
      const auditCall = vi.mocked(AuditService.log).mock.calls[0][0];
      const newVals = auditCall.newValues as Record<string, unknown>;
      expect(newVals).not.toHaveProperty('description');
      expect(newVals).not.toHaveProperty('latitude');
      expect(newVals).not.toHaveProperty('longitude');
      expect(newVals).not.toHaveProperty('address');
    });
  });

  // --- NEW M3 UNIT TESTS ---

  describe('Lookup & Query Operations (M3)', () => {
    const mockDoc = {
      _id: new mongoose.Types.ObjectId(validCitizenObjectId),
      id: validCitizenObjectId,
      trackingNumber: 'CF-20261124-MOCK1234',
      citizenId: new mongoose.Types.ObjectId(validCitizenObjectId),
      departmentId: null,
      title: 'Pothole issue',
      description: 'Pothole description',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.MEDIUM,
      status: ComplaintStatus.SUBMITTED,
      latitude: 12.9716,
      longitude: 77.5946,
      address: 'Indiranagar',
      wardNumber: 'Ward 80',
      media: [],
      statusHistory: [],
      assignments: [],
      isDuplicate: false,
      primaryComplaintId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    it('should retrieve complaint by tracking number successfully', async () => {
      vi.mocked(ComplaintModel.findOne).mockReturnValue(createMockQuery(mockDoc) as any);

      const service = new ComplaintService(mockStorage);
      const result = await service.getComplaintByTrackingNumber('CF-20261124-MOCK1234');

      expect(result).toBeDefined();
      expect(result.trackingNumber).toBe('CF-20261124-MOCK1234');
      expect(ComplaintModel.findOne).toHaveBeenCalledWith({ trackingNumber: 'CF-20261124-MOCK1234' });
    });

    it('should return null when tracking number not found', async () => {
      vi.mocked(ComplaintModel.findOne).mockReturnValue(createMockQuery(null) as any);

      const service = new ComplaintService(mockStorage);
      const result = await service.getComplaintByTrackingNumber('CF-20261124-NOTFOUND');
      expect(result).toBeNull();
    });

    it('should retrieve complaint by ID successfully', async () => {
      vi.mocked(ComplaintModel.findById).mockReturnValue(createMockQuery(mockDoc) as any);

      const service = new ComplaintService(mockStorage);
      const result = await service.getComplaintById(validCitizenObjectId);

      expect(result).toBeDefined();
      expect(result?.id).toBe(validCitizenObjectId);
      expect(ComplaintModel.findById).toHaveBeenCalledWith(validCitizenObjectId);
    });

    it('should return null when ID not found', async () => {
      vi.mocked(ComplaintModel.findById).mockReturnValue(createMockQuery(null) as any);

      const service = new ComplaintService(mockStorage);
      const result = await service.getComplaintById(validCitizenObjectId);
      expect(result).toBeNull();
    });

    it('should return null when complaintId is empty string', async () => {
      const service = new ComplaintService(mockStorage);
      const result = await service.getComplaintById('');
      expect(result).toBeNull();
    });

    it('should list complaints for citizen with pagination and status filter', async () => {
      vi.mocked(ComplaintModel.countDocuments).mockResolvedValue(1);
      vi.mocked(ComplaintModel.find).mockReturnValue(createMockQuery([mockDoc]) as any);

      const service = new ComplaintService(mockStorage);
      const result = await service.listCitizenComplaints(validCitizenObjectId, {
        page: 1,
        limit: 10,
        status: ComplaintStatus.SUBMITTED,
      });

      expect(result.complaints).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(result.page).toBe(1);
      expect(result.limit).toBe(10);
      expect(ComplaintModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          citizenId: new mongoose.Types.ObjectId(validCitizenObjectId),
          status: ComplaintStatus.SUBMITTED,
        })
      );
    });

    it('should list complaints for department with pagination', async () => {
      const deptId = '65f1a2a2a2a2a2a2a2a2a2a2';
      vi.mocked(ComplaintModel.countDocuments).mockResolvedValue(1);
      vi.mocked(ComplaintModel.find).mockReturnValue(createMockQuery([mockDoc]) as any);

      const service = new ComplaintService(mockStorage);
      const result = await service.listDepartmentComplaints(deptId, { page: 1, limit: 10 });

      expect(result.complaints).toHaveLength(1);
      expect(result.total).toBe(1);
      expect(ComplaintModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          departmentId: new mongoose.Types.ObjectId(deptId),
        })
      );
    });
  });

  describe('Status Transitions & State Machine (M3)', () => {
    it('should update status when transition is valid and record status history and audit log', async () => {
      const complaintId = validCitizenObjectId;
      const initialComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        trackingNumber: 'CF-20261124-MOCK1234',
        citizenId: new mongoose.Types.ObjectId(validCitizenObjectId),
        departmentId: null,
        title: 'Pothole issue',
        description: 'Pothole description',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.SUBMITTED,
        latitude: 12.9716,
        longitude: 77.5946,
        address: 'Indiranagar',
        wardNumber: 'Ward 80',
        media: [],
        statusHistory: [],
        assignments: [],
        isDuplicate: false,
        primaryComplaintId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const updatedComplaint = {
        ...initialComplaint,
        status: ComplaintStatus.PENDING_REVIEW,
        statusHistory: [
          {
            _id: new mongoose.Types.ObjectId(),
            fromStatus: ComplaintStatus.SUBMITTED,
            toStatus: ComplaintStatus.PENDING_REVIEW,
            changedById: new mongoose.Types.ObjectId('65f1b1b1b1b1b1b1b1b1b1b1'),
            comment: 'Reviewing complaint',
            createdAt: new Date(),
          },
        ],
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(initialComplaint as any);
      vi.mocked(ComplaintModel.findOneAndUpdate).mockResolvedValue(updatedComplaint as any);

      const service = new ComplaintService(mockStorage);
      const context = {
        actorId: '65f1b1b1b1b1b1b1b1b1b1b1',
        actorRole: Role.AUTHORITY,
        comment: 'Reviewing complaint',
      };

      const result = await service.updateComplaintStatus(complaintId, ComplaintStatus.PENDING_REVIEW, context);

      expect(result.status).toBe(ComplaintStatus.PENDING_REVIEW);
      expect(ComplaintModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: complaintId, status: ComplaintStatus.SUBMITTED },
        expect.objectContaining({
          $set: expect.objectContaining({ status: ComplaintStatus.PENDING_REVIEW }),
          $push: expect.any(Object),
        }),
        expect.objectContaining({ returnDocument: 'after' })
      );
      expect(AuditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'COMPLAINT_STATUS_UPDATED',
          entity: 'Complaint',
          entityId: complaintId,
        })
      );
    });

    it('should throw 409 ConflictError on optimistic concurrency conflict (concurrent status modification)', async () => {
      const complaintId = validCitizenObjectId;
      const initialComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        status: ComplaintStatus.SUBMITTED,
      };

      vi.mocked(ComplaintModel.findById)
        .mockResolvedValueOnce(initialComplaint as any)
        .mockResolvedValueOnce({ ...initialComplaint, status: ComplaintStatus.PENDING_REVIEW } as any);

      vi.mocked(ComplaintModel.findOneAndUpdate).mockResolvedValue(null);

      const service = new ComplaintService(mockStorage);
      const context = {
        actorId: '65f1b1b1b1b1b1b1b1b1b1b1',
        actorRole: Role.AUTHORITY,
        comment: 'Concurrent modification race',
      };

      await expect(
        service.updateComplaintStatus(complaintId, ComplaintStatus.PENDING_REVIEW, context)
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'CONCURRENT_STATUS_MODIFICATION',
      });
    });

    it('should reject invalid status transition according to state machine', async () => {
      const complaintId = validCitizenObjectId;
      const initialComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        status: ComplaintStatus.SUBMITTED,
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(initialComplaint as any);

      const service = new ComplaintService(mockStorage);
      const context = {
        actorId: '65f1b1b1b1b1b1b1b1b1b1b1',
        actorRole: Role.CITIZEN, // Citizen cannot move SUBMITTED -> RESOLVED
      };

      await expect(
        service.updateComplaintStatus(complaintId, ComplaintStatus.RESOLVED, context)
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'VALIDATION_ERROR',
      });
    });

    it('should throw 404 when updating non-existent complaint', async () => {
      vi.mocked(ComplaintModel.findById).mockResolvedValue(null);

      const service = new ComplaintService(mockStorage);
      const context = { actorId: '65f1b1b1b1b1b1b1b1b1b1b1', actorRole: Role.AUTHORITY };

      await expect(
        service.updateComplaintStatus(validCitizenObjectId, ComplaintStatus.PENDING_REVIEW, context)
      ).rejects.toMatchObject({
        statusCode: 404,
        code: 'NOT_FOUND',
      });
    });
  });

  describe('Complaint Assignment (M3)', () => {
    it('should assign complaint to department worker, update status to ASSIGNED, and record audit log', async () => {
      const complaintId = validCitizenObjectId;
      const departmentId = '65f1a2a2a2a2a2a2a2a2a2a2';
      const workerId = '65f1c1c1c1c1c1c1c1c1c1c1';
      const assignedById = '65f1b1b1b1b1b1b1b1b1b1b1';

      // Current complaint is in PENDING_REVIEW (valid state for ASSIGNED)
      const initialComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        trackingNumber: 'CF-20261124-MOCK1234',
        citizenId: new mongoose.Types.ObjectId(validCitizenObjectId),
        departmentId: null,
        title: 'Pothole issue',
        description: 'Pothole description',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.PENDING_REVIEW,
        latitude: 12.9716,
        longitude: 77.5946,
        address: 'Indiranagar',
        wardNumber: 'Ward 80',
        media: [],
        statusHistory: [],
        assignments: [],
        isDuplicate: false,
        primaryComplaintId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const updatedComplaint = {
        ...initialComplaint,
        departmentId: new mongoose.Types.ObjectId(departmentId),
        status: ComplaintStatus.ASSIGNED,
        assignments: [
          {
            _id: new mongoose.Types.ObjectId(),
            workerId: new mongoose.Types.ObjectId(workerId),
            assignedById: new mongoose.Types.ObjectId(assignedById),
            assignedAt: new Date(),
            notes: 'Fix the pothole urgently',
            isActive: true,
          },
        ],
        statusHistory: [
          {
            _id: new mongoose.Types.ObjectId(),
            fromStatus: ComplaintStatus.PENDING_REVIEW,
            toStatus: ComplaintStatus.ASSIGNED,
            changedById: new mongoose.Types.ObjectId(assignedById),
            comment: 'Fix the pothole urgently',
            createdAt: new Date(),
          },
        ],
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(initialComplaint as any);
      vi.mocked(DepartmentModel.findById).mockResolvedValue({
        _id: new mongoose.Types.ObjectId(departmentId),
        name: 'Road Infrastructure',
        code: 'ROAD',
        isActive: true,
      } as any);
      vi.mocked(UserModel.findById).mockResolvedValue({
        _id: new mongoose.Types.ObjectId(workerId),
        role: Role.WORKER,
        isActive: true,
        departmentId: new mongoose.Types.ObjectId(departmentId),
      } as any);
      vi.mocked(ComplaintModel.updateOne).mockResolvedValue({ acknowledged: true } as any);
      vi.mocked(ComplaintModel.findOneAndUpdate).mockResolvedValue(updatedComplaint as any);

      const service = new ComplaintService(mockStorage);

      const result = await service.assignComplaint(complaintId, {
        departmentId,
        workerId,
        assignedById,
        notes: 'Fix the pothole urgently',
      });

      expect(result.status).toBe(ComplaintStatus.ASSIGNED);
      expect(result.departmentId).toBe(departmentId);
      expect(ComplaintModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: complaintId, status: ComplaintStatus.PENDING_REVIEW },
        expect.any(Object),
        expect.objectContaining({ returnDocument: 'after' })
      );
      expect(mockSession.commitTransaction).toHaveBeenCalled();
      expect(AuditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'COMPLAINT_ASSIGNED',
          entity: 'Complaint',
          entityId: complaintId,
        })
      );
    });

    it('should throw 404 when assigning a non-existent complaint', async () => {
      vi.mocked(ComplaintModel.findById).mockResolvedValue(null);

      const service = new ComplaintService(mockStorage);

      await expect(
        service.assignComplaint(validCitizenObjectId, {
          workerId: '65f1c1c1c1c1c1c1c1c1c1c1',
          assignedById: '65f1b1b1b1b1b1b1b1b1b1b1',
        })
      ).rejects.toMatchObject({
        statusCode: 404,
        code: 'NOT_FOUND',
      });
    });

    it('should reject assignment from invalid status (e.g. SUBMITTED directly)', async () => {
      const complaintId = validCitizenObjectId;
      const initialComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        status: ComplaintStatus.SUBMITTED, // Cannot transition directly from SUBMITTED to ASSIGNED
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(initialComplaint as any);

      const service = new ComplaintService(mockStorage);

      await expect(
        service.assignComplaint(complaintId, {
          workerId: '65f1c1c1c1c1c1c1c1c1c1c1',
          assignedById: '65f1b1b1b1b1b1b1b1b1b1b1',
        })
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'VALIDATION_ERROR',
      });
    });

    it('should throw 404 when assigned worker does not exist', async () => {
      const complaintId = validCitizenObjectId;
      const initialComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        status: ComplaintStatus.PENDING_REVIEW,
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(initialComplaint as any);
      vi.mocked(UserModel.findById).mockResolvedValue(null);

      const service = new ComplaintService(mockStorage);

      await expect(
        service.assignComplaint(complaintId, {
          workerId: '65f1c1c1c1c1c1c1c1c1c1c1',
          assignedById: '65f1b1b1b1b1b1b1b1b1b1b1',
        })
      ).rejects.toMatchObject({
        statusCode: 404,
        code: 'WORKER_NOT_FOUND',
      });
    });

    it('should throw 400 when assigned worker is inactive', async () => {
      const complaintId = validCitizenObjectId;
      const workerId = '65f1c1c1c1c1c1c1c1c1c1c1';
      const initialComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        status: ComplaintStatus.PENDING_REVIEW,
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(initialComplaint as any);
      vi.mocked(UserModel.findById).mockResolvedValue({
        _id: new mongoose.Types.ObjectId(workerId),
        role: Role.WORKER,
        isActive: false,
      } as any);

      const service = new ComplaintService(mockStorage);

      await expect(
        service.assignComplaint(complaintId, {
          workerId,
          assignedById: '65f1b1b1b1b1b1b1b1b1b1b1',
        })
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'WORKER_INACTIVE',
      });
    });

    it('should throw 400 when assigned user does not have WORKER role', async () => {
      const complaintId = validCitizenObjectId;
      const workerId = '65f1c1c1c1c1c1c1c1c1c1c1';
      const initialComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        status: ComplaintStatus.PENDING_REVIEW,
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(initialComplaint as any);
      vi.mocked(UserModel.findById).mockResolvedValue({
        _id: new mongoose.Types.ObjectId(workerId),
        role: Role.CITIZEN,
        isActive: true,
      } as any);

      const service = new ComplaintService(mockStorage);

      await expect(
        service.assignComplaint(complaintId, {
          workerId,
          assignedById: '65f1b1b1b1b1b1b1b1b1b1b1',
        })
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'INVALID_WORKER_ROLE',
      });
    });

    it('should throw 400 when worker belongs to a different department', async () => {
      const complaintId = validCitizenObjectId;
      const workerId = '65f1c1c1c1c1c1c1c1c1c1c1';
      const targetDeptId = '65f1a2a2a2a2a2a2a2a2a2a2';
      const differentDeptId = '65f1a3a3a3a3a3a3a3a3a3a3';

      const initialComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        status: ComplaintStatus.PENDING_REVIEW,
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(initialComplaint as any);
      vi.mocked(DepartmentModel.findById).mockResolvedValue({
        _id: new mongoose.Types.ObjectId(targetDeptId),
        name: 'Road Infrastructure',
        code: 'ROAD',
        isActive: true,
      } as any);
      vi.mocked(UserModel.findById).mockResolvedValue({
        _id: new mongoose.Types.ObjectId(workerId),
        role: Role.WORKER,
        isActive: true,
        departmentId: new mongoose.Types.ObjectId(differentDeptId),
      } as any);

      const service = new ComplaintService(mockStorage);

      await expect(
        service.assignComplaint(complaintId, {
          workerId,
          departmentId: targetDeptId,
          assignedById: '65f1b1b1b1b1b1b1b1b1b1b1',
        })
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'WORKER_DEPARTMENT_MISMATCH',
      });
    });

    it('should throw 400 DEPARTMENT_REQUIRED_FOR_ASSIGNMENT when neither complaint nor assignment specifies a department', async () => {
      const complaintId = validCitizenObjectId;
      const workerId = '65f1c1c1c1c1c1c1c1c1c1c1';

      const initialComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        status: ComplaintStatus.PENDING_REVIEW,
        departmentId: null,
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(initialComplaint as any);
      vi.mocked(UserModel.findById).mockResolvedValue({
        _id: new mongoose.Types.ObjectId(workerId),
        role: Role.WORKER,
        isActive: true,
        departmentId: new mongoose.Types.ObjectId('65f1a2a2a2a2a2a2a2a2a2a2'),
      } as any);

      const service = new ComplaintService(mockStorage);

      await expect(
        service.assignComplaint(complaintId, {
          workerId,
          assignedById: '65f1b1b1b1b1b1b1b1b1b1b1',
        })
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'DEPARTMENT_REQUIRED_FOR_ASSIGNMENT',
      });
    });

    it('should throw 400 INVALID_DEPARTMENT_ID when assignment department ID has invalid ObjectId format', async () => {
      const complaintId = validCitizenObjectId;
      const workerId = '65f1c1c1c1c1c1c1c1c1c1c1';

      const initialComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        status: ComplaintStatus.PENDING_REVIEW,
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(initialComplaint as any);
      vi.mocked(UserModel.findById).mockResolvedValue({
        _id: new mongoose.Types.ObjectId(workerId),
        role: Role.WORKER,
        isActive: true,
      } as any);

      const service = new ComplaintService(mockStorage);

      await expect(
        service.assignComplaint(complaintId, {
          workerId,
          departmentId: 'invalid-dept-id-123',
          assignedById: '65f1b1b1b1b1b1b1b1b1b1b1',
        })
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'INVALID_DEPARTMENT_ID',
      });
    });

    it('should throw 404 DEPARTMENT_NOT_FOUND when target department does not exist', async () => {
      const complaintId = validCitizenObjectId;
      const workerId = '65f1c1c1c1c1c1c1c1c1c1c1';
      const nonExistentDeptId = '65f1a9a9a9a9a9a9a9a9a9a9';

      const initialComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        status: ComplaintStatus.PENDING_REVIEW,
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(initialComplaint as any);
      vi.mocked(UserModel.findById).mockResolvedValue({
        _id: new mongoose.Types.ObjectId(workerId),
        role: Role.WORKER,
        isActive: true,
        departmentId: new mongoose.Types.ObjectId(nonExistentDeptId),
      } as any);
      vi.mocked(DepartmentModel.findById).mockResolvedValue(null);

      const service = new ComplaintService(mockStorage);

      await expect(
        service.assignComplaint(complaintId, {
          workerId,
          departmentId: nonExistentDeptId,
          assignedById: '65f1b1b1b1b1b1b1b1b1b1b1',
        })
      ).rejects.toMatchObject({
        statusCode: 404,
        code: 'DEPARTMENT_NOT_FOUND',
      });
    });

    it('should throw 400 WORKER_DEPARTMENT_MISMATCH when worker has no department assigned', async () => {
      const complaintId = validCitizenObjectId;
      const workerId = '65f1c1c1c1c1c1c1c1c1c1c1';
      const deptId = '65f1a2a2a2a2a2a2a2a2a2a2';

      const initialComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        status: ComplaintStatus.PENDING_REVIEW,
        departmentId: new mongoose.Types.ObjectId(deptId),
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(initialComplaint as any);
      vi.mocked(DepartmentModel.findById).mockResolvedValue({
        _id: new mongoose.Types.ObjectId(deptId),
        name: 'Roads',
      } as any);
      vi.mocked(UserModel.findById).mockResolvedValue({
        _id: new mongoose.Types.ObjectId(workerId),
        role: Role.WORKER,
        isActive: true,
        departmentId: null, // worker has no department
      } as any);

      const service = new ComplaintService(mockStorage);

      await expect(
        service.assignComplaint(complaintId, {
          workerId,
          assignedById: '65f1b1b1b1b1b1b1b1b1b1b1',
        })
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'WORKER_DEPARTMENT_MISMATCH',
      });
    });

    it('should succeed when complaint has no department initially but assignment supplies valid department matching worker', async () => {
      const complaintId = validCitizenObjectId;
      const deptId = '65f1a2a2a2a2a2a2a2a2a2a2';
      const workerId = '65f1c1c1c1c1c1c1c1c1c1c1';
      const assignedById = '65f1b1b1b1b1b1b1b1b1b1b1';

      const initialComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        status: ComplaintStatus.PENDING_REVIEW,
        departmentId: null,
      };

      const updatedComplaint = {
        ...initialComplaint,
        status: ComplaintStatus.ASSIGNED,
        departmentId: new mongoose.Types.ObjectId(deptId),
        assignments: [
          {
            _id: new mongoose.Types.ObjectId(),
            workerId: new mongoose.Types.ObjectId(workerId),
            assignedById: new mongoose.Types.ObjectId(assignedById),
            assignedAt: new Date(),
            isActive: true,
          },
        ],
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(initialComplaint as any);
      vi.mocked(DepartmentModel.findById).mockResolvedValue({
        _id: new mongoose.Types.ObjectId(deptId),
        name: 'Road Infrastructure',
      } as any);
      vi.mocked(UserModel.findById).mockResolvedValue({
        _id: new mongoose.Types.ObjectId(workerId),
        role: Role.WORKER,
        isActive: true,
        departmentId: new mongoose.Types.ObjectId(deptId),
      } as any);
      vi.mocked(ComplaintModel.updateOne).mockResolvedValue({ acknowledged: true } as any);
      vi.mocked(ComplaintModel.findOneAndUpdate).mockResolvedValue(updatedComplaint as any);

      const service = new ComplaintService(mockStorage);

      const result = await service.assignComplaint(complaintId, {
        workerId,
        departmentId: deptId,
        assignedById,
      });

      expect(result.status).toBe(ComplaintStatus.ASSIGNED);
      expect(result.departmentId).toBe(deptId);
      expect(ComplaintModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: complaintId, status: ComplaintStatus.PENDING_REVIEW },
        expect.objectContaining({
          $set: expect.objectContaining({
            status: ComplaintStatus.ASSIGNED,
            departmentId: new mongoose.Types.ObjectId(deptId),
          }),
        }),
        expect.any(Object)
      );
    });

    it('should rollback transaction and call abortTransaction if assignment update fails', async () => {
      const complaintId = validCitizenObjectId;
      const departmentId = '65f1a2a2a2a2a2a2a2a2a2a2';
      const workerId = '65f1c1c1c1c1c1c1c1c1c1c1';
      const assignedById = '65f1b1b1b1b1b1b1b1b1b1b1';

      const initialComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        status: ComplaintStatus.PENDING_REVIEW,
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(initialComplaint as any);
      vi.mocked(DepartmentModel.findById).mockResolvedValue({
        _id: new mongoose.Types.ObjectId(departmentId),
        name: 'Road Infrastructure',
        code: 'ROAD',
        isActive: true,
      } as any);
      vi.mocked(UserModel.findById).mockResolvedValue({
        _id: new mongoose.Types.ObjectId(workerId),
        role: Role.WORKER,
        isActive: true,
        departmentId: new mongoose.Types.ObjectId(departmentId),
      } as any);
      vi.mocked(ComplaintModel.updateOne).mockResolvedValue({ acknowledged: true } as any);
      vi.mocked(ComplaintModel.findOneAndUpdate).mockRejectedValue(new Error('Simulated write error during step 2'));

      const service = new ComplaintService(mockStorage);

      await expect(
        service.assignComplaint(complaintId, {
          departmentId,
          workerId,
          assignedById,
        })
      ).rejects.toThrow();

      expect(mockSession.abortTransaction).toHaveBeenCalled();
    });
  });

  describe('Duplicate Complaint Handling (M3)', () => {
    it('should mark complaint as duplicate, link primaryComplaintId, transition to REJECTED, and record audit log', async () => {
      const complaintId = validCitizenObjectId;
      const primaryId = '65f1d1d1d1d1d1d1d1d1d1d1';

      const targetComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        trackingNumber: 'CF-20261124-TARGET12',
        status: ComplaintStatus.PENDING_REVIEW,
        citizenId: new mongoose.Types.ObjectId(validCitizenObjectId),
        save: vi.fn(),
      };

      const primaryComplaint = {
        _id: new mongoose.Types.ObjectId(primaryId),
        id: primaryId,
        trackingNumber: 'CF-20261124-PRIMARY1',
        status: ComplaintStatus.SUBMITTED,
        isDuplicate: false,
      };

      const updatedComplaint = {
        ...targetComplaint,
        status: ComplaintStatus.REJECTED,
        isDuplicate: true,
        primaryComplaintId: new mongoose.Types.ObjectId(primaryId),
        statusHistory: [
          {
            _id: new mongoose.Types.ObjectId(),
            fromStatus: ComplaintStatus.PENDING_REVIEW,
            toStatus: ComplaintStatus.REJECTED,
            changedById: new mongoose.Types.ObjectId('65f1b1b1b1b1b1b1b1b1b1b1'),
            comment: 'Marked as duplicate of complaint #CF-20261124-PRIMARY1',
            createdAt: new Date(),
          },
        ],
      };

      vi.mocked(ComplaintModel.findById)
        .mockResolvedValueOnce(primaryComplaint as any)
        .mockResolvedValueOnce(targetComplaint as any);
      vi.mocked(ComplaintModel.findOneAndUpdate).mockResolvedValue(updatedComplaint as any);
      vi.mocked(ComplaintModel.findByIdAndUpdate).mockResolvedValue(primaryComplaint as any);

      const service = new ComplaintService(mockStorage);
      const context = { actorId: '65f1b1b1b1b1b1b1b1b1b1b1', actorRole: Role.AUTHORITY };

      const result = await service.markAsDuplicate(complaintId, primaryId, context);

      expect(result.isDuplicate).toBe(true);
      expect(result.primaryComplaintId).toBe(primaryId);
      expect(result.status).toBe(ComplaintStatus.REJECTED);
      expect(ComplaintModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: complaintId, status: ComplaintStatus.PENDING_REVIEW, isDuplicate: false },
        expect.any(Object),
        expect.objectContaining({ returnDocument: 'after' })
      );
      expect(UpvoteModel.updateOne).toHaveBeenCalledWith(
        { complaintId: primaryComplaint._id, citizenId: targetComplaint.citizenId },
        { $setOnInsert: { complaintId: primaryComplaint._id, citizenId: targetComplaint.citizenId } },
        expect.objectContaining({ upsert: true, session: mockSession })
      );
      expect(ComplaintModel.findByIdAndUpdate).toHaveBeenCalledWith(
        primaryComplaint._id,
        { $inc: { upvoteCount: 1, priorityScore: 1.5 } },
        { session: mockSession }
      );
      expect(AuditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'COMPLAINT_MARKED_DUPLICATE',
          entity: 'Complaint',
          entityId: complaintId,
        })
      );
    });

    it('should reject duplicate marking if primary complaint does not exist', async () => {
      const complaintId = validCitizenObjectId;
      const primaryId = '65f1d1d1d1d1d1d1d1d1d1d1';

      vi.mocked(ComplaintModel.findById).mockResolvedValueOnce(null);

      const service = new ComplaintService(mockStorage);
      const context = { actorId: '65f1b1b1b1b1b1b1b1b1b1b1', actorRole: Role.AUTHORITY };

      await expect(
        service.markAsDuplicate(complaintId, primaryId, context)
      ).rejects.toMatchObject({
        statusCode: 404,
        code: 'PRIMARY_COMPLAINT_NOT_FOUND',
      });
    });

    it('should reject duplicate marking when complaintId is identical to primaryComplaintId', async () => {
      const complaintId = validCitizenObjectId;

      const service = new ComplaintService(mockStorage);
      const context = { actorId: '65f1b1b1b1b1b1b1b1b1b1b1', actorRole: Role.AUTHORITY };

      await expect(
        service.markAsDuplicate(complaintId, complaintId, context)
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'SELF_DUPLICATION_NOT_ALLOWED',
      });
    });

    it('should reject duplicate chaining if primary complaint is already a duplicate', async () => {
      const complaintId = validCitizenObjectId;
      const primaryId = '65f1d1d1d1d1d1d1d1d1d1d1';

      const primaryComplaint = {
        _id: new mongoose.Types.ObjectId(primaryId),
        id: primaryId,
        trackingNumber: 'CF-20261124-PRIMARY1',
        status: ComplaintStatus.REJECTED,
        isDuplicate: true,
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValueOnce(primaryComplaint as any);

      const service = new ComplaintService(mockStorage);
      const context = { actorId: '65f1b1b1b1b1b1b1b1b1b1b1', actorRole: Role.AUTHORITY };

      await expect(
        service.markAsDuplicate(complaintId, primaryId, context)
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'DUPLICATE_CHAINING_NOT_ALLOWED',
      });
    });

    it('should reject duplicate marking if target complaint cannot transition to REJECTED (e.g. from RESOLVED)', async () => {
      const complaintId = validCitizenObjectId;
      const primaryId = '65f1d1d1d1d1d1d1d1d1d1d1';

      const primaryComplaint = {
        _id: new mongoose.Types.ObjectId(primaryId),
        id: primaryId,
        trackingNumber: 'CF-20261124-PRIMARY1',
        status: ComplaintStatus.SUBMITTED,
        isDuplicate: false,
      };

      const targetComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        status: ComplaintStatus.RESOLVED,
      };

      vi.mocked(ComplaintModel.findById)
        .mockResolvedValueOnce(primaryComplaint as any)
        .mockResolvedValueOnce(targetComplaint as any);

      const service = new ComplaintService(mockStorage);
      const context = { actorId: '65f1b1b1b1b1b1b1b1b1b1b1', actorRole: Role.AUTHORITY };

      await expect(
        service.markAsDuplicate(complaintId, primaryId, context)
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'VALIDATION_ERROR',
      });
    });

    it('should throw 409 ConflictError on target concurrent modification during duplicate marking', async () => {
      const complaintId = validCitizenObjectId;
      const primaryId = '65f1d1d1d1d1d1d1d1d1d1d1';

      const primaryComplaint = {
        _id: new mongoose.Types.ObjectId(primaryId),
        id: primaryId,
        trackingNumber: 'CF-20261124-PRIMARY1',
        status: ComplaintStatus.SUBMITTED,
        isDuplicate: false,
      };

      const targetComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        trackingNumber: 'CF-20261124-TARGET12',
        status: ComplaintStatus.PENDING_REVIEW,
      };

      vi.mocked(ComplaintModel.findById)
        .mockResolvedValueOnce(primaryComplaint as any)
        .mockResolvedValueOnce(targetComplaint as any)
        .mockResolvedValueOnce({ ...targetComplaint, status: ComplaintStatus.ASSIGNED } as any);

      // Primary guard succeeds, target conditional update returns null (concurrent conflict)
      vi.mocked(ComplaintModel.findOneAndUpdate)
        .mockResolvedValueOnce(primaryComplaint as any)
        .mockResolvedValueOnce(null);

      const service = new ComplaintService(mockStorage);
      const context = { actorId: '65f1b1b1b1b1b1b1b1b1b1b1', actorRole: Role.AUTHORITY };

      await expect(
        service.markAsDuplicate(complaintId, primaryId, context)
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'CONCURRENT_COMPLAINT_MODIFICATION',
      });
      expect(UpvoteModel.updateOne).not.toHaveBeenCalled();
    });

    it('should abort and surface an upvote duplicate-key conflict instead of swallowing it', async () => {
      const complaintId = validCitizenObjectId;
      const primaryId = '65f1d1d1d1d1d1d1d1d1d1d1';
      const primaryComplaint = {
        _id: new mongoose.Types.ObjectId(primaryId),
        trackingNumber: 'CF-20261124-PRIMARY1',
        status: ComplaintStatus.SUBMITTED,
        isDuplicate: false,
      };
      const targetComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        trackingNumber: 'CF-20261124-TARGET12',
        status: ComplaintStatus.PENDING_REVIEW,
        citizenId: new mongoose.Types.ObjectId(validCitizenObjectId),
      };
      const updatedComplaint = {
        ...targetComplaint,
        status: ComplaintStatus.REJECTED,
        isDuplicate: true,
        primaryComplaintId: primaryComplaint._id,
      };

      vi.mocked(ComplaintModel.findById)
        .mockResolvedValueOnce(primaryComplaint as any)
        .mockResolvedValueOnce(targetComplaint as any);
      vi.mocked(ComplaintModel.findOneAndUpdate)
        .mockResolvedValueOnce(primaryComplaint as any)
        .mockResolvedValueOnce(updatedComplaint as any);
      vi.mocked(UpvoteModel.updateOne).mockRejectedValueOnce(
        Object.assign(new Error('E11000 duplicate key error'), { code: 11000 })
      );

      const service = new ComplaintService(mockStorage);
      await expect(
        service.markAsDuplicate(complaintId, primaryId, {
          actorId: '65f1b1b1b1b1b1b1b1b1b1b1',
          actorRole: Role.AUTHORITY,
        })
      ).rejects.toMatchObject({ statusCode: 409, code: 'CONCURRENT_UPVOTE' });

      expect(mockSession.abortTransaction).toHaveBeenCalled();
      expect(AuditService.log).not.toHaveBeenCalled();
    });

    it('should throw 409 ConflictError on primary concurrent modification or duplicate marking (CONCURRENT_PRIMARY_MODIFICATION)', async () => {
      const complaintId = validCitizenObjectId;
      const primaryId = '65f1d1d1d1d1d1d1d1d1d1d1';

      const primaryComplaint = {
        _id: new mongoose.Types.ObjectId(primaryId),
        id: primaryId,
        trackingNumber: 'CF-20261124-PRIMARY1',
        status: ComplaintStatus.SUBMITTED,
        isDuplicate: false,
      };

      const targetComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        trackingNumber: 'CF-20261124-TARGET12',
        status: ComplaintStatus.PENDING_REVIEW,
      };

      vi.mocked(ComplaintModel.findById)
        .mockResolvedValueOnce(primaryComplaint as any)
        .mockResolvedValueOnce(targetComplaint as any);

      // Primary guard fails (primary concurrently modified or marked as duplicate)
      vi.mocked(ComplaintModel.findOneAndUpdate).mockResolvedValueOnce(null);

      const service = new ComplaintService(mockStorage);
      const context = { actorId: '65f1b1b1b1b1b1b1b1b1b1b1', actorRole: Role.AUTHORITY };

      await expect(
        service.markAsDuplicate(complaintId, primaryId, context)
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'CONCURRENT_PRIMARY_MODIFICATION',
      });
    });

    it('should rollback transaction and call abortTransaction if duplicate marking fails', async () => {
      const complaintId = validCitizenObjectId;
      const primaryId = '65f1d1d1d1d1d1d1d1d1d1d1';

      const primaryComplaint = {
        _id: new mongoose.Types.ObjectId(primaryId),
        id: primaryId,
        trackingNumber: 'CF-20261124-PRIMARY1',
        status: ComplaintStatus.SUBMITTED,
        isDuplicate: false,
      };

      const targetComplaint = {
        _id: new mongoose.Types.ObjectId(complaintId),
        id: complaintId,
        trackingNumber: 'CF-20261124-TARGET12',
        status: ComplaintStatus.PENDING_REVIEW,
      };

      vi.mocked(ComplaintModel.findById)
        .mockResolvedValueOnce(primaryComplaint as any)
        .mockResolvedValueOnce(targetComplaint as any);

      vi.mocked(ComplaintModel.findOneAndUpdate).mockRejectedValueOnce(new Error('Simulated write failure'));

      const service = new ComplaintService(mockStorage);
      const context = { actorId: '65f1b1b1b1b1b1b1b1b1b1b1', actorRole: Role.AUTHORITY };

      await expect(
        service.markAsDuplicate(complaintId, primaryId, context)
      ).rejects.toThrow();

      expect(mockSession.abortTransaction).toHaveBeenCalled();
    });
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Prisma, PrismaClient } from '@prisma/client';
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
import { IStorageProvider, StoredFile } from '../../src/services/storage/storage.interface.js';
import { getStorageProvider } from '../../src/services/storage/index.js';
import { AuditService } from '../../src/services/audit.service.js';
import { AppError } from '../../src/utils/errors.js';

describe('ComplaintService — Phase 2B.2b Core Submission Unit Tests', () => {
  let mockStorage: IStorageProvider;
  let mockPrisma: PrismaClient;
  let mockTx: {
    complaint: {
      create: ReturnType<typeof vi.fn>;
      findUniqueOrThrow: ReturnType<typeof vi.fn>;
    };
    complaintMedia: {
      createMany: ReturnType<typeof vi.fn>;
    };
    complaintStatusHistory: {
      create: ReturnType<typeof vi.fn>;
    };
  };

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
    citizenId: 'cit-1111-2222-3333-4444',
    ipAddress: '127.0.0.1',
    userAgent: 'Mozilla/5.0 TestBrowser',
  };

  beforeEach(() => {
    vi.restoreAllMocks();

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

    mockTx = {
      complaint: {
        create: vi.fn().mockImplementation(async ({ data }) => ({
          id: 'cmp-uuid-1234',
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        })),
        findUniqueOrThrow: vi.fn().mockImplementation(async ({ where }) => ({
          id: where.id || 'cmp-uuid-1234',
          trackingNumber: 'CF-20261124-ABCDEFGH',
          citizenId: sampleContext.citizenId,
          title: sampleInput.title,
          description: sampleInput.description,
          category: sampleInput.category,
          severity: SeverityLevel.MEDIUM,
          status: ComplaintStatus.SUBMITTED,
          latitude: sampleInput.latitude,
          longitude: sampleInput.longitude,
          address: sampleInput.address,
          wardNumber: sampleInput.wardNumber,
          createdAt: new Date(),
          updatedAt: new Date(),
          media: [],
        })),
      },
      complaintMedia: {
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      complaintStatusHistory: {
        create: vi.fn().mockResolvedValue({ id: 'hist-1' }),
      },
    };

    mockPrisma = {
      $transaction: vi.fn(async (cb: (tx: typeof mockTx) => Promise<unknown>) => cb(mockTx)),
    } as unknown as PrismaClient;

    vi.spyOn(AuditService, 'log').mockResolvedValue();
  });

  describe('Constructor & Dependency Injection', () => {
    it('should instantiate ComplaintService with default storage and prisma instances', () => {
      const service = new ComplaintService();
      expect(service).toBeInstanceOf(ComplaintService);
      expect(service.getStorageProvider()).toBe(getStorageProvider());
      expect(service.getPrismaClient()).toBeDefined();
    });

    it('should instantiate with injected mock storage and mock prisma', () => {
      const service = new ComplaintService(mockStorage, mockPrisma);
      expect(service.getStorageProvider()).toBe(mockStorage);
      expect(service.getPrismaClient()).toBe(mockPrisma);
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
      const service = new ComplaintService(mockStorage, mockPrisma);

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

      // Storage upload and DB transaction must NOT be called
      expect(mockStorage.upload).not.toHaveBeenCalled();
      expect(mockStorage.delete).not.toHaveBeenCalled();
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('should reject submission when citizenId is whitespace-only without calling storage or database', async () => {
      const service = new ComplaintService(mockStorage, mockPrisma);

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
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('should reject submission when citizenId is undefined or non-string without calling storage or database', async () => {
      const service = new ComplaintService(mockStorage, mockPrisma);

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
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('Successful Submission Flow', () => {
    it('should submit complaint without media files successfully', async () => {
      const service = new ComplaintService(mockStorage, mockPrisma);

      const result = await service.submitComplaint(sampleInput, sampleContext);

      expect(result).toBeDefined();
      expect(result.id).toBe('cmp-uuid-1234');
      expect(result.trackingNumber).toMatch(/^CF-\d{8}-[A-Z0-9]{8}$/);
      expect(result.media).toEqual([]);

      // Verify no storage upload or delete occurred
      expect(mockStorage.upload).not.toHaveBeenCalled();
      expect(mockStorage.delete).not.toHaveBeenCalled();

      // Verify database calls within transaction
      expect(mockTx.complaint.create).toHaveBeenCalledTimes(1);
      expect(mockTx.complaint.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            citizenId: sampleContext.citizenId,
            title: sampleInput.title,
            description: sampleInput.description,
            category: sampleInput.category,
            severity: SeverityLevel.MEDIUM,
            status: ComplaintStatus.SUBMITTED,
          }),
        })
      );
      expect(mockTx.complaintMedia.createMany).not.toHaveBeenCalled();
      expect(mockTx.complaintStatusHistory.create).toHaveBeenCalledWith({
        data: {
          complaintId: 'cmp-uuid-1234',
          fromStatus: ComplaintStatus.SUBMITTED,
          toStatus: ComplaintStatus.SUBMITTED,
          changedById: sampleContext.citizenId,
          comment: 'Complaint submitted by citizen',
        },
      });

      // Verify audit logging called post-transaction
      expect(AuditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: sampleContext.citizenId,
          action: 'COMPLAINT_SUBMITTED',
          entity: 'Complaint',
          entityId: 'cmp-uuid-1234',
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

      const now = new Date();
      mockTx.complaint.findUniqueOrThrow.mockResolvedValueOnce({
        id: 'cmp-uuid-1234',
        trackingNumber: 'CF-20261124-ABCDEFGH',
        citizenId: sampleContext.citizenId,
        title: sampleInput.title,
        description: sampleInput.description,
        category: sampleInput.category,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.SUBMITTED,
        latitude: sampleInput.latitude,
        longitude: sampleInput.longitude,
        address: sampleInput.address,
        wardNumber: sampleInput.wardNumber,
        createdAt: now,
        updatedAt: now,
        media: [
          {
            id: 'med-1',
            complaintId: 'cmp-uuid-1234',
            url: '/uploads/mock.jpg',
            publicId: 'mock.jpg',
            mediaType: MediaType.INITIAL,
            mimeType: 'image/jpeg',
            sizeBytes: 18,
            createdAt: now,
          },
        ],
      });

      const service = new ComplaintService(mockStorage, mockPrisma);
      const result = await service.submitComplaint(sampleInput, {
        ...sampleContext,
        files: [mockFile],
      });

      expect(result.media).toHaveLength(1);
      expect(result.media[0].id).toBe('med-1');
      expect(mockStorage.upload).toHaveBeenCalledTimes(1);
      expect(mockStorage.delete).not.toHaveBeenCalled();
      expect(mockTx.complaintMedia.createMany).toHaveBeenCalledTimes(1);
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

      const service = new ComplaintService(mockStorage, mockPrisma);
      await service.submitComplaint(sampleInput, {
        ...sampleContext,
        files: mockFiles,
      });

      expect(mockStorage.upload).toHaveBeenCalledTimes(3);
      expect(mockStorage.delete).not.toHaveBeenCalled();
      expect(mockTx.complaintMedia.createMany).toHaveBeenCalledTimes(1);
    });

    it('should default nullable address and wardNumber to null when omitted', async () => {
      const inputWithoutOptionals: SubmitComplaintServiceInput = {
        title: 'Garbage dump on street corner',
        description: 'Large pile of uncollected garbage left near residential apartments.',
        category: ComplaintCategory.GARBAGE,
        latitude: 12.9100,
        longitude: 77.6000,
      };

      const service = new ComplaintService(mockStorage, mockPrisma);
      await service.submitComplaint(inputWithoutOptionals, sampleContext);

      expect(mockTx.complaint.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            address: null,
            wardNumber: null,
          }),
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

      const service = new ComplaintService(mockStorage, mockPrisma);

      await expect(
        service.submitComplaint(sampleInput, {
          ...sampleContext,
          files: [mockFile],
        })
      ).rejects.toThrow('Failed to persist uploaded media file');

      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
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

      const service = new ComplaintService(mockStorage, mockPrisma);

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

      // Database transaction never attempted
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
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

      const service = new ComplaintService(mockStorage, mockPrisma);

      // The original AppError(413) must be thrown, NOT the unlink error
      await expect(
        service.submitComplaint(sampleInput, {
          ...sampleContext,
          files,
        })
      ).rejects.toThrow('Quota exceeded');
    });
  });

  describe('Database Behavior & Rollback on Transaction Failure', () => {
    it('should clean up all stored files when the database transaction fails', async () => {
      const storedFile: StoredFile = {
        url: '/uploads/uploaded.jpg',
        publicId: 'uploaded.jpg',
        filename: 'uploaded.jpg',
        originalName: 'uploaded.jpg',
        mimeType: 'image/jpeg',
        size: 50,
      };
      mockStorage.upload = vi.fn().mockResolvedValue(storedFile);

      mockPrisma.$transaction = vi.fn().mockRejectedValue(new Error('Database connection lost'));

      const service = new ComplaintService(mockStorage, mockPrisma);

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

    it('should propagate operational AppError thrown within transaction and clean up files', async () => {
      const storedFile: StoredFile = {
        url: '/uploads/uploaded.jpg',
        publicId: 'uploaded.jpg',
        filename: 'uploaded.jpg',
        originalName: 'uploaded.jpg',
        mimeType: 'image/jpeg',
        size: 50,
      };
      mockStorage.upload = vi.fn().mockResolvedValue(storedFile);

      mockPrisma.$transaction = vi.fn().mockRejectedValue(new AppError('Citizen account is suspended', 403, 'FORBIDDEN'));

      const service = new ComplaintService(mockStorage, mockPrisma);

      await expect(
        service.submitComplaint(sampleInput, {
          ...sampleContext,
          files: [{ buffer: Buffer.from('data'), originalname: 'uploaded.jpg', mimetype: 'image/jpeg' }],
        })
      ).rejects.toThrow('Citizen account is suspended');

      expect(mockStorage.delete).toHaveBeenCalledWith('uploaded.jpg');
    });

    it('should not mask transaction error if storage cleanup fails during rollback', async () => {
      const storedFile: StoredFile = {
        url: '/uploads/uploaded.jpg',
        publicId: 'uploaded.jpg',
        filename: 'uploaded.jpg',
        originalName: 'uploaded.jpg',
        mimeType: 'image/jpeg',
        size: 50,
      };
      mockStorage.upload = vi.fn().mockResolvedValue(storedFile);

      mockPrisma.$transaction = vi.fn().mockRejectedValue(new AppError('Database write conflict', 409, 'CONFLICT'));
      mockStorage.delete = vi.fn().mockRejectedValue(new Error('Unlink failed'));

      const service = new ComplaintService(mockStorage, mockPrisma);

      await expect(
        service.submitComplaint(sampleInput, {
          ...sampleContext,
          files: [{ buffer: Buffer.from('data'), originalname: 'uploaded.jpg', mimetype: 'image/jpeg' }],
        })
      ).rejects.toThrow('Database write conflict');
    });
  });

  describe('Tracking Number Collision & Bounded Retry Handling', () => {
    const makeP2002Error = (target: string[] | string) => {
      return new Prisma.PrismaClientKnownRequestError(
        'Unique constraint failed on the constraint: `complaints_trackingNumber_key`',
        {
          code: 'P2002',
          clientVersion: '5.22.0',
          meta: { target },
        }
      );
    };

    it('should retry on tracking number P2002 collision and succeed on attempt 2 without re-uploading files', async () => {
      const storedFile: StoredFile = {
        url: '/uploads/photo.jpg',
        publicId: 'photo.jpg',
        filename: 'photo.jpg',
        originalName: 'photo.jpg',
        mimeType: 'image/jpeg',
        size: 100,
      };
      mockStorage.upload = vi.fn().mockResolvedValue(storedFile);

      const trackingP2002 = makeP2002Error(['trackingNumber']);

      let attemptCount = 0;
      const trackingNumbersAttempted: string[] = [];

      mockPrisma.$transaction = vi.fn(async (cb: (tx: typeof mockTx) => Promise<unknown>) => {
        attemptCount++;
        if (attemptCount === 1) {
          throw trackingP2002;
        }
        return cb(mockTx);
      });

      mockTx.complaint.create.mockImplementation(async ({ data }) => {
        trackingNumbersAttempted.push(data.trackingNumber);
        return {
          id: 'cmp-uuid-retry-success',
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
      });

      const service = new ComplaintService(mockStorage, mockPrisma);
      const result = await service.submitComplaint(sampleInput, {
        ...sampleContext,
        files: [{ buffer: Buffer.from('data'), originalname: 'photo.jpg', mimetype: 'image/jpeg' }],
      });

      expect(result).toBeDefined();
      expect(attemptCount).toBe(2);

      // Verify files were uploaded only once (not re-uploaded during retry)
      expect(mockStorage.upload).toHaveBeenCalledTimes(1);

      // Verify files were not deleted
      expect(mockStorage.delete).not.toHaveBeenCalled();

      // Verify transaction succeeded
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(2);
    });

    it('should retry up to 2 times and succeed on attempt 3', async () => {
      const trackingP2002 = makeP2002Error('complaints_trackingNumber_key');

      let attemptCount = 0;
      mockPrisma.$transaction = vi.fn(async (cb: (tx: typeof mockTx) => Promise<unknown>) => {
        attemptCount++;
        if (attemptCount < 3) {
          throw trackingP2002;
        }
        return cb(mockTx);
      });

      const service = new ComplaintService(mockStorage, mockPrisma);
      const result = await service.submitComplaint(sampleInput, sampleContext);

      expect(result).toBeDefined();
      expect(attemptCount).toBe(3);
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(3);
    });

    it('should exhaust after 3 collision attempts, clean up files, and throw TRACKING_COLLISION_EXHAUSTED', async () => {
      const storedFile: StoredFile = {
        url: '/uploads/photo.jpg',
        publicId: 'photo.jpg',
        filename: 'photo.jpg',
        originalName: 'photo.jpg',
        mimeType: 'image/jpeg',
        size: 100,
      };
      mockStorage.upload = vi.fn().mockResolvedValue(storedFile);

      const trackingP2002 = makeP2002Error(['trackingNumber']);

      mockPrisma.$transaction = vi.fn().mockRejectedValue(trackingP2002);

      const service = new ComplaintService(mockStorage, mockPrisma);

      await expect(
        service.submitComplaint(sampleInput, {
          ...sampleContext,
          files: [{ buffer: Buffer.from('data'), originalname: 'photo.jpg', mimetype: 'image/jpeg' }],
        })
      ).rejects.toThrow('Unable to generate a unique tracking number after multiple attempts');

      // Maximum 3 attempts were made
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(3);

      // Uploaded files were cleaned up
      expect(mockStorage.delete).toHaveBeenCalledWith('photo.jpg');
    });

    it('should NOT retry if P2002 occurs on an unrelated field (e.g. citizenId)', async () => {
      const unrelatedP2002 = makeP2002Error(['citizenId']);

      mockPrisma.$transaction = vi.fn().mockRejectedValue(unrelatedP2002);

      const service = new ComplaintService(mockStorage, mockPrisma);

      await expect(service.submitComplaint(sampleInput, sampleContext)).rejects.toThrow(
        'Failed to record complaint in database'
      );

      // Must NOT retry
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('should NOT retry on generic non-P2002 database errors', async () => {
      const genericError = new Error('Unknown connection timeout');

      mockPrisma.$transaction = vi.fn().mockRejectedValue(genericError);

      const service = new ComplaintService(mockStorage, mockPrisma);

      await expect(service.submitComplaint(sampleInput, sampleContext)).rejects.toThrow(
        'Failed to record complaint in database'
      );

      // Must NOT retry
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    });
  });

  describe('Foreign Key Constraint Handling (Finding L-02)', () => {
    it('should map P2003 on citizenId field_name to 400 CITIZEN_NOT_FOUND and clean up files', async () => {
      const storedFile: StoredFile = {
        url: '/uploads/photo.jpg',
        publicId: 'photo.jpg',
        filename: 'photo.jpg',
        originalName: 'photo.jpg',
        mimeType: 'image/jpeg',
        size: 100,
      };
      mockStorage.upload = vi.fn().mockResolvedValue(storedFile);

      const citizenP2003 = new Prisma.PrismaClientKnownRequestError(
        'Foreign key constraint failed on the field: `complaints_citizenId_fkey (index)`',
        {
          code: 'P2003',
          clientVersion: '5.22.0',
          meta: { field_name: 'complaints_citizenId_fkey (index)' },
        }
      );

      mockPrisma.$transaction = vi.fn().mockRejectedValue(citizenP2003);

      const service = new ComplaintService(mockStorage, mockPrisma);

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
      // No retry
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('should map P2003 on citizenId target array to 400 CITIZEN_NOT_FOUND', async () => {
      const citizenP2003 = new Prisma.PrismaClientKnownRequestError(
        'Foreign key constraint failed on target `citizenId`',
        {
          code: 'P2003',
          clientVersion: '5.22.0',
          meta: { target: ['citizenId'] },
        }
      );

      mockPrisma.$transaction = vi.fn().mockRejectedValue(citizenP2003);

      const service = new ComplaintService(mockStorage, mockPrisma);

      await expect(service.submitComplaint(sampleInput, sampleContext)).rejects.toMatchObject({
        statusCode: 400,
        code: 'CITIZEN_NOT_FOUND',
      });
    });

    it('should NOT map P2003 on unrelated foreign keys (e.g. departmentId) to 400; keeps generic 500', async () => {
      const unrelatedP2003 = new Prisma.PrismaClientKnownRequestError(
        'Foreign key constraint failed on `departmentId`',
        {
          code: 'P2003',
          clientVersion: '5.22.0',
          meta: { field_name: 'departmentId' },
        }
      );

      mockPrisma.$transaction = vi.fn().mockRejectedValue(unrelatedP2003);

      const service = new ComplaintService(mockStorage, mockPrisma);

      await expect(service.submitComplaint(sampleInput, sampleContext)).rejects.toMatchObject({
        statusCode: 500,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to record complaint in database',
      });
    });

    it('should NOT map generic P2003 without metadata to 400; keeps generic 500', async () => {
      const genericP2003 = new Prisma.PrismaClientKnownRequestError(
        'Foreign key constraint failed',
        {
          code: 'P2003',
          clientVersion: '5.22.0',
        }
      );

      mockPrisma.$transaction = vi.fn().mockRejectedValue(genericP2003);

      const service = new ComplaintService(mockStorage, mockPrisma);

      await expect(service.submitComplaint(sampleInput, sampleContext)).rejects.toMatchObject({
        statusCode: 500,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to record complaint in database',
      });
    });

    it('should not mask CITIZEN_NOT_FOUND error if storage cleanup fails during rollback', async () => {
      const storedFile: StoredFile = {
        url: '/uploads/photo.jpg',
        publicId: 'photo.jpg',
        filename: 'photo.jpg',
        originalName: 'photo.jpg',
        mimeType: 'image/jpeg',
        size: 100,
      };
      mockStorage.upload = vi.fn().mockResolvedValue(storedFile);
      mockStorage.delete = vi.fn().mockRejectedValue(new Error('Cleanup disk unlink error'));

      const citizenP2003 = new Prisma.PrismaClientKnownRequestError(
        'Foreign key constraint failed on citizenId',
        {
          code: 'P2003',
          clientVersion: '5.22.0',
          meta: { field_name: 'citizenId' },
        }
      );

      mockPrisma.$transaction = vi.fn().mockRejectedValue(citizenP2003);

      const service = new ComplaintService(mockStorage, mockPrisma);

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

      const service = new ComplaintService(mockStorage, mockPrisma);

      const result = await service.submitComplaint(sampleInput, {
        ...sampleContext,
        files: [{ buffer: Buffer.from('data'), originalname: 'photo.jpg', mimetype: 'image/jpeg' }],
      });

      // Submission still succeeds
      expect(result).toBeDefined();
      expect(result.id).toBe('cmp-uuid-1234');

      // Files were NOT cleaned up
      expect(mockStorage.delete).not.toHaveBeenCalled();
    });

    it('should omit sensitive fields and coordinates from audit log payload', async () => {
      const service = new ComplaintService(mockStorage, mockPrisma);

      await service.submitComplaint(sampleInput, sampleContext);

      expect(AuditService.log).toHaveBeenCalledWith({
        userId: sampleContext.citizenId,
        action: 'COMPLAINT_SUBMITTED',
        entity: 'Complaint',
        entityId: 'cmp-uuid-1234',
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
});

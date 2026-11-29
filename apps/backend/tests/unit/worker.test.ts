import { describe, it, expect, vi, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { ComplaintService } from '../../src/services/complaint.service.js';
import {
  ComplaintCategory,
  ComplaintStatus,
  SeverityLevel,
  MediaType,
} from '../../src/constants/status.js';
import { Role } from '../../src/constants/roles.js';
import { IStorageProvider, StoredFile } from '../../src/services/storage/storage.interface.js';
import { ValidationError, NotFoundError, ForbiddenError } from '../../src/utils/errors.js';
import { ComplaintModel, UserModel } from '../../src/models/index.js';

function createMockQuery(resolvedValue: any) {
  const query: any = {
    _resolvedValue: resolvedValue,
    populate: vi.fn().mockImplementation(() => query),
    sort: vi.fn().mockImplementation(() => query),
    skip: vi.fn().mockImplementation(() => query),
    limit: vi.fn().mockImplementation(() => query),
    select: vi.fn().mockImplementation(() => query),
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

vi.mock('../../src/models/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/models/index.js')>();
  return {
    ...actual,
    ComplaintModel: {
      find: vi.fn(),
      countDocuments: vi.fn(),
      findById: vi.fn(),
      findByIdAndUpdate: vi.fn(),
      findOneAndUpdate: vi.fn(),
    },
    UserModel: {
      findById: vi.fn(),
    },
    AuditLogModel: {
      create: vi.fn().mockResolvedValue({}),
    },
  };
});

describe('Worker Service Unit Tests — M5.1', () => {
  let mockStorage: IStorageProvider;
  let service: ComplaintService;

  const validWorkerId = new mongoose.Types.ObjectId().toString();
  const otherWorkerId = new mongoose.Types.ObjectId().toString();
  const validComplaintId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    vi.clearAllMocks();

    mockStorage = {
      upload: vi.fn().mockImplementation(async (file) => ({
        url: `/uploads/mock-${file.originalName}`,
        publicId: `mock-${file.originalName}`,
        filename: `mock-${file.originalName}`,
        originalName: file.originalName,
        mimeType: file.mimeType,
        size: file.buffer.length,
      } as StoredFile)),
      delete: vi.fn().mockResolvedValue(true),
    };

    service = new ComplaintService(mockStorage);
  });

  describe('listWorkerTasks', () => {
    it('should query MongoDB with active assignment elemMatch filter for the worker', async () => {
      const mockDocs = [
        {
          _id: new mongoose.Types.ObjectId(validComplaintId),
          trackingNumber: 'CF-20261129-TASK1',
          title: 'Broken Pothole',
          description: 'Deep road damage',
          category: ComplaintCategory.ROAD,
          severity: SeverityLevel.HIGH,
          status: ComplaintStatus.ASSIGNED,
          assignments: [
            {
              workerId: new mongoose.Types.ObjectId(validWorkerId),
              isActive: true,
              assignedAt: new Date(),
            },
          ],
          media: [],
          statusHistory: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];

      vi.mocked(ComplaintModel.find).mockReturnValue(createMockQuery(mockDocs) as any);
      vi.mocked(ComplaintModel.countDocuments).mockResolvedValue(1);

      const result = await service.listWorkerTasks(validWorkerId, {
        page: 1,
        limit: 10,
        status: ComplaintStatus.ASSIGNED,
      });

      expect(ComplaintModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          assignments: {
            $elemMatch: {
              workerId: new mongoose.Types.ObjectId(validWorkerId),
              isActive: true,
            },
          },
          status: ComplaintStatus.ASSIGNED,
        })
      );
      expect(result.total).toBe(1);
      expect(result.complaints.length).toBe(1);
      expect(result.complaints[0].trackingNumber).toBe('CF-20261129-TASK1');
      expect(result.complaints[0].assignment?.workerId).toBe(validWorkerId);
    });

    it('should throw ValidationError if workerId format is invalid', async () => {
      await expect(service.listWorkerTasks('not-a-valid-id', {})).rejects.toThrow(
        ValidationError
      );
    });

    it('should correctly build search and category filters', async () => {
      vi.mocked(ComplaintModel.find).mockReturnValue(createMockQuery([]) as any);
      vi.mocked(ComplaintModel.countDocuments).mockResolvedValue(0);

      await service.listWorkerTasks(validWorkerId, {
        category: ComplaintCategory.WATER_LEAKAGE,
        search: 'pipe leak',
      });

      expect(ComplaintModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          category: ComplaintCategory.WATER_LEAKAGE,
          $or: [
            { title: /pipe\ leak/i },
            { description: /pipe\ leak/i },
            { address: /pipe\ leak/i },
            { trackingNumber: /pipe\ leak/i },
          ],
        })
      );
    });
  });

  describe('uploadResolutionProof', () => {
    const validFile = {
      fieldname: 'proof',
      originalname: 'fixed-road.jpg',
      encoding: '7bit',
      mimetype: 'image/jpeg',
      buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
      size: 6,
    } as Express.Multer.File;

    it('should upload file and append RESOLUTION media to complaint in ASSIGNED status', async () => {
      const existingComplaint = {
        _id: new mongoose.Types.ObjectId(validComplaintId),
        id: validComplaintId,
        trackingNumber: 'CF-20261129-PROOF1',
        title: 'Street light repair',
        description: 'Bulb burned out',
        category: ComplaintCategory.ELECTRICITY,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.ASSIGNED,
        assignments: [
          {
            workerId: new mongoose.Types.ObjectId(validWorkerId),
            isActive: true,
            assignedAt: new Date(),
          },
        ],
        media: [],
        statusHistory: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(existingComplaint as any);
      vi.mocked(UserModel.findById).mockReturnValue({
        select: vi.fn().mockResolvedValue({ _id: validWorkerId, isActive: true }),
      } as any);

      const updatedDoc = {
        ...existingComplaint,
        media: [
          {
            _id: new mongoose.Types.ObjectId(),
            url: '/uploads/mock-fixed-road.jpg',
            publicId: 'mock-fixed-road.jpg',
            mediaType: MediaType.RESOLUTION,
            mimeType: 'image/jpeg',
            sizeBytes: 6,
            uploadedById: new mongoose.Types.ObjectId(validWorkerId),
            createdAt: new Date(),
          },
        ],
      };

      vi.mocked(ComplaintModel.findByIdAndUpdate).mockResolvedValue(updatedDoc as any);

      const result = await service.uploadResolutionProof(validComplaintId, validFile, {
        workerId: validWorkerId,
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
      });

      expect(mockStorage.upload).toHaveBeenCalledWith({
        buffer: validFile.buffer,
        originalName: validFile.originalname,
        mimeType: validFile.mimetype,
      });

      expect(ComplaintModel.findByIdAndUpdate).toHaveBeenCalledWith(
        validComplaintId,
        expect.objectContaining({
          $push: {
            media: expect.objectContaining({
              mediaType: MediaType.RESOLUTION,
              uploadedById: expect.any(mongoose.Types.ObjectId),
            }),
          },
        }),
        { returnDocument: 'after' }
      );

      expect(result.proof.mediaType).toBe(MediaType.RESOLUTION);
      expect(result.proof.uploadedById).toBe(validWorkerId);
      expect(result.proof.sizeBytes).toBe(6);
    });

    it('should reject proof upload if complaint is not in ASSIGNED or IN_PROGRESS status', async () => {
      const resolvedComplaint = {
        _id: new mongoose.Types.ObjectId(validComplaintId),
        status: ComplaintStatus.RESOLVED,
        assignments: [
          {
            workerId: new mongoose.Types.ObjectId(validWorkerId),
            isActive: true,
          },
        ],
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(resolvedComplaint as any);

      await expect(
        service.uploadResolutionProof(validComplaintId, validFile, {
          workerId: validWorkerId,
        })
      ).rejects.toThrow(ValidationError);
    });

    it('should reject proof upload if worker is not assigned to the complaint', async () => {
      const assignedToOther = {
        _id: new mongoose.Types.ObjectId(validComplaintId),
        status: ComplaintStatus.IN_PROGRESS,
        assignments: [
          {
            workerId: new mongoose.Types.ObjectId(otherWorkerId),
            isActive: true,
          },
        ],
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(assignedToOther as any);

      await expect(
        service.uploadResolutionProof(validComplaintId, validFile, {
          workerId: validWorkerId,
        })
      ).rejects.toThrow(ForbiddenError);
    });

    it('should reject proof upload if worker assignment is inactive', async () => {
      const inactiveAssignment = {
        _id: new mongoose.Types.ObjectId(validComplaintId),
        status: ComplaintStatus.ASSIGNED,
        assignments: [
          {
            workerId: new mongoose.Types.ObjectId(validWorkerId),
            isActive: false,
          },
        ],
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(inactiveAssignment as any);

      await expect(
        service.uploadResolutionProof(validComplaintId, validFile, {
          workerId: validWorkerId,
        })
      ).rejects.toThrow(ForbiddenError);
    });

    it('should reject proof upload if worker account itself is inactive', async () => {
      const existingComplaint = {
        _id: new mongoose.Types.ObjectId(validComplaintId),
        status: ComplaintStatus.ASSIGNED,
        assignments: [
          {
            workerId: new mongoose.Types.ObjectId(validWorkerId),
            isActive: true,
          },
        ],
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(existingComplaint as any);
      vi.mocked(UserModel.findById).mockReturnValue({
        select: vi.fn().mockResolvedValue({ _id: validWorkerId, isActive: false }),
      } as any);

      await expect(
        service.uploadResolutionProof(validComplaintId, validFile, {
          workerId: validWorkerId,
        })
      ).rejects.toThrow(ForbiddenError);
    });

    it('should delete uploaded file if database update fails', async () => {
      const existingComplaint = {
        _id: new mongoose.Types.ObjectId(validComplaintId),
        status: ComplaintStatus.ASSIGNED,
        assignments: [
          {
            workerId: new mongoose.Types.ObjectId(validWorkerId),
            isActive: true,
          },
        ],
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(existingComplaint as any);
      vi.mocked(UserModel.findById).mockReturnValue({
        select: vi.fn().mockResolvedValue({ _id: validWorkerId, isActive: true }),
      } as any);

      vi.mocked(ComplaintModel.findByIdAndUpdate).mockRejectedValue(
        new Error('Database disk error')
      );

      await expect(
        service.uploadResolutionProof(validComplaintId, validFile, {
          workerId: validWorkerId,
        })
      ).rejects.toThrow('Database disk error');

      expect(mockStorage.delete).toHaveBeenCalledWith('mock-fixed-road.jpg');
    });
  });

  describe('updateComplaintStatus — Resolution Proof Enforcement', () => {
    it('should reject transition to RESOLVED if no RESOLUTION or AFTER proof exists in media', async () => {
      const complaintWithoutProof = {
        _id: new mongoose.Types.ObjectId(validComplaintId),
        id: validComplaintId,
        status: ComplaintStatus.IN_PROGRESS,
        media: [
          {
            _id: new mongoose.Types.ObjectId(),
            mediaType: MediaType.INITIAL,
            url: '/uploads/initial.jpg',
          },
        ],
        assignments: [
          {
            workerId: new mongoose.Types.ObjectId(validWorkerId),
            isActive: true,
          },
        ],
        save: vi.fn(),
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(complaintWithoutProof as any);

      await expect(
        service.updateComplaintStatus(validComplaintId, ComplaintStatus.RESOLVED, {
          actorId: validWorkerId,
          actorRole: Role.WORKER,
        })
      ).rejects.toThrow(ValidationError);
    });

    it('should allow transition to RESOLVED when resolution proof exists in media', async () => {
      const complaintWithProof = {
        _id: new mongoose.Types.ObjectId(validComplaintId),
        id: validComplaintId,
        trackingNumber: 'CF-20261129-RESOLV1',
        title: 'Water pipe fixed',
        description: 'Fixed and welded',
        category: ComplaintCategory.WATER,
        severity: SeverityLevel.HIGH,
        status: ComplaintStatus.IN_PROGRESS,
        media: [
          {
            _id: new mongoose.Types.ObjectId(),
            mediaType: MediaType.RESOLUTION,
            url: '/uploads/proof.jpg',
          },
        ],
        statusHistory: [],
        assignments: [
          {
            workerId: new mongoose.Types.ObjectId(validWorkerId),
            isActive: true,
          },
        ],
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const resolvedComplaintDoc = {
        ...complaintWithProof,
        status: ComplaintStatus.RESOLVED,
        statusHistory: [
          {
            fromStatus: ComplaintStatus.IN_PROGRESS,
            toStatus: ComplaintStatus.RESOLVED,
            changedById: new mongoose.Types.ObjectId(validWorkerId),
            createdAt: new Date(),
          },
        ],
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(complaintWithProof as any);
      vi.mocked(ComplaintModel.findOneAndUpdate).mockResolvedValue(resolvedComplaintDoc as any);

      const result = await service.updateComplaintStatus(
        validComplaintId,
        ComplaintStatus.RESOLVED,
        {
          actorId: validWorkerId,
          actorRole: Role.WORKER,
          comment: 'Repaired successfully',
        }
      );

      expect(result.status).toBe(ComplaintStatus.RESOLVED);
      expect(ComplaintModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: validComplaintId,
          status: ComplaintStatus.IN_PROGRESS,
          'media.mediaType': { $in: [MediaType.RESOLUTION, MediaType.AFTER] },
        }),
        expect.anything(),
        expect.anything()
      );
    });

    it('should allow transition between non-RESOLVED states without proof requirement', async () => {
      const complaintAssigned = {
        _id: new mongoose.Types.ObjectId(validComplaintId),
        id: validComplaintId,
        trackingNumber: 'CF-20261129-START1',
        title: 'Road debris',
        description: 'Debris on road',
        category: ComplaintCategory.ROAD,
        severity: SeverityLevel.LOW,
        status: ComplaintStatus.ASSIGNED,
        media: [],
        statusHistory: [],
        assignments: [
          {
            workerId: new mongoose.Types.ObjectId(validWorkerId),
            isActive: true,
          },
        ],
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const inProgressDoc = {
        ...complaintAssigned,
        status: ComplaintStatus.IN_PROGRESS,
      };

      vi.mocked(ComplaintModel.findById).mockResolvedValue(complaintAssigned as any);
      vi.mocked(ComplaintModel.findOneAndUpdate).mockResolvedValue(inProgressDoc as any);

      const result = await service.updateComplaintStatus(
        validComplaintId,
        ComplaintStatus.IN_PROGRESS,
        {
          actorId: validWorkerId,
          actorRole: Role.WORKER,
        }
      );

      expect(result.status).toBe(ComplaintStatus.IN_PROGRESS);
    });
  });
});

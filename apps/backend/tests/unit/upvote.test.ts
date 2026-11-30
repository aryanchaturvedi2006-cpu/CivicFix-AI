import { describe, it, expect, vi, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { ComplaintService } from '../../src/services/complaint.service.js';
import {
  ComplaintCategory,
  ComplaintStatus,
  SeverityLevel,
} from '../../src/constants/status.js';
import { Role } from '../../src/constants/roles.js';
import { calculateHaversineDistance } from '../../src/utils/geo.util.js';
import {
  ValidationError,
  NotFoundError,
  ForbiddenError,
  ConflictError,
} from '../../src/utils/errors.js';
import { ComplaintModel, UserModel, UpvoteModel } from '../../src/models/index.js';

vi.mock('../../src/models/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/models/index.js')>();
  return {
    ...actual,
    ComplaintModel: {
      find: vi.fn(),
      findById: vi.fn(),
      findByIdAndUpdate: vi.fn(),
      findOneAndUpdate: vi.fn(),
      create: vi.fn(),
    },
    UserModel: {
      findById: vi.fn(),
    },
    UpvoteModel: {
      create: vi.fn(),
    },
    AuditLogModel: {
      create: vi.fn().mockResolvedValue({}),
    },
  };
});

describe('Upvote & Duplicate Detection Unit Tests — M5.2', () => {
  let service: ComplaintService;

  const validCitizenId = new mongoose.Types.ObjectId().toString();
  const otherCitizenId = new mongoose.Types.ObjectId().toString();
  const validComplaintId = new mongoose.Types.ObjectId().toString();
  const primaryComplaintId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    vi.clearAllMocks();
    service = new ComplaintService();
  });

  describe('Haversine Distance Calculation (geo.util.ts)', () => {
    it('1. should return 0 for identical coordinates', () => {
      const distance = calculateHaversineDistance(12.9716, 77.5946, 12.9716, 77.5946);
      expect(distance).toBe(0);
    });

    it('2. should calculate accurate distances for nearby coordinates', () => {
      // 100 meters north approximately at 12.9716 degrees latitude (1 deg lat ~= 111,139m)
      // 0.00089932 degrees ~= 100 meters
      const lat1 = 12.9716;
      const lon1 = 77.5946;
      const lat2 = 12.9716 + 0.00089932;
      const lon2 = 77.5946;

      const distance = calculateHaversineDistance(lat1, lon1, lat2, lon2);
      expect(Math.round(distance)).toBe(100);
    });

    it('3. should correctly distinguish points within 95m versus 105m boundary', () => {
      const lat1 = 12.9716;
      const lon1 = 77.5946;

      // 95m north
      const latWithin = lat1 + 0.000854;
      const distWithin = calculateHaversineDistance(lat1, lon1, latWithin, lon1);
      expect(distWithin).toBeLessThanOrEqual(100);

      // 105m north
      const latBeyond = lat1 + 0.000945;
      const distBeyond = calculateHaversineDistance(lat1, lon1, latBeyond, lon1);
      expect(distBeyond).toBeGreaterThan(100);
    });
  });

  describe('findDuplicateCandidate', () => {
    it('4. should match candidate with same category within 100m and within 7 days', async () => {
      const existingCandidate = {
        _id: new mongoose.Types.ObjectId(primaryComplaintId),
        trackingNumber: 'CF-20261129-PRIMARY1',
        title: 'Water pipe leak on corner',
        category: ComplaintCategory.WATER_LEAKAGE,
        latitude: 12.9716,
        longitude: 77.5946,
        status: ComplaintStatus.SUBMITTED,
        isDuplicate: false,
        createdAt: new Date(),
      };

      const mockQuery: any = {
        sort: vi.fn().mockReturnThis(),
        limit: vi.fn().mockResolvedValue([existingCandidate]),
      };
      vi.mocked(ComplaintModel.find).mockReturnValue(mockQuery);

      const result = await service.findDuplicateCandidate(
        {
          category: ComplaintCategory.WATER_LEAKAGE,
          latitude: 12.9716 + 0.0004, // ~44 meters
          longitude: 77.5946,
        },
        100,
        7
      );

      expect(result).not.toBeNull();
      expect(result._id.toString()).toBe(primaryComplaintId);
    });

    it('5. should reject candidate if distance exceeds configured radius (e.g. 105m)', async () => {
      const distantCandidate = {
        _id: new mongoose.Types.ObjectId(),
        category: ComplaintCategory.WATER_LEAKAGE,
        latitude: 12.9716 + 0.001, // ~111 meters
        longitude: 77.5946,
        status: ComplaintStatus.SUBMITTED,
        isDuplicate: false,
        createdAt: new Date(),
      };

      const mockQuery: any = {
        sort: vi.fn().mockReturnThis(),
        limit: vi.fn().mockResolvedValue([distantCandidate]),
      };
      vi.mocked(ComplaintModel.find).mockReturnValue(mockQuery);

      const result = await service.findDuplicateCandidate(
        {
          category: ComplaintCategory.WATER_LEAKAGE,
          latitude: 12.9716,
          longitude: 77.5946,
        },
        100,
        7
      );

      expect(result).toBeNull();
    });

    it('6. should avoid duplicate chaining by resolving candidate duplicate to root primary', async () => {
      const rootPrimaryDoc = {
        _id: new mongoose.Types.ObjectId(primaryComplaintId),
        trackingNumber: 'CF-20261129-ROOT',
        category: ComplaintCategory.ROAD_DAMAGE,
        isDuplicate: false,
        status: ComplaintStatus.IN_PROGRESS,
      };

      const chainedDuplicate = {
        _id: new mongoose.Types.ObjectId(),
        category: ComplaintCategory.ROAD_DAMAGE,
        latitude: 12.9716,
        longitude: 77.5946,
        isDuplicate: true,
        primaryComplaintId: rootPrimaryDoc._id,
        status: ComplaintStatus.SUBMITTED,
        createdAt: new Date(),
      };

      const mockQuery: any = {
        sort: vi.fn().mockReturnThis(),
        limit: vi.fn().mockResolvedValue([chainedDuplicate]),
      };
      vi.mocked(ComplaintModel.find).mockReturnValue(mockQuery);
      vi.mocked(ComplaintModel.findById).mockResolvedValue(rootPrimaryDoc as any);

      const result = await service.findDuplicateCandidate(
        {
          category: ComplaintCategory.ROAD_DAMAGE,
          latitude: 12.9716,
          longitude: 77.5946,
        },
        100,
        7
      );

      expect(result).not.toBeNull();
      expect(result._id.toString()).toBe(primaryComplaintId);
      expect(result.isDuplicate).toBe(false);
    });
  });

  describe('upvoteComplaint', () => {
    it('7. should successfully upvote complaint and increment upvoteCount by 1', async () => {
      const activeCitizen = {
        _id: new mongoose.Types.ObjectId(validCitizenId),
        role: Role.CITIZEN,
        isActive: true,
      };

      const existingComplaint = {
        _id: new mongoose.Types.ObjectId(validComplaintId),
        title: 'Dangerous Pothole',
        category: ComplaintCategory.ROAD_DAMAGE,
        upvoteCount: 3,
        status: ComplaintStatus.IN_PROGRESS,
        trackingNumber: 'CF-20261129-UPV01',
      };

      const updatedComplaint = {
        ...existingComplaint,
        upvoteCount: 4,
      };

      vi.mocked(UserModel.findById).mockResolvedValue(activeCitizen as any);
      vi.mocked(ComplaintModel.findById).mockResolvedValue(existingComplaint as any);
      vi.mocked(UpvoteModel.create).mockResolvedValue([{}] as any);
      vi.mocked(ComplaintModel.findByIdAndUpdate).mockResolvedValue(updatedComplaint as any);

      const result = await service.upvoteComplaint(validComplaintId, validCitizenId);

      expect(UpvoteModel.create).toHaveBeenCalledWith({
        complaintId: expect.any(mongoose.Types.ObjectId),
        citizenId: expect.any(mongoose.Types.ObjectId),
      });

      expect(ComplaintModel.findByIdAndUpdate).toHaveBeenCalledWith(
        expect.any(mongoose.Types.ObjectId),
        { $inc: { upvoteCount: 1, priorityScore: 1.5 } },
        expect.anything()
      );

      expect(result.upvoteCount).toBe(4);
    });

    it('8. should reject duplicate upvote with ConflictError ALREADY_UPVOTED on unique key error 11000', async () => {
      const activeCitizen = {
        _id: new mongoose.Types.ObjectId(validCitizenId),
        role: Role.CITIZEN,
        isActive: true,
      };

      const existingComplaint = {
        _id: new mongoose.Types.ObjectId(validComplaintId),
      };

      vi.mocked(UserModel.findById).mockResolvedValue(activeCitizen as any);
      vi.mocked(ComplaintModel.findById).mockResolvedValue(existingComplaint as any);

      const duplicateKeyError = new Error('E11000 duplicate key error');
      (duplicateKeyError as any).code = 11000;
      vi.mocked(UpvoteModel.create).mockRejectedValue(duplicateKeyError);

      await expect(
        service.upvoteComplaint(validComplaintId, validCitizenId)
      ).rejects.toThrow(ConflictError);

      await expect(
        service.upvoteComplaint(validComplaintId, validCitizenId)
      ).rejects.toMatchObject({
        statusCode: 409,
        code: 'ALREADY_UPVOTED',
      });
    });

    it('9. should reject upvote from non-citizen role (e.g. WORKER) with ForbiddenError', async () => {
      const workerUser = {
        _id: new mongoose.Types.ObjectId(validCitizenId),
        role: Role.WORKER,
        isActive: true,
      };

      vi.mocked(UserModel.findById).mockResolvedValue(workerUser as any);

      await expect(
        service.upvoteComplaint(validComplaintId, validCitizenId)
      ).rejects.toThrow(ForbiddenError);
    });

    it('10. should reject upvote from inactive citizen account with ForbiddenError', async () => {
      const inactiveCitizen = {
        _id: new mongoose.Types.ObjectId(validCitizenId),
        role: Role.CITIZEN,
        isActive: false,
      };

      vi.mocked(UserModel.findById).mockResolvedValue(inactiveCitizen as any);

      await expect(
        service.upvoteComplaint(validComplaintId, validCitizenId)
      ).rejects.toThrow(ForbiddenError);
    });

    it('11. should reject upvote if complaint does not exist with NotFoundError', async () => {
      const activeCitizen = {
        _id: new mongoose.Types.ObjectId(validCitizenId),
        role: Role.CITIZEN,
        isActive: true,
      };

      vi.mocked(UserModel.findById).mockResolvedValue(activeCitizen as any);
      vi.mocked(ComplaintModel.findById).mockResolvedValue(null);

      await expect(
        service.upvoteComplaint(validComplaintId, validCitizenId)
      ).rejects.toThrow(NotFoundError);
    });

    it('12. should reject invalid complaint ID format with ValidationError', async () => {
      await expect(
        service.upvoteComplaint('not-a-valid-object-id', validCitizenId)
      ).rejects.toThrow(ValidationError);
    });
  });
});

import { describe, it, expect, vi, beforeEach, afterAll, beforeAll } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { createApp } from '../../src/app.js';
import { Role } from '../../src/constants/roles.js';
import {
  ComplaintCategory,
  ComplaintStatus,
  SeverityLevel,
} from '../../src/constants/status.js';
import { TokenService } from '../../src/services/token.service.js';
import { ComplaintController } from '../../src/controllers/complaint.controller.js';
import { UserModel, ComplaintModel, UpvoteModel } from '../../src/models/index.js';
import { ConflictError, NotFoundError } from '../../src/utils/errors.js';

vi.mock('../../src/models/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/models/index.js')>();
  return {
    ...actual,
    UserModel: {
      ...actual.UserModel,
      findById: vi.fn(),
    },
    ComplaintModel: {
      ...actual.ComplaintModel,
      findById: vi.fn(),
      find: vi.fn(),
      create: vi.fn(),
      findByIdAndUpdate: vi.fn(),
      findOneAndUpdate: vi.fn(),
    },
    UpvoteModel: {
      ...actual.UpvoteModel,
      create: vi.fn(),
    },
    AuditLogModel: {
      ...actual.AuditLogModel,
      create: vi.fn().mockResolvedValue({}),
    },
  };
});

describe('Upvote & Auto-Duplicate Detection HTTP Integration Tests — M5.2', () => {
  const app = createApp();

  const citizen1Id = new mongoose.Types.ObjectId().toString();
  const citizen2Id = new mongoose.Types.ObjectId().toString();
  const workerId = new mongoose.Types.ObjectId().toString();
  const authorityId = new mongoose.Types.ObjectId().toString();
  const adminId = new mongoose.Types.ObjectId().toString();
  const inactiveCitizenId = new mongoose.Types.ObjectId().toString();
  const validComplaintId = new mongoose.Types.ObjectId().toString();
  const primaryComplaintId = new mongoose.Types.ObjectId().toString();

  function getAccessToken(
    userId: string,
    role: Role,
    departmentId: string | null = null
  ): string {
    return TokenService.generateAccessToken({
      sub: userId,
      email: `${userId}@example.com`,
      role,
      fullName: `Test ${role}`,
      departmentId,
    });
  }

  beforeAll(() => {
    ComplaintController.setService(null);
  });

  afterAll(() => {
    ComplaintController.setService(null);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    ComplaintController.setService(null);

    vi.mocked(UserModel.findById).mockImplementation((id: any) => {
      const idStr = id?.toString ? id.toString() : String(id);
      if (idStr === inactiveCitizenId) {
        return Promise.resolve({
          _id: new mongoose.Types.ObjectId(inactiveCitizenId),
          fullName: 'Inactive Citizen',
          role: Role.CITIZEN,
          isActive: false,
        } as any);
      }
      return Promise.resolve({
        _id: new mongoose.Types.ObjectId(idStr),
        fullName: 'Active User',
        role:
          idStr === workerId
            ? Role.WORKER
            : idStr === authorityId
            ? Role.AUTHORITY
            : idStr === adminId
            ? Role.ADMIN
            : Role.CITIZEN,
        isActive: true,
      } as any);
    });
  });

  describe('POST /api/v1/complaints/:id/upvote', () => {
    it('1. should allow active CITIZEN to upvote a complaint and return 200 OK', async () => {
      const mockResult = {
        id: validComplaintId,
        trackingNumber: 'CF-20261129-UP01',
        title: 'Dangerous open manhole',
        category: ComplaintCategory.DRAINAGE,
        upvoteCount: 5,
        status: ComplaintStatus.IN_PROGRESS,
      };

      const mockService = {
        upvoteComplaint: vi.fn().mockResolvedValue(mockResult),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(citizen1Id, Role.CITIZEN);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/upvote`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.upvoteCount).toBe(5);
      expect(mockService.upvoteComplaint).toHaveBeenCalledWith(validComplaintId, citizen1Id);
    });

    it('2. should return 409 Conflict when citizen has already upvoted the complaint', async () => {
      const mockService = {
        upvoteComplaint: vi
          .fn()
          .mockRejectedValue(
            new ConflictError('You have already upvoted this complaint', 'ALREADY_UPVOTED')
          ),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(citizen1Id, Role.CITIZEN);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/upvote`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(409);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('ALREADY_UPVOTED');
    });

    it('3. should reject non-citizen role WORKER with 403 Forbidden', async () => {
      const token = getAccessToken(workerId, Role.WORKER);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/upvote`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('4. should reject non-citizen role AUTHORITY with 403 Forbidden', async () => {
      const token = getAccessToken(authorityId, Role.AUTHORITY);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/upvote`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('5. should reject non-citizen role ADMIN with 403 Forbidden', async () => {
      const token = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/upvote`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('6. should reject unauthenticated request with 401 Unauthorized', async () => {
      const res = await request(app).post(`/api/v1/complaints/${validComplaintId}/upvote`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('7. should reject inactive citizen account with 403 Forbidden', async () => {
      const token = getAccessToken(inactiveCitizenId, Role.CITIZEN);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/upvote`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ACCOUNT_DEACTIVATED');
    });

    it('8. should reject invalid complaint ID format with 400 Bad Request', async () => {
      const token = getAccessToken(citizen1Id, Role.CITIZEN);
      const res = await request(app)
        .post('/api/v1/complaints/invalid-hex-id/upvote')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('9. should return 404 Not Found when complaint does not exist', async () => {
      const mockService = {
        upvoteComplaint: vi
          .fn()
          .mockRejectedValue(
            new NotFoundError(`Complaint with ID '${validComplaintId}' not found`, 'COMPLAINT_NOT_FOUND')
          ),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(citizen1Id, Role.CITIZEN);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/upvote`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('COMPLAINT_NOT_FOUND');
    });

    it('10. should ignore arbitrary upvote count in request body and increment via service', async () => {
      const mockService = {
        upvoteComplaint: vi.fn().mockResolvedValue({
          id: validComplaintId,
          upvoteCount: 1,
        }),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(citizen1Id, Role.CITIZEN);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/upvote`)
        .set('Authorization', `Bearer ${token}`)
        .send({ upvoteCount: 999 }); // Client attempting arbitrary count injection

      expect(res.status).toBe(200);
      // Service called only with complaintId and citizenId; arbitrary count ignored
      expect(mockService.upvoteComplaint).toHaveBeenCalledWith(validComplaintId, citizen1Id);
    });
  });

  describe('Automatic Duplicate Detection on Complaint Submission', () => {
    it('11. should link duplicate and return primary complaint info when duplicate candidate exists', async () => {
      const mockResult = {
        id: validComplaintId,
        trackingNumber: 'CF-20261129-DUP01',
        title: 'Broken water pipe near bus stop',
        description: 'Large puddle formed from leak',
        category: ComplaintCategory.WATER_LEAKAGE,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.SUBMITTED,
        latitude: 12.9716,
        longitude: 77.5946,
        isDuplicate: true,
        primaryComplaintId,
        primaryComplaint: {
          id: primaryComplaintId,
          trackingNumber: 'CF-20261129-PRIM01',
          title: 'Main pipeline burst',
          category: ComplaintCategory.WATER_LEAKAGE,
          upvoteCount: 4,
        },
      };

      const mockService = {
        submitComplaint: vi.fn().mockResolvedValue(mockResult),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(citizen2Id, Role.CITIZEN);
      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${token}`)
        .field('title', 'Broken water pipe near bus stop')
        .field('description', 'Large puddle formed from leak at 5th cross road')
        .field('category', ComplaintCategory.WATER_LEAKAGE)
        .field('latitude', '12.9716')
        .field('longitude', '77.5946');

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.isDuplicate).toBe(true);
      expect(res.body.data.primaryComplaintId).toBe(primaryComplaintId);
      expect(res.body.data.primaryComplaint).toBeDefined();
      expect(res.body.data.primaryComplaint.trackingNumber).toBe('CF-20261129-PRIM01');
      expect(mockService.submitComplaint).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ autoDetectDuplicates: false })
      );
    });
  });
});

import { describe, it, expect, vi, beforeEach, afterAll, beforeAll } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { createApp } from '../../src/app.js';
import { Role } from '../../src/constants/roles.js';
import {
  ComplaintCategory,
  ComplaintStatus,
  SeverityLevel,
  MediaType,
} from '../../src/constants/status.js';
import { TokenService } from '../../src/services/token.service.js';
import { WorkerController } from '../../src/controllers/worker.controller.js';
import { ComplaintController } from '../../src/controllers/complaint.controller.js';
import { UserModel, ComplaintModel } from '../../src/models/index.js';
import { ValidationError, ForbiddenError, NotFoundError } from '../../src/utils/errors.js';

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
    },
    AuditLogModel: {
      ...actual.AuditLogModel,
      create: vi.fn().mockResolvedValue({}),
    },
  };
});

describe('Worker APIs & Resolution Proof Integration Tests — M5.1', () => {
  const app = createApp();

  const worker1Id = new mongoose.Types.ObjectId().toString();
  const worker2Id = new mongoose.Types.ObjectId().toString();
  const citizenId = new mongoose.Types.ObjectId().toString();
  const authorityId = new mongoose.Types.ObjectId().toString();
  const adminId = new mongoose.Types.ObjectId().toString();
  const inactiveWorkerId = new mongoose.Types.ObjectId().toString();
  const deptId = new mongoose.Types.ObjectId().toString();
  const validComplaintId = new mongoose.Types.ObjectId().toString();

  const validJpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x01, 0x00, 0x60, 0x00, 0x60, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43,
  ]);

  const validPng = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  ]);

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
    WorkerController.setService(null);
    ComplaintController.setService(null);
  });

  afterAll(() => {
    WorkerController.setService(null);
    ComplaintController.setService(null);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    WorkerController.setService(null);
    ComplaintController.setService(null);

    vi.mocked(UserModel.findById).mockImplementation((id: any) => {
      const idStr = id?.toString ? id.toString() : String(id);
      if (idStr === inactiveWorkerId) {
        return Promise.resolve({
          _id: new mongoose.Types.ObjectId(inactiveWorkerId),
          fullName: 'Inactive Worker',
          role: Role.WORKER,
          isActive: false,
        } as any);
      }
      return Promise.resolve({
        _id: new mongoose.Types.ObjectId(idStr),
        fullName: 'Active User',
        role: idStr === worker1Id || idStr === worker2Id ? Role.WORKER : Role.CITIZEN,
        isActive: true,
      } as any);
    });
  });

  describe('GET /api/v1/worker/tasks', () => {
    it('1. should allow active WORKER to retrieve assigned tasks with pagination metadata', async () => {
      const mockTasks = [
        {
          id: validComplaintId,
          trackingNumber: 'CF-20261129-WRK01',
          title: 'Water main rupture',
          description: 'Water spraying into street',
          category: ComplaintCategory.WATER_LEAKAGE,
          severity: SeverityLevel.HIGH,
          status: ComplaintStatus.ASSIGNED,
          location: { type: 'Point', coordinates: [77.5946, 12.9716] },
          latitude: 12.9716,
          longitude: 77.5946,
          address: '4th Block, Koramangala',
          wardNumber: 'Ward 151',
          slaDeadline: new Date(),
          slaBreached: false,
          isEscalated: false,
          escalationLevel: null,
          assignment: {
            workerId: worker1Id,
            assignedAt: new Date(),
            notes: 'Dispatch immediately',
            assignedById: authorityId,
          },
          media: [],
          statusHistory: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ];

      const mockService = {
        listWorkerTasks: vi.fn().mockResolvedValue({
          complaints: mockTasks,
          total: 1,
          page: 1,
          limit: 10,
        }),
      };
      WorkerController.setService(mockService as any);

      const token = getAccessToken(worker1Id, Role.WORKER, deptId);
      const res = await request(app)
        .get('/api/v1/worker/tasks')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].trackingNumber).toBe('CF-20261129-WRK01');
      expect(res.body.meta).toEqual({
        page: 1,
        limit: 10,
        total: 1,
        totalPages: 1,
      });
      expect(mockService.listWorkerTasks).toHaveBeenCalledWith(worker1Id, expect.anything());
    });

    it('2. should pass query filters (status, category, severity, dates, search) to service', async () => {
      const mockService = {
        listWorkerTasks: vi.fn().mockResolvedValue({
          complaints: [],
          total: 0,
          page: 2,
          limit: 5,
        }),
      };
      WorkerController.setService(mockService as any);

      const token = getAccessToken(worker1Id, Role.WORKER);
      const res = await request(app)
        .get(
          '/api/v1/worker/tasks?page=2&limit=5&status=IN_PROGRESS&category=ROAD_DAMAGE&severity=HIGH&search=pothole'
        )
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(mockService.listWorkerTasks).toHaveBeenCalledWith(
        worker1Id,
        expect.objectContaining({
          page: 2,
          limit: 5,
          status: ComplaintStatus.IN_PROGRESS,
          category: ComplaintCategory.ROAD_DAMAGE,
          severity: SeverityLevel.HIGH,
          search: 'pothole',
        })
      );
    });

    it('3. should reject CITIZEN role with 403 Forbidden', async () => {
      const token = getAccessToken(citizenId, Role.CITIZEN);
      const res = await request(app)
        .get('/api/v1/worker/tasks')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('4. should reject AUTHORITY role with 403 Forbidden', async () => {
      const token = getAccessToken(authorityId, Role.AUTHORITY, deptId);
      const res = await request(app)
        .get('/api/v1/worker/tasks')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('5. should reject ADMIN role with 403 Forbidden', async () => {
      const token = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/worker/tasks')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('6. should reject unauthenticated request with 401 Unauthorized', async () => {
      const res = await request(app).get('/api/v1/worker/tasks');

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('7. should reject inactive worker account with 403 Forbidden', async () => {
      const token = getAccessToken(inactiveWorkerId, Role.WORKER);
      const res = await request(app)
        .get('/api/v1/worker/tasks')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ACCOUNT_DEACTIVATED');
    });

    it('8. should reject invalid date range where from is after to with 400 Bad Request', async () => {
      const token = getAccessToken(worker1Id, Role.WORKER);
      const res = await request(app)
        .get('/api/v1/worker/tasks?from=2026-11-20&to=2026-11-10')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('POST /api/v1/complaints/:id/proof', () => {
    it('9. should upload resolution proof successfully for assigned worker (field "proof")', async () => {
      const mockResult = {
        complaint: {
          id: validComplaintId,
          trackingNumber: 'CF-20261129-WRK01',
          status: ComplaintStatus.IN_PROGRESS,
          media: [
            {
              id: 'media-proof-1',
              url: '/uploads/proof-resolved.jpg',
              publicId: 'proof-resolved.jpg',
              mediaType: MediaType.RESOLUTION,
              mimeType: 'image/jpeg',
              sizeBytes: validJpeg.length,
              uploadedById: worker1Id,
              createdAt: new Date(),
            },
          ],
        },
        proof: {
          id: 'media-proof-1',
          url: '/uploads/proof-resolved.jpg',
          publicId: 'proof-resolved.jpg',
          mediaType: MediaType.RESOLUTION,
          mimeType: 'image/jpeg',
          sizeBytes: validJpeg.length,
          uploadedById: worker1Id,
          createdAt: new Date(),
        },
      };

      const mockService = {
        uploadResolutionProof: vi.fn().mockResolvedValue(mockResult),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(worker1Id, Role.WORKER);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/proof`)
        .set('Authorization', `Bearer ${token}`)
        .attach('proof', validJpeg, 'resolved.jpg');

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.proof.mediaType).toBe(MediaType.RESOLUTION);
      expect(res.body.data.proof.uploadedById).toBe(worker1Id);
      expect(mockService.uploadResolutionProof).toHaveBeenCalledWith(
        validComplaintId,
        expect.anything(),
        expect.objectContaining({ workerId: worker1Id })
      );
    });

    it('10. should accept file uploaded with alternative field name "image"', async () => {
      const mockService = {
        uploadResolutionProof: vi.fn().mockResolvedValue({
          complaint: { id: validComplaintId },
          proof: { mediaType: MediaType.RESOLUTION },
        }),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(worker1Id, Role.WORKER);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/proof`)
        .set('Authorization', `Bearer ${token}`)
        .attach('image', validPng, 'resolved.png');

      expect(res.status).toBe(201);
      expect(mockService.uploadResolutionProof).toHaveBeenCalled();
    });

    it('11. should reject request with missing proof file with 400 Bad Request', async () => {
      const token = getAccessToken(worker1Id, Role.WORKER);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/proof`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('PROOF_IMAGE_REQUIRED');
    });

    it('12. should reject fake image / invalid magic bytes with 400 Bad Request', async () => {
      const fakeImage = Buffer.from('NOT AN IMAGE FILE CONTENT');
      const token = getAccessToken(worker1Id, Role.WORKER);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/proof`)
        .set('Authorization', `Bearer ${token}`)
        .attach('proof', fakeImage, 'fake.jpg');

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('13. should reject files exceeding 5MB limit with 400 Bad Request', async () => {
      const oversizedBuffer = Buffer.alloc(5 * 1024 * 1024 + 1024);
      // Valid JPEG header
      validJpeg.copy(oversizedBuffer, 0, 0, 24);

      const token = getAccessToken(worker1Id, Role.WORKER);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/proof`)
        .set('Authorization', `Bearer ${token}`)
        .attach('proof', oversizedBuffer, 'oversized.jpg');

      expect(res.status).toBe(400);
    });

    it('14. should reject unassigned worker with 403 Forbidden', async () => {
      const mockService = {
        uploadResolutionProof: vi
          .fn()
          .mockRejectedValue(
            new ForbiddenError(
              'Access denied. You are not assigned to this complaint.',
              'FORBIDDEN'
            )
          ),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(worker2Id, Role.WORKER);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/proof`)
        .set('Authorization', `Bearer ${token}`)
        .attach('proof', validJpeg, 'proof.jpg');

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('15. should reject CITIZEN role from uploading proof with 403 Forbidden', async () => {
      const token = getAccessToken(citizenId, Role.CITIZEN);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/proof`)
        .set('Authorization', `Bearer ${token}`)
        .attach('proof', validJpeg, 'proof.jpg');

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('16. should reject AUTHORITY role from uploading proof with 403 Forbidden', async () => {
      const token = getAccessToken(authorityId, Role.AUTHORITY);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/proof`)
        .set('Authorization', `Bearer ${token}`)
        .attach('proof', validJpeg, 'proof.jpg');

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('17. should reject invalid complaint ID with 400 Bad Request', async () => {
      const token = getAccessToken(worker1Id, Role.WORKER);
      const res = await request(app)
        .post('/api/v1/complaints/not-an-objectid/proof')
        .set('Authorization', `Bearer ${token}`)
        .attach('proof', validJpeg, 'proof.jpg');

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('18. should reject proof upload when complaint is in non-resolvable state', async () => {
      const mockService = {
        uploadResolutionProof: vi
          .fn()
          .mockRejectedValue(
            new ValidationError(
              'Resolution proof can only be uploaded for complaints in ASSIGNED or IN_PROGRESS status',
              'INVALID_STATUS_FOR_PROOF'
            )
          ),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(worker1Id, Role.WORKER);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/proof`)
        .set('Authorization', `Bearer ${token}`)
        .attach('proof', validJpeg, 'proof.jpg');

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_STATUS_FOR_PROOF');
    });
  });

  describe('PATCH /api/v1/complaints/:id/status — Resolution Proof Guard', () => {
    it('19. should reject transition to RESOLVED when proof has not been uploaded', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          status: ComplaintStatus.IN_PROGRESS,
          assignments: [{ workerId: worker1Id, isActive: true }],
        }),
        updateComplaintStatus: vi
          .fn()
          .mockRejectedValue(
            new ValidationError(
              'Cannot resolve complaint without resolution proof photograph. Upload resolution proof before marking as resolved.',
              'RESOLUTION_PROOF_REQUIRED'
            )
          ),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(worker1Id, Role.WORKER);
      const res = await request(app)
        .patch(`/api/v1/complaints/${validComplaintId}/status`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          status: ComplaintStatus.RESOLVED,
          comment: 'Completed work',
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('RESOLUTION_PROOF_REQUIRED');
    });

    it('20. should allow transition to RESOLVED when resolution proof exists', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          status: ComplaintStatus.IN_PROGRESS,
          assignments: [{ workerId: worker1Id, isActive: true }],
        }),
        updateComplaintStatus: vi.fn().mockResolvedValue({
          id: validComplaintId,
          status: ComplaintStatus.RESOLVED,
        }),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(worker1Id, Role.WORKER);
      const res = await request(app)
        .patch(`/api/v1/complaints/${validComplaintId}/status`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          status: ComplaintStatus.RESOLVED,
          comment: 'Fixed with proof attached',
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe(ComplaintStatus.RESOLVED);
    });

    it('21. should allow transition between non-RESOLVED states without proof requirement', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          status: ComplaintStatus.ASSIGNED,
          assignments: [{ workerId: worker1Id, isActive: true }],
        }),
        updateComplaintStatus: vi.fn().mockResolvedValue({
          id: validComplaintId,
          status: ComplaintStatus.IN_PROGRESS,
        }),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(worker1Id, Role.WORKER);
      const res = await request(app)
        .patch(`/api/v1/complaints/${validComplaintId}/status`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          status: ComplaintStatus.IN_PROGRESS,
          comment: 'Arrived at site',
        });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe(ComplaintStatus.IN_PROGRESS);
    });

    it('22. should reject status update if worker is not actively assigned to complaint', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          status: ComplaintStatus.ASSIGNED,
          assignments: [{ workerId: worker2Id, isActive: true }],
        }),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(worker1Id, Role.WORKER);
      const res = await request(app)
        .patch(`/api/v1/complaints/${validComplaintId}/status`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          status: ComplaintStatus.IN_PROGRESS,
        });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });
  });
});

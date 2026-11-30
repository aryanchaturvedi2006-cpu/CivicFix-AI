import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { createApp } from '../../src/app.js';
import { AnalyticsController } from '../../src/controllers/analytics.controller.js';
import { UserModel, ComplaintModel, EscalationRecordModel } from '../../src/models/index.js';
import { TokenService } from '../../src/services/token.service.js';
import { Role } from '../../src/constants/roles.js';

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
      aggregate: vi.fn(),
    },
    EscalationRecordModel: {
      ...actual.EscalationRecordModel,
      aggregate: vi.fn(),
    },
  };
});

describe('Analytics HTTP API Integration Tests — M5.5', () => {
  const app = createApp();

  const adminId = new mongoose.Types.ObjectId().toString();
  const authorityId = new mongoose.Types.ObjectId().toString();
  const workerId = new mongoose.Types.ObjectId().toString();
  const citizenId = new mongoose.Types.ObjectId().toString();

  const dept1Id = new mongoose.Types.ObjectId().toString();
  const dept2Id = new mongoose.Types.ObjectId().toString();

  function getAccessToken(
    userId: string,
    role: Role,
    departmentId: string | null = null
  ): string {
    return TokenService.generateAccessToken({
      sub: userId,
      email: `${role.toLowerCase()}-${userId}@civicfix.gov`,
      role,
      fullName: `Test ${role}`,
      departmentId,
    });
  }

  beforeAll(() => {
    AnalyticsController.setService(null);
  });

  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(UserModel.findById).mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: new mongoose.Types.ObjectId(), isActive: true }),
      }),
    } as any);

    vi.mocked(ComplaintModel.aggregate).mockReturnValue({
      exec: vi.fn().mockResolvedValue([]),
    } as any);

    vi.mocked(EscalationRecordModel.aggregate).mockReturnValue({
      exec: vi.fn().mockResolvedValue([]),
    } as any);
  });

  describe('Authentication & Role-Based Authorization', () => {
    it('1. should reject unauthenticated requests with 401 Unauthorized', async () => {
      const res = await request(app).get('/api/v1/analytics/overview');
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('2. should reject CITIZEN role with 403 Forbidden', async () => {
      const token = getAccessToken(citizenId, Role.CITIZEN);
      const res = await request(app)
        .get('/api/v1/analytics/overview')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('3. should reject WORKER role with 403 Forbidden', async () => {
      const token = getAccessToken(workerId, Role.WORKER, dept1Id);
      const res = await request(app)
        .get('/api/v1/analytics/overview')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('4. should reject AUTHORITY without assigned department with 403 Forbidden', async () => {
      const token = getAccessToken(authorityId, Role.AUTHORITY, null);
      const res = await request(app)
        .get('/api/v1/analytics/overview')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('AUTHORITY_NO_DEPARTMENT');
    });

    it('5. should reject AUTHORITY attempting to access another department with 403 Forbidden', async () => {
      const token = getAccessToken(authorityId, Role.AUTHORITY, dept1Id);
      const res = await request(app)
        .get(`/api/v1/analytics/overview?departmentId=${dept2Id}`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('DEPARTMENT_ACCESS_RESTRICTED');
    });

    it('6. should allow AUTHORITY to access without departmentId and auto-scope to their department', async () => {
      const token = getAccessToken(authorityId, Role.AUTHORITY, dept1Id);
      const res = await request(app)
        .get('/api/v1/analytics/overview')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toBeDefined();
    });

    it('7. should allow AUTHORITY to query with their own departmentId', async () => {
      const token = getAccessToken(authorityId, Role.AUTHORITY, dept1Id);
      const res = await request(app)
        .get(`/api/v1/analytics/overview?departmentId=${dept1Id}`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it('8. should allow ADMIN global access across all departments', async () => {
      const token = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/analytics/overview')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.totalComplaints).toBe(0);
    });

    it('9. should allow ADMIN to filter by any departmentId', async () => {
      const token = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get(`/api/v1/analytics/overview?departmentId=${dept2Id}`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });
  });

  describe('Validation Guardrails', () => {
    it('10. should reject invalid from date format with 400 Bad Request', async () => {
      const token = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/analytics/overview?from=invalid-date')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('11. should reject when from date is after to date with 400 Bad Request', async () => {
      const token = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/analytics/overview?from=2026-06-01&to=2026-01-01')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });

    it('12. should reject invalid departmentId format with 400 Bad Request', async () => {
      const token = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/analytics/overview?departmentId=123')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });

    it('13. should reject invalid category with 400 Bad Request', async () => {
      const token = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/analytics/overview?category=UNKNOWN_CAT')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });

  describe('All Analytics Endpoints Verification', () => {
    it('14. should successfully access GET /api/v1/analytics/categories', async () => {
      const token = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/analytics/categories')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('15. should successfully access GET /api/v1/analytics/departments', async () => {
      const token = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/analytics/departments')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('16. should successfully access GET /api/v1/analytics/sla', async () => {
      const token = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/analytics/sla')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.escalations).toBeDefined();
    });

    it('17. should successfully access GET /api/v1/analytics/resolution-trends and alias /resolution-times', async () => {
      const token = getAccessToken(adminId, Role.ADMIN);

      const res1 = await request(app)
        .get('/api/v1/analytics/resolution-trends')
        .set('Authorization', `Bearer ${token}`);

      expect(res1.status).toBe(200);
      expect(res1.body.success).toBe(true);
      expect(res1.body.data.trends).toBeDefined();

      const res2 = await request(app)
        .get('/api/v1/analytics/resolution-times')
        .set('Authorization', `Bearer ${token}`);

      expect(res2.status).toBe(200);
      expect(res2.body.success).toBe(true);
      expect(res2.body.data.trends).toBeDefined();
    });
  });
});

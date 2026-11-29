import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { createApp } from '../../src/app.js';
import { DepartmentModel, UserModel } from '../../src/models/index.js';
import { Role } from '../../src/constants/roles.js';
import { ComplaintCategory, SeverityLevel } from '../../src/constants/status.js';
import { TokenService } from '../../src/services/token.service.js';

// Helper to create chainable mock queries supporting .select(), .sort(), .lean(), and direct await
function createMockQuery(resolvedValue: any) {
  const query: any = {
    _resolvedValue: resolvedValue,
    select: vi.fn().mockImplementation(() => query),
    populate: vi.fn().mockImplementation(() => query),
    sort: vi.fn().mockImplementation(() => query),
    lean: vi.fn().mockImplementation(() => Promise.resolve(resolvedValue)),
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

// Mock Mongoose models in models/index.js
vi.mock('../../src/models/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/models/index.js')>();
  return {
    ...actual,
    DepartmentModel: {
      ...actual.DepartmentModel,
      find: vi.fn(),
      findById: vi.fn(),
    },
    UserModel: {
      ...actual.UserModel,
      find: vi.fn(),
      findById: vi.fn(),
    },
  };
});

describe('Department & Worker Discovery API Integration Tests (M4B Phase 2)', () => {
  const app = createApp();

  const dept1Id = new mongoose.Types.ObjectId().toString();
  const dept2Id = new mongoose.Types.ObjectId().toString();
  const inactiveDeptId = new mongoose.Types.ObjectId().toString();

  const mockActiveDept1 = {
    _id: new mongoose.Types.ObjectId(dept1Id),
    name: 'Water and Sanitation',
    code: 'WAT',
    description: 'Water supply, pipeline repairs, and sanitation services',
    isActive: true,
    slaPolicies: [
      { category: ComplaintCategory.WATER, severity: SeverityLevel.HIGH, targetHours: 24 },
    ],
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    __v: 0,
  };

  const mockActiveDept2 = {
    _id: new mongoose.Types.ObjectId(dept2Id),
    name: 'Roads and Infrastructure',
    code: 'ROA',
    description: 'Potholes, pavement repairs, and road signs',
    isActive: true,
    slaPolicies: [
      { category: ComplaintCategory.ROADS, severity: SeverityLevel.MEDIUM, targetHours: 48 },
    ],
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    __v: 0,
  };

  const mockInactiveDept = {
    _id: new mongoose.Types.ObjectId(inactiveDeptId),
    name: 'Decommissioned Department',
    code: 'DEC',
    description: 'Old department',
    isActive: false,
    slaPolicies: [],
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    __v: 0,
  };

  const worker1Id = new mongoose.Types.ObjectId().toString();
  const worker2Id = new mongoose.Types.ObjectId().toString();

  const mockWorker1 = {
    _id: new mongoose.Types.ObjectId(worker1Id),
    fullName: 'John WaterWorker',
    email: 'john.worker@example.com',
    phone: '+1234567890',
    role: Role.WORKER,
    departmentId: new mongoose.Types.ObjectId(dept1Id),
    isActive: true,
    passwordHash: '$2b$10$superSecretHashThatMustNotLeak',
    refreshToken: 'secretRefreshToken',
    createdAt: new Date('2026-01-05T00:00:00.000Z'),
    updatedAt: new Date('2026-01-06T00:00:00.000Z'),
    __v: 0,
  };

  const mockWorker2 = {
    _id: new mongoose.Types.ObjectId(worker2Id),
    fullName: 'Alice Sanitation',
    email: 'alice.worker@example.com',
    phone: null,
    role: Role.WORKER,
    departmentId: new mongoose.Types.ObjectId(dept1Id),
    isActive: true,
    passwordHash: '$2b$10$anotherSuperSecretHash',
    createdAt: new Date('2026-01-07T00:00:00.000Z'),
    updatedAt: new Date('2026-01-08T00:00:00.000Z'),
    __v: 0,
  };

  const adminId = new mongoose.Types.ObjectId().toString();
  const authorityDept1Id = new mongoose.Types.ObjectId().toString();
  const authorityDept2Id = new mongoose.Types.ObjectId().toString();
  const citizenId = new mongoose.Types.ObjectId().toString();
  const workerId = new mongoose.Types.ObjectId().toString();

  const adminToken = TokenService.generateAccessToken({
    sub: adminId,
    email: 'admin@civicfix.org',
    role: Role.ADMIN,
    fullName: 'System Administrator',
    departmentId: null,
  });

  const authorityDept1Token = TokenService.generateAccessToken({
    sub: authorityDept1Id,
    email: 'authority1@civicfix.org',
    role: Role.AUTHORITY,
    fullName: 'Water Department Head',
    departmentId: dept1Id,
  });

  const authorityDept2Token = TokenService.generateAccessToken({
    sub: authorityDept2Id,
    email: 'authority2@civicfix.org',
    role: Role.AUTHORITY,
    fullName: 'Roads Department Head',
    departmentId: dept2Id,
  });

  const authorityNoDeptToken = TokenService.generateAccessToken({
    sub: new mongoose.Types.ObjectId().toString(),
    email: 'authority_nodept@civicfix.org',
    role: Role.AUTHORITY,
    fullName: 'Unassigned Authority',
    departmentId: null,
  });

  const citizenToken = TokenService.generateAccessToken({
    sub: citizenId,
    email: 'citizen@example.com',
    role: Role.CITIZEN,
    fullName: 'Jane Citizen',
    departmentId: null,
  });

  const workerToken = TokenService.generateAccessToken({
    sub: workerId,
    email: 'worker@example.com',
    role: Role.WORKER,
    fullName: 'Bob Worker',
    departmentId: dept1Id,
  });

  beforeEach(() => {
    vi.clearAllMocks();

    // Default: requireActiveUser verifies user is active
    vi.mocked(UserModel.findById).mockImplementation(() =>
      createMockQuery({ _id: new mongoose.Types.ObjectId(), isActive: true }) as any
    );
  });

  describe('1. Department Listing — GET /api/v1/departments', () => {
    it('1. should return 200 with list of active departments in standard response envelope', async () => {
      vi.mocked(DepartmentModel.find).mockImplementation(() =>
        createMockQuery([mockActiveDept1, mockActiveDept2]) as any
      );

      const res = await request(app).get('/api/v1/departments');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data).toHaveLength(2);
      expect(res.body.data[0].id).toBe(dept1Id);
      expect(res.body.data[0].name).toBe('Water and Sanitation');
      expect(res.body.data[1].id).toBe(dept2Id);
      expect(res.body.data[1].name).toBe('Roads and Infrastructure');
    });

    it('2. should exclude inactive departments from listing query', async () => {
      vi.mocked(DepartmentModel.find).mockImplementation((filter: any) => {
        // Confirm service queries active departments exclusively
        expect(filter).toEqual({ isActive: { $ne: false } });
        // Emulate database returning only matching active departments
        return createMockQuery([mockActiveDept1, mockActiveDept2]) as any;
      });

      const res = await request(app).get('/api/v1/departments');

      expect(res.status).toBe(200);
      const ids = res.body.data.map((d: any) => d.id);
      expect(ids).not.toContain(inactiveDeptId);
    });

    it('3. should return SLA policies and safe fields without internal database fields (__v)', async () => {
      vi.mocked(DepartmentModel.find).mockImplementation(() =>
        createMockQuery([mockActiveDept1]) as any
      );

      const res = await request(app).get('/api/v1/departments');

      expect(res.status).toBe(200);
      const dept = res.body.data[0];
      expect(dept).toHaveProperty('id', dept1Id);
      expect(dept).toHaveProperty('name', 'Water and Sanitation');
      expect(dept).toHaveProperty('code', 'WAT');
      expect(dept).toHaveProperty('description', 'Water supply, pipeline repairs, and sanitation services');
      expect(dept).toHaveProperty('slaPolicies');
      expect(dept.slaPolicies).toHaveLength(1);
      expect(dept.slaPolicies[0]).toEqual({
        category: ComplaintCategory.WATER,
        severity: SeverityLevel.HIGH,
        targetHours: 24,
      });
      expect(dept.__v).toBeUndefined();
      expect(dept._id).toBeUndefined();
    });

    it('4. should return empty array when no active departments exist', async () => {
      vi.mocked(DepartmentModel.find).mockImplementation(() => createMockQuery([]) as any);

      const res = await request(app).get('/api/v1/departments');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toEqual([]);
    });
  });

  describe('2. Department Details — GET /api/v1/departments/:id', () => {
    it('5. should return 200 with department details for valid existing ObjectId', async () => {
      vi.mocked(DepartmentModel.findById).mockImplementation((id: any) => {
        if (id.toString() === dept1Id) {
          return createMockQuery(mockActiveDept1) as any;
        }
        return createMockQuery(null) as any;
      });

      const res = await request(app).get(`/api/v1/departments/${dept1Id}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.id).toBe(dept1Id);
      expect(res.body.data.name).toBe('Water and Sanitation');
      expect(res.body.data.code).toBe('WAT');
      expect(res.body.data.__v).toBeUndefined();
    });

    it('6. should return 404 DEPARTMENT_NOT_FOUND when department does not exist', async () => {
      const nonExistentId = new mongoose.Types.ObjectId().toString();
      vi.mocked(DepartmentModel.findById).mockImplementation(() => createMockQuery(null) as any);

      const res = await request(app).get(`/api/v1/departments/${nonExistentId}`);

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('DEPARTMENT_NOT_FOUND');
    });

    it('7. should return 400 VALIDATION_ERROR when department ID is a malformed ObjectId', async () => {
      const res = await request(app).get('/api/v1/departments/invalid-not-an-objectid');

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('3. Worker Discovery Authentication & RBAC — GET /api/v1/departments/:id/workers', () => {
    it('8. should return 401 UNAUTHORIZED when no authorization header is provided', async () => {
      const res = await request(app).get(`/api/v1/departments/${dept1Id}/workers`);

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('9. should return 403 FORBIDDEN when user has CITIZEN role', async () => {
      const res = await request(app)
        .get(`/api/v1/departments/${dept1Id}/workers`)
        .set('Authorization', `Bearer ${citizenToken}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('10. should return 403 FORBIDDEN when user has WORKER role', async () => {
      const res = await request(app)
        .get(`/api/v1/departments/${dept1Id}/workers`)
        .set('Authorization', `Bearer ${workerToken}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('11. should return 403 ACCOUNT_DEACTIVATED when user account is deactivated', async () => {
      vi.mocked(UserModel.findById).mockImplementation(() =>
        createMockQuery({ _id: new mongoose.Types.ObjectId(adminId), isActive: false }) as any
      );

      const res = await request(app)
        .get(`/api/v1/departments/${dept1Id}/workers`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('ACCOUNT_DEACTIVATED');
    });

    it('12. should return 200 and worker roster when requested by ADMIN for any department', async () => {
      vi.mocked(DepartmentModel.findById).mockImplementation(() =>
        createMockQuery(mockActiveDept1) as any
      );
      vi.mocked(UserModel.find).mockImplementation(() =>
        createMockQuery([mockWorker1, mockWorker2]) as any
      );

      const res = await request(app)
        .get(`/api/v1/departments/${dept1Id}/workers`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data).toHaveLength(2);
      expect(res.body.data[0].fullName).toBe('John WaterWorker');
      expect(res.body.data[1].fullName).toBe('Alice Sanitation');
    });

    it('13. should return 200 and worker roster when requested by AUTHORITY for own department', async () => {
      vi.mocked(DepartmentModel.findById).mockImplementation(() =>
        createMockQuery(mockActiveDept1) as any
      );
      vi.mocked(UserModel.find).mockImplementation(() =>
        createMockQuery([mockWorker1, mockWorker2]) as any
      );

      const res = await request(app)
        .get(`/api/v1/departments/${dept1Id}/workers`)
        .set('Authorization', `Bearer ${authorityDept1Token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toHaveLength(2);
    });

    it('14. should return 403 FORBIDDEN when requested by AUTHORITY for a different department', async () => {
      // Authority for dept1 attempting to access dept2 workers
      const res = await request(app)
        .get(`/api/v1/departments/${dept2Id}/workers`)
        .set('Authorization', `Bearer ${authorityDept1Token}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('15. should return 403 FORBIDDEN when requested by AUTHORITY with no departmentId assigned', async () => {
      const res = await request(app)
        .get(`/api/v1/departments/${dept1Id}/workers`)
        .set('Authorization', `Bearer ${authorityNoDeptToken}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('16. should return 404 DEPARTMENT_NOT_FOUND when requested department does not exist (for ADMIN)', async () => {
      const nonExistentDeptId = new mongoose.Types.ObjectId().toString();
      vi.mocked(DepartmentModel.findById).mockImplementation(() => createMockQuery(null) as any);

      const res = await request(app)
        .get(`/api/v1/departments/${nonExistentDeptId}/workers`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('DEPARTMENT_NOT_FOUND');
    });

    it('17. should return 400 VALIDATION_ERROR when requested department ID is malformed', async () => {
      const res = await request(app)
        .get('/api/v1/departments/malformed-id/workers')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('4. Worker Discovery Data Hygiene & Security — GET /api/v1/departments/:id/workers', () => {
    it('18. should exclude inactive workers from query and return only active workers', async () => {
      vi.mocked(DepartmentModel.findById).mockImplementation(() =>
        createMockQuery(mockActiveDept1) as any
      );
      vi.mocked(UserModel.find).mockImplementation((filter: any) => {
        // Enforce that UserModel.find strictly filters for isActive: true and role: Role.WORKER
        expect(filter.isActive).toBe(true);
        expect(filter.role).toBe(Role.WORKER);
        return createMockQuery([mockWorker1]) as any;
      });

      const res = await request(app)
        .get(`/api/v1/departments/${dept1Id}/workers`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].isActive).toBe(true);
    });

    it('19. should exclude non-WORKER roles even if assigned to the department', async () => {
      vi.mocked(DepartmentModel.findById).mockImplementation(() =>
        createMockQuery(mockActiveDept1) as any
      );
      vi.mocked(UserModel.find).mockImplementation((filter: any) => {
        expect(filter.role).toBe(Role.WORKER);
        return createMockQuery([]) as any;
      });

      const res = await request(app)
        .get(`/api/v1/departments/${dept1Id}/workers`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
    });

    it('20. should not expose passwordHash, refresh tokens, or authentication secrets in worker objects', async () => {
      vi.mocked(DepartmentModel.findById).mockImplementation(() =>
        createMockQuery(mockActiveDept1) as any
      );
      vi.mocked(UserModel.find).mockImplementation(() =>
        createMockQuery([mockWorker1, mockWorker2]) as any
      );

      const res = await request(app)
        .get(`/api/v1/departments/${dept1Id}/workers`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      const worker = res.body.data[0];
      expect(worker).toHaveProperty('id', worker1Id);
      expect(worker).toHaveProperty('fullName', 'John WaterWorker');
      expect(worker).toHaveProperty('email', 'john.worker@example.com');
      expect(worker).toHaveProperty('phone', '+1234567890');
      expect(worker).toHaveProperty('role', Role.WORKER);
      expect(worker).toHaveProperty('departmentId', dept1Id);
      expect(worker).toHaveProperty('isActive', true);
      // Ensure secrets are stripped
      expect(worker.passwordHash).toBeUndefined();
      expect(worker.refreshToken).toBeUndefined();
      expect(worker.__v).toBeUndefined();
      expect(worker._id).toBeUndefined();
    });

    it('21. should return empty array when department has no active workers', async () => {
      vi.mocked(DepartmentModel.findById).mockImplementation(() =>
        createMockQuery(mockActiveDept1) as any
      );
      vi.mocked(UserModel.find).mockImplementation(() => createMockQuery([]) as any);

      const res = await request(app)
        .get(`/api/v1/departments/${dept1Id}/workers`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toEqual([]);
    });
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import { createApp } from '../../src/app.js';
import { UserModel, RefreshTokenModel, AuditLogModel } from '../../src/models/index.js';
import { Role } from '../../src/constants/roles.js';
import { TokenService } from '../../src/services/token.service.js';

// Helper to create chainable mock queries supporting .select(), .populate(), .lean(), and direct await
function createMockQuery(resolvedValue: any) {
  const query: any = {
    _resolvedValue: resolvedValue,
    select: vi.fn().mockImplementation(() => query),
    populate: vi.fn().mockImplementation(() => query),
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

// Mock Mongoose Models
vi.mock('../../src/models/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/models/index.js')>();
  return {
    ...actual,
    UserModel: {
      ...actual.UserModel,
      findOne: vi.fn(),
      findById: vi.fn(),
      create: vi.fn(),
    },
    RefreshTokenModel: {
      ...actual.RefreshTokenModel,
      findOne: vi.fn(),
      create: vi.fn(),
      updateOne: vi.fn(),
      updateMany: vi.fn(),
    },
    AuditLogModel: {
      ...actual.AuditLogModel,
      create: vi.fn(),
    },
  };
});

describe('Authentication Flow Integration Tests (Mongoose M2)', () => {
  const app = createApp();

  const mockSession = {
    startTransaction: vi.fn(),
    commitTransaction: vi.fn().mockResolvedValue(undefined),
    abortTransaction: vi.fn().mockResolvedValue(undefined),
    endSession: vi.fn().mockResolvedValue(undefined),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(mongoose, 'startSession').mockResolvedValue(mockSession as any);
  });

  describe('POST /api/v1/auth/register', () => {
    it('should register a new citizen successfully and return tokens', async () => {
      // Mock no existing email or phone
      (UserModel.findOne as any).mockReturnValue(createMockQuery(null));

      // Mock user creation
      const mockCreatedUser = {
        _id: new mongoose.Types.ObjectId('507f1f77bcf86cd799439011'),
        id: '507f1f77bcf86cd799439011',
        email: 'newcitizen@example.com',
        fullName: 'New Citizen',
        phone: '+919876543210',
        role: Role.CITIZEN,
        isActive: true,
        departmentId: null,
        createdAt: new Date(),
      };
      (UserModel.create as any).mockResolvedValue(mockCreatedUser);
      (RefreshTokenModel.create as any).mockResolvedValue({});
      (AuditLogModel.create as any).mockResolvedValue({});

      const res = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: 'newcitizen@example.com',
          password: 'SecurePassword123',
          fullName: 'New Citizen',
          phone: '+919876543210',
        });

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.user.email).toBe('newcitizen@example.com');
      expect(res.body.data.user.role).toBe('CITIZEN');
      expect(res.body.data.tokens.accessToken).toBeDefined();
      expect(res.body.data.tokens.refreshToken).toBeDefined();
      expect(res.body.data.user.passwordHash).toBeUndefined(); // Password hash must never be leaked
    });

    it('should return 409 Conflict if email is already in use', async () => {
      (UserModel.findOne as any).mockReturnValueOnce(
        createMockQuery({
          _id: new mongoose.Types.ObjectId(),
          email: 'citizen@example.com',
        })
      );

      const res = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: 'citizen@example.com',
          password: 'SecurePassword123',
          fullName: 'New Citizen',
        });

      expect(res.status).toBe(409);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('EMAIL_IN_USE');
    });

    it('should return 409 Conflict if phone number is already in use', async () => {
      // First check (email) returns null, second check (phone) returns existing user
      (UserModel.findOne as any)
        .mockReturnValueOnce(createMockQuery(null))
        .mockReturnValueOnce(
          createMockQuery({
            _id: new mongoose.Types.ObjectId(),
            phone: '+919876543210',
          })
        );

      const res = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: 'unique@example.com',
          password: 'SecurePassword123',
          fullName: 'New Citizen',
          phone: '+919876543210',
        });

      expect(res.status).toBe(409);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('PHONE_IN_USE');
    });

    it('should return 400 Validation Error for weak password', async () => {
      const res = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: 'citizen@example.com',
          password: 'weak',
          fullName: 'New Citizen',
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('POST /api/v1/auth/login', () => {
    it('should authenticate user and return session tokens', async () => {
      const passwordHash = await bcrypt.hash('CorrectPassword123', 10);
      const userId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439012');
      const deptId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439099');

      const mockUser = {
        _id: userId,
        id: userId.toString(),
        email: 'officer@civicfix.gov',
        passwordHash,
        fullName: 'Officer John',
        phone: null,
        role: Role.AUTHORITY,
        departmentId: { _id: deptId, name: 'Roads', code: 'ROADS' },
        isActive: true,
        createdAt: new Date(),
      };

      (UserModel.findOne as any).mockReturnValue(createMockQuery(mockUser));
      (RefreshTokenModel.create as any).mockResolvedValue({});
      (AuditLogModel.create as any).mockResolvedValue({});

      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: 'officer@civicfix.gov',
          password: 'CorrectPassword123',
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.user.role).toBe('AUTHORITY');
      expect(res.body.data.tokens.accessToken).toBeDefined();
    });

    it('should reject invalid password with 401 INVALID_CREDENTIALS', async () => {
      const passwordHash = await bcrypt.hash('CorrectPassword123', 10);
      const userId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439012');
      const mockUser = {
        _id: userId,
        id: userId.toString(),
        email: 'officer@civicfix.gov',
        passwordHash,
        isActive: true,
      };

      (UserModel.findOne as any).mockReturnValue(createMockQuery(mockUser));
      (AuditLogModel.create as any).mockResolvedValue({});

      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: 'officer@civicfix.gov',
          password: 'WrongPassword999',
        });

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    });

    it('should reject deactivated user with 401 ACCOUNT_DEACTIVATED', async () => {
      const passwordHash = await bcrypt.hash('CorrectPassword123', 10);
      const userId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439013');
      const mockInactiveUser = {
        _id: userId,
        id: userId.toString(),
        email: 'deactivated@civicfix.gov',
        passwordHash,
        isActive: false, // Deactivated account
      };

      (UserModel.findOne as any).mockReturnValue(createMockQuery(mockInactiveUser));

      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: 'deactivated@civicfix.gov',
          password: 'CorrectPassword123',
        });

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('ACCOUNT_DEACTIVATED');
    });
  });

  describe('POST /api/v1/auth/refresh and Reuse Detection', () => {
    it('should rotate token successfully when a valid active token is provided', async () => {
      const rawToken = 'test-refresh-token';
      const tokenHash = TokenService.hashToken(rawToken);

      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 5);

      const userId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439014');
      const sessionId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439015');

      const mockSessionDoc = {
        _id: sessionId,
        id: sessionId.toString(),
        tokenHash,
        expiresAt: futureDate,
        revokedAt: null,
        replacedByTokenHash: null,
        userId: {
          _id: userId,
          id: userId.toString(),
          email: 'citizen@example.com',
          role: Role.CITIZEN,
          fullName: 'Jane Citizen',
          isActive: true,
          departmentId: null,
        },
      };

      (RefreshTokenModel.findOne as any).mockReturnValue(createMockQuery(mockSessionDoc));
      (RefreshTokenModel.updateOne as any).mockResolvedValue({ modifiedCount: 1 });
      (RefreshTokenModel.create as any).mockResolvedValue([{}]);

      const res = await request(app)
        .post('/api/v1/auth/refresh')
        .set('X-Forwarded-For', '198.51.100.99')
        .send({ refreshToken: rawToken });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.accessToken).toBeDefined();
      expect(res.body.data.refreshToken).toBeDefined();
      expect(mockSession.commitTransaction).toHaveBeenCalled();
    });

    it('should detect token reuse and revoke all sessions when a replaced token is replayed', async () => {
      const compromisedToken = 'stolen-already-used-token';
      const tokenHash = TokenService.hashToken(compromisedToken);

      const userId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439016');
      const sessionId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439017');

      const mockCompromisedSession = {
        _id: sessionId,
        id: sessionId.toString(),
        tokenHash,
        expiresAt: new Date(Date.now() + 100000),
        revokedAt: new Date(), // Already revoked!
        replacedByTokenHash: 'newer-token-hash', // Already replaced!
        userId: {
          _id: userId,
          id: userId.toString(),
          isActive: true,
        },
      };

      (RefreshTokenModel.findOne as any).mockReturnValue(createMockQuery(mockCompromisedSession));
      (RefreshTokenModel.updateMany as any).mockResolvedValue({ modifiedCount: 3 });
      (AuditLogModel.create as any).mockResolvedValue({});

      const res = await request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: compromisedToken });

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('TOKEN_REUSE_DETECTED');
      // Verify that all active tokens for that user were invalidated
      expect(RefreshTokenModel.updateMany).toHaveBeenCalledWith(
        {
          userId,
          revokedAt: null,
        },
        {
          $set: { revokedAt: expect.any(Date) },
        }
      );
      // Verify persistent security audit log was written
      expect(AuditLogModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId,
          action: 'REFRESH_TOKEN_REUSE_DETECTED',
          entity: 'RefreshToken',
          entityId: sessionId.toString(),
        })
      );
    });

    it('should reject expired refresh token with 401 REFRESH_TOKEN_EXPIRED', async () => {
      const expiredToken = 'expired-refresh-token';
      const tokenHash = TokenService.hashToken(expiredToken);

      const pastDate = new Date();
      pastDate.setDate(pastDate.getDate() - 2); // 2 days in past

      const userId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439018');
      const sessionId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439019');

      const mockExpiredSession = {
        _id: sessionId,
        id: sessionId.toString(),
        tokenHash,
        expiresAt: pastDate,
        revokedAt: null,
        replacedByTokenHash: null,
        userId: {
          _id: userId,
          id: userId.toString(),
          isActive: true,
        },
      };

      (RefreshTokenModel.findOne as any).mockReturnValue(createMockQuery(mockExpiredSession));
      (RefreshTokenModel.updateOne as any).mockResolvedValue({ modifiedCount: 1 });

      const res = await request(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: expiredToken });

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('REFRESH_TOKEN_EXPIRED');
      // Verify expired session is marked revoked
      expect(RefreshTokenModel.updateOne).toHaveBeenCalledWith(
        { _id: sessionId },
        { $set: { revokedAt: expect.any(Date) } }
      );
    });

    it('should reject refresh when user account is deactivated with 401 ACCOUNT_INACTIVE', async () => {
      const rawToken = 'valid-token-for-inactive-user';
      const tokenHash = TokenService.hashToken(rawToken);

      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 5);

      const userId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439020');
      const sessionId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439021');

      const mockInactiveUserSession = {
        _id: sessionId,
        id: sessionId.toString(),
        tokenHash,
        expiresAt: futureDate,
        revokedAt: null,
        replacedByTokenHash: null,
        userId: {
          _id: userId,
          id: userId.toString(),
          email: 'deactivated@civicfix.gov',
          isActive: false, // Inactive user
        },
      };

      (RefreshTokenModel.findOne as any).mockReturnValue(createMockQuery(mockInactiveUserSession));

      const res = await request(app)
        .post('/api/v1/auth/refresh')
        .set('X-Forwarded-For', '198.51.100.99')
        .send({ refreshToken: rawToken });

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('ACCOUNT_INACTIVE');
    });
  });

  describe('POST /api/v1/auth/logout', () => {
    it('should revoke active refresh session and persist USER_LOGOUT audit log', async () => {
      const rawToken = 'logout-refresh-token';
      const tokenHash = TokenService.hashToken(rawToken);

      const userId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439022');
      const sessionId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439023');

      const mockActiveSession = {
        _id: sessionId,
        id: sessionId.toString(),
        userId,
        tokenHash,
        revokedAt: null,
      };

      (RefreshTokenModel.findOne as any).mockResolvedValue(mockActiveSession);
      (RefreshTokenModel.updateOne as any).mockResolvedValue({ modifiedCount: 1 });
      (AuditLogModel.create as any).mockResolvedValue({});

      const res = await request(app)
        .post('/api/v1/auth/logout')
        .send({ refreshToken: rawToken });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.message).toBe('Logged out successfully');

      // Verify token was marked revoked
      expect(RefreshTokenModel.updateOne).toHaveBeenCalledWith(
        { _id: sessionId },
        { $set: { revokedAt: expect.any(Date) } }
      );

      // Verify USER_LOGOUT was persisted in audit log with actual userId
      expect(AuditLogModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId,
          action: 'USER_LOGOUT',
          entity: 'RefreshToken',
          entityId: sessionId.toString(),
        })
      );
    });

    it('should handle nonexistent or already revoked refresh token during logout gracefully', async () => {
      (RefreshTokenModel.findOne as any).mockResolvedValue(null);

      const res = await request(app)
        .post('/api/v1/auth/logout')
        .send({ refreshToken: 'nonexistent-token' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.message).toBe('Logged out successfully');
      expect(RefreshTokenModel.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/v1/auth/me', () => {
    it('should return profile when authenticated with valid Bearer token', async () => {
      const userId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439024');
      const deptId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439099');

      const validPayload = {
        sub: userId.toString(),
        email: 'officer@civicfix.gov',
        role: Role.AUTHORITY,
        fullName: 'Officer John',
        departmentId: deptId.toString(),
      };
      const token = TokenService.generateAccessToken(validPayload);

      (UserModel.findById as any).mockReturnValue(
        createMockQuery({
          _id: userId,
          id: userId.toString(),
          email: 'officer@civicfix.gov',
          fullName: 'Officer John',
          phone: null,
          role: Role.AUTHORITY,
          departmentId: { _id: deptId, name: 'Roads', code: 'ROADS' },
          isActive: true,
          createdAt: new Date(),
        })
      );

      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.email).toBe('officer@civicfix.gov');
      expect(res.body.data.role).toBe('AUTHORITY');
    });

    it('should reject request without Bearer token with 401', async () => {
      const res = await request(app).get('/api/v1/auth/me');

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('should reject request with invalid or malformed Bearer token with 401', async () => {
      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', 'Bearer invalid.token.value');

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('TOKEN_INVALID');
    });

    it('should reject deactivated user with 403 ACCOUNT_DEACTIVATED via requireActiveUser on /me', async () => {
      const deactivatedUserId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439099');
      const token = TokenService.generateAccessToken({
        sub: deactivatedUserId.toString(),
        email: 'deactivated@civicfix.gov',
        role: Role.CITIZEN,
        fullName: 'Deactivated User',
      });

      (UserModel.findById as any).mockReturnValue(
        createMockQuery({
          _id: deactivatedUserId,
          isActive: false,
        })
      );

      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('ACCOUNT_DEACTIVATED');
      expect(res.body.error.message).toContain('account has been deactivated');
    });

    it('should return 429 AUTH_RATE_LIMIT_EXCEEDED when refresh endpoint rate limit is exceeded', async () => {
      const testIp = '198.51.100.88';
      let lastRes: any;
      for (let i = 0; i < 105; i++) {
        lastRes = await request(app)
          .post('/api/v1/auth/refresh')
          .set('X-Forwarded-For', testIp)
          .send({ refreshToken: 'dummy-token' });
        if (lastRes.status === 429) break;
      }
      expect(lastRes.status).toBe(429);
      expect(lastRes.body.success).toBe(false);
      expect(lastRes.body.error.code).toBe('AUTH_RATE_LIMIT_EXCEEDED');
      expect(lastRes.body.error.message).toContain('Too many authentication attempts');
    });
  });
});

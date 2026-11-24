import { describe, it, expect, vi, beforeEach } from 'vitest';
import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import { Request, Response, NextFunction } from 'express';
import { AuthService } from '../../src/services/auth.service.js';
import { TokenService } from '../../src/services/token.service.js';
import { AuditService } from '../../src/services/audit.service.js';
import { UserModel } from '../../src/models/index.js';
import { Role } from '../../src/constants/roles.js';
import { ConflictError, UnauthorizedError, NotFoundError } from '../../src/utils/errors.js';
import { authenticate } from '../../src/middlewares/auth.middleware.js';

// Helper to create mock queries
function createMockQuery(resolvedValue: any) {
  const query: any = {
    _resolvedValue: resolvedValue,
    select: vi.fn().mockImplementation(() => query),
    populate: vi.fn().mockImplementation(() => query),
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

// Mock UserModel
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
    AuditLogModel: {
      ...actual.AuditLogModel,
      create: vi.fn(),
    },
    RefreshTokenModel: {
      ...actual.RefreshTokenModel,
      create: vi.fn(),
      findOne: vi.fn(),
      updateOne: vi.fn(),
      updateMany: vi.fn(),
    },
  };
});

describe('AuthService Unit Tests (Mongoose M2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('registerCitizen', () => {
    it('should register a new citizen successfully, hash password, and log audit', async () => {
      (UserModel.findOne as any).mockReturnValue(createMockQuery(null));

      const userId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439011');
      const mockCreatedDoc = {
        _id: userId,
        id: userId.toString(),
        email: 'citizen@example.com',
        fullName: 'Jane Citizen',
        phone: '+919876543210',
        role: Role.CITIZEN,
        departmentId: null,
        isActive: true,
        createdAt: new Date(),
      };

      (UserModel.create as any).mockResolvedValue(mockCreatedDoc);
      vi.spyOn(AuditService, 'log').mockResolvedValue();
      vi.spyOn(TokenService, 'createSession').mockResolvedValue({
        accessToken: 'mock-access-token',
        refreshToken: 'mock-refresh-token',
        expiresIn: '15m',
      });

      const result = await AuthService.registerCitizen(
        {
          email: 'CITIZEN@EXAMPLE.COM', // should be normalized to lowercase
          password: 'SecurePassword123',
          fullName: 'Jane Citizen',
          phone: '+919876543210',
        },
        '127.0.0.1',
        'Mozilla/5.0'
      );

      expect(UserModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'citizen@example.com',
          fullName: 'Jane Citizen',
          phone: '+919876543210',
          role: Role.CITIZEN,
        })
      );

      // Verify password was hashed with bcrypt
      const createCall = (UserModel.create as any).mock.calls[0][0];
      expect(createCall.passwordHash).not.toBe('SecurePassword123');
      const isMatch = await bcrypt.compare('SecurePassword123', createCall.passwordHash);
      expect(isMatch).toBe(true);

      // Verify audit log
      expect(AuditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: userId.toString(),
          action: 'USER_REGISTERED',
          entity: 'User',
          entityId: userId.toString(),
        })
      );

      // Verify tokens returned
      expect(result.tokens.accessToken).toBe('mock-access-token');
      expect(result.user.email).toBe('citizen@example.com');
      expect(result.user.role).toBe(Role.CITIZEN);
    });

    it('should throw ConflictError if email is already taken', async () => {
      (UserModel.findOne as any).mockReturnValueOnce(
        createMockQuery({ _id: new mongoose.Types.ObjectId(), email: 'existing@example.com' })
      );

      await expect(
        AuthService.registerCitizen({
          email: 'existing@example.com',
          password: 'SecurePassword123',
          fullName: 'Duplicate User',
        })
      ).rejects.toThrow(ConflictError);
    });

    it('should throw ConflictError if phone number is already taken', async () => {
      // First findOne (email) returns null, second findOne (phone) returns existing user
      (UserModel.findOne as any)
        .mockReturnValueOnce(createMockQuery(null))
        .mockReturnValueOnce(
          createMockQuery({ _id: new mongoose.Types.ObjectId(), phone: '+919876543210' })
        );

      await expect(
        AuthService.registerCitizen({
          email: 'unique@example.com',
          password: 'SecurePassword123',
          fullName: 'Duplicate Phone User',
          phone: '+919876543210',
        })
      ).rejects.toThrow(ConflictError);
    });
  });

  describe('login', () => {
    it('should login successfully with valid credentials and return tokens', async () => {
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
      vi.spyOn(AuditService, 'log').mockResolvedValue();
      vi.spyOn(TokenService, 'createSession').mockResolvedValue({
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
        expiresIn: '15m',
      });

      const result = await AuthService.login(
        { email: 'OFFICER@CIVICFIX.GOV', password: 'CorrectPassword123' },
        '127.0.0.1',
        'Mozilla/5.0'
      );

      expect(UserModel.findOne).toHaveBeenCalledWith({ email: 'officer@civicfix.gov' });
      expect(result.tokens.accessToken).toBe('access-token');
      expect(result.user.email).toBe('officer@civicfix.gov');
      expect(result.user.department?.name).toBe('Roads');
      expect(AuditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: userId.toString(),
          action: 'USER_LOGIN',
        })
      );
    });

    it('should reject non-existent user with UnauthorizedError INVALID_CREDENTIALS', async () => {
      (UserModel.findOne as any).mockReturnValue(createMockQuery(null));

      await expect(
        AuthService.login({ email: 'unknown@civicfix.gov', password: 'AnyPassword123' })
      ).rejects.toThrow(UnauthorizedError);

      try {
        await AuthService.login({ email: 'unknown@civicfix.gov', password: 'AnyPassword123' });
      } catch (err: any) {
        expect(err.code).toBe('INVALID_CREDENTIALS');
      }
    });

    it('should reject incorrect password with UnauthorizedError and log failed attempt', async () => {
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
      const auditSpy = vi.spyOn(AuditService, 'log').mockResolvedValue();

      await expect(
        AuthService.login({ email: 'officer@civicfix.gov', password: 'WrongPassword999' })
      ).rejects.toThrow(UnauthorizedError);

      expect(auditSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: userId.toString(),
          action: 'FAILED_LOGIN_ATTEMPT',
        })
      );
    });

    it('should reject deactivated user with UnauthorizedError ACCOUNT_DEACTIVATED', async () => {
      const passwordHash = await bcrypt.hash('CorrectPassword123', 10);
      const userId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439013');

      const mockInactiveUser = {
        _id: userId,
        id: userId.toString(),
        email: 'inactive@civicfix.gov',
        passwordHash,
        isActive: false, // Inactive
      };

      (UserModel.findOne as any).mockReturnValue(createMockQuery(mockInactiveUser));

      await expect(
        AuthService.login({ email: 'inactive@civicfix.gov', password: 'CorrectPassword123' })
      ).rejects.toThrow(UnauthorizedError);

      try {
        await AuthService.login({ email: 'inactive@civicfix.gov', password: 'CorrectPassword123' });
      } catch (err: any) {
        expect(err.code).toBe('ACCOUNT_DEACTIVATED');
      }
    });
  });

  describe('getProfile', () => {
    it('should retrieve user profile and populate department info', async () => {
      const userId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439014');
      const deptId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439099');

      const mockUser = {
        _id: userId,
        id: userId.toString(),
        email: 'admin@civicfix.gov',
        fullName: 'Admin User',
        phone: '+919876543211',
        role: Role.ADMIN,
        departmentId: { _id: deptId, name: 'Operations', code: 'OPS' },
        isActive: true,
        createdAt: new Date(),
      };

      (UserModel.findById as any).mockReturnValue(createMockQuery(mockUser));

      const profile = await AuthService.getProfile(userId.toString());
      expect(profile.email).toBe('admin@civicfix.gov');
      expect(profile.role).toBe(Role.ADMIN);
      expect(profile.department?.code).toBe('OPS');
    });

    it('should throw NotFoundError if user is not found', async () => {
      (UserModel.findById as any).mockReturnValue(createMockQuery(null));

      await expect(
        AuthService.getProfile('507f1f77bcf86cd799439099')
      ).rejects.toThrow(NotFoundError);
    });
  });

  describe('authenticate middleware', () => {
    it('should set req.user and call next() for a valid Bearer token', () => {
      const payload = {
        sub: '507f1f77bcf86cd799439011',
        email: 'citizen@example.com',
        role: Role.CITIZEN,
        fullName: 'Jane Citizen',
        departmentId: null,
      };
      const token = TokenService.generateAccessToken(payload);

      const req = {
        headers: {
          authorization: `Bearer ${token}`,
        },
      } as unknown as Request;
      const res = {} as Response;
      const next = vi.fn() as unknown as NextFunction;

      authenticate(req, res, next);

      expect(req.user).toBeDefined();
      expect(req.user?.id).toBe(payload.sub);
      expect(req.user?.email).toBe(payload.email);
      expect(req.user?.role).toBe(Role.CITIZEN);
      expect(next).toHaveBeenCalledWith();
    });

    it('should throw UnauthorizedError when Authorization header is missing', () => {
      const req = { headers: {} } as unknown as Request;
      const res = {} as Response;
      const next = vi.fn() as unknown as NextFunction;

      expect(() => authenticate(req, res, next)).toThrow(UnauthorizedError);
      expect(next).not.toHaveBeenCalled();
    });

    it('should throw UnauthorizedError when token is not Bearer scheme', () => {
      const req = {
        headers: { authorization: 'Basic dXNlcjpwYXNz' },
      } as unknown as Request;
      const res = {} as Response;
      const next = vi.fn() as unknown as NextFunction;

      expect(() => authenticate(req, res, next)).toThrow(UnauthorizedError);
      expect(next).not.toHaveBeenCalled();
    });

    it('should pass error to next() when token is invalid or expired', () => {
      const req = {
        headers: { authorization: 'Bearer invalid-token' },
      } as unknown as Request;
      const res = {} as Response;
      const next = vi.fn() as unknown as NextFunction;

      authenticate(req, res, next);
      expect(next).toHaveBeenCalledWith(expect.any(UnauthorizedError));
    });
  });
});

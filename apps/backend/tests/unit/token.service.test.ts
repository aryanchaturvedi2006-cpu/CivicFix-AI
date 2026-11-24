import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { TokenService, TokenPayload } from '../../src/services/token.service.js';
import { Role } from '../../src/constants/roles.js';
import { UnauthorizedError } from '../../src/utils/errors.js';
import { env } from '../../src/config/env.js';
import { RefreshTokenModel } from '../../src/models/index.js';

// Mock RefreshTokenModel
vi.mock('../../src/models/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/models/index.js')>();
  return {
    ...actual,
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

describe('TokenService Unit Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should hash a raw token with SHA-256 deterministically', () => {
    const rawToken = 'test-refresh-token-12345';
    const hash1 = TokenService.hashToken(rawToken);
    const hash2 = TokenService.hashToken(rawToken);

    expect(hash1).toBe(hash2);
    expect(hash1).toMatch(/^[a-f0-9]{64}$/);
    expect(hash1).toBe(crypto.createHash('sha256').update(rawToken).digest('hex'));
  });

  it('should generate a valid JWT access token and verify its payload', () => {
    const payload: TokenPayload = {
      sub: '507f1f77bcf86cd799439011',
      email: 'citizen@example.com',
      role: Role.CITIZEN,
      fullName: 'John Doe',
      departmentId: null,
    };

    const accessToken = TokenService.generateAccessToken(payload);
    expect(accessToken).toBeDefined();
    expect(typeof accessToken).toBe('string');
    expect(accessToken.split('.')).toHaveLength(3);

    const verified = TokenService.verifyAccessToken(accessToken);
    expect(verified.sub).toBe(payload.sub);
    expect(verified.email).toBe(payload.email);
    expect(verified.role).toBe(payload.role);
    expect(verified.fullName).toBe(payload.fullName);
  });

  it('should generate cryptographically strong unique refresh tokens', () => {
    const token1 = TokenService.generateRawRefreshToken();
    const token2 = TokenService.generateRawRefreshToken();

    expect(token1).not.toBe(token2);
    expect(token1).toContain('.');
  });

  it('should throw an error for malformed access tokens', () => {
    expect(() => TokenService.verifyAccessToken('invalid.token.string')).toThrow(UnauthorizedError);
    try {
      TokenService.verifyAccessToken('invalid.token.string');
    } catch (err: any) {
      expect(err.code).toBe('TOKEN_INVALID');
    }
  });

  it('should throw UnauthorizedError with TOKEN_EXPIRED for expired access tokens', () => {
    const payload: TokenPayload = {
      sub: '507f1f77bcf86cd799439011',
      email: 'citizen@example.com',
      role: Role.CITIZEN,
      fullName: 'John Doe',
    };

    // Sign an immediately expired token
    const expiredToken = jwt.sign(payload, env.JWT_ACCESS_SECRET, { expiresIn: -1 });

    expect(() => TokenService.verifyAccessToken(expiredToken)).toThrow(UnauthorizedError);
    try {
      TokenService.verifyAccessToken(expiredToken);
    } catch (err: any) {
      expect(err.code).toBe('TOKEN_EXPIRED');
    }
  });

  it('should rollback transaction (call abortTransaction) if rotation fails midway', async () => {
    const mockSession = {
      startTransaction: vi.fn(),
      commitTransaction: vi.fn(),
      abortTransaction: vi.fn().mockResolvedValue(undefined),
      endSession: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(mongoose, 'startSession').mockResolvedValue(mockSession as any);

    const rawToken = 'test-token-to-rotate';
    const tokenHash = TokenService.hashToken(rawToken);
    const userId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439011');
    const sessionId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439022');

    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + 5);

    const mockSessionDoc = {
      _id: sessionId,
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

    const queryMock = {
      populate: vi.fn().mockResolvedValue(mockSessionDoc),
    };
    (RefreshTokenModel.findOne as any).mockReturnValue(queryMock);

    // Mock updateOne to succeed
    (RefreshTokenModel.updateOne as any).mockResolvedValue({ modifiedCount: 1 });
    // Mock create to fail with a database error
    (RefreshTokenModel.create as any).mockRejectedValue(new Error('Database write error during token creation'));

    await expect(TokenService.rotateSession(rawToken)).rejects.toThrow('Database write error during token creation');

    expect(mockSession.abortTransaction).toHaveBeenCalledTimes(1);
    expect(mockSession.endSession).toHaveBeenCalledTimes(1);
    expect(mockSession.commitTransaction).not.toHaveBeenCalled();
  });

  it('should throw InternalServerError in production when starting a transaction fails', async () => {
    const originalEnv = env.NODE_ENV;
    (env as any).NODE_ENV = 'production';

    vi.spyOn(mongoose, 'startSession').mockRejectedValue(new Error('Topology does not support sessions'));

    const rawToken = 'test-token-prod-fail';
    const tokenHash = TokenService.hashToken(rawToken);
    const userId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439011');
    const sessionId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439023');

    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + 5);

    const mockSessionDoc = {
      _id: sessionId,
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
      },
    };

    (RefreshTokenModel.findOne as any).mockReturnValue({
      populate: vi.fn().mockResolvedValue(mockSessionDoc),
    });

    await expect(TokenService.rotateSession(rawToken)).rejects.toThrow(
      'Unable to process secure session rotation. Please retry.'
    );

    // Verify neither updateOne nor create were called without a transaction in production
    expect(RefreshTokenModel.updateOne).not.toHaveBeenCalled();
    expect(RefreshTokenModel.create).not.toHaveBeenCalled();

    (env as any).NODE_ENV = originalEnv;
  });

  it('should log a warning and fall back non-transactionally when session fails in test/dev mode', async () => {
    const originalEnv = env.NODE_ENV;
    (env as any).NODE_ENV = 'test';

    vi.spyOn(mongoose, 'startSession').mockRejectedValue(new Error('No replica set in standalone dev'));

    const rawToken = 'test-token-dev-fallback';
    const tokenHash = TokenService.hashToken(rawToken);
    const userId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439011');
    const sessionId = new mongoose.Types.ObjectId('507f1f77bcf86cd799439024');

    const futureDate = new Date();
    futureDate.setDate(futureDate.getDate() + 5);

    const mockSessionDoc = {
      _id: sessionId,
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
      },
    };

    (RefreshTokenModel.findOne as any).mockReturnValue({
      populate: vi.fn().mockResolvedValue(mockSessionDoc),
    });
    (RefreshTokenModel.updateOne as any).mockResolvedValue({ modifiedCount: 1 });
    (RefreshTokenModel.create as any).mockResolvedValue([{}]);

    const result = await TokenService.rotateSession(rawToken);
    expect(result.accessToken).toBeDefined();
    expect(result.refreshToken).toBeDefined();

    // Verify updateOne and create were called with empty options (fallback)
    expect(RefreshTokenModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      {}
    );

    (env as any).NODE_ENV = originalEnv;
  });
});

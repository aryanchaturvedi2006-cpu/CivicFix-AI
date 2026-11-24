import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { RefreshTokenModel, IUser } from '../models/index.js';
import { Role } from '../constants/roles.js';
import { UnauthorizedError, InternalServerError } from '../utils/errors.js';
import { logger } from '../utils/logger.util.js';
import { AuditService } from './audit.service.js';

export interface TokenPayload {
  sub: string;
  email: string;
  role: Role;
  fullName: string;
  departmentId?: string | null;
}

export interface GeneratedTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
}

export class TokenService {
  /**
   * Hashes a raw refresh token using SHA-256 for secure storage.
   */
  public static hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }

  /**
   * Generates a signed short-lived JWT access token.
   */
  public static generateAccessToken(payload: TokenPayload): string {
    return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
      expiresIn: env.JWT_ACCESS_EXPIRES_IN as jwt.SignOptions['expiresIn'],
    });
  }

  /**
   * Generates an unguessable high-entropy refresh token string.
   */
  public static generateRawRefreshToken(): string {
    return `${crypto.randomUUID()}.${crypto.randomBytes(32).toString('hex')}`;
  }

  /**
   * Verifies and decodes an access token.
   */
  public static verifyAccessToken(token: string): TokenPayload {
    try {
      const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET) as TokenPayload;
      return decoded;
    } catch (error) {
      if (error instanceof jwt.TokenExpiredError) {
        throw new UnauthorizedError('Access token has expired', 'TOKEN_EXPIRED');
      }
      throw new UnauthorizedError('Invalid access token', 'TOKEN_INVALID');
    }
  }

  /**
   * Creates and registers a new refresh token session in the database.
   */
  public static async createSession(
    payload: TokenPayload,
    userAgent?: string,
    ipAddress?: string
  ): Promise<GeneratedTokens> {
    const accessToken = this.generateAccessToken(payload);
    const rawRefreshToken = this.generateRawRefreshToken();
    const tokenHash = this.hashToken(rawRefreshToken);

    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + env.JWT_REFRESH_EXPIRES_IN_DAYS);

    const parsedUserId = mongoose.Types.ObjectId.isValid(payload.sub)
      ? new mongoose.Types.ObjectId(payload.sub)
      : payload.sub;

    await RefreshTokenModel.create({
      userId: parsedUserId as any,
      tokenHash,
      expiresAt,
      userAgent: userAgent ?? null,
      ipAddress: ipAddress ?? null,
    });

    return {
      accessToken,
      refreshToken: rawRefreshToken,
      expiresIn: env.JWT_ACCESS_EXPIRES_IN,
    };
  }

  /**
   * Rotates a refresh token: revokes old token, issues a new pair, and detects token reuse.
   */
  public static async rotateSession(
    rawRefreshToken: string,
    userAgent?: string,
    ipAddress?: string
  ): Promise<GeneratedTokens> {
    const tokenHash = this.hashToken(rawRefreshToken);

    const existingSession = await RefreshTokenModel.findOne({ tokenHash }).populate<{
      userId: IUser & { _id: mongoose.Types.ObjectId; id: string };
    }>('userId');

    // 1. Session does not exist
    if (!existingSession) {
      logger.warn('Refresh session lookup failed - unknown token hash', { ipAddress });
      throw new UnauthorizedError('Invalid refresh token', 'REFRESH_TOKEN_INVALID');
    }

    const user = existingSession.userId;
    const userIdStr = user?._id
      ? user._id.toString()
      : (user as any)?.id?.toString() || String(existingSession.userId);
    const sessionIdStr = existingSession._id.toString();
    const userObjectId = (user?._id
      ? user._id
      : (mongoose.Types.ObjectId.isValid(userIdStr)
        ? new mongoose.Types.ObjectId(userIdStr)
        : (existingSession.userId as unknown as mongoose.Types.ObjectId))) as mongoose.Types.ObjectId;

    // 2. Token reuse detection: Token was already revoked or replaced!
    if (existingSession.revokedAt !== null || existingSession.replacedByTokenHash !== null) {
      logger.error('CRITICAL: Refresh token reuse detected! Revoking all active sessions for user.', undefined, {
        userId: userIdStr,
        sessionId: sessionIdStr,
        ipAddress,
      });

      // Revoke all active sessions for this user to protect compromised account
      await RefreshTokenModel.updateMany(
        {
          userId: userObjectId,
          revokedAt: null,
        },
        {
          $set: { revokedAt: new Date() },
        }
      );

      // Record persistent security audit log
      await AuditService.log({
        userId: userIdStr,
        action: 'REFRESH_TOKEN_REUSE_DETECTED',
        entity: 'RefreshToken',
        entityId: sessionIdStr,
        oldValues: {
          sessionId: sessionIdStr,
          revokedAt: existingSession.revokedAt,
          replacedByTokenHash: existingSession.replacedByTokenHash ? '[REPLACED]' : null,
        },
        newValues: {
          allUserSessionsRevoked: true,
        },
        ipAddress,
        userAgent,
      });

      throw new UnauthorizedError(
        'Compromised refresh token detected. All active sessions have been revoked for your security.',
        'TOKEN_REUSE_DETECTED'
      );
    }

    // 3. Check expiration
    if (new Date() > existingSession.expiresAt) {
      await RefreshTokenModel.updateOne(
        { _id: existingSession._id },
        { $set: { revokedAt: new Date() } }
      );
      throw new UnauthorizedError('Refresh token has expired. Please sign in again.', 'REFRESH_TOKEN_EXPIRED');
    }

    // 4. Ensure user account is still active
    if (!user || !user.isActive) {
      throw new UnauthorizedError('User account is deactivated', 'ACCOUNT_INACTIVE');
    }

    // 5. Generate new pair and rotate atomically
    const newRawRefreshToken = this.generateRawRefreshToken();
    const newTokenHash = this.hashToken(newRawRefreshToken);

    const newExpiresAt = new Date();
    newExpiresAt.setDate(newExpiresAt.getDate() + env.JWT_REFRESH_EXPIRES_IN_DAYS);

    const departmentIdStr = user.departmentId ? user.departmentId.toString() : null;

    const payload: TokenPayload = {
      sub: userIdStr,
      email: user.email,
      role: user.role as Role,
      fullName: user.fullName,
      departmentId: departmentIdStr,
    };

    const newAccessToken = this.generateAccessToken(payload);

    let session: mongoose.ClientSession | null = null;
    try {
      session = await mongoose.startSession();
      session.startTransaction();
    } catch (sessionErr) {
      if (session) {
        try {
          await session.endSession();
        } catch {
          // Ignore session cleanup failure
        }
        session = null;
      }

      if (env.NODE_ENV === 'production') {
        logger.error('Failed to initiate database transaction for token rotation in production', sessionErr, {
          userId: userIdStr,
          sessionId: sessionIdStr,
        });
        throw new InternalServerError('Unable to process secure session rotation. Please retry.');
      }

      logger.warn(
        'MongoDB transactions unavailable or session start failed in non-production; falling back to non-transactional rotation',
        { error: (sessionErr as Error).message }
      );
      session = null;
    }

    try {
      const sessionOpt = session ? { session } : {};

      await RefreshTokenModel.updateOne(
        { _id: existingSession._id },
        {
          $set: {
            revokedAt: new Date(),
            replacedByTokenHash: newTokenHash,
          },
        },
        sessionOpt
      );

      await RefreshTokenModel.create(
        [
          {
            userId: userObjectId,
            tokenHash: newTokenHash,
            expiresAt: newExpiresAt,
            userAgent: userAgent ?? null,
            ipAddress: ipAddress ?? null,
          },
        ],
        sessionOpt
      );

      if (session) {
        await session.commitTransaction();
      }
    } catch (txError) {
      if (session) {
        try {
          await session.abortTransaction();
        } catch (abortErr) {
          logger.warn('Failed to abort transaction', { error: (abortErr as Error).message });
        }
      }
      logger.error('Transaction failed during refresh token rotation', txError, {
        userId: userIdStr,
        sessionId: sessionIdStr,
      });
      throw txError;
    } finally {
      if (session) {
        await session.endSession();
      }
    }

    return {
      accessToken: newAccessToken,
      refreshToken: newRawRefreshToken,
      expiresIn: env.JWT_ACCESS_EXPIRES_IN,
    };
  }

  /**
   * Revokes a session on logout and logs the audit event.
   */
  public static async revokeSession(
    rawRefreshToken: string,
    userAgent?: string,
    ipAddress?: string
  ): Promise<{ userId: string } | null> {
    const tokenHash = this.hashToken(rawRefreshToken);
    const session = await RefreshTokenModel.findOne({ tokenHash });

    if (!session) {
      return null;
    }

    const sessionIdStr = session._id.toString();
    const userIdStr = session.userId.toString();

    if (session.revokedAt === null) {
      await RefreshTokenModel.updateOne(
        { _id: session._id },
        { $set: { revokedAt: new Date() } }
      );

      await AuditService.log({
        userId: userIdStr,
        action: 'USER_LOGOUT',
        entity: 'RefreshToken',
        entityId: sessionIdStr,
        ipAddress: ipAddress ?? null,
        userAgent: userAgent ?? null,
      });
    }

    return { userId: userIdStr };
  }
}

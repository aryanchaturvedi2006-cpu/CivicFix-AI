import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import { env } from '../../src/config/env.js';
import {
  UserModel,
  RefreshTokenModel,
  AuditLogModel,
} from '../../src/models/index.js';
import { AuthService } from '../../src/services/auth.service.js';
import { TokenService } from '../../src/services/token.service.js';
import { AuditService } from '../../src/services/audit.service.js';
import { Role } from '../../src/constants/roles.js';
import { ConflictError, UnauthorizedError } from '../../src/utils/errors.js';

describe('Real MongoDB Integration Tests (Replica Set rs0)', () => {
  // Derive isolated test database URI to prevent modifying development data
  const baseUri = env.MONGODB_URI;
  const testDbUri = baseUri.replace(/\/[a-zA-Z0-9_-]+(\?|$)/, '/civicfix_test_integration$1');

  beforeAll(async () => {
    // Ensure existing connection is closed before connecting to test DB
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }

    await mongoose.connect(testDbUri);

    // Sync schema indexes (unique, sparse, compound) in real MongoDB
    await UserModel.syncIndexes();
    await RefreshTokenModel.syncIndexes();
    await AuditLogModel.syncIndexes();

    // Clean test collections before test run
    await UserModel.deleteMany({});
    await RefreshTokenModel.deleteMany({});
    await AuditLogModel.deleteMany({});
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      // Clean up and drop the isolated test database
      await mongoose.connection.db?.dropDatabase();
      await mongoose.disconnect();
    }
  });

  describe('1. User Registration & Unique Constraints', () => {
    it('should register a new citizen with normalized lowercase email in real MongoDB', async () => {
      const result = await AuthService.registerCitizen(
        {
          email: 'Citizen.Test@CivicFix.Org',
          fullName: 'Jane Citizen',
          password: 'SecurePassword123!',
          phone: '+919876543210',
        },
        'Mozilla/5.0 TestBrowser',
        '127.0.0.1'
      );

      expect(result.user.id).toBeDefined();
      expect(result.user.email).toBe('citizen.test@civicfix.org');
      expect(result.tokens.accessToken).toBeDefined();
      expect(result.tokens.refreshToken).toBeDefined();

      // Verify persistence directly in MongoDB
      const doc = await UserModel.findById(result.user.id);
      expect(doc).not.toBeNull();
      expect(doc?.email).toBe('citizen.test@civicfix.org');
      expect(doc?.role).toBe(Role.CITIZEN);
      expect(doc?.isActive).toBe(true);
    });

    it('should enforce unique email constraint on duplicate registration', async () => {
      await expect(
        AuthService.registerCitizen({
          email: 'CITIZEN.TEST@CIVICFIX.ORG', // Duplicate despite casing
          fullName: 'Duplicate Citizen',
          password: 'AnotherPassword123!',
        })
      ).rejects.toThrow(ConflictError);

      // Verify direct native MongoDB duplicate key error 11000
      let native11000Caught = false;
      try {
        await UserModel.collection.insertOne({
          email: 'citizen.test@civicfix.org',
          passwordHash: 'dummyhash',
          fullName: 'Raw Mongo Duplicate',
          role: 'CITIZEN',
          isActive: true,
        });
      } catch (err: any) {
        if (err.code === 11000) {
          native11000Caught = true;
        }
      }
      expect(native11000Caught).toBe(true);
    });

    it('should enforce unique phone constraint when provided', async () => {
      await expect(
        AuthService.registerCitizen({
          email: 'unique.person@civicfix.org',
          fullName: 'Phone Colliding Person',
          password: 'SecurePassword123!',
          phone: '+919876543210', // Already registered in previous test
        })
      ).rejects.toThrow(ConflictError);
    });
  });

  describe('2. Password Protection & select:false Behavior', () => {
    it('should hide passwordHash by default on direct queries and expose only on explicit select', async () => {
      const defaultDoc = await UserModel.findOne({ email: 'citizen.test@civicfix.org' });
      expect(defaultDoc).not.toBeNull();
      expect(defaultDoc?.passwordHash).toBeUndefined();

      const explicitDoc = await UserModel.findOne({ email: 'citizen.test@civicfix.org' }).select('+passwordHash');
      expect(explicitDoc).not.toBeNull();
      expect(explicitDoc?.passwordHash).toBeDefined();
      expect(typeof explicitDoc?.passwordHash).toBe('string');

      const isMatch = await bcrypt.compare('SecurePassword123!', explicitDoc!.passwordHash);
      expect(isMatch).toBe(true);
    });
  });

  describe('3. RefreshToken Persistence & Login', () => {
    let rawRefreshToken: string;
    let userId: string;

    it('should authenticate user and persist hashed refresh token in MongoDB', async () => {
      const loginRes = await AuthService.login(
        {
          email: 'citizen.test@civicfix.org',
          password: 'SecurePassword123!',
        },
        'Mozilla/5.0 TestBrowser',
        '127.0.0.1'
      );

      expect(loginRes.user.email).toBe('citizen.test@civicfix.org');
      expect(loginRes.tokens.accessToken).toBeDefined();
      expect(loginRes.tokens.refreshToken).toBeDefined();

      rawRefreshToken = loginRes.tokens.refreshToken;
      userId = loginRes.user.id;

      // Verify the plaintext token was NEVER saved in MongoDB
      const plaintextMatch = await RefreshTokenModel.findOne({ tokenHash: rawRefreshToken });
      expect(plaintextMatch).toBeNull();

      // Verify the SHA-256 digest is safely persisted
      const tokenHash = TokenService.hashToken(rawRefreshToken);
      const sessionDoc = await RefreshTokenModel.findOne({ tokenHash });
      expect(sessionDoc).not.toBeNull();
      expect(sessionDoc?.userId.toString()).toBe(userId);
      expect(sessionDoc?.revokedAt).toBeNull();
      expect(sessionDoc?.expiresAt.getTime()).toBeGreaterThan(Date.now());
    });

    describe('4. Token Rotation (Atomic Multi-Document Transaction)', () => {
      let rotatedRefreshToken: string;

      it('should atomically revoke old token and create new replacement session on replica set', async () => {
        const rotated = await TokenService.rotateSession(rawRefreshToken, 'NewBrowser', '127.0.0.1');
        expect(rotated.accessToken).toBeDefined();
        expect(rotated.refreshToken).toBeDefined();
        expect(rotated.refreshToken).not.toBe(rawRefreshToken);

        rotatedRefreshToken = rotated.refreshToken;

        const oldHash = TokenService.hashToken(rawRefreshToken);
        const newHash = TokenService.hashToken(rotatedRefreshToken);

        // Check old session status
        const oldSession = await RefreshTokenModel.findOne({ tokenHash: oldHash });
        expect(oldSession).not.toBeNull();
        expect(oldSession?.revokedAt).not.toBeNull();
        expect(oldSession?.replacedByTokenHash).toBe(newHash);

        // Check new session status
        const newSession = await RefreshTokenModel.findOne({ tokenHash: newHash });
        expect(newSession).not.toBeNull();
        expect(newSession?.revokedAt).toBeNull();
        expect(newSession?.userId.toString()).toBe(userId);
      });

      describe('5. Concurrent Refresh Safety & Replay Detection', () => {
        it('should handle simultaneous refresh attempts safely with only one valid successor', async () => {
          // Log in to acquire a fresh active refresh token
          const freshLogin = await AuthService.login({
            email: 'citizen.test@civicfix.org',
            password: 'SecurePassword123!',
          });
          const targetToken = freshLogin.tokens.refreshToken;
          const targetHash = TokenService.hashToken(targetToken);

          // Dispatch two concurrent rotations simultaneously with the exact same token
          const [result1, result2] = await Promise.allSettled([
            TokenService.rotateSession(targetToken, 'ClientA', '127.0.0.1'),
            TokenService.rotateSession(targetToken, 'ClientB', '127.0.0.1'),
          ]);

          // In a transactional MongoDB setup, either one succeeds and one fails (WriteConflict / already rotated),
          // or one succeeds and the second triggers token reuse detection.
          const fulfilledCount = [result1, result2].filter((r) => r.status === 'fulfilled').length;
          const rejectedCount = [result1, result2].filter((r) => r.status === 'rejected').length;

          // Exactly one must succeed or both fail if race condition detected reuse; NEVER two active successors
          expect(fulfilledCount).toBeLessThanOrEqual(1);
          expect(rejectedCount).toBeGreaterThanOrEqual(1);

          // Query MongoDB for all sessions that claim to replace targetHash
          const successorSessions = await RefreshTokenModel.find({
            tokenHash: {
              $in: [
                result1.status === 'fulfilled' ? TokenService.hashToken(result1.value.refreshToken) : '',
                result2.status === 'fulfilled' ? TokenService.hashToken(result2.value.refreshToken) : '',
              ].filter(Boolean),
            },
          });

          // Verify there cannot be more than one active replacement token in the database
          const activeSuccessors = successorSessions.filter((s) => s.revokedAt === null);
          expect(activeSuccessors.length).toBeLessThanOrEqual(1);

          // Now replay the targetToken: should trigger token reuse detection
          try {
            await TokenService.rotateSession(targetToken, 'Attacker', '127.0.0.1');
            expect.fail('Expected token reuse detection to reject replayed token');
          } catch (err: any) {
            expect(err.code).toBe('TOKEN_REUSE_DETECTED');
          }

          // Verify all sessions for this user were invalidated by reuse detection
          const activeSessionsRemaining = await RefreshTokenModel.find({
            userId: new mongoose.Types.ObjectId(userId),
            revokedAt: null,
          });
          expect(activeSessionsRemaining).toHaveLength(0);
        });

        it('should detect token reuse on an already replaced token and revoke all user sessions', async () => {
          // Replay rotatedRefreshToken (which was already used and replaced earlier)
          await expect(
            TokenService.rotateSession(rawRefreshToken, 'AttackerClient', '127.0.0.1')
          ).rejects.toThrow(UnauthorizedError);

          // Verify all active refresh tokens for the user have been revoked
          const activeSessions = await RefreshTokenModel.find({
            userId: new mongoose.Types.ObjectId(userId),
            revokedAt: null,
          });
          expect(activeSessions).toHaveLength(0);
        });
      });

      describe('6. Token Revocation (Logout)', () => {
        it('should revoke active session upon logout in real MongoDB', async () => {
          const freshLogin = await AuthService.login({
            email: 'citizen.test@civicfix.org',
            password: 'SecurePassword123!',
          });
          const activeToken = freshLogin.tokens.refreshToken;
          const tokenHash = TokenService.hashToken(activeToken);

          const logoutRes = await TokenService.revokeSession(activeToken);
          expect(logoutRes).not.toBeNull();
          expect(logoutRes?.userId).toBe(userId);

          const revokedSession = await RefreshTokenModel.findOne({ tokenHash });
          expect(revokedSession?.revokedAt).not.toBeNull();

          // Attempting to rotate a logged-out token triggers reuse detection
          await expect(TokenService.rotateSession(activeToken)).rejects.toThrow(UnauthorizedError);
        });
      });
    });
  });

  describe('7. Multi-Document Transaction Rollback on Replica Set', () => {
    it('should cleanly abort all mutations when a transaction is aborted', async () => {
      const session = await mongoose.startSession();
      session.startTransaction();

      const userToRollback = new UserModel({
        email: 'rollback.user@civicfix.org',
        fullName: 'Rollback User',
        passwordHash: '$2b$10$dummyhashforrollbackverification',
        role: Role.CITIZEN,
        isActive: true,
      });

      await userToRollback.save({ session });

      // Document exists within the active transaction snapshot
      const inTxDoc = await UserModel.findOne({ email: 'rollback.user@civicfix.org' }).session(session);
      expect(inTxDoc).not.toBeNull();

      // Document does NOT exist outside the transaction
      const outsideTxDoc = await UserModel.findOne({ email: 'rollback.user@civicfix.org' });
      expect(outsideTxDoc).toBeNull();

      // Abort transaction
      await session.abortTransaction();
      await session.endSession();

      // Document must not exist after rollback
      const finalDoc = await UserModel.findOne({ email: 'rollback.user@civicfix.org' });
      expect(finalDoc).toBeNull();
    });
  });

  describe('8. Audit Log Persistence & Credential Sanitization', () => {
    it('should persist audit log entries and sanitize confidential keys in real MongoDB', async () => {
      const testUserId = new mongoose.Types.ObjectId();

      await AuditService.log({
        userId: testUserId.toString(),
        action: 'INTEGRATION_TEST_ACTION',
        entity: 'SecurityAudit',
        entityId: 'sec-101',
        oldValues: {
          password: 'TopSecretPassword123',
          token: 'sensitive-token-value',
          status: 'PENDING',
        },
        newValues: {
          status: 'VERIFIED',
          passwordHash: 'anothersecret',
        },
        ipAddress: '127.0.0.1',
        userAgent: 'IntegrationTester/1.0',
      });

      const auditRecord = await AuditLogModel.findOne({
        action: 'INTEGRATION_TEST_ACTION',
        entityId: 'sec-101',
      });

      expect(auditRecord).not.toBeNull();
      expect(auditRecord?.entity).toBe('SecurityAudit');
      expect(auditRecord?.userId?.toString()).toBe(testUserId.toString());

      // Verify that sensitive fields are completely redacted
      expect(auditRecord?.oldValues?.password).toBe('[REDACTED]');
      expect(auditRecord?.oldValues?.token).toBe('[REDACTED]');
      expect(auditRecord?.oldValues?.status).toBe('PENDING');
      expect(auditRecord?.newValues?.passwordHash).toBe('[REDACTED]');
      expect(auditRecord?.newValues?.status).toBe('VERIFIED');
    });
  });
});

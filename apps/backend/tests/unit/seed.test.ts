import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import {
  seedDatabase,
  validateSeedEnvironment,
  CANONICAL_DEPARTMENTS,
  SEED_USERS,
  buildDefaultSlaPolicies,
} from '../../src/scripts/seed.js';
import * as databaseModule from '../../src/config/database.js';
import { DepartmentModel, UserModel } from '../../src/models/index.js';
import { Role } from '../../src/constants/roles.js';

// Mock dependencies
vi.mock('../../src/models/index.js', () => ({
  DepartmentModel: {
    findOne: vi.fn(),
    create: vi.fn(),
  },
  UserModel: {
    findOne: vi.fn(),
    create: vi.fn(),
  },
}));

vi.mock('../../src/config/database.js', () => ({
  connectDatabase: vi.fn().mockResolvedValue({} as typeof mongoose),
  disconnectDatabase: vi.fn().mockResolvedValue(undefined),
}));

describe('Database Seeder Subsystem (M4C Phase 2.3)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
    delete process.env.ALLOW_PRODUCTION_SEED;
    delete process.env.SEED_DEFAULT_PASSWORD;
    delete process.env.SEED_ADMIN_PASSWORD;
    delete process.env.SEED_AUTHORITY_PASSWORD;
    delete process.env.SEED_WORKER_PASSWORD;
    delete process.env.SEED_CITIZEN_PASSWORD;
    delete process.env.SEED_FORCE_UPDATE_DEPARTMENTS;
    process.env.NODE_ENV = 'development';
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe('Credential Validation & Fail-Fast Guardrails', () => {
    it('should fail fast before database connection if no credentials are provided in development', () => {
      expect(() => validateSeedEnvironment()).toThrow(
        /Seeding aborted: No password configured for admin@civicfix\.gov/
      );
    });

    it('should resolve fallback password for all accounts in non-production when SEED_DEFAULT_PASSWORD is set', () => {
      process.env.SEED_DEFAULT_PASSWORD = 'DevTestPassword!2026';

      const result = validateSeedEnvironment();
      expect(result.isProduction).toBe(false);
      expect(result.forceUpdateDepts).toBe(false);
      expect(result.usersToSeed.length).toBe(4);
      expect(result.resolvedPasswords.get('admin@civicfix.gov')).toBe('DevTestPassword!2026');
      expect(result.resolvedPasswords.get('citizen@example.com')).toBe('DevTestPassword!2026');
    });

    it('should prefer specific account passwords over fallback in non-production', () => {
      process.env.SEED_DEFAULT_PASSWORD = 'DevFallbackPassword!2026';
      process.env.SEED_ADMIN_PASSWORD = 'SpecificAdminPassword!2026';

      const result = validateSeedEnvironment();
      expect(result.resolvedPasswords.get('admin@civicfix.gov')).toBe('SpecificAdminPassword!2026');
      expect(result.resolvedPasswords.get('citizen@example.com')).toBe('DevFallbackPassword!2026');
    });

    it('should block production seeding if ALLOW_PRODUCTION_SEED is not true', () => {
      process.env.NODE_ENV = 'production';
      process.env.SEED_ADMIN_PASSWORD = 'SuperSecureProductionPass2026!';
      process.env.SEED_AUTHORITY_PASSWORD = 'SuperSecureProductionPass2026!';
      process.env.SEED_WORKER_PASSWORD = 'SuperSecureProductionPass2026!';

      expect(() => validateSeedEnvironment()).toThrow(
        /Production database seeding blocked\. To execute in production, set ALLOW_PRODUCTION_SEED=true/
      );
    });

    it('should reject production seeding if SEED_FORCE_UPDATE_DEPARTMENTS=true is attempted in production', () => {
      process.env.NODE_ENV = 'production';
      process.env.ALLOW_PRODUCTION_SEED = 'true';
      process.env.SEED_FORCE_UPDATE_DEPARTMENTS = 'true';
      process.env.SEED_ADMIN_PASSWORD = 'SuperSecureProductionPass2026!';
      process.env.SEED_AUTHORITY_PASSWORD = 'SuperSecureProductionPass2026!';
      process.env.SEED_WORKER_PASSWORD = 'SuperSecureProductionPass2026!';

      expect(() => validateSeedEnvironment()).toThrow(
        /Department force updates are strictly prohibited in production mode/
      );
    });

    it('should reject production passwords that are shorter than 12 characters', () => {
      process.env.NODE_ENV = 'production';
      process.env.ALLOW_PRODUCTION_SEED = 'true';
      process.env.SEED_ADMIN_PASSWORD = 'Short1!';
      process.env.SEED_AUTHORITY_PASSWORD = 'SuperSecureProductionPass2026!';
      process.env.SEED_WORKER_PASSWORD = 'SuperSecureProductionPass2026!';

      expect(() => validateSeedEnvironment()).toThrow(
        /Production credentials must be explicitly provided and contain at least 12 characters/
      );
    });

    it('should reject common weak patterns in production credentials', () => {
      process.env.NODE_ENV = 'production';
      process.env.ALLOW_PRODUCTION_SEED = 'true';
      process.env.SEED_ADMIN_PASSWORD = 'adminpassword2026_secure!';
      process.env.SEED_AUTHORITY_PASSWORD = 'SuperSecureProductionPass2026!';
      process.env.SEED_WORKER_PASSWORD = 'SuperSecureProductionPass2026!';

      expect(() => validateSeedEnvironment()).toThrow(
        /Production seeding error: Insecure password provided in SEED_ADMIN_PASSWORD/
      );
    });

    it('should strictly exclude sample citizen account in production mode', () => {
      process.env.NODE_ENV = 'production';
      process.env.ALLOW_PRODUCTION_SEED = 'true';
      process.env.SEED_ADMIN_PASSWORD = 'SuperSecureProductionRoot2026!';
      process.env.SEED_AUTHORITY_PASSWORD = 'SuperSecureProductionAuth2026!';
      process.env.SEED_WORKER_PASSWORD = 'SuperSecureProductionWorker2026!';
      // SEED_CITIZEN_PASSWORD is not set and should NOT be required in production

      const result = validateSeedEnvironment();
      expect(result.isProduction).toBe(true);
      expect(result.usersToSeed.some((u) => u.email === 'citizen@example.com')).toBe(false);
      expect(result.usersToSeed.length).toBe(3);
      expect(result.resolvedPasswords.has('citizen@example.com')).toBe(false);
    });
  });

  describe('Department Seeding & Data Preservation', () => {
    it('should preserve existing departments by default without overwriting configuration', async () => {
      process.env.SEED_DEFAULT_PASSWORD = 'DevTestPassword!2026';

      const mockExistingDept = {
        _id: new mongoose.Types.ObjectId('65f1a2a2a2a2a2a2a2a2a2a2'),
        name: 'Custom Admin Roads Dept',
        code: 'ROADS',
        description: 'Custom description by authority',
        isActive: true,
        slaPolicies: [{ category: 'ROAD_DAMAGE', severity: 'CRITICAL', targetHours: 12 }],
        save: vi.fn(),
      };

      vi.mocked(DepartmentModel.findOne).mockResolvedValue(mockExistingDept as any);
      vi.mocked(UserModel.findOne).mockResolvedValue({ _id: 'usr-1', email: 'admin@civicfix.gov' } as any);

      await seedDatabase();

      // Verified: findOne was called to check existence
      expect(DepartmentModel.findOne).toHaveBeenCalledWith({ code: 'ROADS' });
      // Verified: create was NOT called because department exists
      expect(DepartmentModel.create).not.toHaveBeenCalled();
      // Verified: save was NOT called because force update is disabled
      expect(mockExistingDept.save).not.toHaveBeenCalled();
    });

    it('should create missing departments with default SLA policies', async () => {
      process.env.SEED_DEFAULT_PASSWORD = 'DevTestPassword!2026';

      vi.mocked(DepartmentModel.findOne).mockResolvedValue(null);
      vi.mocked(DepartmentModel.create).mockImplementation(async (data: any) => ({
        _id: new mongoose.Types.ObjectId('65f1a2a2a2a2a2a2a2a2a2a2'),
        ...data,
      }));
      vi.mocked(UserModel.findOne).mockResolvedValue({ _id: 'usr-1' } as any);

      await seedDatabase();

      expect(DepartmentModel.create).toHaveBeenCalledTimes(CANONICAL_DEPARTMENTS.length);
      expect(DepartmentModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 'ROADS',
          name: 'Roads & Infrastructure',
          slaPolicies: expect.arrayContaining([
            expect.objectContaining({
              category: 'ROAD_DAMAGE',
              severity: 'CRITICAL',
              targetHours: 24,
            }),
          ]),
        })
      );
    });

    it('should allow forced department update only in non-production with explicit opt-in', async () => {
      process.env.SEED_DEFAULT_PASSWORD = 'DevTestPassword!2026';
      process.env.SEED_FORCE_UPDATE_DEPARTMENTS = 'true';

      const mockExistingDept = {
        _id: new mongoose.Types.ObjectId('65f1a2a2a2a2a2a2a2a2a2a2'),
        name: 'Old Name',
        code: 'ROADS',
        description: 'Old Description',
        isActive: false,
        slaPolicies: [],
        save: vi.fn().mockResolvedValue(undefined),
      };

      vi.mocked(DepartmentModel.findOne).mockImplementation(async (query: any) => {
        if (query.code === 'ROADS') {
          return mockExistingDept as any;
        }
        return null;
      });
      vi.mocked(DepartmentModel.create).mockImplementation(async (data: any) => ({
        _id: new mongoose.Types.ObjectId(),
        ...data,
      }));
      vi.mocked(UserModel.findOne).mockResolvedValue({ _id: 'usr-1' } as any);

      await seedDatabase();

      expect(mockExistingDept.save).toHaveBeenCalled();
      expect(mockExistingDept.name).toBe('Roads & Infrastructure');
      expect(mockExistingDept.isActive).toBe(true);
      expect(mockExistingDept.slaPolicies.length).toBeGreaterThan(0);
    });
  });

  describe('User Seeding, Password Hashing & Idempotency', () => {
    it('should skip creating users that already exist without modifying their records', async () => {
      process.env.SEED_DEFAULT_PASSWORD = 'DevTestPassword!2026';

      vi.mocked(DepartmentModel.findOne).mockResolvedValue({ _id: 'dept-1' } as any);
      vi.mocked(UserModel.findOne).mockResolvedValue({
        _id: 'usr-existing-admin',
        email: 'admin@civicfix.gov',
        role: Role.ADMIN,
      } as any);

      const hashSpy = vi.spyOn(bcrypt, 'hash');

      await seedDatabase();

      expect(UserModel.findOne).toHaveBeenCalledWith({ email: 'admin@civicfix.gov' });
      expect(UserModel.create).not.toHaveBeenCalled();
      expect(hashSpy).not.toHaveBeenCalled();
    });

    it('should hash new user passwords with bcrypt before persisting', async () => {
      process.env.SEED_DEFAULT_PASSWORD = 'DevTestPassword!2026';

      vi.mocked(DepartmentModel.findOne).mockResolvedValue({ _id: 'dept-roads' } as any);
      vi.mocked(UserModel.findOne).mockResolvedValue(null);
      vi.mocked(UserModel.create).mockResolvedValue({} as any);

      const hashSpy = vi.spyOn(bcrypt, 'hash');

      await seedDatabase();

      // All 4 users created
      expect(UserModel.create).toHaveBeenCalledTimes(4);
      // Bcrypt hash was called for each new user
      expect(hashSpy).toHaveBeenCalledTimes(4);
      expect(hashSpy).toHaveBeenCalledWith('DevTestPassword!2026', expect.any(Number));

      // Verify that created document receives hashed string, not plaintext password
      expect(UserModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'admin@civicfix.gov',
          role: Role.ADMIN,
          passwordHash: expect.any(String),
        })
      );
    });
  });

  describe('Database Connection Lifecycle & Error Resilience', () => {
    it('should fail fast without calling connectDatabase when credentials check fails', async () => {
      await expect(seedDatabase()).rejects.toThrow(/Seeding aborted/);
      expect(databaseModule.connectDatabase).not.toHaveBeenCalled();
      expect(databaseModule.disconnectDatabase).not.toHaveBeenCalled();
    });

    it('should disconnect cleanly in finally block upon successful seeding', async () => {
      process.env.SEED_DEFAULT_PASSWORD = 'DevTestPassword!2026';

      vi.mocked(DepartmentModel.findOne).mockResolvedValue({ _id: 'dept-1' } as any);
      vi.mocked(UserModel.findOne).mockResolvedValue({ _id: 'usr-1' } as any);

      await seedDatabase();

      expect(databaseModule.connectDatabase).toHaveBeenCalledTimes(1);
      expect(databaseModule.disconnectDatabase).toHaveBeenCalledTimes(1);
    });

    it('should disconnect cleanly in finally block even when a database operation fails', async () => {
      process.env.SEED_DEFAULT_PASSWORD = 'DevTestPassword!2026';

      vi.mocked(DepartmentModel.findOne).mockRejectedValue(new Error('Fatal MongoDB connection loss'));

      await expect(seedDatabase()).rejects.toThrow('Fatal MongoDB connection loss');

      expect(databaseModule.connectDatabase).toHaveBeenCalledTimes(1);
      expect(databaseModule.disconnectDatabase).toHaveBeenCalledTimes(1);
    });
  });
});

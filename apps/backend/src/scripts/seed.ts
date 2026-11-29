import bcrypt from 'bcrypt';
import { connectDatabase, disconnectDatabase } from '../config/database.js';
import { env } from '../config/env.js';
import { DepartmentModel, UserModel } from '../models/index.js';
import { Role } from '../constants/roles.js';
import { ComplaintCategory, SeverityLevel } from '../constants/status.js';
import { logger } from '../utils/logger.util.js';

export interface SeedDepartmentDefinition {
  name: string;
  code: string;
  description: string;
  isActive: boolean;
}

export const CANONICAL_DEPARTMENTS: SeedDepartmentDefinition[] = [
  {
    name: 'Roads & Infrastructure',
    code: 'ROADS',
    description: 'Potholes, road damage, and footpath repairs',
    isActive: true,
  },
  {
    name: 'Sanitation & Solid Waste',
    code: 'SANITATION',
    description: 'Garbage accumulation and street cleaning',
    isActive: true,
  },
  {
    name: 'Electrical & Streetlights',
    code: 'ELECTRICAL',
    description: 'Broken streetlights and exposed wiring',
    isActive: true,
  },
  {
    name: 'Water Supply & Drainage',
    code: 'WATER_DRAIN',
    description: 'Water leakages, pipeline bursts, and blocked drains',
    isActive: true,
  },
];

export const SLA_TARGET_HOURS: Record<SeverityLevel, number> = {
  [SeverityLevel.CRITICAL]: 24,
  [SeverityLevel.HIGH]: 48,
  [SeverityLevel.MEDIUM]: 72,
  [SeverityLevel.LOW]: 120,
};

export const SEED_CATEGORIES: ComplaintCategory[] = [
  ComplaintCategory.ROAD_DAMAGE,
  ComplaintCategory.GARBAGE,
  ComplaintCategory.STREETLIGHT,
  ComplaintCategory.WATER_LEAKAGE,
  ComplaintCategory.DRAINAGE,
  ComplaintCategory.OTHER,
];

export function buildDefaultSlaPolicies() {
  const policies = [];
  for (const category of SEED_CATEGORIES) {
    for (const [severity, hours] of Object.entries(SLA_TARGET_HOURS)) {
      policies.push({
        category,
        severity: severity as SeverityLevel,
        targetHours: hours,
      });
    }
  }
  return policies;
}

export interface SeedUserDefinition {
  email: string;
  fullName: string;
  role: Role;
  phone: string;
  departmentCode?: string;
  envKey: string;
  productionEligible: boolean;
}

export const SEED_USERS: SeedUserDefinition[] = [
  {
    email: 'admin@civicfix.gov',
    fullName: 'System Administrator',
    role: Role.ADMIN,
    phone: '+919000000001',
    envKey: 'SEED_ADMIN_PASSWORD',
    productionEligible: true,
  },
  {
    email: 'officer.roads@civicfix.gov',
    fullName: 'Roads Authority Officer',
    role: Role.AUTHORITY,
    phone: '+919000000002',
    departmentCode: 'ROADS',
    envKey: 'SEED_AUTHORITY_PASSWORD',
    productionEligible: true,
  },
  {
    email: 'worker.roads@civicfix.gov',
    fullName: 'Field Technician John',
    role: Role.WORKER,
    phone: '+919000000003',
    departmentCode: 'ROADS',
    envKey: 'SEED_WORKER_PASSWORD',
    productionEligible: true,
  },
  {
    email: 'citizen@example.com',
    fullName: 'Sample Citizen',
    role: Role.CITIZEN,
    phone: '+919000000004',
    envKey: 'SEED_CITIZEN_PASSWORD',
    productionEligible: false,
  },
];

/**
 * Validates credentials and environment configuration prior to database connection.
 * Fails fast before initiating any network connections or writes.
 */
export function validateSeedEnvironment(): {
  isProduction: boolean;
  forceUpdateDepts: boolean;
  usersToSeed: SeedUserDefinition[];
  resolvedPasswords: Map<string, string>;
} {
  const currentEnv = process.env.NODE_ENV || env.NODE_ENV || 'development';
  const isProduction = currentEnv === 'production';
  const forceUpdateDepts = process.env.SEED_FORCE_UPDATE_DEPARTMENTS === 'true';

  if (isProduction) {
    if (process.env.ALLOW_PRODUCTION_SEED !== 'true') {
      throw new Error(
        'Production database seeding blocked. To execute in production, set ALLOW_PRODUCTION_SEED=true with explicit SEED_*_PASSWORD credentials.'
      );
    }
    if (forceUpdateDepts) {
      throw new Error('Department force updates are strictly prohibited in production mode.');
    }
  }

  // Filter accounts: in production, sample citizen account is strictly excluded
  const usersToSeed = SEED_USERS.filter((u) => !isProduction || u.productionEligible);
  const resolvedPasswords = new Map<string, string>();

  for (const user of usersToSeed) {
    const explicitPassword = process.env[user.envKey];

    if (isProduction) {
      if (!explicitPassword || explicitPassword.trim().length < 12) {
        throw new Error(
          `Production seeding error: Missing or insufficiently strong password in ${user.envKey}. ` +
            `Production credentials must be explicitly provided and contain at least 12 characters.`
        );
      }
      const lower = explicitPassword.toLowerCase();
      if (lower.includes('password') || lower.includes('admin') || lower.includes('123456')) {
        throw new Error(
          `Production seeding error: Insecure password provided in ${user.envKey}. Common patterns are rejected.`
        );
      }
      resolvedPasswords.set(user.email, explicitPassword);
    } else {
      // Non-production fallback resolution
      if (explicitPassword && explicitPassword.trim().length > 0) {
        resolvedPasswords.set(user.email, explicitPassword);
      } else {
        const defaultDevPassword = process.env.SEED_DEFAULT_PASSWORD;
        if (defaultDevPassword && defaultDevPassword.trim().length > 0) {
          resolvedPasswords.set(user.email, defaultDevPassword);
        } else {
          throw new Error(
            `Seeding aborted: No password configured for ${user.email}. ` +
              `Please set ${user.envKey} or SEED_DEFAULT_PASSWORD in your environment before running seeder.`
          );
        }
      }
    }
  }

  return {
    isProduction,
    forceUpdateDepts,
    usersToSeed,
    resolvedPasswords,
  };
}

/**
 * Main seeding function that connects to MongoDB, seeds departments, and seeds initial users.
 * Guarantees clean disconnection in a finally block if connected.
 */
export async function seedDatabase(): Promise<void> {
  // Step 1: Validate credentials and environment fast before connecting to DB
  const { isProduction, forceUpdateDepts, usersToSeed, resolvedPasswords } = validateSeedEnvironment();

  logger.info(`Starting database seed process in [${isProduction ? 'production' : 'non-production'}] mode...`);

  let dbConnected = false;
  try {
    await connectDatabase();
    dbConnected = true;

    // Step 2: Department Seeding with Data Preservation
    const defaultSlaPolicies = buildDefaultSlaPolicies();
    const departmentMap: Record<string, string> = {};

    for (const deptDef of CANONICAL_DEPARTMENTS) {
      const normalizedCode = deptDef.code.toUpperCase().trim();
      const existing = await DepartmentModel.findOne({ code: normalizedCode });

      if (existing) {
        departmentMap[normalizedCode] = existing._id.toString();
        if (forceUpdateDepts) {
          existing.name = deptDef.name;
          existing.description = deptDef.description;
          existing.isActive = deptDef.isActive;
          existing.slaPolicies = defaultSlaPolicies;
          await existing.save();
          logger.info(`Updated existing department configuration: ${normalizedCode} [forced update mode]`);
        } else {
          logger.info(`Preserved existing department: ${normalizedCode} [skipping overwrite]`);
        }
      } else {
        const created = await DepartmentModel.create({
          name: deptDef.name,
          code: normalizedCode,
          description: deptDef.description,
          isActive: deptDef.isActive,
          slaPolicies: defaultSlaPolicies,
        });
        departmentMap[normalizedCode] = created._id.toString();
        logger.info(`Created missing department: ${normalizedCode}`);
      }
    }

    // Step 3: User Seeding with Non-Destructive Credentials
    const saltRounds = env.BCRYPT_SALT_ROUNDS ?? 12;

    for (const userDef of usersToSeed) {
      const normalizedEmail = userDef.email.toLowerCase().trim();
      const existingUser = await UserModel.findOne({ email: normalizedEmail });

      if (existingUser) {
        logger.info(`Preserved existing user: ${normalizedEmail} [credentials and role untouched]`);
        continue;
      }

      const rawPassword = resolvedPasswords.get(userDef.email);
      if (!rawPassword) {
        throw new Error(`Internal error: Missing resolved password for ${normalizedEmail}`);
      }

      const passwordHash = await bcrypt.hash(rawPassword, saltRounds);
      const departmentId = userDef.departmentCode ? departmentMap[userDef.departmentCode] : null;

      await UserModel.create({
        email: normalizedEmail,
        fullName: userDef.fullName,
        passwordHash,
        role: userDef.role,
        phone: userDef.phone,
        departmentId: departmentId ?? null,
        isActive: true,
      });

      logger.info(`Created seeded user account: ${normalizedEmail} [role: ${userDef.role}]`);
    }

    logger.info('Database seeding process completed successfully.');
  } catch (error) {
    logger.error('Database seeding failed', error as Error);
    throw error;
  } finally {
    if (dbConnected) {
      try {
        await disconnectDatabase();
      } catch (disconnectErr) {
        logger.warn('Error during seeder database disconnect', {
          error: disconnectErr instanceof Error ? disconnectErr.message : String(disconnectErr),
        });
      }
    }
  }
}

// Direct script execution entrypoint
if (process.argv[1]?.includes('seed.ts') || process.argv[1]?.includes('seed.js')) {
  seedDatabase()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
}

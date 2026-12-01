import dotenv from 'dotenv';
import { z } from 'zod';

// Load environment variables from .env file
dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(5000),
  API_PREFIX: z.string().default('/api/v1'),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),

  // Database
  MONGODB_URI: z
    .string()
    .min(1, 'MONGODB_URI is required')
    .default('mongodb://localhost:27017/civicfix_db?replicaSet=rs0&directConnection=true'),

  // Authentication & Security
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_IN_DAYS: z.coerce.number().default(7),
  BCRYPT_SALT_ROUNDS: z.coerce.number().default(12),
  GOOGLE_CLIENT_ID: z.string().optional(),

  // Rate Limiting
  RATE_LIMIT_WINDOW_MS: z.coerce.number().default(15 * 60 * 1000), // 15 mins
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().default(100),
  AUTH_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().default(10),

  // AI Microservice
  AI_SERVICE_URL: z.string().url().default('http://localhost:8000'),
  AI_SERVICE_TIMEOUT_MS: z.coerce.number().default(3000),

  // Duplicate Complaint Detection
  DUPLICATE_RADIUS_METERS: z.coerce.number().positive().default(100),
  DUPLICATE_SIMILARITY_THRESHOLD: z.coerce.number().min(0).max(1).default(0.45),
  DUPLICATE_TIME_WINDOW_DAYS: z.coerce.number().positive().default(7),
  DUPLICATE_MAX_CANDIDATES: z.coerce.number().int().min(1).max(10).default(5),
  AUTO_MARK_DUPLICATES: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  // Storage
  STORAGE_PROVIDER: z.enum(['local', 'cloudinary']).default('local'),
  UPLOAD_DIR: z.string().default('./uploads'),
  CLOUDINARY_CLOUD_NAME: z.string().optional(),
  CLOUDINARY_API_KEY: z.string().optional(),
  CLOUDINARY_API_SECRET: z.string().optional(),
});

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
  const errorDetails = parsedEnv.error.format();
  console.error('Invalid environment configuration:', JSON.stringify(errorDetails, null, 2));
  throw new Error('Environment configuration validation failed');
}

export const env = parsedEnv.data;
export type Env = z.infer<typeof envSchema>;

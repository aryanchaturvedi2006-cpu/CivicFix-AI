import { z } from 'zod';
import mongoose from 'mongoose';
import { ComplaintCategory, ComplaintStatus, SeverityLevel } from '../constants/status.js';
import { isValidTrackingNumber } from '../utils/tracking.util.js';
import { isValidISODateString, parseDateBoundary } from '../utils/date.util.js';

/**
 * Preprocessor and validator for geographic coordinates (latitude and longitude).
 * Handles string-to-number coercion commonly encountered in multipart/form-data.
 * Strictly rejects empty strings, non-numeric strings, NaN, and +/-Infinity.
 */
function createCoordinateSchema(coordName: string, min: number, max: number) {
  return z.preprocess(
    (val) => {
      if (typeof val === 'number') {
        return val;
      }
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (trimmed === '') {
          return NaN;
        }
        return Number(trimmed);
      }
      return NaN;
    },
    z
      .number({
        required_error: `${coordName} is required`,
        invalid_type_error: `${coordName} must be a valid number`,
      })
      .refine((n) => !isNaN(n), {
        message: `${coordName} must be a valid numeric value`,
      })
      .refine((n) => isFinite(n), {
        message: `${coordName} must be a finite number`,
      })
      .refine((n) => n >= min && n <= max, {
        message: `${coordName} must be between ${min} and ${max} degrees`,
      })
  );
}

/**
 * Body schema for complaint submission.
 * Enforces field lengths, enum values, and geographic coordinate bounds.
 */
export const submitComplaintBody = z.object({
  title: z
    .string({ required_error: 'Title is required' })
    .trim()
    .min(5, 'Title must be at least 5 characters long')
    .max(100, 'Title cannot exceed 100 characters'),

  description: z
    .string({ required_error: 'Description is required' })
    .trim()
    .min(15, 'Description must be at least 15 characters long')
    .max(2000, 'Description cannot exceed 2000 characters'),

  category: z.nativeEnum(ComplaintCategory, {
    errorMap: () => ({ message: 'Invalid complaint category. Must match a valid municipal category.' }),
  }),

  latitude: createCoordinateSchema('Latitude', -90, 90),

  longitude: createCoordinateSchema('Longitude', -180, 180),

  address: z
    .string()
    .trim()
    .max(255, 'Address cannot exceed 255 characters')
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),

  wardNumber: z
    .string()
    .trim()
    .max(50, 'Ward number cannot exceed 50 characters')
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
});

export const submitComplaintSchema = {
  body: submitComplaintBody,
};

export type SubmitComplaintInput = z.infer<typeof submitComplaintBody>;

/**
 * Validation schema for GET /api/v1/complaints/:id
 */
export const getComplaintByIdSchema = {
  params: z.object({
    id: z
      .string({ required_error: 'Complaint ID is required' })
      .trim()
      .refine((val) => mongoose.Types.ObjectId.isValid(val), {
        message: 'Invalid complaint ID format',
      }),
  }),
};

/**
 * Validation schema for GET /api/v1/complaints/tracking/:trackingNumber
 */
export const getComplaintByTrackingSchema = {
  params: z.object({
    trackingNumber: z
      .string({ required_error: 'Tracking number is required' })
      .trim()
      .refine((val) => isValidTrackingNumber(val), {
        message: 'Invalid tracking number format. Expected format: CF-YYYYMMDD-XXXXXXXX with valid Crockford Base32 characters.',
      }),
  }),
};

/**
 * Shared query filter fields for complaint listings across Admin, Citizen, and Department routes.
 */
export const baseComplaintFilterFields = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
  status: z
    .nativeEnum(ComplaintStatus, {
      errorMap: () => ({ message: 'Invalid complaint status' }),
    })
    .optional(),
  category: z
    .nativeEnum(ComplaintCategory, {
      errorMap: () => ({ message: 'Invalid complaint category' }),
    })
    .optional(),
  severity: z
    .nativeEnum(SeverityLevel, {
      errorMap: () => ({ message: 'Invalid severity level' }),
    })
    .optional(),
  priority: z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']).optional(),
  sort: z.enum(['priority', 'newest']).optional(),
  from: z
    .string()
    .trim()
    .refine((val) => isValidISODateString(val), {
      message: 'Invalid from date format',
    })
    .optional(),
  to: z
    .string()
    .trim()
    .refine((val) => isValidISODateString(val), {
      message: 'Invalid to date format',
    })
    .optional(),
  search: z
    .string()
    .trim()
    .max(100, { message: 'Search query cannot exceed 100 characters' })
    .optional(),
};

/**
 * Validates that the 'from' date is earlier than or equal to the 'to' date when both are provided.
 * Uses inclusive upper boundary for date-only 'to' strings (ending at 23:59:59.999Z).
 */
export function refineDateRange<T extends z.ZodRawShape>(shape: T) {
  return z.object(shape).refine(
    (data: any) => {
      if (data.from && data.to) {
        if (!isValidISODateString(data.from) || !isValidISODateString(data.to)) {
          return true;
        }
        const fromDate = parseDateBoundary(data.from, 'start');
        const toDate = parseDateBoundary(data.to, 'end');
        return fromDate.getTime() <= toDate.getTime();
      }
      return true;
    },
    {
      message: 'Invalid date range: "from" date must be earlier than or equal to "to" date',
      path: ['from'],
    }
  );
}

/**
 * Validation schema for GET /api/v1/complaints/citizen/me
 */
export const listCitizenComplaintsSchema = {
  query: refineDateRange(baseComplaintFilterFields),
};

/**
 * Validation schema for GET /api/v1/complaints/department/:departmentId
 */
export const listDepartmentComplaintsSchema = {
  params: z.object({
    departmentId: z
      .string({ required_error: 'Department ID is required' })
      .trim()
      .refine((val) => mongoose.Types.ObjectId.isValid(val), {
        message: 'Invalid department ID format',
      }),
  }),
  query: refineDateRange(baseComplaintFilterFields),
};

/**
 * Validation schema for GET /api/v1/complaints (Admin global overview)
 */
export const listAllComplaintsSchema = {
  query: refineDateRange({
    ...baseComplaintFilterFields,
    unrouted: z
      .preprocess((val) => {
        if (typeof val === 'string') {
          const lower = val.trim().toLowerCase();
          if (lower === 'true') return true;
          if (lower === 'false') return false;
        }
        return val;
      }, z.boolean())
      .optional(),
    departmentId: z
      .string()
      .trim()
      .refine((val) => !val || mongoose.Types.ObjectId.isValid(val), {
        message: 'Invalid department ID format',
      })
      .optional(),
  }),
};

/**
 * Validation schema for PATCH /api/v1/complaints/:id/status
 */
export const updateComplaintStatusSchema = {
  params: z.object({
    id: z
      .string({ required_error: 'Complaint ID is required' })
      .trim()
      .refine((val) => mongoose.Types.ObjectId.isValid(val), {
        message: 'Invalid complaint ID format',
      }),
  }),
  body: z.object({
    status: z.nativeEnum(ComplaintStatus, {
      errorMap: () => ({ message: 'Invalid complaint status' }),
    }),
    comment: z
      .string()
      .trim()
      .max(1000, 'Comment cannot exceed 1000 characters')
      .optional()
      .transform((val) => (val && val.length > 0 ? val : undefined)),
  }),
};

/**
 * Validation schema for POST /api/v1/complaints/:id/assign
 */
export const assignComplaintSchema = {
  params: z.object({
    id: z
      .string({ required_error: 'Complaint ID is required' })
      .trim()
      .refine((val) => mongoose.Types.ObjectId.isValid(val), {
        message: 'Invalid complaint ID format',
      }),
  }),
  body: z.object({
    workerId: z
      .string({ required_error: 'Worker ID is required' })
      .trim()
      .refine((val) => mongoose.Types.ObjectId.isValid(val), {
        message: 'Invalid worker ID format',
      }),
    departmentId: z
      .string()
      .trim()
      .optional()
      .refine((val) => !val || mongoose.Types.ObjectId.isValid(val), {
        message: 'Invalid department ID format',
      }),
    notes: z
      .string()
      .trim()
      .max(1000, 'Notes cannot exceed 1000 characters')
      .optional()
      .transform((val) => (val && val.length > 0 ? val : undefined)),
  }),
};

/**
 * Validation schema for POST /api/v1/complaints/:id/duplicate
 */
export const markDuplicateSchema = {
  params: z.object({
    id: z
      .string({ required_error: 'Complaint ID is required' })
      .trim()
      .refine((val) => mongoose.Types.ObjectId.isValid(val), {
        message: 'Invalid complaint ID format',
      }),
  }),
  body: z.object({
    primaryComplaintId: z
      .string({ required_error: 'Primary complaint ID is required' })
      .trim()
      .refine((val) => mongoose.Types.ObjectId.isValid(val), {
        message: 'Invalid primary complaint ID format',
      }),
  }),
};

/**
 * Validation schema for POST /api/v1/complaints/:id/proof
 */
export const uploadResolutionProofSchema = {
  params: z.object({
    id: z
      .string({ required_error: 'Complaint ID is required' })
      .trim()
      .refine((val) => mongoose.Types.ObjectId.isValid(val), {
        message: 'Invalid complaint ID format',
      }),
  }),
};

/**
 * Validation schema for POST /api/v1/complaints/:id/upvote
 */
export const upvoteComplaintSchema = {
  params: z.object({
    id: z
      .string({ required_error: 'Complaint ID is required' })
      .trim()
      .refine((val) => mongoose.Types.ObjectId.isValid(val), {
        message: 'Invalid complaint ID format',
      }),
  }),
};

/**
 * Validation schema for POST /api/v1/complaints/check-duplicates
 * Allows optional coordinates so missing-coordinate checks degrade gracefully.
 */
export const checkDuplicatesSchema = {
  body: z.object({
    title: z
      .string({ required_error: 'Title is required' })
      .trim()
      .min(5, 'Title must be at least 5 characters long')
      .max(100, 'Title cannot exceed 100 characters'),
    description: z
      .string({ required_error: 'Description is required' })
      .trim()
      .min(10, 'Description must be at least 10 characters long')
      .max(2000, 'Description cannot exceed 2000 characters'),
    category: z.nativeEnum(ComplaintCategory, {
      errorMap: () => ({ message: 'Invalid complaint category' }),
    }),
    latitude: z.coerce
      .number()
      .min(-90, 'Latitude must be between -90 and 90')
      .max(90, 'Latitude must be between -90 and 90')
      .nullable()
      .optional(),
    longitude: z.coerce
      .number()
      .min(-180, 'Longitude must be between -180 and 180')
      .max(180, 'Longitude must be between -180 and 180')
      .nullable()
      .optional(),
    radiusMeters: z.coerce.number().positive().max(5000).optional(),
    similarityThreshold: z.coerce.number().min(0).max(1).optional(),
  }),
};

/**
 * Validation schema for GET /api/v1/complaints/duplicates/pending
 */
export const listPendingDuplicatesSchema = {
  query: z.object({
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  }),
};

/**
 * Validation schema for GET /api/v1/complaints/:id/duplicates
 */
export const getComplaintDuplicatesSchema = {
  params: z.object({
    id: z
      .string({ required_error: 'Complaint ID is required' })
      .trim()
      .refine((val) => mongoose.Types.ObjectId.isValid(val), {
        message: 'Invalid complaint ID format',
      }),
  }),
};

/**
 * Validation schema for POST /api/v1/complaints/:id/duplicate/dismiss
 */
export const dismissDuplicateSchema = {
  params: z.object({
    id: z
      .string({ required_error: 'Complaint ID is required' })
      .trim()
      .refine((val) => mongoose.Types.ObjectId.isValid(val), {
        message: 'Invalid complaint ID format',
      }),
  }),
  body: z.object({
    candidateId: z
      .string()
      .trim()
      .optional()
      .refine((val) => val === undefined || mongoose.Types.ObjectId.isValid(val), {
        message: 'Invalid candidateId format',
      }),
    reason: z
      .string()
      .trim()
      .max(1000, 'Reason cannot exceed 1000 characters')
      .optional()
      .transform((val) => (val && val.length > 0 ? val : undefined)),
  }),
};

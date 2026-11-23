import { z } from 'zod';
import { ComplaintCategory } from '../constants/status.js';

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

import { z } from 'zod';
import mongoose from 'mongoose';

/**
 * Validation schema for retrieving a department by ID.
 * Validates route parameter `id` as a valid 24-character hexadecimal MongoDB ObjectId.
 */
export const getDepartmentByIdSchema = {
  params: z.object({
    id: z
      .string({ required_error: 'Department ID is required' })
      .trim()
      .refine((val) => mongoose.Types.ObjectId.isValid(val), {
        message: 'Invalid department ID format',
      }),
  }),
};

/**
 * Validation schema for listing workers belonging to a department.
 * Validates route parameter `id` as a valid MongoDB ObjectId and optional query pagination.
 */
export const getDepartmentWorkersSchema = {
  params: z.object({
    id: z
      .string({ required_error: 'Department ID is required' })
      .trim()
      .refine((val) => mongoose.Types.ObjectId.isValid(val), {
        message: 'Invalid department ID format',
      }),
  }),
  query: z
    .object({
      page: z.coerce.number().int().min(1).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(50),
    })
    .optional(),
};

/**
 * Validation schema for public/authenticated department listing.
 */
export const listDepartmentsSchema = {
  query: z
    .object({
      page: z.coerce.number().int().min(1).default(1).optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50).optional(),
    })
    .optional(),
};

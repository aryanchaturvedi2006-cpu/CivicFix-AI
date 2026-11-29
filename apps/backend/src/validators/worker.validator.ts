import { z } from 'zod';
import { baseComplaintFilterFields, refineDateRange } from './complaint.validator.js';

/**
 * Validation schema for GET /api/v1/worker/tasks
 * Validates query pagination and filters (status, category, severity, date range, search).
 */
export const listWorkerTasksSchema = {
  query: refineDateRange(baseComplaintFilterFields),
};

export type ListWorkerTasksQuery = z.infer<typeof listWorkerTasksSchema.query>;

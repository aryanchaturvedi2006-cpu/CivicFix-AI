import { z } from 'zod';
import mongoose from 'mongoose';

const objectIdRegex = /^[0-9a-fA-F]{24}$/;

export const markNotificationReadParamsSchema = z.object({
  id: z
    .string()
    .trim()
    .regex(objectIdRegex, 'Invalid notification ID format')
    .refine((val) => mongoose.Types.ObjectId.isValid(val), {
      message: 'Invalid notification ID format',
    }),
});

export const listNotificationsQuerySchema = z.object({
  page: z
    .string()
    .optional()
    .transform((val) => (val ? parseInt(val, 10) : 1))
    .refine((val) => !isNaN(val) && val >= 1, {
      message: 'Page must be a positive integer greater than or equal to 1',
    }),
  limit: z
    .string()
    .optional()
    .transform((val) => (val ? parseInt(val, 10) : 20))
    .refine((val) => !isNaN(val) && val >= 1 && val <= 100, {
      message: 'Limit must be an integer between 1 and 100',
    }),
  isRead: z
    .string()
    .optional()
    .transform((val) => {
      if (val === 'true') return true;
      if (val === 'false') return false;
      return undefined;
    }),
});

export type ListNotificationsQueryInput = z.infer<typeof listNotificationsQuerySchema>;
export type MarkNotificationReadParamsInput = z.infer<typeof markNotificationReadParamsSchema>;

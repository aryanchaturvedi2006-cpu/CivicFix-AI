import { z } from 'zod';
import { ComplaintCategory, ComplaintStatus } from '../constants/status.js';
import { isValidISODateString } from '../utils/date.util.js';

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

export const analyticsFilterQuerySchema = z
  .object({
    from: z
      .string()
      .optional()
      .refine(
        (val) => val === undefined || isValidISODateString(val),
        { message: 'Invalid "from" date format. Must be a valid ISO-8601 calendar date or timestamp (e.g. YYYY-MM-DD or YYYY-MM-DDTHH:mm:ss.sssZ).' }
      ),
    to: z
      .string()
      .optional()
      .refine(
        (val) => val === undefined || isValidISODateString(val),
        { message: 'Invalid "to" date format. Must be a valid ISO-8601 calendar date or timestamp (e.g. YYYY-MM-DD or YYYY-MM-DDTHH:mm:ss.sssZ).' }
      ),
    departmentId: z
      .string()
      .optional()
      .refine(
        (val) => val === undefined || OBJECT_ID_PATTERN.test(val),
        { message: 'Invalid departmentId. Must be a 24-character hexadecimal ObjectId string.' }
      ),
    category: z
      .nativeEnum(ComplaintCategory, {
        errorMap: () => ({ message: 'Invalid complaint category.' }),
      })
      .optional(),
    status: z
      .nativeEnum(ComplaintStatus, {
        errorMap: () => ({ message: 'Invalid complaint status.' }),
      })
      .optional(),
    includeDuplicates: z
      .enum(['true', 'false'])
      .optional()
      .transform((val) => (val === undefined ? true : val === 'true')),
  })
  .refine(
    (data) => {
      if (data.from && data.to) {
        const fromDate = new Date(data.from);
        const toDate = new Date(data.to);
        return fromDate.getTime() <= toDate.getTime();
      }
      return true;
    },
    {
      message: '"from" date must be earlier than or equal to "to" date.',
      path: ['from'],
    }
  );

export type AnalyticsFilterQuery = z.infer<typeof analyticsFilterQuerySchema>;

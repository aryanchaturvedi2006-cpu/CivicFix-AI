/**
 * Date Utility
 * Provides robust validation, calendar correctness verification, and boundary parsing
 * for complaint query filters and ISO-8601 timestamps.
 */

const ISO_DATE_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/;

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validates whether a value is a strictly valid ISO-8601 calendar date or timestamp.
 * Rejects impossible dates such as 2026-02-31, 2026-13-01, 2026-00-10, and non-leap 2026-02-29.
 */
export function isValidISODateString(val: unknown): boolean {
  if (typeof val !== 'string') {
    return false;
  }

  const trimmed = val.trim();
  const match = ISO_DATE_PATTERN.exec(trimmed);
  if (!match) {
    return false;
  }

  if (isNaN(Date.parse(trimmed))) {
    return false;
  }

  const year = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  const day = parseInt(match[3], 10);

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }

  // Verify calendar validity by reconstructing date in UTC
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    return false;
  }

  // Validate time fields if present
  if (match[4] !== undefined && match[5] !== undefined) {
    const hour = parseInt(match[4], 10);
    const minute = parseInt(match[5], 10);
    const second = match[6] ? parseInt(match[6], 10) : 0;

    if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
      return false;
    }
  }

  return true;
}

/**
 * Checks whether a string is strictly a date-only format (YYYY-MM-DD).
 */
export function isDateOnlyString(val: string): boolean {
  return DATE_ONLY_PATTERN.test(val.trim());
}

/**
 * Parses a date string into a Date object applying boundary semantics:
 * - 'start':
 *   - Date-only strings ('YYYY-MM-DD') start at UTC midnight: 00:00:00.000Z.
 *   - Full ISO timestamps / timezone offsets retain their exact parsed time.
 * - 'end':
 *   - Date-only strings ('YYYY-MM-DD') are expanded to the final millisecond of the UTC day: 23:59:59.999Z.
 *   - Full ISO timestamps / timezone offsets retain their exact parsed time.
 */
export function parseDateBoundary(val: string | Date, boundary: 'start' | 'end'): Date {
  if (val instanceof Date) {
    return val;
  }
  const trimmed = String(val).trim();
  const date = new Date(trimmed);

  if (boundary === 'end' && isDateOnlyString(trimmed)) {
    date.setUTCHours(23, 59, 59, 999);
  }

  return date;
}

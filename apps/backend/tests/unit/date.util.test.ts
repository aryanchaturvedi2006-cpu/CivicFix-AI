import { describe, it, expect } from 'vitest';
import {
  isValidISODateString,
  isDateOnlyString,
  parseDateBoundary,
} from '../../src/utils/date.util.js';

describe('Date Utility Unit Tests (M4C Phase 1)', () => {
  describe('isValidISODateString', () => {
    it('should validate valid date-only strings', () => {
      expect(isValidISODateString('2026-01-31')).toBe(true);
      expect(isValidISODateString('2026-12-31')).toBe(true);
      expect(isValidISODateString('2026-06-30')).toBe(true);
      expect(isValidISODateString('2026-02-28')).toBe(true);
    });

    it('should reject impossible calendar dates', () => {
      expect(isValidISODateString('2026-02-31')).toBe(false);
      expect(isValidISODateString('2026-04-31')).toBe(false); // April has 30 days
      expect(isValidISODateString('2026-13-01')).toBe(false); // Month 13
      expect(isValidISODateString('2026-00-10')).toBe(false); // Month 0
      expect(isValidISODateString('2026-01-00')).toBe(false); // Day 0
      expect(isValidISODateString('2026-01-32')).toBe(false); // Day 32
    });

    it('should correctly handle leap years', () => {
      expect(isValidISODateString('2024-02-29')).toBe(true); // 2024 is leap year
      expect(isValidISODateString('2026-02-29')).toBe(false); // 2026 is non-leap year
      expect(isValidISODateString('2000-02-29')).toBe(true); // 2000 is leap year
      expect(isValidISODateString('1900-02-29')).toBe(false); // 1900 is non-leap century year
    });

    it('should validate full ISO timestamps with UTC indicator', () => {
      expect(isValidISODateString('2026-01-31T15:00:00.000Z')).toBe(true);
      expect(isValidISODateString('2026-01-31T00:00:00Z')).toBe(true);
      expect(isValidISODateString('2026-01-31T23:59:59.999Z')).toBe(true);
    });

    it('should validate full ISO timestamps with timezone offsets', () => {
      expect(isValidISODateString('2026-01-31T23:59:59.999+05:30')).toBe(true);
      expect(isValidISODateString('2026-01-31T12:00:00-04:00')).toBe(true);
      expect(isValidISODateString('2026-01-31T12:00:00+00:00')).toBe(true);
    });

    it('should reject invalid time components in ISO timestamps', () => {
      expect(isValidISODateString('2026-01-31T25:00:00Z')).toBe(false); // Hour 25
      expect(isValidISODateString('2026-01-31T12:60:00Z')).toBe(false); // Minute 60
      expect(isValidISODateString('2026-01-31T12:00:65Z')).toBe(false); // Second 65
    });

    it('should reject non-string and malformed values', () => {
      expect(isValidISODateString(null)).toBe(false);
      expect(isValidISODateString(undefined)).toBe(false);
      expect(isValidISODateString(123456789)).toBe(false);
      expect(isValidISODateString('not-a-date')).toBe(false);
      expect(isValidISODateString('31-01-2026')).toBe(false);
      expect(isValidISODateString('2026/01/31')).toBe(false);
    });
  });

  describe('isDateOnlyString', () => {
    it('should return true for date-only format YYYY-MM-DD', () => {
      expect(isDateOnlyString('2026-01-31')).toBe(true);
      expect(isDateOnlyString('  2026-01-31  ')).toBe(true);
    });

    it('should return false for timestamps or invalid formats', () => {
      expect(isDateOnlyString('2026-01-31T12:00:00Z')).toBe(false);
      expect(isDateOnlyString('2026-01')).toBe(false);
      expect(isDateOnlyString('not-a-date')).toBe(false);
    });
  });

  describe('parseDateBoundary', () => {
    it('should parse start boundary of date-only string to UTC midnight', () => {
      const result = parseDateBoundary('2026-01-31', 'start');
      expect(result.toISOString()).toBe('2026-01-31T00:00:00.000Z');
    });

    it('should expand end boundary of date-only string to 23:59:59.999Z', () => {
      const result = parseDateBoundary('2026-01-31', 'end');
      expect(result.toISOString()).toBe('2026-01-31T23:59:59.999Z');
    });

    it('should retain exact timestamp for full ISO timestamp with end boundary', () => {
      const result = parseDateBoundary('2026-01-31T15:00:00.000Z', 'end');
      expect(result.toISOString()).toBe('2026-01-31T15:00:00.000Z');
    });

    it('should retain exact timestamp for full ISO timestamp with start boundary', () => {
      const result = parseDateBoundary('2026-01-31T15:00:00.000Z', 'start');
      expect(result.toISOString()).toBe('2026-01-31T15:00:00.000Z');
    });

    it('should correctly normalize timezone offsets to UTC', () => {
      // 23:59:59.999+05:30 is 18:29:59.999Z in UTC
      const result = parseDateBoundary('2026-01-31T23:59:59.999+05:30', 'end');
      expect(result.toISOString()).toBe('2026-01-31T18:29:59.999Z');
    });
  });
});

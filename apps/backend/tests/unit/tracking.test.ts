import { describe, it, expect, vi } from 'vitest';
import {
  generateTrackingNumber,
  generateRandomSuffix,
  formatUtcDatePrefix,
  isValidTrackingNumber,
  CROCKFORD_BASE32_ALPHABET,
} from '../../src/utils/tracking.util.js';

describe('Tracking Number Utility', () => {
  describe('formatUtcDatePrefix', () => {
    it('should format dates strictly according to UTC regardless of local timezone', () => {
      // 2026-11-24 00:30 UTC
      const date1 = new Date('2026-11-24T00:30:00.000Z');
      expect(formatUtcDatePrefix(date1)).toBe('20261124');

      // 2026-01-05 23:59 UTC
      const date2 = new Date('2026-01-05T23:59:59.999Z');
      expect(formatUtcDatePrefix(date2)).toBe('20260105');

      // Year-end rollover boundary case: 2026-12-31 23:59:59 UTC
      const yearEnd = new Date('2026-12-31T23:59:59.999Z');
      expect(formatUtcDatePrefix(yearEnd)).toBe('20261231');

      // New year boundary case: 2027-01-01 00:00:00 UTC
      const newYear = new Date('2027-01-01T00:00:00.000Z');
      expect(formatUtcDatePrefix(newYear)).toBe('20270101');
    });

    it('should throw TypeError when provided with an invalid Date object', () => {
      const invalidDate1 = new Date('invalid-date-string');
      expect(() => formatUtcDatePrefix(invalidDate1)).toThrow(TypeError);
      expect(() => formatUtcDatePrefix(invalidDate1)).toThrow('Invalid Date provided');

      const invalidDate2 = new Date(NaN);
      expect(() => formatUtcDatePrefix(invalidDate2)).toThrow(TypeError);

      // Non-date inputs
      // @ts-expect-error testing invalid type
      expect(() => formatUtcDatePrefix(null)).toThrow(TypeError);
      // @ts-expect-error testing invalid type
      expect(() => formatUtcDatePrefix(undefined)).toThrow(TypeError);
      // @ts-expect-error testing invalid type
      expect(() => formatUtcDatePrefix('2026-11-24')).toThrow(TypeError);
    });
  });

  describe('generateRandomSuffix', () => {
    it('should generate an 8-character string exclusively from Crockford Base32 alphabet', () => {
      const suffix = generateRandomSuffix(8);
      expect(suffix).toHaveLength(8);

      for (const char of suffix) {
        expect(CROCKFORD_BASE32_ALPHABET).toContain(char);
      }
    });

    it('should never contain ambiguous characters I, L, O, or U', () => {
      // Generate 500 suffixes to verify absence of ambiguous symbols
      for (let i = 0; i < 500; i++) {
        const suffix = generateRandomSuffix(8);
        expect(suffix).not.toMatch(/[ILOU]/);
      }
    });

    it('should generate distinct random values across iterations', () => {
      const set = new Set<string>();
      const iterations = 1000;

      for (let i = 0; i < iterations; i++) {
        set.add(generateRandomSuffix(8));
      }

      // 1000 items with 8 Crockford Base32 characters (32^8 = 1.099 trillion combinations)
      // Probability of collision in 1000 draws is ~4.5 * 10^-7
      expect(set.size).toBe(iterations);
    });
  });

  describe('generateTrackingNumber', () => {
    it('should generate a tracking number matching the CF-YYYYMMDD-XXXXXXXX pattern', () => {
      const trackingNumber = generateTrackingNumber();
      expect(trackingNumber).toMatch(/^CF-\d{8}-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{8}$/);
      expect(isValidTrackingNumber(trackingNumber)).toBe(true);
    });

    it('should accept a deterministic date injection for testing', () => {
      const fixedDate = new Date('2026-05-15T12:00:00.000Z');
      const trackingNumber = generateTrackingNumber(fixedDate);

      expect(trackingNumber.startsWith('CF-20260515-')).toBe(true);
      expect(trackingNumber).toHaveLength(20); // 3 (CF-) + 8 (date) + 1 (-) + 8 (suffix) = 20 chars
    });

    it('should not rely on Math.random() for security', () => {
      const mathRandomSpy = vi.spyOn(Math, 'random');
      generateTrackingNumber();
      expect(mathRandomSpy).not.toHaveBeenCalled();
      mathRandomSpy.mockRestore();
    });

    it('should throw TypeError when provided with an invalid Date', () => {
      const invalidDate = new Date('not-a-valid-date');
      expect(() => generateTrackingNumber(invalidDate)).toThrow(TypeError);
      expect(() => generateTrackingNumber(invalidDate)).toThrow('Invalid Date provided');
    });
  });

  describe('isValidTrackingNumber', () => {
    it('should return true for valid tracking numbers', () => {
      expect(isValidTrackingNumber('CF-20261124-A3K9NP8R')).toBe(true);
      expect(isValidTrackingNumber('CF-20250101-00000000')).toBe(true);
      expect(isValidTrackingNumber('CF-20261231-ZZZZZZZZ')).toBe(true);
    });

    it('should return false for invalid formats or characters', () => {
      // Missing prefix
      expect(isValidTrackingNumber('20261124-A3K9NP8R')).toBe(false);
      // Wrong prefix
      expect(isValidTrackingNumber('XX-20261124-A3K9NP8R')).toBe(false);
      // Invalid date length
      expect(isValidTrackingNumber('CF-202611-A3K9NP8R')).toBe(false);
      // Contains ambiguous letter 'I'
      expect(isValidTrackingNumber('CF-20261124-A3K9NPI8')).toBe(false);
      // Contains ambiguous letter 'L'
      expect(isValidTrackingNumber('CF-20261124-A3K9NPL8')).toBe(false);
      // Contains ambiguous letter 'O'
      expect(isValidTrackingNumber('CF-20261124-A3K9NPO8')).toBe(false);
      // Contains ambiguous letter 'U'
      expect(isValidTrackingNumber('CF-20261124-A3K9NPU8')).toBe(false);
      // Lowercase characters
      expect(isValidTrackingNumber('CF-20261124-a3k9np8r')).toBe(false);
      // Wrong suffix length
      expect(isValidTrackingNumber('CF-20261124-A3K9')).toBe(false);
      expect(isValidTrackingNumber('CF-20261124-A3K9NP8R99')).toBe(false);
      // Null / undefined / non-string
      // @ts-expect-error testing invalid type
      expect(isValidTrackingNumber(null)).toBe(false);
      // @ts-expect-error testing invalid type
      expect(isValidTrackingNumber(undefined)).toBe(false);
      // @ts-expect-error testing invalid type
      expect(isValidTrackingNumber(12345)).toBe(false);
    });
  });
});

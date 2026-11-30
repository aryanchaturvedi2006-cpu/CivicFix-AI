import { describe, it, expect } from 'vitest';
import { analyticsFilterQuerySchema } from '../../src/validators/analytics.validator.js';
import { ComplaintCategory, ComplaintStatus } from '../../src/constants/status.js';

describe('Analytics Validator Unit Tests — M5.5', () => {
  it('1. should accept empty query and apply default includeDuplicates: true', () => {
    const parsed = analyticsFilterQuerySchema.parse({});
    expect(parsed.from).toBeUndefined();
    expect(parsed.to).toBeUndefined();
    expect(parsed.departmentId).toBeUndefined();
    expect(parsed.category).toBeUndefined();
    expect(parsed.status).toBeUndefined();
    expect(parsed.includeDuplicates).toBe(true);
  });

  it('2. should accept valid ISO date-only strings (YYYY-MM-DD)', () => {
    const parsed = analyticsFilterQuerySchema.parse({
      from: '2026-01-01',
      to: '2026-01-31',
    });
    expect(parsed.from).toBe('2026-01-01');
    expect(parsed.to).toBe('2026-01-31');
  });

  it('3. should accept valid ISO timestamps with time and Z suffix', () => {
    const parsed = analyticsFilterQuerySchema.parse({
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-01-31T23:59:59.999Z',
    });
    expect(parsed.from).toBe('2026-01-01T00:00:00.000Z');
    expect(parsed.to).toBe('2026-01-31T23:59:59.999Z');
  });

  it('4. should reject invalid date strings', () => {
    expect(() =>
      analyticsFilterQuerySchema.parse({ from: 'not-a-date' })
    ).toThrow(/Invalid .*from.* date format/i);

    expect(() =>
      analyticsFilterQuerySchema.parse({ to: '2026-13-45' })
    ).toThrow(/Invalid .*to.* date format/i);
  });

  it('5. should reject impossible calendar dates (e.g. Feb 31, non-leap Feb 29)', () => {
    expect(() =>
      analyticsFilterQuerySchema.parse({ from: '2026-02-31' })
    ).toThrow(/Invalid .*from.* date format/i);

    expect(() =>
      analyticsFilterQuerySchema.parse({ to: '2026-02-29' })
    ).toThrow(/Invalid .*to.* date format/i);
  });

  it('6. should reject when "from" date is strictly after "to" date', () => {
    expect(() =>
      analyticsFilterQuerySchema.parse({
        from: '2026-03-01',
        to: '2026-01-01',
      })
    ).toThrow(/from.*date must be earlier than or equal to.*to.*date/i);
  });

  it('7. should accept equal "from" and "to" date', () => {
    const parsed = analyticsFilterQuerySchema.parse({
      from: '2026-01-15',
      to: '2026-01-15',
    });
    expect(parsed.from).toBe('2026-01-15');
    expect(parsed.to).toBe('2026-01-15');
  });

  it('8. should validate 24-character hexadecimal ObjectId for departmentId', () => {
    const validId = '507f1f77bcf86cd799439011';
    const parsed = analyticsFilterQuerySchema.parse({ departmentId: validId });
    expect(parsed.departmentId).toBe(validId);

    expect(() =>
      analyticsFilterQuerySchema.parse({ departmentId: 'invalid-id' })
    ).toThrow('Invalid departmentId');

    expect(() =>
      analyticsFilterQuerySchema.parse({ departmentId: '12345' })
    ).toThrow('Invalid departmentId');
  });

  it('9. should validate category enum values', () => {
    const parsed = analyticsFilterQuerySchema.parse({ category: ComplaintCategory.ROAD_DAMAGE });
    expect(parsed.category).toBe(ComplaintCategory.ROAD_DAMAGE);

    expect(() =>
      analyticsFilterQuerySchema.parse({ category: 'NON_EXISTENT_CAT' as any })
    ).toThrow('Invalid complaint category');
  });

  it('10. should validate status enum values', () => {
    const parsed = analyticsFilterQuerySchema.parse({ status: ComplaintStatus.IN_PROGRESS });
    expect(parsed.status).toBe(ComplaintStatus.IN_PROGRESS);

    expect(() =>
      analyticsFilterQuerySchema.parse({ status: 'INVALID_STATUS' as any })
    ).toThrow('Invalid complaint status');
  });

  it('11. should parse includeDuplicates query parameter correctly', () => {
    expect(analyticsFilterQuerySchema.parse({ includeDuplicates: 'false' }).includeDuplicates).toBe(false);
    expect(analyticsFilterQuerySchema.parse({ includeDuplicates: 'true' }).includeDuplicates).toBe(true);
  });
});

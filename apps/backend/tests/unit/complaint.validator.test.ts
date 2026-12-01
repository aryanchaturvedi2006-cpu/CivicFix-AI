import { describe, it, expect } from 'vitest';
import { submitComplaintBody, listAllComplaintsSchema } from '../../src/validators/complaint.validator.js';
import { ComplaintCategory } from '../../src/constants/status.js';

describe('Complaint Validator Unit Tests', () => {
  const validBasePayload = {
    title: 'Pothole on Main Street',
    description: 'A large dangerous pothole causing severe traffic disruption and risk of accidents.',
    category: ComplaintCategory.ROAD_DAMAGE,
    latitude: '12.971598',
    longitude: '77.594562',
    address: 'Near MG Road Metro Station',
    wardNumber: 'Ward 42',
  };

  describe('Valid Payloads', () => {
    it('should validate and coerce string coordinates into numbers', () => {
      const result = submitComplaintBody.safeParse(validBasePayload);

      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.title).toBe('Pothole on Main Street');
        expect(result.data.latitude).toBe(12.971598);
        expect(result.data.longitude).toBe(77.594562);
        expect(result.data.category).toBe(ComplaintCategory.ROAD_DAMAGE);
        expect(result.data.address).toBe('Near MG Road Metro Station');
        expect(result.data.wardNumber).toBe('Ward 42');
      }
    });

    it('should accept numeric coordinates directly', () => {
      const payload = {
        ...validBasePayload,
        latitude: 12.971598,
        longitude: 77.594562,
      };

      const result = submitComplaintBody.safeParse(payload);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.latitude).toBe(12.971598);
        expect(result.data.longitude).toBe(77.594562);
      }
    });

    it('should accept valid payloads without optional address and wardNumber', () => {
      const payload = {
        title: 'Broken Streetlight',
        description: 'The streetlight outside house number 12 has been completely non-functional for 3 days.',
        category: ComplaintCategory.STREETLIGHT,
        latitude: '28.6139',
        longitude: '77.2090',
      };

      const result = submitComplaintBody.safeParse(payload);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.address).toBeUndefined();
        expect(result.data.wardNumber).toBeUndefined();
      }
    });

    it('should trim empty strings in optional fields to undefined', () => {
      const payload = {
        ...validBasePayload,
        address: '   ',
        wardNumber: '  ',
      };

      const result = submitComplaintBody.safeParse(payload);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.address).toBeUndefined();
        expect(result.data.wardNumber).toBeUndefined();
      }
    });

    it('should accept all valid ComplaintCategory enum values', () => {
      const categories = Object.values(ComplaintCategory);

      for (const cat of categories) {
        const payload = {
          ...validBasePayload,
          category: cat,
        };
        const result = submitComplaintBody.safeParse(payload);
        expect(result.success).toBe(true);
      }
    });
  });

  describe('Title Validation', () => {
    it('should reject title shorter than 5 characters after trimming', () => {
      const payload = {
        ...validBasePayload,
        title: ' Pot ',
      };

      const result = submitComplaintBody.safeParse(payload);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.errors[0]?.message).toContain('at least 5 characters');
      }
    });

    it('should reject title longer than 100 characters', () => {
      const payload = {
        ...validBasePayload,
        title: 'A'.repeat(101),
      };

      const result = submitComplaintBody.safeParse(payload);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.errors[0]?.message).toContain('cannot exceed 100 characters');
      }
    });

    it('should reject missing title', () => {
      const { title: _, ...payloadWithoutTitle } = validBasePayload;
      const result = submitComplaintBody.safeParse(payloadWithoutTitle);
      expect(result.success).toBe(false);
    });
  });

  describe('Description Validation', () => {
    it('should reject description shorter than 15 characters', () => {
      const payload = {
        ...validBasePayload,
        description: 'Too short text',
      };

      const result = submitComplaintBody.safeParse(payload);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.errors[0]?.message).toContain('at least 15 characters');
      }
    });

    it('should reject description longer than 2000 characters', () => {
      const payload = {
        ...validBasePayload,
        description: 'D'.repeat(2001),
      };

      const result = submitComplaintBody.safeParse(payload);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.errors[0]?.message).toContain('cannot exceed 2000 characters');
      }
    });
  });

  describe('Category Validation', () => {
    it('should reject invalid categories not in ComplaintCategory enum', () => {
      const payload = {
        ...validBasePayload,
        category: 'ALIEN_INVASION',
      };

      const result = submitComplaintBody.safeParse(payload);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.errors[0]?.message).toContain('Invalid complaint category');
      }
    });
  });

  describe('Coordinates Validation', () => {
    it('should reject latitude outside -90 to 90 degrees', () => {
      const payloadHigh = { ...validBasePayload, latitude: '90.001' };
      expect(submitComplaintBody.safeParse(payloadHigh).success).toBe(false);

      const payloadLow = { ...validBasePayload, latitude: '-90.001' };
      expect(submitComplaintBody.safeParse(payloadLow).success).toBe(false);

      // Boundary values must pass
      expect(submitComplaintBody.safeParse({ ...validBasePayload, latitude: '90' }).success).toBe(true);
      expect(submitComplaintBody.safeParse({ ...validBasePayload, latitude: '-90' }).success).toBe(true);
      expect(submitComplaintBody.safeParse({ ...validBasePayload, latitude: '0' }).success).toBe(true);
    });

    it('should reject longitude outside -180 to 180 degrees', () => {
      const payloadHigh = { ...validBasePayload, longitude: '180.001' };
      expect(submitComplaintBody.safeParse(payloadHigh).success).toBe(false);

      const payloadLow = { ...validBasePayload, longitude: '-180.001' };
      expect(submitComplaintBody.safeParse(payloadLow).success).toBe(false);

      // Boundary values must pass
      expect(submitComplaintBody.safeParse({ ...validBasePayload, longitude: '180' }).success).toBe(true);
      expect(submitComplaintBody.safeParse({ ...validBasePayload, longitude: '-180' }).success).toBe(true);
      expect(submitComplaintBody.safeParse({ ...validBasePayload, longitude: '0' }).success).toBe(true);
    });

    it('should reject non-numeric string coordinates', () => {
      const payload = { ...validBasePayload, latitude: 'invalid_lat' };
      expect(submitComplaintBody.safeParse(payload).success).toBe(false);

      const payloadLong = { ...validBasePayload, longitude: 'invalid_lng' };
      expect(submitComplaintBody.safeParse(payloadLong).success).toBe(false);
    });

    it('should reject empty or whitespace strings for coordinates', () => {
      const payload = { ...validBasePayload, latitude: '   ' };
      expect(submitComplaintBody.safeParse(payload).success).toBe(false);
    });

    it('should reject Infinity and -Infinity coordinates', () => {
      const payloadInf = { ...validBasePayload, latitude: Infinity };
      expect(submitComplaintBody.safeParse(payloadInf).success).toBe(false);

      const payloadNegInf = { ...validBasePayload, longitude: -Infinity };
      expect(submitComplaintBody.safeParse(payloadNegInf).success).toBe(false);
    });
  });

  describe('Address & Ward Boundary Validation', () => {
    it('should reject address exceeding 255 characters', () => {
      const payload = {
        ...validBasePayload,
        address: 'A'.repeat(256),
      };
      expect(submitComplaintBody.safeParse(payload).success).toBe(false);
    });

    it('should reject wardNumber exceeding 50 characters', () => {
      const payload = {
        ...validBasePayload,
        wardNumber: 'W'.repeat(51),
      };
      expect(submitComplaintBody.safeParse(payload).success).toBe(false);
    });
  });

  describe('Date Filter Validation (M4C Phase 1)', () => {
    it('should accept valid date-only from and to parameters', () => {
      const result = listAllComplaintsSchema.query.safeParse({
        from: '2026-01-01',
        to: '2026-01-31',
      });
      expect(result.success).toBe(true);
    });

    it('should accept a single-day date-only window where from equals to', () => {
      const result = listAllComplaintsSchema.query.safeParse({
        from: '2026-01-31',
        to: '2026-01-31',
      });
      expect(result.success).toBe(true);
    });

    it('should accept full ISO timestamps with UTC indicator', () => {
      const result = listAllComplaintsSchema.query.safeParse({
        from: '2026-01-01T00:00:00.000Z',
        to: '2026-01-31T15:00:00.000Z',
      });
      expect(result.success).toBe(true);
    });

    it('should accept full ISO timestamps with timezone offsets', () => {
      const result = listAllComplaintsSchema.query.safeParse({
        to: '2026-01-31T23:59:59.999+05:30',
      });
      expect(result.success).toBe(true);
    });

    it('should reject reversed date range when from is after to', () => {
      const result = listAllComplaintsSchema.query.safeParse({
        from: '2026-02-01',
        to: '2026-01-31',
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0].message).toContain('earlier than or equal to');
      }
    });

    it('should reject impossible calendar dates like 2026-02-31', () => {
      const result = listAllComplaintsSchema.query.safeParse({
        to: '2026-02-31',
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0].message).toContain('Invalid to date format');
      }
    });

    it('should reject impossible calendar month 2026-13-01', () => {
      const result = listAllComplaintsSchema.query.safeParse({
        from: '2026-13-01',
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0].message).toContain('Invalid from date format');
      }
    });

    it('should reject impossible calendar day 2026-00-10', () => {
      const result = listAllComplaintsSchema.query.safeParse({
        from: '2026-00-10',
      });
      expect(result.success).toBe(false);
    });

    it('should reject February 29th on non-leap year 2026-02-29', () => {
      const result = listAllComplaintsSchema.query.safeParse({
        to: '2026-02-29',
      });
      expect(result.success).toBe(false);
    });

    it('should accept February 29th on leap year 2024-02-29', () => {
      const result = listAllComplaintsSchema.query.safeParse({
        to: '2024-02-29',
      });
      expect(result.success).toBe(true);
    });

    it('should reject malformed non-date strings', () => {
      const result = listAllComplaintsSchema.query.safeParse({
        to: 'not-a-valid-date',
      });
      expect(result.success).toBe(false);
    });

    describe('Priority filter validation', () => {
      it('accepts a supported priority filter and priority sort', () => {
        const result = listAllComplaintsSchema.query.safeParse({
          priority: 'CRITICAL',
          sort: 'priority',
        });

        expect(result.success).toBe(true);
      });

      it('rejects unsupported priority and sort values', () => {
        expect(listAllComplaintsSchema.query.safeParse({ priority: 'URGENT' }).success).toBe(false);
        expect(listAllComplaintsSchema.query.safeParse({ sort: 'random' }).success).toBe(false);
      });
    });
  });
});

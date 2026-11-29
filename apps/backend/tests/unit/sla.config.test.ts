import { describe, it, expect } from 'vitest';
import {
  DEFAULT_CATEGORY_SLA_HOURS,
  FALLBACK_SLA_HOURS,
  getSlaTargetHours,
  calculateSlaDeadline,
} from '../../src/config/sla.config.js';
import { ComplaintCategory, SeverityLevel } from '../../src/constants/status.js';
import { ISLAPolicy } from '../../src/models/department.model.js';

describe('SLA Configuration & Calculation Unit Tests — M5.3', () => {
  describe('Default Category SLA Durations', () => {
    it('1. should match official project requirement of 1 day (24h) for GARBAGE', () => {
      expect(DEFAULT_CATEGORY_SLA_HOURS[ComplaintCategory.GARBAGE]).toBe(24);
      expect(getSlaTargetHours(ComplaintCategory.GARBAGE)).toBe(24);
    });

    it('2. should match official project requirement of 3 days (72h) for ROAD_DAMAGE (Pothole)', () => {
      expect(DEFAULT_CATEGORY_SLA_HOURS[ComplaintCategory.ROAD_DAMAGE]).toBe(72);
      expect(getSlaTargetHours(ComplaintCategory.ROAD_DAMAGE)).toBe(72);
    });

    it('3. should provide valid durations for WATER_LEAKAGE, STREETLIGHT, DRAINAGE, and OTHER', () => {
      expect(DEFAULT_CATEGORY_SLA_HOURS[ComplaintCategory.WATER_LEAKAGE]).toBe(48);
      expect(DEFAULT_CATEGORY_SLA_HOURS[ComplaintCategory.STREETLIGHT]).toBe(48);
      expect(DEFAULT_CATEGORY_SLA_HOURS[ComplaintCategory.DRAINAGE]).toBe(48);
      expect(DEFAULT_CATEGORY_SLA_HOURS[ComplaintCategory.OTHER]).toBe(120);
    });

    it('4. should fall back to FALLBACK_SLA_HOURS for unmapped or unknown categories', () => {
      const target = getSlaTargetHours('UNKNOWN_CATEGORY' as any);
      expect(target).toBe(FALLBACK_SLA_HOURS);
      expect(FALLBACK_SLA_HOURS).toBe(72);
    });
  });

  describe('Department Policy Overrides', () => {
    it('5. should prioritize exact department category + severity SLA policy match', () => {
      const departmentPolicies: ISLAPolicy[] = [
        {
          category: ComplaintCategory.ROAD_DAMAGE,
          severity: SeverityLevel.CRITICAL,
          targetHours: 12, // Expedited to 12 hours
        },
        {
          category: ComplaintCategory.ROAD_DAMAGE,
          severity: SeverityLevel.LOW,
          targetHours: 96,
        },
      ];

      const target = getSlaTargetHours(
        ComplaintCategory.ROAD_DAMAGE,
        SeverityLevel.CRITICAL,
        departmentPolicies
      );
      expect(target).toBe(12);
    });

    it('6. should fall back to category-level department policy if severity does not match', () => {
      const departmentPolicies: ISLAPolicy[] = [
        {
          category: ComplaintCategory.GARBAGE,
          severity: SeverityLevel.HIGH,
          targetHours: 8,
        },
      ];

      const target = getSlaTargetHours(
        ComplaintCategory.GARBAGE,
        SeverityLevel.LOW,
        departmentPolicies
      );
      // Finds the GARBAGE policy
      expect(target).toBe(8);
    });

    it('7. should fall back to default category SLA if department policy list is empty', () => {
      const target = getSlaTargetHours(
        ComplaintCategory.ROAD_DAMAGE,
        SeverityLevel.HIGH,
        []
      );
      expect(target).toBe(72);
    });
  });

  describe('calculateSlaDeadline UTC Accuracy', () => {
    it('8. should calculate future UTC deadline accurately by adding target hours to base date', () => {
      const baseDate = new Date('2026-11-01T10:00:00.000Z');
      const deadline = calculateSlaDeadline(ComplaintCategory.GARBAGE, SeverityLevel.MEDIUM, baseDate);

      // 24 hours after 10:00 on Nov 1 is 10:00 on Nov 2
      expect(deadline.toISOString()).toBe('2026-11-02T10:00:00.000Z');
    });

    it('9. should correctly handle 72-hour addition across month boundaries', () => {
      const baseDate = new Date('2026-11-29T12:00:00.000Z');
      const deadline = calculateSlaDeadline(ComplaintCategory.ROAD_DAMAGE, SeverityLevel.MEDIUM, baseDate);

      // 72 hours (3 days) after Nov 29 12:00 -> Dec 2 12:00
      expect(deadline.toISOString()).toBe('2026-12-02T12:00:00.000Z');
    });

    it('10. should default to current time when baseDate is undefined or invalid', () => {
      const before = Date.now();
      const deadline = calculateSlaDeadline(ComplaintCategory.GARBAGE);
      const after = Date.now();

      const expectedMin = before + 24 * 3600 * 1000;
      const expectedMax = after + 24 * 3600 * 1000;

      expect(deadline.getTime()).toBeGreaterThanOrEqual(expectedMin);
      expect(deadline.getTime()).toBeLessThanOrEqual(expectedMax);
    });
  });
});

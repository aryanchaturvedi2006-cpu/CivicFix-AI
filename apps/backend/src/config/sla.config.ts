import { ComplaintCategory, SeverityLevel } from '../constants/status.js';
import { ISLAPolicy } from '../models/department.model.js';

/**
 * Default Category-wise SLA Durations in hours.
 * Official project standards:
 * - Garbage: 1 day (24 hours)
 * - Pothole / Road damage: 3 days (72 hours)
 */
export const DEFAULT_CATEGORY_SLA_HOURS: Record<ComplaintCategory, number> = {
  [ComplaintCategory.GARBAGE]: 24,       // 1 day
  [ComplaintCategory.ROAD_DAMAGE]: 72,   // 3 days
  [ComplaintCategory.WATER_LEAKAGE]: 48, // 2 days
  [ComplaintCategory.STREETLIGHT]: 48,   // 2 days
  [ComplaintCategory.DRAINAGE]: 48,      // 2 days
  [ComplaintCategory.OTHER]: 120,        // 5 days
};

export const FALLBACK_SLA_HOURS = 72; // Default 3 days if category not mapped

/**
 * Severity-based multiplier modifiers (optional fine-tuning if department does not override).
 * Critical complaints may require faster resolution.
 */
export const SEVERITY_SLA_MULTIPLIERS: Record<SeverityLevel, number> = {
  [SeverityLevel.CRITICAL]: 0.5, // 50% of standard duration
  [SeverityLevel.HIGH]: 0.75,   // 75% of standard duration
  [SeverityLevel.MEDIUM]: 1.0,  // Standard duration
  [SeverityLevel.LOW]: 1.5,     // 150% of standard duration
};

/**
 * Resolves the SLA target duration in hours for a given complaint category,
 * severity, and optional department policies.
 */
export function getSlaTargetHours(
  category: ComplaintCategory,
  severity?: SeverityLevel,
  departmentPolicies?: ISLAPolicy[]
): number {
  // 1. Check if department has a specific policy for this category + severity
  if (departmentPolicies && Array.isArray(departmentPolicies) && departmentPolicies.length > 0) {
    if (severity) {
      const exactPolicy = departmentPolicies.find(
        (p) => p.category === category && p.severity === severity
      );
      if (exactPolicy && typeof exactPolicy.targetHours === 'number' && exactPolicy.targetHours > 0) {
        return exactPolicy.targetHours;
      }
    }

    const categoryPolicy = departmentPolicies.find((p) => p.category === category);
    if (categoryPolicy && typeof categoryPolicy.targetHours === 'number' && categoryPolicy.targetHours > 0) {
      return categoryPolicy.targetHours;
    }
  }

  // 2. Fall back to standard category SLA configuration
  const baseHours = DEFAULT_CATEGORY_SLA_HOURS[category] ?? FALLBACK_SLA_HOURS;
  return baseHours;
}

/**
 * Calculates a precise UTC SLA deadline given a category, optional severity,
 * optional base date (defaults to now in UTC), and optional department policies.
 */
export function calculateSlaDeadline(
  category: ComplaintCategory,
  severity?: SeverityLevel,
  baseDate?: Date,
  departmentPolicies?: ISLAPolicy[]
): Date {
  const targetHours = getSlaTargetHours(category, severity, departmentPolicies);
  const start = baseDate instanceof Date && !isNaN(baseDate.getTime()) ? baseDate : new Date();
  const deadlineTimeMs = start.getTime() + targetHours * 60 * 60 * 1000;
  return new Date(deadlineTimeMs);
}

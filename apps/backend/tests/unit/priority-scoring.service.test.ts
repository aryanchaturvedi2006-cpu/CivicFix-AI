import { describe, expect, it } from 'vitest';
import { ComplaintCategory, SeverityLevel } from '../../src/constants/status.js';
import { ComplaintService } from '../../src/services/complaint.service.js';
import { assessComplaintPriority, getPriorityScoreRange } from '../../src/services/priority-scoring.service.js';

describe('Complaint priority scoring', () => {
  it('classifies a severe public-safety complaint as critical and explains the contributing signals', () => {
    const text = 'Exposed live electrical wires are sparking beside a crowded bus stop; 60 residents are at risk.';
    const baseScore = ComplaintService.calculatePriorityScore(
      ComplaintCategory.STREETLIGHT,
      SeverityLevel.CRITICAL,
      0,
      new Date()
    );
    const result = assessComplaintPriority({
      category: ComplaintCategory.STREETLIGHT,
      severity: SeverityLevel.CRITICAL,
      title: 'Sparking live wires',
      description: text,
      baseScore,
    });

    expect(result.level).toBe('CRITICAL');
    expect(result.score).toBeGreaterThanOrEqual(80);
    expect(result.estimatedAffected).toBe(60);
    expect(result.reasons.join(' ')).toContain('electrical hazard');
    expect(result.reasons.join(' ')).toContain('60 people or entities affected');
  });

  it('keeps a routine maintenance report medium when there is no safety or population-impact signal', () => {
    const result = assessComplaintPriority({
      category: ComplaintCategory.GARBAGE,
      severity: SeverityLevel.MEDIUM,
      title: 'Collection delayed',
      description: 'The garbage bin on our lane has not been collected this morning.',
      baseScore: 35,
    });

    expect(result.level).toBe('MEDIUM');
    expect(result.estimatedAffected).toBeNull();
    expect(result.reasons.join(' ')).toContain('does not provide a usable affected-population estimate');
  });

  it('does not elevate a complaint based on urgency wording alone', () => {
    const result = assessComplaintPriority({
      category: ComplaintCategory.OTHER,
      severity: SeverityLevel.LOW,
      title: 'Please help urgently',
      description: 'A routine municipal repair is requested urgently.',
      baseScore: 18,
    });

    expect(result.level).toBe('LOW');
    expect(result.score).toBe(23);
  });

  it('does not treat an explicitly denied safety hazard as present', () => {
    const result = assessComplaintPriority({
      category: ComplaintCategory.STREETLIGHT,
      severity: SeverityLevel.MEDIUM,
      title: 'Lamp maintenance',
      description: 'The lamp is broken; there are no live wires or sparks.',
      baseScore: 35,
    });

    expect(result.level).toBe('MEDIUM');
    expect(result.reasons.join(' ')).toContain('No explicit immediate public-safety hazard');
  });

  it('handles incomplete or invalid classification values safely', () => {
    const result = assessComplaintPriority({
      category: 'INVALID',
      severity: 'INVALID',
      title: null,
      description: undefined,
      upvotes: Number.NaN,
      baseScore: Number.NaN,
    });

    expect(result.level).toBe('LOW');
    expect(result.score).toBe(0);
    expect(result.estimatedAffected).toBeNull();
    expect(result.reasons[0]).toContain('medium severity and other category');
  });

  it('uses the same score bands for priority filtering', () => {
    expect(getPriorityScoreRange('CRITICAL')).toEqual([80, 100]);
    expect(getPriorityScoreRange('HIGH')).toEqual([50, 79]);
    expect(getPriorityScoreRange('MEDIUM')).toEqual([35, 49]);
    expect(getPriorityScoreRange('LOW')).toEqual([0, 34]);
  });
});

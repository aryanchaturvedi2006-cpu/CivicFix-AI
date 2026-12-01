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

  it('adds complaint-age points deterministically for different evaluation timestamps', () => {
    const createdAt = new Date('2026-01-01T00:00:00.000Z');
    const atCreation = ComplaintService.calculatePriorityScore(
      ComplaintCategory.GARBAGE,
      SeverityLevel.MEDIUM,
      0,
      createdAt,
      createdAt
    );
    const after40Hours = ComplaintService.calculatePriorityScore(
      ComplaintCategory.GARBAGE,
      SeverityLevel.MEDIUM,
      0,
      createdAt,
      new Date('2026-01-02T16:00:00.000Z')
    );
    const after40HoursRepeat = ComplaintService.calculatePriorityScore(
      ComplaintCategory.GARBAGE,
      SeverityLevel.MEDIUM,
      0,
      createdAt,
      new Date('2026-01-02T16:00:00.000Z')
    );

    expect(atCreation).toBe(35);
    expect(after40Hours).toBe(45);
    expect(after40HoursRepeat).toBe(after40Hours);
  });

  it('preserves stored priorityScore and aligns priority.score and priority.level in mapDocToResult', () => {
    const doc = {
      _id: '507f1f77bcf86cd799439011',
      trackingNumber: 'CF-2026-0001',
      citizenId: '507f1f77bcf86cd799439012',
      title: 'Streetlight out',
      description: 'Routine lamp replacement needed.',
      category: ComplaintCategory.STREETLIGHT,
      severity: SeverityLevel.MEDIUM,
      suggestedSeverity: SeverityLevel.HIGH,
      status: 'AI_PROCESSED',
      latitude: 12.9716,
      longitude: 77.5946,
      upvoteCount: 2,
      priorityScore: 82,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T01:00:00.000Z'),
    };

    const result = ComplaintService.mapDocToResult(doc);

    expect(result.priorityScore).toBe(82);
    expect(result.priority?.score).toBe(82);
    expect(result.priority?.level).toBe('CRITICAL');
  });

  it('calculates priority with actual evaluation time when stored priorityScore is missing', () => {
    const oldCreatedAt = new Date(Date.now() - 80 * 60 * 60 * 1000);
    const legacyDoc = {
      _id: '507f1f77bcf86cd799439013',
      trackingNumber: 'CF-2026-0002',
      citizenId: '507f1f77bcf86cd799439012',
      title: 'Garbage pileup',
      description: 'Bin has not been cleared.',
      category: ComplaintCategory.GARBAGE,
      severity: SeverityLevel.MEDIUM,
      status: 'SUBMITTED',
      latitude: 12.9716,
      longitude: 77.5946,
      upvoteCount: 0,
      createdAt: oldCreatedAt,
      updatedAt: oldCreatedAt,
    };

    const result = ComplaintService.mapDocToResult(legacyDoc);

    expect(result.priorityScore).toBe(55);
    expect(result.priority?.score).toBe(55);
    expect(result.priority?.level).toBe('HIGH');
  });

  it('recalculates a higher priority score when AI classification upgrades severity', () => {
    const createdAt = new Date('2026-01-01T00:00:00.000Z');
    const evaluatedAt = new Date('2026-01-01T12:00:00.000Z');

    const initialScore = assessComplaintPriority({
      category: ComplaintCategory.WATER_LEAKAGE,
      severity: SeverityLevel.MEDIUM,
      title: 'Water pipe leaking',
      description: 'Water is leaking on the main road.',
      baseScore: ComplaintService.calculatePriorityScore(
        ComplaintCategory.WATER_LEAKAGE,
        SeverityLevel.MEDIUM,
        0,
        createdAt,
        evaluatedAt
      ),
    }).score;

    const upgradedScore = assessComplaintPriority({
      category: ComplaintCategory.WATER_LEAKAGE,
      severity: SeverityLevel.CRITICAL,
      title: 'Water pipe leaking',
      description: 'Water is leaking on the main road.',
      baseScore: ComplaintService.calculatePriorityScore(
        ComplaintCategory.WATER_LEAKAGE,
        SeverityLevel.CRITICAL,
        0,
        createdAt,
        evaluatedAt
      ),
    }).score;

    expect(upgradedScore).toBeGreaterThan(initialScore);
  });
});

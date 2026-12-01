import { ComplaintCategory, SeverityLevel } from '../constants/status.js';

export type ComplaintPriorityLevel = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export interface ComplaintPriorityAssessment {
  level: ComplaintPriorityLevel;
  score: number;
  reasons: string[];
  estimatedAffected: number | null;
}

export function getPriorityLevel(score: number): ComplaintPriorityLevel {
  return score >= 80 ? 'CRITICAL' : score >= 50 ? 'HIGH' : score >= 35 ? 'MEDIUM' : 'LOW';
}

export function getPriorityScoreRange(level: ComplaintPriorityLevel): [number, number] {
  switch (level) {
    case 'CRITICAL':
      return [80, 100];
    case 'HIGH':
      return [50, 79];
    case 'MEDIUM':
      return [35, 49];
    case 'LOW':
      return [0, 34];
  }
}

interface PriorityAssessmentInput {
  category?: string | null;
  severity?: string | null;
  title?: string | null;
  description?: string | null;
  upvotes?: number;
  baseScore?: number;
}

const HAZARD_SIGNALS: Array<{ label: string; pattern: RegExp }> = [
  {
    label: 'electrical hazard',
    pattern: /(?:(?:live|exposed|dangling|fallen)\s+){1,2}(?:electrical\s+)?(?:wire|cable)|(?:wire|cable).{0,30}(?:live|exposed|sparking)|electrocution|electric shock|short circuit/i,
  },
  {
    label: 'fire, explosion, or gas leak',
    pattern: /\bfire\b|\bburning\b|\bexplosion\b|\bgas leak\b|\bgas pipe burst\b/i,
  },
  {
    label: 'structural or public-space danger',
    pattern: /\b(?:collapsed|collapse|caved in|accident|injur(?:y|ies)|fatal|trapped|open manhole)\b/i,
  },
  {
    label: 'flooding or major sewage/water failure',
    pattern: /\b(?:flood(?:ing)?|major pipeline burst|water main burst|sewer overflow|sewage overflow)\b/i,
  },
];

function hasUnnegatedHazard(text: string, pattern: RegExp): boolean {
  const matcher = new RegExp(pattern.source, `${pattern.flags}g`);
  for (const match of text.matchAll(matcher)) {
    const start = match.index ?? 0;
    const precedingText = text.slice(Math.max(0, start - 40), start);
    const negated = /\b(?:no|not|without|never|isn't|aren't|doesn't|don't|wasn't|weren't)\s+(?:(?:any|a|an|the|currently)\s+){0,2}(?:\w+\s+){0,2}$/i.test(precedingText);
    if (!negated) return true;
  }
  return false;
}

function estimateAffectedPeople(text: string): number | null {
  const explicitCounts = Array.from(
    text.matchAll(/\b(\d{1,6})\s+(?:people|persons|residents|families|households|homes|houses|shops|vehicles)\b/gi),
    (match) => Number(match[1])
  ).filter((count) => Number.isSafeInteger(count) && count > 0);

  if (explicitCounts.length > 0) {
    return Math.min(100000, Math.max(...explicitCounts));
  }

  if (/\b(?:hundreds of|entire ward|whole ward)\b/i.test(text)) return 100;
  if (/\b(?:dozens of|dozen of)\b/i.test(text)) return 24;
  if (/\b(?:many|several)\s+(?:people|residents|families|homes|households)\b/i.test(text)) return 10;

  return null;
}

function impactPoints(estimatedAffected: number | null): number {
  if (estimatedAffected === null || estimatedAffected <= 1) return 0;
  if (estimatedAffected <= 10) return 4;
  if (estimatedAffected <= 50) return 8;
  if (estimatedAffected <= 100) return 12;
  return 15;
}

export function assessComplaintPriority(input: PriorityAssessmentInput): ComplaintPriorityAssessment {
  const category = Object.values(ComplaintCategory).includes(input.category as ComplaintCategory)
    ? (input.category as ComplaintCategory)
    : ComplaintCategory.OTHER;
  const severity = Object.values(SeverityLevel).includes(input.severity as SeverityLevel)
    ? (input.severity as SeverityLevel)
    : SeverityLevel.MEDIUM;
  const text = `${input.title ?? ''} ${input.description ?? ''}`.trim();
  const hazards = HAZARD_SIGNALS.filter(({ pattern }) => hasUnnegatedHazard(text, pattern));
  const urgencyPresent = /\b(?:urgent(?:ly)?|immediate(?:ly)?|emergency|ongoing|spreading|getting worse)\b/i.test(text);
  const estimatedAffected = estimateAffectedPeople(text);
  const impactScore = impactPoints(estimatedAffected);
  const safetyScore = hazards.length > 0 ? Math.min(30, 25 + (hazards.length - 1) * 5) : 0;
  const urgencyScore = urgencyPresent ? 5 : 0;
  const baseScore = Number.isFinite(input.baseScore) ? Math.max(0, input.baseScore as number) : 0;
  let score = Math.min(100, Math.round(baseScore + safetyScore + urgencyScore + impactScore));

  if (hazards.length > 0) {
    score = Math.max(score, 60);
  }
  if (hazards.length > 0 && (severity === SeverityLevel.CRITICAL || severity === SeverityLevel.HIGH)) {
    score = Math.max(score, 80);
  }
  score = Math.min(100, score);

  const level: ComplaintPriorityLevel = getPriorityLevel(score);
  const reasons = [
    `The ${severity.toLowerCase()} severity and ${category.replaceAll('_', ' ').toLowerCase()} category contribute to the base score of ${Math.round(baseScore)}; submission-time age and existing upvotes are included where applicable.`,
  ];

  if (hazards.length > 0) {
    reasons.push(`Public-safety signal${hazards.length > 1 ? 's' : ''} detected: ${hazards.map(({ label }) => label).join(', ')}; these signals add ${safetyScore} points.`);
    reasons.push('A reported public-safety hazard raises priority to at least HIGH.');
    if (severity === SeverityLevel.HIGH || severity === SeverityLevel.CRITICAL) {
      reasons.push(`A public-safety hazard combined with ${severity.toLowerCase()} severity raises priority to at least CRITICAL.`);
    }
  } else {
    reasons.push('No explicit immediate public-safety hazard was detected in the complaint text.');
  }

  if (urgencyPresent) {
    reasons.push('Urgency or worsening-condition language adds 5 points.');
  }
  if (estimatedAffected !== null) {
    reasons.push(`The complaint indicates approximately ${estimatedAffected} people or entities affected, adding ${impactScore} points.`);
  } else {
    reasons.push('The complaint does not provide a usable affected-population estimate.');
  }
  if ((input.upvotes ?? 0) > 0) {
    reasons.push(`${Math.floor(input.upvotes as number)} existing upvote${(input.upvotes as number) === 1 ? '' : 's'} are reflected in the base score.`);
  }
  reasons.push(`Final priority is ${level} (${score}/100).`);

  return { level, score, reasons, estimatedAffected };
}

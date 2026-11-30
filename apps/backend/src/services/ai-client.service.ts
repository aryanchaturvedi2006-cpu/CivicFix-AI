import { env } from '../config/env.js';
import { BadGatewayError } from '../utils/errors.js';

export interface AIClassificationRequest {
  title: string;
  description: string;
  latitude: number;
  longitude: number;
  imageUrl?: string;
}

export interface AIClassificationResponse {
  category: 'GARBAGE' | 'ROAD_DAMAGE' | 'STREETLIGHT' | 'WATER_LEAKAGE' | 'DRAINAGE' | 'OTHER';
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  confidence: number;
  departmentCode: string;
  keywords: string[];
  duplicateScore: number;
  modelVersion: string;
}

export interface AISimilarityCandidateInput {
  id: string;
  title: string;
  description: string;
}

export interface AISimilarityComparisonRequest {
  target: AISimilarityCandidateInput;
  candidates: AISimilarityCandidateInput[];
}

export type AISimilarityConfidenceBand = 'LOW' | 'MEDIUM' | 'HIGH';

export interface AISimilarityComparisonResult {
  candidateId: string;
  similarityScore: number;
  semanticScore: number | null;
  lexicalScore: number;
  sharedKeywords: string[];
  confidenceBand: AISimilarityConfidenceBand;
}

export interface AISimilarityBatchResponse {
  targetId: string;
  comparisons: AISimilarityComparisonResult[];
  engine: string;
  modelVersion: string;
  processedAt: string;
}

export class AIClient {
  public static async classify(request: AIClassificationRequest): Promise<AIClassificationResponse> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), env.AI_SERVICE_TIMEOUT_MS);

    try {
      const response = await fetch(`${env.AI_SERVICE_URL}/predict`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await response.text();
        throw new BadGatewayError(
          `AI service returned ${response.status}${body ? `: ${body.slice(0, 200)}` : ''}`,
          'AI_SERVICE_ERROR'
        );
      }

      return await response.json() as AIClassificationResponse;
    } catch (error) {
      if (error instanceof BadGatewayError) {
        throw error;
      }

      if (
        error instanceof Error &&
        (error.name === 'AbortError' || error.name === 'TimeoutError' || error.message.toLowerCase().includes('aborted'))
      ) {
        throw new BadGatewayError(`AI service request timed out: ${error.message}`, 'AI_SERVICE_TIMEOUT');
      }

      const reason = error instanceof Error ? error.message : 'Unknown AI service error';
      throw new BadGatewayError(`Unable to communicate with AI service: ${reason}`, 'AI_SERVICE_UNAVAILABLE');
    } finally {
      clearTimeout(timeout);
    }
  }

  public static async compareSimilarity(
    request: AISimilarityComparisonRequest
  ): Promise<AISimilarityBatchResponse> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), env.AI_SERVICE_TIMEOUT_MS);

    try {
      const response = await fetch(`${env.AI_SERVICE_URL}/api/v1/similarity`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await response.text();
        throw new BadGatewayError(
          `AI similarity service returned ${response.status}${body ? `: ${body.slice(0, 200)}` : ''}`,
          'AI_SERVICE_ERROR'
        );
      }

      let parsedJson: unknown;
      try {
        parsedJson = await response.json();
      } catch {
        throw new BadGatewayError('AI similarity service returned invalid JSON', 'INVALID_AI_RESPONSE');
      }

      return this.validateSimilarityResponse(parsedJson, request);
    } catch (error) {
      if (error instanceof BadGatewayError) {
        throw error;
      }

      if (
        error instanceof Error &&
        (error.name === 'AbortError' || error.name === 'TimeoutError' || error.message.toLowerCase().includes('aborted'))
      ) {
        throw new BadGatewayError(`AI similarity request timed out: ${error.message}`, 'AI_SERVICE_TIMEOUT');
      }

      const reason = error instanceof Error ? error.message : 'Unknown AI similarity service error';
      throw new BadGatewayError(`Unable to communicate with AI similarity service: ${reason}`, 'AI_SERVICE_UNAVAILABLE');
    } finally {
      clearTimeout(timeout);
    }
  }

  public static validateSimilarityResponse(
    data: any,
    request: AISimilarityComparisonRequest
  ): AISimilarityBatchResponse {
    if (!data || typeof data !== 'object') {
      throw new BadGatewayError('AI similarity response must be an object', 'INVALID_AI_RESPONSE');
    }

    if (data.targetId !== request.target.id) {
      throw new BadGatewayError(
        `AI similarity response targetId '${data.targetId}' does not match requested targetId '${request.target.id}'`,
        'INVALID_AI_RESPONSE'
      );
    }

    if (!Array.isArray(data.comparisons)) {
      throw new BadGatewayError('AI similarity response comparisons must be an array', 'INVALID_AI_RESPONSE');
    }

    const expectedCandidateIds = new Set(request.candidates.map((c) => c.id));
    const seenCandidateIds = new Set<string>();
    const validatedComparisons: AISimilarityComparisonResult[] = [];

    for (const item of data.comparisons) {
      if (!item || typeof item !== 'object') {
        throw new BadGatewayError('Comparison item must be an object', 'INVALID_AI_RESPONSE');
      }

      if (typeof item.candidateId !== 'string' || !item.candidateId.trim()) {
        throw new BadGatewayError('Comparison item candidateId must be a non-empty string', 'INVALID_AI_RESPONSE');
      }

      if (!expectedCandidateIds.has(item.candidateId)) {
        throw new BadGatewayError(
          `Unexpected candidateId '${item.candidateId}' returned in AI similarity response`,
          'INVALID_AI_RESPONSE'
        );
      }

      if (seenCandidateIds.has(item.candidateId)) {
        throw new BadGatewayError(
          `Duplicate candidateId '${item.candidateId}' returned in AI similarity response`,
          'INVALID_AI_RESPONSE'
        );
      }
      seenCandidateIds.add(item.candidateId);

      // Validate similarityScore
      if (
        typeof item.similarityScore !== 'number' ||
        !Number.isFinite(item.similarityScore) ||
        item.similarityScore < 0 ||
        item.similarityScore > 1
      ) {
        throw new BadGatewayError(
          `Invalid similarityScore '${item.similarityScore}': must be a finite number between 0 and 1`,
          'INVALID_AI_RESPONSE'
        );
      }

      // Validate lexicalScore
      if (
        typeof item.lexicalScore !== 'number' ||
        !Number.isFinite(item.lexicalScore) ||
        item.lexicalScore < 0 ||
        item.lexicalScore > 1
      ) {
        throw new BadGatewayError(
          `Invalid lexicalScore '${item.lexicalScore}': must be a finite number between 0 and 1`,
          'INVALID_AI_RESPONSE'
        );
      }

      // Validate semanticScore (allowed to be null or finite number in [0, 1])
      if (item.semanticScore !== null && item.semanticScore !== undefined) {
        if (
          typeof item.semanticScore !== 'number' ||
          !Number.isFinite(item.semanticScore) ||
          item.semanticScore < 0 ||
          item.semanticScore > 1
        ) {
          throw new BadGatewayError(
            `Invalid semanticScore '${item.semanticScore}': must be null or a finite number between 0 and 1`,
            'INVALID_AI_RESPONSE'
          );
        }
      }

      // Validate confidenceBand
      const allowedBands: AISimilarityConfidenceBand[] = ['LOW', 'MEDIUM', 'HIGH'];
      if (!allowedBands.includes(item.confidenceBand)) {
        throw new BadGatewayError(
          `Invalid confidenceBand '${item.confidenceBand}': must be LOW, MEDIUM, or HIGH`,
          'INVALID_AI_RESPONSE'
        );
      }

      // Validate sharedKeywords
      if (!Array.isArray(item.sharedKeywords) || !item.sharedKeywords.every((k: any) => typeof k === 'string')) {
        throw new BadGatewayError('sharedKeywords must be an array of strings', 'INVALID_AI_RESPONSE');
      }

      validatedComparisons.push({
        candidateId: item.candidateId,
        similarityScore: item.similarityScore,
        semanticScore: typeof item.semanticScore === 'number' ? item.semanticScore : null,
        lexicalScore: item.lexicalScore,
        sharedKeywords: item.sharedKeywords.slice(0, 20),
        confidenceBand: item.confidenceBand,
      });
    }

    if (typeof data.engine !== 'string' || !data.engine.trim()) {
      throw new BadGatewayError('AI similarity response engine must be a non-empty string', 'INVALID_AI_RESPONSE');
    }

    if (typeof data.modelVersion !== 'string' || !data.modelVersion.trim()) {
      throw new BadGatewayError('AI similarity response modelVersion must be a non-empty string', 'INVALID_AI_RESPONSE');
    }

    if (typeof data.processedAt !== 'string' || isNaN(Date.parse(data.processedAt))) {
      throw new BadGatewayError('AI similarity response processedAt must be a valid date string', 'INVALID_AI_RESPONSE');
    }

    return {
      targetId: data.targetId,
      comparisons: validatedComparisons,
      engine: data.engine,
      modelVersion: data.modelVersion,
      processedAt: data.processedAt,
    };
  }

  public static async health(): Promise<boolean> {
    try {
      const response = await fetch(`${env.AI_SERVICE_URL}/health`, {
        signal: AbortSignal.timeout(Math.min(env.AI_SERVICE_TIMEOUT_MS, 2000)),
      });
      return response.ok;
    } catch {
      return false;
    }
  }
}

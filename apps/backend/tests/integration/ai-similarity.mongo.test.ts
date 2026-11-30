import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { env } from '../../src/config/env.js';
import {
  UserModel,
  DepartmentModel,
  ComplaintModel,
  AuditLogModel,
} from '../../src/models/index.js';
import { ComplaintService } from '../../src/services/complaint.service.js';
import {
  ComplaintCategory,
  ComplaintStatus,
  SeverityLevel,
} from '../../src/constants/status.js';
import { Role } from '../../src/constants/roles.js';
import {
  AIClient,
  AIClassificationResponse,
  AISimilarityBatchResponse,
} from '../../src/services/ai-client.service.js';

describe('Real MongoDB Integration Tests (Replica Set rs0) — AI Similarity M5.7C', () => {
  const baseUri = env.MONGODB_URI;
  const testDbUri = baseUri.replace(/\/[a-zA-Z0-9_-]+(\?|$)/, '/civicfix_test_similarity$1');

  let service: ComplaintService;
  let testCitizen: any;

  beforeAll(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }

    await mongoose.connect(testDbUri);

    await ComplaintModel.syncIndexes();
    await UserModel.syncIndexes();
    await DepartmentModel.syncIndexes();
    await AuditLogModel.syncIndexes();

    service = new ComplaintService();
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.db?.dropDatabase();
      await mongoose.disconnect();
    }
  });

  beforeEach(async () => {
    vi.restoreAllMocks();

    await ComplaintModel.deleteMany({});
    await UserModel.deleteMany({});
    await AuditLogModel.deleteMany({});

    testCitizen = await UserModel.create({
      fullName: 'Vikram Mehta',
      email: 'vikram.mehta@example.com',
      passwordHash: 'argon2id$v=19$m=65536,t=3,p=4$dummyhash',
      role: Role.CITIZEN,
      phone: '+919876543210',
      isActive: true,
    });

    // Default classification mock
    const mockAiClassifyResponse: AIClassificationResponse = {
      category: 'ROAD_DAMAGE',
      severity: 'HIGH',
      confidence: 0.9,
      departmentCode: 'ENG',
      keywords: ['pothole', 'junction'],
      duplicateScore: 0.1,
      modelVersion: 'rule-engine-v1',
    };
    vi.spyOn(AIClient, 'classify').mockResolvedValue(mockAiClassifyResponse);
  });

  it('1. Persists candidateSimilarities in MongoDB when nearby complaints exist', async () => {
    // Seed an existing complaint within 50m of target
    const existingDoc = await ComplaintModel.create({
      trackingNumber: 'CF-20261130-EX01',
      citizenId: testCitizen._id,
      title: 'Deep crater on Indiranagar 100ft road',
      description: 'Dangerous pothole right near the metro pillar',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.HIGH,
      status: ComplaintStatus.SUBMITTED,
      latitude: 12.9784,
      longitude: 77.6408,
      location: {
        type: 'Point',
        coordinates: [77.6408, 12.9784],
      },
      isDuplicate: false,
      upvoteCount: 1,
      media: [],
      statusHistory: [],
      assignments: [],
      createdAt: new Date(),
    });

    // Mock AIClient.compareSimilarity response
    const mockSimilarityResponse: AISimilarityBatchResponse = {
      targetId: '', // Filled dynamically in mock
      comparisons: [
        {
          candidateId: existingDoc._id.toString(),
          similarityScore: 0.82,
          semanticScore: null,
          lexicalScore: 0.82,
          sharedKeywords: ['pothole', 'road'],
          confidenceBand: 'HIGH',
        },
      ],
      engine: 'lexical-fallback-v1',
      modelVersion: 'lexical-fallback-v1',
      processedAt: new Date().toISOString(),
    };

    vi.spyOn(AIClient, 'compareSimilarity').mockImplementation(async (req) => {
      return {
        ...mockSimilarityResponse,
        targetId: req.target.id,
      };
    });

    // Submit new complaint ~30m away
    const result = await service.submitComplaint(
      {
        title: 'Large road crater on 100ft road',
        description: 'Pothole damaging vehicle suspensions near metro',
        category: ComplaintCategory.ROAD_DAMAGE,
        latitude: 12.9786,
        longitude: 77.6409,
        address: '100ft Road, Indiranagar',
      },
      {
        citizenId: testCitizen._id.toString(),
        ipAddress: '127.0.0.1',
        userAgent: 'IntegrationTestBrowser',
      }
    );

    // Verify mapped result
    expect(result.ai?.candidateSimilarities).toHaveLength(1);
    expect(result.ai?.candidateSimilarities?.[0].candidateId).toBe(existingDoc._id.toString());
    expect(result.ai?.candidateSimilarities?.[0].similarityScore).toBe(0.82);
    expect(result.ai?.candidateSimilarities?.[0].confidenceBand).toBe('HIGH');
    expect(result.ai?.candidateSimilarities?.[0].semanticScore).toBeNull();

    // Verify raw MongoDB document
    const rawDoc = await ComplaintModel.findById(result.id);
    expect(rawDoc).not.toBeNull();
    expect(rawDoc?.ai?.candidateSimilarities).toHaveLength(1);
    const persistedSim = rawDoc?.ai?.candidateSimilarities?.[0];
    expect(persistedSim?.candidateId.toString()).toBe(existingDoc._id.toString());
    expect(persistedSim?.similarityScore).toBe(0.82);
    expect(persistedSim?.lexicalScore).toBe(0.82);
    expect(persistedSim?.semanticScore).toBeNull();
    expect(persistedSim?.confidenceBand).toBe('HIGH');
    expect(persistedSim?.sharedKeywords).toContain('pothole');
  });

  it('2. findAdvisorySimilarityCandidates filters correctly using real 2dsphere index', async () => {
    const centerLat = 12.9784;
    const centerLng = 77.6408;

    // 1. Nearby matching complaint (~30m away, same category, recent)
    const nearbyMatching = await ComplaintModel.create({
      trackingNumber: 'CF-20261130-NEAR',
      citizenId: testCitizen._id,
      title: 'Nearby road damage',
      description: 'Pothole near corner',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.MEDIUM,
      status: ComplaintStatus.SUBMITTED,
      latitude: centerLat + 0.0002,
      longitude: centerLng + 0.0002,
      location: {
        type: 'Point',
        coordinates: [centerLng + 0.0002, centerLat + 0.0002],
      },
      isDuplicate: false,
      media: [],
      statusHistory: [],
      assignments: [],
      createdAt: new Date(),
    });

    // 2. Far complaint (~1.5 km away)
    await ComplaintModel.create({
      trackingNumber: 'CF-20261130-FARR',
      citizenId: testCitizen._id,
      title: 'Far road damage',
      description: 'Far pothole reported more than a kilometer away from the site',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.MEDIUM,
      status: ComplaintStatus.SUBMITTED,
      latitude: centerLat + 0.015,
      longitude: centerLng + 0.015,
      location: {
        type: 'Point',
        coordinates: [centerLng + 0.015, centerLat + 0.015],
      },
      isDuplicate: false,
      media: [],
      statusHistory: [],
      assignments: [],
      createdAt: new Date(),
    });

    // 3. Different category complaint nearby
    await ComplaintModel.create({
      trackingNumber: 'CF-20261130-DIFF',
      citizenId: testCitizen._id,
      title: 'Garbage pile near corner',
      description: 'Trash uncollected piling up near the residential corner',
      category: ComplaintCategory.GARBAGE,
      severity: SeverityLevel.MEDIUM,
      status: ComplaintStatus.SUBMITTED,
      latitude: centerLat + 0.0001,
      longitude: centerLng + 0.0001,
      location: {
        type: 'Point',
        coordinates: [centerLng + 0.0001, centerLat + 0.0001],
      },
      isDuplicate: false,
      media: [],
      statusHistory: [],
      assignments: [],
      createdAt: new Date(),
    });

    // 4. REJECTED complaint nearby
    await ComplaintModel.create({
      trackingNumber: 'CF-20261130-REJC',
      citizenId: testCitizen._id,
      title: 'Rejected road damage',
      description: 'Invalid spam report submitted by accidental automated script',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.LOW,
      status: ComplaintStatus.REJECTED,
      latitude: centerLat + 0.0001,
      longitude: centerLng + 0.0001,
      location: {
        type: 'Point',
        coordinates: [centerLng + 0.0001, centerLat + 0.0001],
      },
      isDuplicate: false,
      media: [],
      statusHistory: [],
      assignments: [],
      createdAt: new Date(),
    });

    // 5. Old complaint (> 7 days ago) nearby
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    await ComplaintModel.create({
      trackingNumber: 'CF-20261130-OLDD',
      citizenId: testCitizen._id,
      title: 'Old road damage',
      description: 'Resolved long ago more than a week prior to this complaint',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.MEDIUM,
      status: ComplaintStatus.SUBMITTED,
      latitude: centerLat + 0.0001,
      longitude: centerLng + 0.0001,
      location: {
        type: 'Point',
        coordinates: [centerLng + 0.0001, centerLat + 0.0001],
      },
      isDuplicate: false,
      media: [],
      statusHistory: [],
      assignments: [],
      createdAt: eightDaysAgo,
    });

    const candidates = await service.findAdvisorySimilarityCandidates({
      category: ComplaintCategory.ROAD_DAMAGE,
      latitude: centerLat,
      longitude: centerLng,
    });

    // Only the nearby matching recent non-rejected road damage complaint should be returned
    expect(candidates).toHaveLength(1);
    expect(candidates[0].id).toBe(nearbyMatching._id.toString());
    expect(candidates[0].title).toBe('Nearby road damage');
  });

  it('3. Resolves duplicate candidate to root primary in real MongoDB', async () => {
    const centerLat = 12.9784;
    const centerLng = 77.6408;

    // Root primary complaint
    const rootPrimary = await ComplaintModel.create({
      trackingNumber: 'CF-20261130-ROOT',
      citizenId: testCitizen._id,
      title: 'Root primary pothole',
      description: 'Original pothole issue',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.HIGH,
      status: ComplaintStatus.SUBMITTED,
      latitude: centerLat + 0.0001,
      longitude: centerLng + 0.0001,
      location: {
        type: 'Point',
        coordinates: [centerLng + 0.0001, centerLat + 0.0001],
      },
      isDuplicate: false,
      media: [],
      statusHistory: [],
      assignments: [],
      createdAt: new Date(),
    });

    // Duplicate child pointing to root primary
    await ComplaintModel.create({
      trackingNumber: 'CF-20261130-CHLD',
      citizenId: testCitizen._id,
      title: 'Duplicate child pothole',
      description: 'Duplicate child description',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.MEDIUM,
      status: ComplaintStatus.SUBMITTED,
      latitude: centerLat + 0.00015,
      longitude: centerLng + 0.00015,
      location: {
        type: 'Point',
        coordinates: [centerLng + 0.00015, centerLat + 0.00015],
      },
      isDuplicate: true,
      primaryComplaintId: rootPrimary._id,
      media: [],
      statusHistory: [],
      assignments: [],
      createdAt: new Date(),
    });

    const candidates = await service.findAdvisorySimilarityCandidates({
      category: ComplaintCategory.ROAD_DAMAGE,
      latitude: centerLat,
      longitude: centerLng,
    });

    // Should return rootPrimary only (deduplicated, child resolved to primary)
    expect(candidates).toHaveLength(1);
    expect(candidates[0].id).toBe(rootPrimary._id.toString());
    expect(candidates[0].title).toBe('Root primary pothole');
  });

  it('4. Backwards compatibility: Existing MongoDB complaint document without candidateSimilarities maps cleanly', async () => {
    // Insert a document directly via raw MongoDB query / bypassing Mongoose schema default
    const rawInsertResult = await mongoose.connection.collection('complaints').insertOne({
      trackingNumber: 'CF-20261130-LEGA',
      citizenId: testCitizen._id,
      title: 'Legacy complaint document',
      description: 'Created before candidateSimilarities was introduced',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.MEDIUM,
      status: ComplaintStatus.SUBMITTED,
      latitude: 12.9784,
      longitude: 77.6408,
      location: {
        type: 'Point',
        coordinates: [77.6408, 12.9784],
      },
      isDuplicate: false,
      upvoteCount: 0,
      slaBreached: false,
      isEscalated: false,
      media: [],
      statusHistory: [],
      assignments: [],
      ai: {
        confidence: 0.85,
        departmentCode: 'ENG',
        keywords: ['legacy'],
        duplicateScore: 0,
        modelVersion: 'rule-engine-v1',
        isProcessed: true,
        attemptedAt: new Date(),
        processedAt: new Date(),
        error: null,
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const fetchedDoc = await ComplaintModel.findById(rawInsertResult.insertedId);
    expect(fetchedDoc).not.toBeNull();

    const mapped = ComplaintService.mapDocToResult(fetchedDoc);
    expect(mapped.ai).toBeDefined();
    expect(mapped.ai?.candidateSimilarities).toEqual([]);
    expect(mapped.trackingNumber).toBe('CF-20261130-LEGA');
  });
});

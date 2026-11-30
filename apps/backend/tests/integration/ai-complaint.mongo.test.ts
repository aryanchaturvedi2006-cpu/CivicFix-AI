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
import { AIClient, AIClassificationResponse } from '../../src/services/ai-client.service.js';
import { BadGatewayError } from '../../src/utils/errors.js';

describe('Real MongoDB Integration Tests (Replica Set rs0) — AI Processing M5.6', () => {
  const baseUri = env.MONGODB_URI;
  const testDbUri = baseUri.replace(/\/[a-zA-Z0-9_-]+(\?|$)/, '/civicfix_test_ai$1');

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
      fullName: 'Priya Sharma',
      email: 'priya.sharma@example.com',
      passwordHash: 'argon2id$v=19$m=65536,t=3,p=4$dummyhash',
      role: Role.CITIZEN,
      phone: '+919876543210',
      isActive: true,
    });
  });

  it('1. Persists successful AI classification and transitions to AI_PROCESSED in real MongoDB', async () => {
    const mockAiResponse: AIClassificationResponse = {
      category: 'ROAD_DAMAGE',
      severity: 'HIGH',
      confidence: 0.92,
      departmentCode: 'ENG',
      keywords: ['pothole', 'crater', 'asphalt'],
      duplicateScore: 0.08,
      modelVersion: 'rule-engine-v1',
    };

    vi.spyOn(AIClient, 'classify').mockResolvedValue(mockAiResponse);

    const result = await service.submitComplaint(
      {
        title: 'Deep pothole on Outer Ring Road',
        description: 'Large pothole near service lane entrance damaging two-wheelers.',
        category: ComplaintCategory.ROAD_DAMAGE,
        latitude: 12.9279,
        longitude: 77.6271,
        address: 'Outer Ring Road, Bellandur',
      },
      {
        citizenId: testCitizen._id.toString(),
        ipAddress: '127.0.0.1',
        userAgent: 'IntegrationTestBrowser',
      }
    );

    expect(result.status).toBe(ComplaintStatus.AI_PROCESSED);
    expect(result.suggestedCategory).toBe(ComplaintCategory.ROAD_DAMAGE);
    expect(result.suggestedSeverity).toBe(SeverityLevel.HIGH);
    expect(result.ai?.isProcessed).toBe(true);

    // Verify raw persistence in MongoDB directly
    const stored = await ComplaintModel.findById(result.id).lean();
    expect(stored).not.toBeNull();
    expect(stored!.status).toBe(ComplaintStatus.AI_PROCESSED);
    expect(stored!.suggestedCategory).toBe(ComplaintCategory.ROAD_DAMAGE);
    expect(stored!.suggestedSeverity).toBe(SeverityLevel.HIGH);
    expect(stored!.category).toBe(ComplaintCategory.ROAD_DAMAGE);

    // Verify embedded ai subdocument fields
    expect(stored!.ai).toBeDefined();
    expect(stored!.ai!.confidence).toBe(0.92);
    expect(stored!.ai!.departmentCode).toBe('ENG');
    expect(stored!.ai!.keywords).toEqual(['pothole', 'crater', 'asphalt']);
    expect(stored!.ai!.duplicateScore).toBe(0.08);
    expect(stored!.ai!.modelVersion).toBe('rule-engine-v1');
    expect(stored!.ai!.isProcessed).toBe(true);
    expect(stored!.ai!.error).toBeNull();
    expect(stored!.ai!.attemptedAt).toBeInstanceOf(Date);
    expect(stored!.ai!.processedAt).toBeInstanceOf(Date);

    // Verify status history
    expect(stored!.statusHistory.length).toBe(2);
    expect(stored!.statusHistory[0].toStatus).toBe(ComplaintStatus.SUBMITTED);
    expect(stored!.statusHistory[1].fromStatus).toBe(ComplaintStatus.SUBMITTED);
    expect(stored!.statusHistory[1].toStatus).toBe(ComplaintStatus.AI_PROCESSED);
    expect(stored!.statusHistory[1].changedById).toBeNull();
  });

  it('2. Persists non-fatal fallback in real MongoDB on AI timeout without failing complaint creation', async () => {
    vi.spyOn(AIClient, 'classify').mockRejectedValue(
      new BadGatewayError('AI service request timed out', 'AI_SERVICE_TIMEOUT')
    );

    const result = await service.submitComplaint(
      {
        title: 'Broken streetlight opposite park',
        description: 'Light has been off for two weeks making the corner unsafe at night.',
        category: ComplaintCategory.STREETLIGHT,
        latitude: 12.9352,
        longitude: 77.6245,
      },
      {
        citizenId: testCitizen._id.toString(),
      }
    );

    expect(result.status).toBe(ComplaintStatus.SUBMITTED);
    expect(result.suggestedCategory).toBeNull();
    expect(result.suggestedSeverity).toBeNull();
    expect(result.ai?.isProcessed).toBe(false);
    expect(result.ai?.error).toBe('AI_SERVICE_TIMEOUT');

    // Verify raw persistence in MongoDB
    const stored = await ComplaintModel.findById(result.id).lean();
    expect(stored).not.toBeNull();
    expect(stored!.status).toBe(ComplaintStatus.SUBMITTED);
    expect(stored!.suggestedCategory).toBeNull();
    expect(stored!.suggestedSeverity).toBeNull();
    expect(stored!.ai?.isProcessed).toBe(false);
    expect(stored!.ai?.error).toBe('AI_SERVICE_TIMEOUT');
    expect(stored!.ai?.confidence).toBe(0);
    expect(stored!.statusHistory.length).toBe(1);
  });

  it('3. Preserves citizen category and authoritative severity when AI suggests different category', async () => {
    vi.spyOn(AIClient, 'classify').mockResolvedValue({
      category: 'GARBAGE',
      severity: 'LOW',
      confidence: 0.85,
      departmentCode: 'SWM',
      keywords: ['debris'],
      duplicateScore: 0,
      modelVersion: 'rule-engine-v1',
    });

    const result = await service.submitComplaint(
      {
        title: 'Clogged storm drain overflowing onto road',
        description: 'Water has accumulated across the entire road after rain.',
        category: ComplaintCategory.DRAINAGE,
        latitude: 12.95,
        longitude: 77.6,
      },
      {
        citizenId: testCitizen._id.toString(),
      }
    );

    // Result checks
    expect(result.category).toBe(ComplaintCategory.DRAINAGE);
    expect(result.suggestedCategory).toBe(ComplaintCategory.GARBAGE);
    expect(result.suggestedSeverity).toBe(SeverityLevel.LOW);
    expect(result.status).toBe(ComplaintStatus.AI_PROCESSED);

    // MongoDB document checks
    const stored = await ComplaintModel.findById(result.id).lean();
    expect(stored!.category).toBe(ComplaintCategory.DRAINAGE);
    expect(stored!.suggestedCategory).toBe(ComplaintCategory.GARBAGE);
  });

  it('4. Successfully queries complaints by ai subdocument fields in MongoDB', async () => {
    vi.spyOn(AIClient, 'classify').mockResolvedValue({
      category: 'GARBAGE',
      severity: 'MEDIUM',
      confidence: 0.95,
      departmentCode: 'SWM',
      keywords: ['waste'],
      duplicateScore: 0.01,
      modelVersion: 'rule-engine-v1',
    });

    const c1 = await service.submitComplaint(
      {
        title: 'Waste pile 1',
        description: 'Waste near market',
        category: ComplaintCategory.GARBAGE,
        latitude: 12.91,
        longitude: 77.61,
      },
      { citizenId: testCitizen._id.toString() }
    );

    const c2 = await service.submitComplaint(
      {
        title: 'Waste pile 2',
        description: 'Waste near school',
        category: ComplaintCategory.GARBAGE,
        latitude: 12.92,
        longitude: 77.62,
      },
      { citizenId: testCitizen._id.toString(), skipAi: true }
    );

    // Query processed complaints
    const processed = await ComplaintModel.find({ 'ai.isProcessed': true }).lean();
    expect(processed.length).toBe(1);
    expect(processed[0]._id.toString()).toBe(c1.id);

    // Query skipped or unprocessed complaints
    const unProcessed = await ComplaintModel.find({
      $or: [{ ai: null }, { 'ai.isProcessed': false }],
    }).lean();
    expect(unProcessed.length).toBe(1);
    expect(unProcessed[0]._id.toString()).toBe(c2.id);
  });
});

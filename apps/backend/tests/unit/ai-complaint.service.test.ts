import { describe, it, expect, vi, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import {
  ComplaintService,
  SubmitComplaintServiceInput,
  SubmitComplaintContext,
} from '../../src/services/complaint.service.js';
import {
  ComplaintCategory,
  ComplaintStatus,
  SeverityLevel,
} from '../../src/constants/status.js';
import { Role } from '../../src/constants/roles.js';
import { StoredFile } from '../../src/services/storage/storage.interface.js';
import { getStorageProvider } from '../../src/services/storage/index.js';
import { AuditService } from '../../src/services/audit.service.js';
import { BadGatewayError } from '../../src/utils/errors.js';
import { AIClient, AIClassificationResponse } from '../../src/services/ai-client.service.js';
import {
  ComplaintModel,
  UserModel,
  DepartmentModel,
} from '../../src/models/index.js';

// Mock Mongoose models
vi.mock('../../src/models/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/models/index.js')>();
  return {
    ...actual,
    ComplaintModel: {
      create: vi.fn(),
      findOne: vi.fn(),
      findById: vi.fn(),
      find: vi.fn(),
      countDocuments: vi.fn(),
      updateOne: vi.fn(),
      findOneAndUpdate: vi.fn(),
      findByIdAndUpdate: vi.fn(),
    },
    UserModel: {
      findById: vi.fn(),
      findOne: vi.fn(),
    },
    DepartmentModel: {
      findById: vi.fn(),
    },
    UpvoteModel: {
      create: vi.fn().mockResolvedValue([{}]),
    },
    NotificationModel: {
      create: vi.fn().mockResolvedValue({}),
    },
    AuditLogModel: {
      create: vi.fn().mockResolvedValue({}),
    },
  };
});

// Mock Storage Provider
vi.mock('../../src/services/storage/index.js', () => ({
  getStorageProvider: vi.fn(),
  cleanupUploadedFiles: vi.fn().mockResolvedValue(undefined),
}));

// Mock AuditService
vi.mock('../../src/services/audit.service.js', () => ({
  AuditService: {
    log: vi.fn().mockResolvedValue(undefined),
  },
}));

// Mock NotificationService
vi.mock('../../src/services/notification.service.js', () => ({
  NotificationService: class {
    notifyComplaintSubmitted = vi.fn().mockResolvedValue(undefined);
  },
}));

// Mock AIClient
vi.mock('../../src/services/ai-client.service.js', () => ({
  AIClient: {
    classify: vi.fn(),
    health: vi.fn().mockResolvedValue(true),
  },
}));

describe('M5.6 — AI Complaint Enrichment Unit Tests', () => {
  let service: ComplaintService;
  const validCitizenId = new mongoose.Types.ObjectId().toString();
  const validCitizenObjectId = new mongoose.Types.ObjectId(validCitizenId);

  const sampleInput: SubmitComplaintServiceInput = {
    title: 'Overflowing garbage bin on 5th main',
    description: 'Garbage has not been collected for three days and is spilling onto the footpath.',
    category: ComplaintCategory.GARBAGE,
    latitude: 12.9716,
    longitude: 77.5946,
    address: '5th Main, Indiranagar',
    wardNumber: 'Ward 80',
  };

  const sampleContext: SubmitComplaintContext = {
    citizenId: validCitizenId,
    ipAddress: '127.0.0.1',
    userAgent: 'Mozilla/5.0 TestBrowser',
  };

  let mockStoredComplaint: any;

  beforeEach(() => {
    vi.restoreAllMocks();

    Object.defineProperty(mongoose.connection, 'readyState', {
      value: 1,
      configurable: true,
    });

    vi.mocked(getStorageProvider).mockReturnValue({
      upload: vi.fn().mockImplementation(async (file: { buffer: Buffer; originalName: string; mimeType: string }) => {
        return {
          url: 'https://storage.civicfix.city/uploads/photo.jpg',
          publicId: 'photo.jpg',
          filename: 'photo.jpg',
          originalName: file.originalName,
          mimeType: file.mimeType,
          size: file.buffer.length,
        } as StoredFile;
      }),
      delete: vi.fn().mockResolvedValue(true),
    });

    vi.mocked(UserModel.findById).mockReturnValue({
      exec: vi.fn().mockResolvedValue({
        _id: validCitizenObjectId,
        role: Role.CITIZEN,
        isActive: true,
      }),
    } as any);

    vi.mocked(ComplaintModel.findOne).mockReturnValue({
      exec: vi.fn().mockResolvedValue(null),
    } as any);

    mockStoredComplaint = {
      _id: new mongoose.Types.ObjectId(),
      trackingNumber: 'CF-20261130-TEST1234',
      citizenId: validCitizenObjectId,
      departmentId: null,
      title: sampleInput.title,
      description: sampleInput.description,
      category: sampleInput.category,
      severity: SeverityLevel.MEDIUM,
      suggestedCategory: null,
      suggestedSeverity: null,
      status: ComplaintStatus.SUBMITTED,
      latitude: sampleInput.latitude,
      longitude: sampleInput.longitude,
      address: sampleInput.address,
      wardNumber: sampleInput.wardNumber,
      media: [],
      statusHistory: [
        {
          fromStatus: ComplaintStatus.SUBMITTED,
          toStatus: ComplaintStatus.SUBMITTED,
          changedById: validCitizenObjectId,
          comment: 'Initial complaint submission',
          createdAt: new Date(),
        },
      ],
      assignments: [],
      upvoteCount: 0,
      isDuplicate: false,
      primaryComplaintId: null,
      slaDeadline: new Date(Date.now() + 48 * 3600 * 1000),
      slaBreached: false,
      isEscalated: false,
      escalationLevel: null,
      ai: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      save: vi.fn().mockImplementation(function (this: any) {
        return Promise.resolve(this);
      }),
    };

    vi.mocked(ComplaintModel.create).mockImplementation(async (data: any) => {
      mockStoredComplaint.title = data.title;
      mockStoredComplaint.description = data.description;
      mockStoredComplaint.category = data.category;
      mockStoredComplaint.latitude = data.latitude;
      mockStoredComplaint.longitude = data.longitude;
      mockStoredComplaint.trackingNumber = data.trackingNumber || 'CF-20261130-TEST1234';
      mockStoredComplaint.media = data.media || [];
      mockStoredComplaint.statusHistory = [...(data.statusHistory || [])];
      mockStoredComplaint.slaDeadline = data.slaDeadline;
      mockStoredComplaint.status = ComplaintStatus.SUBMITTED;
      mockStoredComplaint.suggestedCategory = null;
      mockStoredComplaint.suggestedSeverity = null;
      mockStoredComplaint.ai = null;
      return mockStoredComplaint;
    });

    service = new ComplaintService();
  });

  it('Test 1: Successful AI classification sets suggestions, ai subdoc, and transitions to AI_PROCESSED', async () => {
    const mockAiResponse: AIClassificationResponse = {
      category: 'GARBAGE',
      severity: 'HIGH',
      confidence: 0.94,
      departmentCode: 'SWM',
      keywords: ['garbage', 'overflowing', 'bin'],
      duplicateScore: 0.05,
      modelVersion: 'rule-engine-v1',
    };

    vi.mocked(AIClient.classify).mockResolvedValue(mockAiResponse);

    const result = await service.submitComplaint(sampleInput, sampleContext);

    expect(AIClient.classify).toHaveBeenCalledTimes(1);
    expect(AIClient.classify).toHaveBeenCalledWith({
      title: sampleInput.title,
      description: sampleInput.description,
      latitude: sampleInput.latitude,
      longitude: sampleInput.longitude,
      imageUrl: undefined,
    });

    expect(result.status).toBe(ComplaintStatus.AI_PROCESSED);
    expect(result.category).toBe(ComplaintCategory.GARBAGE);
    expect(result.suggestedCategory).toBe(ComplaintCategory.GARBAGE);
    expect(result.suggestedSeverity).toBe(SeverityLevel.HIGH);
    expect(result.ai).toBeDefined();
    expect(result.ai?.isProcessed).toBe(true);
    expect(result.ai?.confidence).toBe(0.94);
    expect(result.ai?.departmentCode).toBe('SWM');
    expect(result.ai?.keywords).toEqual(['garbage', 'overflowing', 'bin']);
    expect(result.ai?.duplicateScore).toBe(0.05);
    expect(result.ai?.modelVersion).toBe('rule-engine-v1');
    expect(result.ai?.error).toBeNull();
    expect(result.ai?.processedAt).toBeInstanceOf(Date);
    expect(result.priority).toMatchObject({
      level: 'HIGH',
      score: result.priorityScore,
    });
    expect(result.priority?.reasons.join(' ')).toContain('high severity');

    // Verify statusHistory recorded transition
    const lastHistory = result.statusHistory[result.statusHistory.length - 1];
    expect(lastHistory.fromStatus).toBe(ComplaintStatus.SUBMITTED);
    expect(lastHistory.toStatus).toBe(ComplaintStatus.AI_PROCESSED);
    expect(lastHistory.changedById).toBeNull();
    expect(lastHistory.comment).toContain('AI classification complete');

    // Verify AuditService log
    expect(AuditService.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: validCitizenId,
        action: 'AI_PROCESS_COMPLAINT',
        entity: 'Complaint',
        newValues: expect.objectContaining({
          suggestedCategory: ComplaintCategory.GARBAGE,
          suggestedSeverity: SeverityLevel.HIGH,
          confidence: 0.94,
        }),
      })
    );
  });

  it('Test 2: Graceful fallback on AI timeout preserves SUBMITTED status and records error', async () => {
    vi.mocked(AIClient.classify).mockRejectedValue(
      new BadGatewayError('AI service request timed out', 'AI_SERVICE_TIMEOUT')
    );

    const result = await service.submitComplaint(sampleInput, sampleContext);

    expect(result.status).toBe(ComplaintStatus.SUBMITTED);
    expect(result.suggestedCategory).toBeNull();
    expect(result.suggestedSeverity).toBeNull();
    expect(result.ai).toBeDefined();
    expect(result.ai?.isProcessed).toBe(false);
    expect(result.ai?.error).toBe('AI_SERVICE_TIMEOUT');
    expect(result.ai?.confidence).toBe(0);
    expect(result.ai?.processedAt).toBeNull();
    expect(result.priority).toBeDefined();
    expect(result.priority?.score).toBe(result.priorityScore);
  });

  it('assigns a critical priority for a severe immediate safety risk', async () => {
    vi.mocked(AIClient.classify).mockResolvedValue({
      category: 'STREETLIGHT',
      severity: 'CRITICAL',
      confidence: 0.96,
      departmentCode: 'ELECTRICAL',
      keywords: ['exposed wires', 'sparking'],
      duplicateScore: 0,
      modelVersion: 'rule-engine-v1',
    });

    const result = await service.submitComplaint({
      ...sampleInput,
      category: ComplaintCategory.STREETLIGHT,
      title: 'Sparking live electrical wires',
      description: 'Exposed live wires are sparking beside a crowded bus stop; 60 residents are at risk.',
    }, sampleContext);

    expect(result.priority?.level).toBe('CRITICAL');
    expect(result.priority?.score).toBeGreaterThanOrEqual(80);
    expect(result.priority?.estimatedAffected).toBe(60);
  });

  it('Test 3: Graceful fallback on AI 502 / network error preserves SUBMITTED status', async () => {
    vi.mocked(AIClient.classify).mockRejectedValue(
      new BadGatewayError('AI service returned 502 Bad Gateway', 'AI_SERVICE_UNAVAILABLE')
    );

    const result = await service.submitComplaint(sampleInput, sampleContext);

    expect(result.status).toBe(ComplaintStatus.SUBMITTED);
    expect(result.suggestedCategory).toBeNull();
    expect(result.suggestedSeverity).toBeNull();
    expect(result.ai?.isProcessed).toBe(false);
    expect(result.ai?.error).toBe('AI_SERVICE_UNAVAILABLE');
  });

  it('Test 4: Graceful fallback on malformed/invalid AI response preserves SUBMITTED status', async () => {
    vi.mocked(AIClient.classify).mockResolvedValue({
      category: undefined as any,
      severity: undefined as any,
    } as any);

    const result = await service.submitComplaint(sampleInput, sampleContext);

    expect(result.status).toBe(ComplaintStatus.SUBMITTED);
    expect(result.suggestedCategory).toBeNull();
    expect(result.suggestedSeverity).toBeNull();
    expect(result.ai?.isProcessed).toBe(false);
    expect(result.ai?.error).toBe('INVALID_AI_RESPONSE');
  });

  it('Test 5: Citizen-submitted category and authoritative severity remain unchanged by AI output', async () => {
    // Citizen submits DRAINAGE; AI predicts ROAD_DAMAGE with CRITICAL severity
    const drainageInput: SubmitComplaintServiceInput = {
      ...sampleInput,
      category: ComplaintCategory.DRAINAGE,
    };

    mockStoredComplaint.category = ComplaintCategory.DRAINAGE;
    mockStoredComplaint.severity = SeverityLevel.HIGH;

    vi.mocked(AIClient.classify).mockResolvedValue({
      category: 'ROAD_DAMAGE',
      severity: 'CRITICAL',
      confidence: 0.88,
      departmentCode: 'ENG',
      keywords: ['pothole', 'crack'],
      duplicateScore: 0.1,
      modelVersion: 'rule-engine-v1',
    });

    const result = await service.submitComplaint(drainageInput, sampleContext);

    // Citizen category and authoritative severity must not be overwritten
    expect(result.category).toBe(ComplaintCategory.DRAINAGE);
    expect(result.severity).toBe(SeverityLevel.HIGH);

    // AI suggestions are stored separately
    expect(result.suggestedCategory).toBe(ComplaintCategory.ROAD_DAMAGE);
    expect(result.suggestedSeverity).toBe(SeverityLevel.CRITICAL);
    expect(result.status).toBe(ComplaintStatus.AI_PROCESSED);
  });

  it('Test 6: Authoritative SLA deadline is calculated based on citizen category and severity, NOT AI suggestion', async () => {
    vi.mocked(AIClient.classify).mockResolvedValue({
      category: 'GARBAGE',
      severity: 'LOW',
      confidence: 0.9,
      departmentCode: 'SWM',
      keywords: ['trash'],
      duplicateScore: 0,
      modelVersion: 'rule-engine-v1',
    });

    const beforeSubmission = Date.now();
    const result = await service.submitComplaint(sampleInput, sampleContext);
    const afterSubmission = Date.now();

    // Sla deadline must be approximately 24 hours for GARBAGE MEDIUM
    expect(result.slaDeadline).toBeDefined();
    const deadlineMs = result.slaDeadline!.getTime();
    expect(deadlineMs).toBeGreaterThanOrEqual(beforeSubmission + 23 * 3600 * 1000);
    expect(deadlineMs).toBeLessThanOrEqual(afterSubmission + 25 * 3600 * 1000);
  });

  it('Test 7: context.skipAi: true bypasses AIClient.classify entirely', async () => {
    const contextWithSkip: SubmitComplaintContext = {
      ...sampleContext,
      skipAi: true,
    };

    const result = await service.submitComplaint(sampleInput, contextWithSkip);

    expect(AIClient.classify).not.toHaveBeenCalled();
    expect(result.status).toBe(ComplaintStatus.SUBMITTED);
    expect(result.suggestedCategory).toBeNull();
    expect(result.suggestedSeverity).toBeNull();
    expect(result.ai).toBeNull();
  });

  it('Test 8: Passes imageUrl only when stored file has valid HTTP/HTTPS URL', async () => {
    vi.mocked(AIClient.classify).mockResolvedValue({
      category: 'GARBAGE',
      severity: 'MEDIUM',
      confidence: 0.9,
      departmentCode: 'SWM',
      keywords: ['trash'],
      duplicateScore: 0,
      modelVersion: 'rule-engine-v1',
    });

    const fakeFile: any = {
      fieldname: 'media',
      originalname: 'pothole.jpg',
      encoding: '7bit',
      mimetype: 'image/jpeg',
      buffer: Buffer.from('fake image content'),
      size: 18,
    };

    await service.submitComplaint(sampleInput, {
      ...sampleContext,
      files: [fakeFile],
    });

    expect(AIClient.classify).toHaveBeenCalledWith(
      expect.objectContaining({
        imageUrl: 'https://storage.civicfix.city/uploads/photo.jpg',
      })
    );
  });

  it('Test 9: Does not pass imageUrl when stored file URL is a local relative path', async () => {
    const localMockStorage = {
      upload: vi.fn().mockResolvedValue({
        url: '/uploads/local-photo.jpg',
        publicId: 'local-photo.jpg',
        filename: 'local-photo.jpg',
        originalName: 'photo.jpg',
        mimeType: 'image/jpeg',
        size: 100,
      } as StoredFile),
      delete: vi.fn().mockResolvedValue(true),
    };

    const localService = new ComplaintService(localMockStorage as any);

    vi.mocked(AIClient.classify).mockResolvedValue({
      category: 'GARBAGE',
      severity: 'MEDIUM',
      confidence: 0.9,
      departmentCode: 'SWM',
      keywords: ['trash'],
      duplicateScore: 0,
      modelVersion: 'rule-engine-v1',
    });

    const fakeFile: any = {
      fieldname: 'media',
      originalname: 'photo.jpg',
      encoding: '7bit',
      mimetype: 'image/jpeg',
      buffer: Buffer.from('fake content'),
      size: 12,
    };

    await localService.submitComplaint(sampleInput, {
      ...sampleContext,
      files: [fakeFile],
    });

    expect(AIClient.classify).toHaveBeenCalledWith(
      expect.objectContaining({
        imageUrl: undefined,
      })
    );
  });

  it('Test 10: mapDocToResult safely handles legacy documents without ai or suggestions', () => {
    const legacyDoc: any = {
      _id: new mongoose.Types.ObjectId(),
      trackingNumber: 'CF-20260101-LEGACY01',
      citizenId: new mongoose.Types.ObjectId(),
      departmentId: null,
      title: 'Legacy pothole report',
      description: 'Legacy complaint submitted before AI integration',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.MEDIUM,
      status: ComplaintStatus.SUBMITTED,
      latitude: 12.9,
      longitude: 77.6,
      address: null,
      wardNumber: null,
      isDuplicate: false,
      primaryComplaintId: null,
      upvoteCount: 0,
      slaDeadline: null,
      slaBreached: false,
      isEscalated: false,
      escalationLevel: null,
      media: [],
      statusHistory: [],
      assignments: [],
      createdAt: new Date(),
      updatedAt: new Date(),
      // ai, suggestedCategory, suggestedSeverity are completely undefined
    };

    const result = ComplaintService.mapDocToResult(legacyDoc);

    expect(result.suggestedCategory).toBeNull();
    expect(result.suggestedSeverity).toBeNull();
    expect(result.ai).toBeNull();
    expect(result.trackingNumber).toBe('CF-20260101-LEGACY01');
    expect(result.status).toBe(ComplaintStatus.SUBMITTED);
    expect(result.priority.score).toBe(
      ComplaintService.calculatePriorityScore(
        ComplaintCategory.ROAD_DAMAGE,
        SeverityLevel.MEDIUM,
        0,
        legacyDoc.createdAt,
        legacyDoc.createdAt
      )
    );
  });
});

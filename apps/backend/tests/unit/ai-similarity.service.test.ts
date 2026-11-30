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
import {
  AIClient,
  AISimilarityComparisonRequest,
  AISimilarityBatchResponse,
} from '../../src/services/ai-client.service.js';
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
  getStorageProvider: vi.fn().mockReturnValue({
    upload: vi.fn().mockResolvedValue({
      url: 'https://storage.civicfix.org/complaints/test-media.jpg',
      publicId: 'complaints/test-media.jpg',
      size: 1024,
      mimeType: 'image/jpeg',
    } satisfies StoredFile),
    delete: vi.fn().mockResolvedValue(undefined),
  }),
  cleanupUploadedFiles: vi.fn().mockResolvedValue(undefined),
}));

// Mock Audit Service
vi.mock('../../src/services/audit.service.js', () => ({
  AuditService: {
    log: vi.fn().mockResolvedValue(undefined),
  },
}));

// Mock Notification Service
vi.mock('../../src/services/notification.service.js', () => ({
  NotificationService: class {
    notifyComplaintSubmitted = vi.fn().mockResolvedValue(undefined);
  },
}));

describe('M5.7C — AI Similarity Backend Integration Unit Tests', () => {
  let complaintService: ComplaintService;
  const mockCitizenId = new mongoose.Types.ObjectId().toString();

  const baseInput: SubmitComplaintServiceInput = {
    title: 'Massive pothole on Main Street',
    description: 'A deep pothole has appeared near the traffic junction, causing severe hazards for motorists.',
    category: ComplaintCategory.ROAD_DAMAGE,
    latitude: 12.9716,
    longitude: 77.5946,
    address: 'Main Street, Bangalore',
  };

  const baseContext: SubmitComplaintContext = {
    citizenId: mockCitizenId,
    ipAddress: '127.0.0.1',
    userAgent: 'Mozilla/5.0 TestBrowser',
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    complaintService = new ComplaintService();

    vi.mocked(UserModel.findById).mockResolvedValue({
      _id: new mongoose.Types.ObjectId(mockCitizenId),
      role: Role.CITIZEN,
      isActive: true,
    } as any);

    // Default classification mock
    vi.spyOn(AIClient, 'classify').mockResolvedValue({
      category: 'ROAD_DAMAGE',
      severity: 'MEDIUM',
      confidence: 0.88,
      departmentCode: 'ENG',
      keywords: ['pothole', 'junction'],
      duplicateScore: 0.1,
      modelVersion: 'rule-engine-v1',
    });
  });

  // =========================================================================
  // Section 1: AIClient compareSimilarity & validateSimilarityResponse
  // =========================================================================

  describe('1. AIClient compareSimilarity & Validation', () => {
    const validRequest: AISimilarityComparisonRequest = {
      target: {
        id: '674b00000000000000000001',
        title: 'Target complaint title',
        description: 'Target complaint description text',
      },
      candidates: [
        {
          id: '674b00000000000000000002',
          title: 'Candidate 1 title',
          description: 'Candidate 1 description text',
        },
      ],
    };

    it('1.1: Validates and accepts a compliant similarity response with full scores', () => {
      const validResponse: AISimilarityBatchResponse = {
        targetId: '674b00000000000000000001',
        comparisons: [
          {
            candidateId: '674b00000000000000000002',
            similarityScore: 0.85,
            semanticScore: 0.9,
            lexicalScore: 0.8,
            sharedKeywords: ['pothole', 'street'],
            confidenceBand: 'HIGH',
          },
        ],
        engine: 'hybrid-v1',
        modelVersion: 'all-MiniLM-L6-v2',
        processedAt: new Date().toISOString(),
      };

      const validated = AIClient.validateSimilarityResponse(validResponse, validRequest);
      expect(validated.targetId).toBe('674b00000000000000000001');
      expect(validated.comparisons).toHaveLength(1);
      expect(validated.comparisons[0].confidenceBand).toBe('HIGH');
    });

    it('1.2: Validates and accepts lexical fallback mode where semanticScore is null', () => {
      const lexicalFallbackResponse: AISimilarityBatchResponse = {
        targetId: '674b00000000000000000001',
        comparisons: [
          {
            candidateId: '674b00000000000000000002',
            similarityScore: 0.65,
            semanticScore: null,
            lexicalScore: 0.65,
            sharedKeywords: ['pothole'],
            confidenceBand: 'MEDIUM',
          },
        ],
        engine: 'lexical-fallback-v1',
        modelVersion: 'lexical-fallback-v1',
        processedAt: new Date().toISOString(),
      };

      const validated = AIClient.validateSimilarityResponse(lexicalFallbackResponse, validRequest);
      expect(validated.comparisons[0].semanticScore).toBeNull();
      expect(validated.comparisons[0].similarityScore).toBe(0.65);
      expect(validated.engine).toBe('lexical-fallback-v1');
    });

    it('1.3: Throws BadGatewayError when targetId in response mismatches request target.id', () => {
      const mismatchedResponse = {
        targetId: '674b00000000000000000999',
        comparisons: [
          {
            candidateId: '674b00000000000000000002',
            similarityScore: 0.7,
            semanticScore: null,
            lexicalScore: 0.7,
            sharedKeywords: [],
            confidenceBand: 'MEDIUM',
          },
        ],
      };

      expect(() =>
        AIClient.validateSimilarityResponse(mismatchedResponse, validRequest)
      ).toThrow(BadGatewayError);
    });

    it('1.4: Throws BadGatewayError when response contains an unknown/unexpected candidateId', () => {
      const unknownCandidateResponse = {
        targetId: '674b00000000000000000001',
        comparisons: [
          {
            candidateId: '674b00000000000000000999',
            similarityScore: 0.7,
            semanticScore: null,
            lexicalScore: 0.7,
            sharedKeywords: [],
            confidenceBand: 'MEDIUM',
          },
        ],
      };

      expect(() =>
        AIClient.validateSimilarityResponse(unknownCandidateResponse, validRequest)
      ).toThrow(BadGatewayError);
    });

    it('1.5: Throws BadGatewayError when comparisons array contains duplicate candidateId', () => {
      const duplicateCandidateResponse = {
        targetId: '674b00000000000000000001',
        comparisons: [
          {
            candidateId: '674b00000000000000000002',
            similarityScore: 0.7,
            semanticScore: null,
            lexicalScore: 0.7,
            sharedKeywords: [],
            confidenceBand: 'MEDIUM',
          },
          {
            candidateId: '674b00000000000000000002',
            similarityScore: 0.75,
            semanticScore: null,
            lexicalScore: 0.75,
            sharedKeywords: [],
            confidenceBand: 'MEDIUM',
          },
        ],
      };

      expect(() =>
        AIClient.validateSimilarityResponse(duplicateCandidateResponse, validRequest)
      ).toThrow(BadGatewayError);
    });

    it('1.6: Throws BadGatewayError when score is NaN or Infinity (no silent coercion)', () => {
      const nanScoreResponse = {
        targetId: '674b00000000000000000001',
        comparisons: [
          {
            candidateId: '674b00000000000000000002',
            similarityScore: NaN,
            semanticScore: null,
            lexicalScore: 0.7,
            sharedKeywords: [],
            confidenceBand: 'MEDIUM',
          },
        ],
      };

      expect(() =>
        AIClient.validateSimilarityResponse(nanScoreResponse, validRequest)
      ).toThrow(BadGatewayError);

      const infinityScoreResponse = {
        targetId: '674b00000000000000000001',
        comparisons: [
          {
            candidateId: '674b00000000000000000002',
            similarityScore: Infinity,
            semanticScore: null,
            lexicalScore: 0.7,
            sharedKeywords: [],
            confidenceBand: 'MEDIUM',
          },
        ],
      };

      expect(() =>
        AIClient.validateSimilarityResponse(infinityScoreResponse, validRequest)
      ).toThrow(BadGatewayError);
    });

    it('1.7: Throws BadGatewayError when score is out of range (< 0 or > 1)', () => {
      const negativeScoreResponse = {
        targetId: '674b00000000000000000001',
        comparisons: [
          {
            candidateId: '674b00000000000000000002',
            similarityScore: -0.1,
            semanticScore: null,
            lexicalScore: 0.5,
            sharedKeywords: [],
            confidenceBand: 'LOW',
          },
        ],
      };

      expect(() =>
        AIClient.validateSimilarityResponse(negativeScoreResponse, validRequest)
      ).toThrow(BadGatewayError);

      const overflowScoreResponse = {
        targetId: '674b00000000000000000001',
        comparisons: [
          {
            candidateId: '674b00000000000000000002',
            similarityScore: 1.05,
            semanticScore: null,
            lexicalScore: 0.5,
            sharedKeywords: [],
            confidenceBand: 'HIGH',
          },
        ],
      };

      expect(() =>
        AIClient.validateSimilarityResponse(overflowScoreResponse, validRequest)
      ).toThrow(BadGatewayError);
    });

    it('1.8: Throws BadGatewayError when confidenceBand is invalid', () => {
      const invalidBandResponse = {
        targetId: '674b00000000000000000001',
        comparisons: [
          {
            candidateId: '674b00000000000000000002',
            similarityScore: 0.5,
            semanticScore: null,
            lexicalScore: 0.5,
            sharedKeywords: [],
            confidenceBand: 'EXTREME',
          },
        ],
      };

      expect(() =>
        AIClient.validateSimilarityResponse(invalidBandResponse, validRequest)
      ).toThrow(BadGatewayError);
    });

    it('1.9: Throws BadGatewayError on AI service timeout or network abort', async () => {
      const mockFetch = vi.fn().mockImplementation(() => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        return Promise.reject(err);
      });
      vi.stubGlobal('fetch', mockFetch);

      await expect(AIClient.compareSimilarity(validRequest)).rejects.toThrow(
        'AI similarity request timed out'
      );
    });

    it('1.10: Throws BadGatewayError on AI service 502 Bad Gateway response', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 502,
        statusText: 'Bad Gateway',
        text: vi.fn().mockResolvedValue('Bad Gateway'),
      });
      vi.stubGlobal('fetch', mockFetch);

      await expect(AIClient.compareSimilarity(validRequest)).rejects.toThrow(
        'AI similarity service returned 502'
      );
    });
  });

  // =========================================================================
  // Section 2: findAdvisorySimilarityCandidates
  // =========================================================================

  describe('2. findAdvisorySimilarityCandidates', () => {
    const targetCategory = ComplaintCategory.ROAD_DAMAGE;
    const targetLat = 12.9716;
    const targetLng = 77.5946;

    it('2.1: Returns empty array when no candidates match geospatial query', async () => {
      vi.mocked(ComplaintModel.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue([]),
        }),
      } as any);

      const candidates = await complaintService.findAdvisorySimilarityCandidates({
        category: targetCategory,
        latitude: targetLat,
        longitude: targetLng,
      });

      expect(candidates).toEqual([]);
    });

    it('2.2: Returns candidate matching same category and within 100m radius', async () => {
      const candidateId = new mongoose.Types.ObjectId();
      const mockCandidate = {
        _id: candidateId,
        title: 'Pothole on Main Road',
        description: 'Large crater in road asphalt',
        category: targetCategory,
        latitude: targetLat + 0.0001, // ~11 meters away
        longitude: targetLng + 0.0001,
        isDuplicate: false,
        status: ComplaintStatus.SUBMITTED,
        createdAt: new Date(),
      };

      vi.mocked(ComplaintModel.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue([mockCandidate]),
        }),
      } as any);

      const candidates = await complaintService.findAdvisorySimilarityCandidates({
        category: targetCategory,
        latitude: targetLat,
        longitude: targetLng,
      });

      expect(candidates).toHaveLength(1);
      expect(candidates[0].id).toBe(candidateId.toString());
      expect(candidates[0].title).toBe('Pothole on Main Road');
      expect(candidates[0].description).toBe('Large crater in road asphalt');
      // Zero PII: no trackingNumber, citizenId, or location returned
      expect((candidates[0] as any).citizenId).toBeUndefined();
      expect((candidates[0] as any).trackingNumber).toBeUndefined();
    });

    it('2.3: Excludes the newly created complaint itself via excludeComplaintId', async () => {
      const currentComplaintId = new mongoose.Types.ObjectId();
      const otherComplaintId = new mongoose.Types.ObjectId();

      const mockCandidateSelf = {
        _id: currentComplaintId,
        title: 'My complaint',
        description: 'My description',
        category: targetCategory,
        latitude: targetLat,
        longitude: targetLng,
        isDuplicate: false,
        status: ComplaintStatus.SUBMITTED,
        createdAt: new Date(),
      };

      const mockCandidateOther = {
        _id: otherComplaintId,
        title: 'Other complaint',
        description: 'Other description',
        category: targetCategory,
        latitude: targetLat + 0.0002,
        longitude: targetLng + 0.0002,
        isDuplicate: false,
        status: ComplaintStatus.SUBMITTED,
        createdAt: new Date(),
      };

      vi.mocked(ComplaintModel.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue([mockCandidateSelf, mockCandidateOther]),
        }),
      } as any);

      const candidates = await complaintService.findAdvisorySimilarityCandidates(
        {
          category: targetCategory,
          latitude: targetLat,
          longitude: targetLng,
        },
        100,
        7,
        currentComplaintId
      );

      expect(candidates).toHaveLength(1);
      expect(candidates[0].id).toBe(otherComplaintId.toString());
    });

    it('2.4: Resolves duplicate candidate to its root primary complaint; duplicate child ID never returned', async () => {
      const childId = new mongoose.Types.ObjectId();
      const rootPrimaryId = new mongoose.Types.ObjectId();

      const mockChild = {
        _id: childId,
        title: 'Child duplicate complaint',
        description: 'Child description',
        category: targetCategory,
        latitude: targetLat + 0.0001,
        longitude: targetLng + 0.0001,
        isDuplicate: true,
        primaryComplaintId: rootPrimaryId,
        status: ComplaintStatus.SUBMITTED,
        createdAt: new Date(),
      };

      const mockRootPrimary = {
        _id: rootPrimaryId,
        title: 'Root primary complaint',
        description: 'Original root primary issue description',
        category: targetCategory,
        latitude: targetLat + 0.0001,
        longitude: targetLng + 0.0001,
        isDuplicate: false,
        status: ComplaintStatus.SUBMITTED,
        createdAt: new Date(),
      };

      vi.mocked(ComplaintModel.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue([mockChild]),
        }),
      } as any);

      vi.mocked(ComplaintModel.findById).mockResolvedValue(mockRootPrimary as any);

      const candidates = await complaintService.findAdvisorySimilarityCandidates({
        category: targetCategory,
        latitude: targetLat,
        longitude: targetLng,
      });

      expect(candidates).toHaveLength(1);
      expect(candidates[0].id).toBe(rootPrimaryId.toString());
      expect(candidates[0].title).toBe('Root primary complaint');
    });

    it('2.5: Deduplicates multiple candidates that resolve to the same root primary complaint', async () => {
      const child1Id = new mongoose.Types.ObjectId();
      const child2Id = new mongoose.Types.ObjectId();
      const rootPrimaryId = new mongoose.Types.ObjectId();

      const mockChild1 = {
        _id: child1Id,
        title: 'Child 1',
        description: 'Desc 1',
        category: targetCategory,
        latitude: targetLat + 0.0001,
        longitude: targetLng + 0.0001,
        isDuplicate: true,
        primaryComplaintId: rootPrimaryId,
        status: ComplaintStatus.SUBMITTED,
        createdAt: new Date(),
      };

      const mockChild2 = {
        _id: child2Id,
        title: 'Child 2',
        description: 'Desc 2',
        category: targetCategory,
        latitude: targetLat + 0.0001,
        longitude: targetLng + 0.0001,
        isDuplicate: true,
        primaryComplaintId: rootPrimaryId,
        status: ComplaintStatus.SUBMITTED,
        createdAt: new Date(),
      };

      const mockRootPrimary = {
        _id: rootPrimaryId,
        title: 'Root primary',
        description: 'Root primary description',
        category: targetCategory,
        latitude: targetLat + 0.0001,
        longitude: targetLng + 0.0001,
        isDuplicate: false,
        status: ComplaintStatus.SUBMITTED,
        createdAt: new Date(),
      };

      vi.mocked(ComplaintModel.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue([mockChild1, mockChild2]),
        }),
      } as any);

      vi.mocked(ComplaintModel.findById).mockResolvedValue(mockRootPrimary as any);

      const candidates = await complaintService.findAdvisorySimilarityCandidates({
        category: targetCategory,
        latitude: targetLat,
        longitude: targetLng,
      });

      // Root primary appears only once
      expect(candidates).toHaveLength(1);
      expect(candidates[0].id).toBe(rootPrimaryId.toString());
    });

    it('2.6: Excludes candidate whose root primary is beyond 100m radius from target', async () => {
      const childId = new mongoose.Types.ObjectId();
      const farRootPrimaryId = new mongoose.Types.ObjectId();

      const mockChild = {
        _id: childId,
        title: 'Child duplicate complaint',
        description: 'Child description',
        category: targetCategory,
        latitude: targetLat + 0.0001, // Near target (< 100m)
        longitude: targetLng + 0.0001,
        isDuplicate: true,
        primaryComplaintId: farRootPrimaryId,
        status: ComplaintStatus.SUBMITTED,
        createdAt: new Date(),
      };

      const mockFarRootPrimary = {
        _id: farRootPrimaryId,
        title: 'Far root primary',
        description: 'Far root primary description',
        category: targetCategory,
        latitude: targetLat + 0.01, // ~1.1 km away (> 100m)
        longitude: targetLng + 0.01,
        isDuplicate: false,
        status: ComplaintStatus.SUBMITTED,
        createdAt: new Date(),
      };

      vi.mocked(ComplaintModel.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue([mockChild]),
        }),
      } as any);

      vi.mocked(ComplaintModel.findById).mockResolvedValue(mockFarRootPrimary as any);

      const candidates = await complaintService.findAdvisorySimilarityCandidates({
        category: targetCategory,
        latitude: targetLat,
        longitude: targetLng,
      });

      expect(candidates).toHaveLength(0);
    });

    it('2.7: Excludes candidate whose root primary is older than 7 days', async () => {
      const childId = new mongoose.Types.ObjectId();
      const oldRootPrimaryId = new mongoose.Types.ObjectId();

      const mockChild = {
        _id: childId,
        title: 'Child duplicate complaint',
        description: 'Child description',
        category: targetCategory,
        latitude: targetLat + 0.0001,
        longitude: targetLng + 0.0001,
        isDuplicate: true,
        primaryComplaintId: oldRootPrimaryId,
        status: ComplaintStatus.SUBMITTED,
        createdAt: new Date(),
      };

      const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
      const mockOldRootPrimary = {
        _id: oldRootPrimaryId,
        title: 'Old root primary',
        description: 'Old root primary description',
        category: targetCategory,
        latitude: targetLat + 0.0001,
        longitude: targetLng + 0.0001,
        isDuplicate: false,
        status: ComplaintStatus.SUBMITTED,
        createdAt: eightDaysAgo,
      };

      vi.mocked(ComplaintModel.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue([mockChild]),
        }),
      } as any);

      vi.mocked(ComplaintModel.findById).mockResolvedValue(mockOldRootPrimary as any);

      const candidates = await complaintService.findAdvisorySimilarityCandidates({
        category: targetCategory,
        latitude: targetLat,
        longitude: targetLng,
      });

      expect(candidates).toHaveLength(0);
    });

    it('2.8: Excludes candidate whose root primary is REJECTED', async () => {
      const childId = new mongoose.Types.ObjectId();
      const rejectedRootPrimaryId = new mongoose.Types.ObjectId();

      const mockChild = {
        _id: childId,
        title: 'Child duplicate complaint',
        description: 'Child description',
        category: targetCategory,
        latitude: targetLat + 0.0001,
        longitude: targetLng + 0.0001,
        isDuplicate: true,
        primaryComplaintId: rejectedRootPrimaryId,
        status: ComplaintStatus.SUBMITTED,
        createdAt: new Date(),
      };

      const mockRejectedRootPrimary = {
        _id: rejectedRootPrimaryId,
        title: 'Rejected root primary',
        description: 'Rejected description',
        category: targetCategory,
        latitude: targetLat + 0.0001,
        longitude: targetLng + 0.0001,
        isDuplicate: false,
        status: ComplaintStatus.REJECTED,
        createdAt: new Date(),
      };

      vi.mocked(ComplaintModel.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue([mockChild]),
        }),
      } as any);

      vi.mocked(ComplaintModel.findById).mockResolvedValue(mockRejectedRootPrimary as any);

      const candidates = await complaintService.findAdvisorySimilarityCandidates({
        category: targetCategory,
        latitude: targetLat,
        longitude: targetLng,
      });

      expect(candidates).toHaveLength(0);
    });

    it('2.9: Caps candidate list at maxCandidates (5) when more than 5 candidates exist', async () => {
      const mockCandidates = Array.from({ length: 8 }, (_, i) => ({
        _id: new mongoose.Types.ObjectId(),
        title: `Candidate ${i + 1}`,
        description: `Description ${i + 1}`,
        category: targetCategory,
        latitude: targetLat + 0.00005 * i,
        longitude: targetLng + 0.00005 * i,
        isDuplicate: false,
        status: ComplaintStatus.SUBMITTED,
        createdAt: new Date(Date.now() - i * 1000),
      }));

      vi.mocked(ComplaintModel.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue(mockCandidates),
        }),
      } as any);

      const candidates = await complaintService.findAdvisorySimilarityCandidates(
        {
          category: targetCategory,
          latitude: targetLat,
          longitude: targetLng,
        },
        100,
        7,
        undefined,
        5
      );

      expect(candidates).toHaveLength(5);
    });
  });

  // =========================================================================
  // Section 3: submitComplaint Advisory Similarity Integration & Invariants
  // =========================================================================

  describe('3. submitComplaint Advisory Similarity Integration', () => {
    it('3.1: Skips AI similarity call when 0 advisory candidates exist; candidateSimilarities is empty', async () => {
      const mockDoc = {
        _id: new mongoose.Types.ObjectId(),
        trackingNumber: 'CF-20261130-AAAA',
        citizenId: new mongoose.Types.ObjectId(mockCitizenId),
        title: baseInput.title,
        description: baseInput.description,
        category: baseInput.category,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.SUBMITTED,
        latitude: baseInput.latitude,
        longitude: baseInput.longitude,
        media: [],
        statusHistory: [],
        assignments: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        save: vi.fn().mockResolvedValue(this),
      };

      vi.mocked(ComplaintModel.create).mockResolvedValue(mockDoc as any);
      vi.spyOn(complaintService, 'findAdvisorySimilarityCandidates').mockResolvedValue([]);
      const compareSpy = vi.spyOn(AIClient, 'compareSimilarity');

      const result = await complaintService.submitComplaint(baseInput, baseContext);

      expect(compareSpy).not.toHaveBeenCalled();
      expect(result.ai?.candidateSimilarities).toEqual([]);
    });

    it('3.2: Compares similarity and persists candidateSimilarities when candidates exist', async () => {
      const complaintId = new mongoose.Types.ObjectId();
      const candidate1Id = new mongoose.Types.ObjectId();

      const mockDoc: any = {
        _id: complaintId,
        trackingNumber: 'CF-20261130-BBBB',
        citizenId: new mongoose.Types.ObjectId(mockCitizenId),
        title: baseInput.title,
        description: baseInput.description,
        category: baseInput.category,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.SUBMITTED,
        latitude: baseInput.latitude,
        longitude: baseInput.longitude,
        media: [],
        statusHistory: [],
        assignments: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        save: vi.fn().mockResolvedValue(this),
      };

      vi.mocked(ComplaintModel.create).mockResolvedValue(mockDoc as any);

      vi.spyOn(complaintService, 'findAdvisorySimilarityCandidates').mockResolvedValue([
        {
          id: candidate1Id.toString(),
          title: 'Existing pothole',
          description: 'Pothole in the road',
        },
      ]);

      const mockBatchResponse: AISimilarityBatchResponse = {
        targetId: complaintId.toString(),
        comparisons: [
          {
            candidateId: candidate1Id.toString(),
            similarityScore: 0.88,
            semanticScore: null,
            lexicalScore: 0.88,
            sharedKeywords: ['pothole', 'road'],
            confidenceBand: 'HIGH',
          },
        ],
        engine: 'lexical-fallback-v1',
        modelVersion: 'lexical-fallback-v1',
        processedAt: new Date().toISOString(),
      };

      const compareSpy = vi
        .spyOn(AIClient, 'compareSimilarity')
        .mockResolvedValue(mockBatchResponse);

      const result = await complaintService.submitComplaint(baseInput, baseContext);

      expect(compareSpy).toHaveBeenCalledWith({
        target: {
          id: complaintId.toString(),
          title: baseInput.title.trim(),
          description: baseInput.description.trim(),
        },
        candidates: [
          {
            id: candidate1Id.toString(),
            title: 'Existing pothole',
            description: 'Pothole in the road',
          },
        ],
      });

      expect(result.ai?.candidateSimilarities).toHaveLength(1);
      expect(result.ai?.candidateSimilarities?.[0].candidateId).toBe(candidate1Id.toString());
      expect(result.ai?.candidateSimilarities?.[0].similarityScore).toBe(0.88);
      expect(result.ai?.candidateSimilarities?.[0].confidenceBand).toBe('HIGH');
    });

    it('3.3: Gracefully handles similarity failure (timeout / 502 / network); intake succeeds with HTTP 201', async () => {
      const complaintId = new mongoose.Types.ObjectId();
      const mockDoc: any = {
        _id: complaintId,
        trackingNumber: 'CF-20261130-CCCC',
        citizenId: new mongoose.Types.ObjectId(mockCitizenId),
        title: baseInput.title,
        description: baseInput.description,
        category: baseInput.category,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.SUBMITTED,
        latitude: baseInput.latitude,
        longitude: baseInput.longitude,
        media: [],
        statusHistory: [],
        assignments: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        save: vi.fn().mockResolvedValue(this),
      };

      vi.mocked(ComplaintModel.create).mockResolvedValue(mockDoc as any);

      vi.spyOn(complaintService, 'findAdvisorySimilarityCandidates').mockResolvedValue([
        {
          id: new mongoose.Types.ObjectId().toString(),
          title: 'Existing candidate',
          description: 'Candidate description',
        },
      ]);

      vi.spyOn(AIClient, 'compareSimilarity').mockRejectedValue(
        new BadGatewayError('AI similarity request timed out', 'AI_SERVICE_TIMEOUT')
      );

      const result = await complaintService.submitComplaint(baseInput, baseContext);

      // Complaint submission succeeds despite similarity failure
      expect(result).toBeDefined();
      expect(result.id).toBe(complaintId.toString());
      expect(result.ai?.candidateSimilarities).toEqual([]);
    });

    it('3.4: Bypasses both classification and similarity comparison when skipAi: true is passed', async () => {
      const mockDoc: any = {
        _id: new mongoose.Types.ObjectId(),
        trackingNumber: 'CF-20261130-DDDD',
        citizenId: new mongoose.Types.ObjectId(mockCitizenId),
        title: baseInput.title,
        description: baseInput.description,
        category: baseInput.category,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.SUBMITTED,
        latitude: baseInput.latitude,
        longitude: baseInput.longitude,
        media: [],
        statusHistory: [],
        assignments: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        save: vi.fn().mockResolvedValue(this),
      };

      vi.mocked(ComplaintModel.create).mockResolvedValue(mockDoc as any);

      const classifySpy = vi.spyOn(AIClient, 'classify');
      const compareSpy = vi.spyOn(AIClient, 'compareSimilarity');
      const advisorySpy = vi.spyOn(complaintService, 'findAdvisorySimilarityCandidates');

      const result = await complaintService.submitComplaint(baseInput, {
        ...baseContext,
        skipAi: true,
      });

      expect(classifySpy).not.toHaveBeenCalled();
      expect(compareSpy).not.toHaveBeenCalled();
      expect(advisorySpy).not.toHaveBeenCalled();
      expect(result.status).toBe(ComplaintStatus.SUBMITTED);
      expect(result.ai).toBeNull();
    });

    it('3.5: Authoritative duplicate detection and linking remains unchanged by similarity scores', async () => {
      const complaintId = new mongoose.Types.ObjectId();
      const authoritativePrimaryId = new mongoose.Types.ObjectId();
      const candidateId = new mongoose.Types.ObjectId();

      const mockAuthoritativePrimary = {
        _id: authoritativePrimaryId,
        trackingNumber: 'CF-20261120-PRIM',
        title: 'Original authoritative primary',
        category: baseInput.category,
        upvoteCount: 3,
        latitude: baseInput.latitude + 0.0001,
        longitude: baseInput.longitude + 0.0001,
        isDuplicate: false,
        status: ComplaintStatus.SUBMITTED,
        createdAt: new Date(),
        slaDeadline: new Date(Date.now() + 48 * 60 * 60 * 1000),
      };

      // Mock findDuplicateCandidate for authoritative duplicate
      vi.spyOn(complaintService, 'findDuplicateCandidate').mockResolvedValue(
        mockAuthoritativePrimary as any
      );

      const mockDoc: any = {
        _id: complaintId,
        trackingNumber: 'CF-20261130-DUPL',
        citizenId: new mongoose.Types.ObjectId(mockCitizenId),
        title: baseInput.title,
        description: baseInput.description,
        category: baseInput.category,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.SUBMITTED,
        latitude: baseInput.latitude,
        longitude: baseInput.longitude,
        isDuplicate: true,
        primaryComplaintId: authoritativePrimaryId,
        media: [],
        statusHistory: [],
        assignments: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        save: vi.fn().mockResolvedValue(this),
      };

      vi.mocked(ComplaintModel.create).mockResolvedValue(mockDoc as any);

      vi.spyOn(complaintService, 'findAdvisorySimilarityCandidates').mockResolvedValue([
        {
          id: candidateId.toString(),
          title: 'Nearby complaint',
          description: 'Description',
        },
      ]);

      vi.spyOn(AIClient, 'compareSimilarity').mockResolvedValue({
        targetId: complaintId.toString(),
        comparisons: [
          {
            candidateId: candidateId.toString(),
            similarityScore: 0.95,
            semanticScore: null,
            lexicalScore: 0.95,
            sharedKeywords: ['pothole'],
            confidenceBand: 'HIGH',
          },
        ],
        engine: 'lexical-fallback-v1',
        modelVersion: 'lexical-fallback-v1',
        processedAt: new Date().toISOString(),
      });

      const result = await complaintService.submitComplaint(baseInput, {
        ...baseContext,
        autoDetectDuplicates: true,
      });

      // Authoritative duplicate linking is intact
      expect(result.isDuplicate).toBe(true);
      expect(result.primaryComplaintId).toBe(authoritativePrimaryId.toString());
      expect(result.primaryComplaint?.id).toBe(authoritativePrimaryId.toString());
      expect(result.primaryComplaint?.trackingNumber).toBe('CF-20261120-PRIM');
      // Advisory candidate similarities also present
      expect(result.ai?.candidateSimilarities).toHaveLength(1);
    });

    it('3.6: SLA deadline and citizen upvotes remain unaffected by similarity comparisons', async () => {
      const complaintId = new mongoose.Types.ObjectId();
      const mockDoc: any = {
        _id: complaintId,
        trackingNumber: 'CF-20261130-EEEE',
        citizenId: new mongoose.Types.ObjectId(mockCitizenId),
        title: baseInput.title,
        description: baseInput.description,
        category: baseInput.category,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.SUBMITTED,
        latitude: baseInput.latitude,
        longitude: baseInput.longitude,
        upvoteCount: 0,
        slaDeadline: new Date('2026-12-05T00:00:00.000Z'),
        media: [],
        statusHistory: [],
        assignments: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        save: vi.fn().mockResolvedValue(this),
      };

      vi.mocked(ComplaintModel.create).mockResolvedValue(mockDoc as any);

      vi.spyOn(complaintService, 'findAdvisorySimilarityCandidates').mockResolvedValue([
        {
          id: new mongoose.Types.ObjectId().toString(),
          title: 'Candidate',
          description: 'Description',
        },
      ]);

      vi.spyOn(AIClient, 'compareSimilarity').mockResolvedValue({
        targetId: complaintId.toString(),
        comparisons: [
          {
            candidateId: new mongoose.Types.ObjectId().toString(),
            similarityScore: 0.3,
            semanticScore: null,
            lexicalScore: 0.3,
            sharedKeywords: [],
            confidenceBand: 'LOW',
          },
        ],
        engine: 'lexical-fallback-v1',
        modelVersion: 'lexical-fallback-v1',
        processedAt: new Date().toISOString(),
      });

      const result = await complaintService.submitComplaint(baseInput, baseContext);

      expect(result.upvoteCount).toBe(0);
      expect(result.slaDeadline).toBeInstanceOf(Date);
      expect(result.slaDeadline?.toISOString()).toBe('2026-12-05T00:00:00.000Z');
    });

    it('3.7: Legacy document with no candidateSimilarities field maps cleanly through mapDocToResult', () => {
      const legacyDoc: any = {
        _id: new mongoose.Types.ObjectId(),
        trackingNumber: 'CF-20260101-LEGACY',
        citizenId: new mongoose.Types.ObjectId(),
        title: 'Old complaint',
        description: 'Legacy document from earlier version',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.SUBMITTED,
        latitude: 12.9716,
        longitude: 77.5946,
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
          // candidateSimilarities omitted (undefined)
        },
        media: [],
        statusHistory: [],
        assignments: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const mapped = ComplaintService.mapDocToResult(legacyDoc);

      expect(mapped.ai).toBeDefined();
      expect(mapped.ai?.candidateSimilarities).toEqual([]);
    });
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { DuplicateDetectionService } from '../../src/services/duplicate-detection.service.js';
import { AIClient } from '../../src/services/ai-client.service.js';
import { AuditService } from '../../src/services/audit.service.js';
import { ComplaintModel } from '../../src/models/index.js';
import { ComplaintCategory, ComplaintStatus } from '../../src/constants/status.js';
import { Role } from '../../src/constants/roles.js';

vi.mock('../../src/models/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/models/index.js')>();
  return {
    ...actual,
    ComplaintModel: {
      find: vi.fn(),
      findById: vi.fn(),
      findOneAndUpdate: vi.fn(),
      updateOne: vi.fn(),
      countDocuments: vi.fn(),
    },
  };
});

vi.mock('../../src/services/audit.service.js', () => ({
  AuditService: {
    log: vi.fn().mockResolvedValue(undefined),
  },
}));

describe('DuplicateDetectionService — Comprehensive 9-Scenario Unit Suite', () => {
  const baseLat = 12.9716;
  const baseLng = 77.5946;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  function mockComplaintQuery(docs: any[]) {
    const chain = {
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue(docs),
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue(docs),
    };
    (ComplaintModel.find as any).mockReturnValue(chain);
    return chain;
  }

  // Test 1: Same category, same location, and similar description
  it('1. detects duplicate when category, location, and description match', async () => {
    const candId = new mongoose.Types.ObjectId();
    mockComplaintQuery([
      {
        _id: candId,
        trackingNumber: 'CF-20261201-POT1',
        citizenId: new mongoose.Types.ObjectId(),
        title: 'Deep pothole on Main Road',
        description: 'Large pothole near main road junction damaging vehicles',
        category: ComplaintCategory.ROAD_DAMAGE,
        status: ComplaintStatus.SUBMITTED,
        latitude: baseLat,
        longitude: baseLng,
        address: '42 Main Road, Ward 5',
        wardNumber: '5',
        isDuplicate: false,
        createdAt: new Date(),
      },
    ]);

    vi.spyOn(AIClient, 'compareSimilarity').mockResolvedValueOnce({
      targetId: 't-1',
      comparisons: [
        {
          candidateId: candId.toString(),
          similarityScore: 0.86,
          semanticScore: null,
          lexicalScore: 0.86,
          sharedKeywords: ['pothole', 'road'],
          confidenceBand: 'HIGH',
        },
      ],
      engine: 'lexical-fallback-v1',
      modelVersion: 'rule-engine-v1',
      processedAt: new Date().toISOString(),
    });

    const result = await DuplicateDetectionService.detectDuplicates({
      title: 'Huge pothole on Main Road',
      description: 'Deep pothole at Main Road junction causing vehicle damage',
      category: ComplaintCategory.ROAD_DAMAGE,
      latitude: baseLat + 0.0001, // ~11m away
      longitude: baseLng,
    });

    expect(result.locationAvailable).toBe(true);
    expect(result.hasPotentialDuplicates).toBe(true);
    expect(result.suggestions).toHaveLength(1);
    expect(result.suggestions[0].trackingNumber).toBe('CF-20261201-POT1');
    expect(result.suggestions[0].combinedScore).toBeGreaterThanOrEqual(0.45);
    expect(result.suggestions[0].confidenceBand).toBe('HIGH');
  });

  // Test 2: Same location but different complaint category
  it('2. does not flag duplicate when location is identical but category is unrelated', async () => {
    const candId = new mongoose.Types.ObjectId();
    // Simulate DB returning a candidate of unrelated category (or empty due to category filter)
    mockComplaintQuery([
      {
        _id: candId,
        trackingNumber: 'CF-20261201-STR1',
        title: 'Broken streetlight on Main Road',
        description: 'Streetlight pole is dark at night',
        category: ComplaintCategory.STREETLIGHT,
        status: ComplaintStatus.SUBMITTED,
        latitude: baseLat,
        longitude: baseLng,
        isDuplicate: false,
        createdAt: new Date(),
      },
    ]);

    vi.spyOn(AIClient, 'compareSimilarity').mockResolvedValueOnce({
      targetId: 't-2',
      comparisons: [
        {
          candidateId: candId.toString(),
          similarityScore: 0.5,
          semanticScore: null,
          lexicalScore: 0.5,
          sharedKeywords: ['road'],
          confidenceBand: 'MEDIUM',
        },
      ],
      engine: 'lexical-fallback-v1',
      modelVersion: 'rule-engine-v1',
      processedAt: new Date().toISOString(),
    });

    const result = await DuplicateDetectionService.detectDuplicates({
      title: 'Overflowing garbage on Main Road',
      description: 'Garbage bin overflowing on Main Road',
      category: ComplaintCategory.GARBAGE,
      latitude: baseLat,
      longitude: baseLng,
    });

    // Category compatibility between GARBAGE and STREETLIGHT is 0 -> combinedScore is 0
    expect(result.hasPotentialDuplicates).toBe(false);
    expect(result.suggestions).toHaveLength(0);
  });

  // Test 3: Same category but distant locations
  it('3. does not flag duplicate when category matches but locations are distant (> radius)', async () => {
    const candId = new mongoose.Types.ObjectId();
    mockComplaintQuery([
      {
        _id: candId,
        trackingNumber: 'CF-20261201-DIST1',
        title: 'Deep pothole on Main Road',
        description: 'Large pothole damaging cars',
        category: ComplaintCategory.ROAD_DAMAGE,
        status: ComplaintStatus.SUBMITTED,
        latitude: baseLat + 0.02, // ~2.2 km away
        longitude: baseLng,
        isDuplicate: false,
        createdAt: new Date(),
      },
    ]);

    const compareSpy = vi.spyOn(AIClient, 'compareSimilarity');

    const result = await DuplicateDetectionService.detectDuplicates({
      title: 'Deep pothole on Main Road',
      description: 'Large pothole damaging cars',
      category: ComplaintCategory.ROAD_DAMAGE,
      latitude: baseLat,
      longitude: baseLng,
    });

    expect(result.hasPotentialDuplicates).toBe(false);
    expect(result.suggestions).toHaveLength(0);
    expect(compareSpy).not.toHaveBeenCalled();
  });

  // Test 4: Similar descriptions at different locations
  it('4. does not flag duplicate for identical descriptions at distant locations', async () => {
    const candId = new mongoose.Types.ObjectId();
    mockComplaintQuery([
      {
        _id: candId,
        trackingNumber: 'CF-20261201-DIFFLOC',
        title: 'Water pipe burst and flooding street',
        description: 'Drinking water leaking heavily from underground pipeline',
        category: ComplaintCategory.WATER_LEAKAGE,
        status: ComplaintStatus.IN_PROGRESS,
        latitude: baseLat,
        longitude: baseLng + 0.01, // ~1.1 km away
        isDuplicate: false,
        createdAt: new Date(),
      },
    ]);

    const result = await DuplicateDetectionService.detectDuplicates({
      title: 'Water pipe burst and flooding street',
      description: 'Drinking water leaking heavily from underground pipeline',
      category: ComplaintCategory.WATER_LEAKAGE,
      latitude: baseLat,
      longitude: baseLng,
    });

    expect(result.hasPotentialDuplicates).toBe(false);
    expect(result.suggestions).toHaveLength(0);
  });

  // Test 5: Complaints with missing coordinates
  it('5. handles missing coordinates gracefully without crashing or false matching', async () => {
    const result = await DuplicateDetectionService.detectDuplicates({
      title: 'Deep pothole on Main Road',
      description: 'Large pothole near bus stop causing hazard',
      category: ComplaintCategory.ROAD_DAMAGE,
      latitude: null,
      longitude: undefined,
    });

    expect(result.locationAvailable).toBe(false);
    expect(result.hasPotentialDuplicates).toBe(false);
    expect(result.suggestions).toEqual([]);
    expect(result.citizenSuggestions).toEqual([]);
    expect(ComplaintModel.find).not.toHaveBeenCalled();
  });

  // Test 6: Complaints with different wording but the same underlying issue (local fallback test too)
  it('6. detects duplicate for different wording describing the same underlying issue', async () => {
    const candId = new mongoose.Types.ObjectId();
    mockComplaintQuery([
      {
        _id: candId,
        trackingNumber: 'CF-20261201-PARA1',
        title: 'Broken street light near gate',
        description: 'The electric pole lamp is out of order leaving street dark',
        category: ComplaintCategory.STREETLIGHT,
        status: ComplaintStatus.PENDING_REVIEW,
        latitude: baseLat,
        longitude: baseLng,
        isDuplicate: false,
        createdAt: new Date(),
      },
    ]);

    // Simulate AI service unavailable -> exercises local lexical fallback with synonym normalization
    vi.spyOn(AIClient, 'compareSimilarity').mockRejectedValueOnce(new Error('AI service offline'));

    const result = await DuplicateDetectionService.detectDuplicates({
      title: 'Lamp post not working',
      description: 'Streetlight pole bulb is broken and causing darkness',
      category: ComplaintCategory.STREETLIGHT,
      latitude: baseLat + 0.00005,
      longitude: baseLng,
    });

    expect(result.hasPotentialDuplicates).toBe(true);
    expect(result.suggestions).toHaveLength(1);
    expect(result.suggestions[0].similarityScore).toBeGreaterThanOrEqual(0.45);
  });

  // Test 7: False-positive cases (same location + same category, different actual issue)
  it('7. rejects false-positive when location and category match but description is unrelated', async () => {
    const candId = new mongoose.Types.ObjectId();
    mockComplaintQuery([
      {
        _id: candId,
        trackingNumber: 'CF-20261201-FP1',
        title: 'Broken guard rail on bridge',
        description: 'Metal safety railing on pedestrian bridge is bent and loose',
        category: ComplaintCategory.ROAD_DAMAGE,
        status: ComplaintStatus.SUBMITTED,
        latitude: baseLat,
        longitude: baseLng,
        isDuplicate: false,
        createdAt: new Date(),
      },
    ]);

    vi.spyOn(AIClient, 'compareSimilarity').mockResolvedValueOnce({
      targetId: 't-7',
      comparisons: [
        {
          candidateId: candId.toString(),
          similarityScore: 0.12,
          semanticScore: null,
          lexicalScore: 0.12,
          sharedKeywords: [],
          confidenceBand: 'LOW',
        },
      ],
      engine: 'lexical-fallback-v1',
      modelVersion: 'rule-engine-v1',
      processedAt: new Date().toISOString(),
    });

    const result = await DuplicateDetectionService.detectDuplicates({
      title: 'Deep pothole near traffic signal',
      description: 'Asphalt crater in middle lane causing flat tires',
      category: ComplaintCategory.ROAD_DAMAGE,
      latitude: baseLat,
      longitude: baseLng,
    });

    expect(result.hasPotentialDuplicates).toBe(false);
    expect(result.suggestions).toHaveLength(0);
  });

  // Test 8: Admin rejection/dismissal of duplicate suggestions
  it('8. allows Admin to reject/dismiss duplicate suggestions without deleting or closing complaint', async () => {
    const complaintId = new mongoose.Types.ObjectId();
    const candidateId = new mongoose.Types.ObjectId();
    const adminId = new mongoose.Types.ObjectId().toString();

    const mockDoc: any = {
      _id: complaintId,
      trackingNumber: 'CF-20261201-REV1',
      status: ComplaintStatus.SUBMITTED,
      isDuplicate: false,
      duplicateReviewStatus: 'PENDING_REVIEW',
      ai: {
        candidateSimilarities: [
          {
            candidateId,
            similarityScore: 0.78,
            lexicalScore: 0.78,
            sharedKeywords: ['pothole'],
            confidenceBand: 'HIGH',
            reviewStatus: 'PENDING',
          },
        ],
      },
      save: vi.fn().mockResolvedValue(true),
    };

    const updatedDoc: any = {
      ...mockDoc,
      ai: {
        candidateSimilarities: [
          {
            ...mockDoc.ai.candidateSimilarities[0],
            reviewStatus: 'DISMISSED',
          },
        ],
      },
    };
    const finalizedDoc: any = {
      ...updatedDoc,
      duplicateReviewStatus: 'DISMISSED',
    };

    (ComplaintModel.findById as any)
      .mockResolvedValueOnce(mockDoc)
      .mockResolvedValueOnce(updatedDoc)
      .mockResolvedValueOnce(finalizedDoc);
    (ComplaintModel.updateOne as any)
      .mockResolvedValueOnce({ matchedCount: 1, modifiedCount: 1 })
      .mockResolvedValueOnce({ matchedCount: 1, modifiedCount: 1 });

    const dismissed = await DuplicateDetectionService.dismissDuplicateSuggestions(
      complaintId.toString(),
      { candidateId: candidateId.toString(), reason: 'Different potholes on opposite lanes' },
      { id: adminId, role: Role.ADMIN }
    );

    expect(dismissed.isDuplicate).toBe(false);
    expect(dismissed.duplicateReviewStatus).toBe('DISMISSED');
    expect(ComplaintModel.updateOne).toHaveBeenCalledTimes(2);
    expect(AuditService.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'DUPLICATE_SUGGESTION_DISMISSED',
        entityId: complaintId.toString(),
      })
    );
  });

  // Test 9: Citizen privacy when duplicate suggestions are displayed
  it('9. strips citizen PII and private address from citizen-facing duplicate suggestions', async () => {
    const complaintId = new mongoose.Types.ObjectId();
    const otherCitizenId = new mongoose.Types.ObjectId();
    const ownerCitizenId = new mongoose.Types.ObjectId();
    const candidateId = new mongoose.Types.ObjectId();

    const complaintDoc = {
      _id: complaintId,
      trackingNumber: 'CF-20261201-CIT1',
      citizenId: ownerCitizenId,
      title: 'Pothole on Main Road',
      category: ComplaintCategory.ROAD_DAMAGE,
      status: ComplaintStatus.SUBMITTED,
      latitude: baseLat,
      longitude: baseLng,
      isDuplicate: false,
      duplicateReviewStatus: 'PENDING_REVIEW',
      ai: {
        candidateSimilarities: [
          {
            candidateId,
            similarityScore: 0.82,
            lexicalScore: 0.82,
            sharedKeywords: ['pothole'],
            confidenceBand: 'HIGH',
            reviewStatus: 'PENDING',
          },
        ],
      },
    };

    const candidateDoc = {
      _id: candidateId,
      trackingNumber: 'CF-20261201-OTHER',
      citizenId: otherCitizenId,
      title: 'Deep pothole near junction',
      category: ComplaintCategory.ROAD_DAMAGE,
      description: 'Private phone 9999999999 reported near House #14',
      status: ComplaintStatus.SUBMITTED,
      latitude: baseLat,
      longitude: baseLng,
      address: 'House #14, Private Lane',
      wardNumber: '5',
      createdAt: new Date(),
    };

    (ComplaintModel.findById as any).mockReturnValueOnce({
      lean: vi.fn().mockResolvedValue(complaintDoc),
    });
    mockComplaintQuery([candidateDoc]);

    const citizenResult = await DuplicateDetectionService.getDuplicateDetailsForComplaint(
      complaintId.toString(),
      { id: ownerCitizenId.toString(), role: Role.CITIZEN }
    );

    expect(citizenResult.hasDuplicateWarning).toBe(true);
    expect(citizenResult.suggestions).toHaveLength(1);
    const suggestion: any = citizenResult.suggestions[0];
    expect(suggestion.trackingNumber).toBe('CF-20261201-OTHER');
    expect(suggestion.citizenId).toBeUndefined();
    expect(suggestion.description).toBeUndefined();
    expect(suggestion.location).toBeUndefined();
    expect(suggestion.address).toBeUndefined();
  });

  // Test 10: Citizen ownership enforcement & role authorization in getDuplicateDetailsForComplaint
  it('10. denies access when a citizen requests duplicate details for another citizen complaint or when role is WORKER', async () => {
    const complaintId = new mongoose.Types.ObjectId();
    const ownerCitizenId = new mongoose.Types.ObjectId();
    const otherCitizenId = new mongoose.Types.ObjectId();
    const workerId = new mongoose.Types.ObjectId();

    const complaintDoc = {
      _id: complaintId,
      trackingNumber: 'CF-20261201-OWN1',
      citizenId: ownerCitizenId,
      departmentId: new mongoose.Types.ObjectId(),
      title: 'Pothole on Main Road',
      category: ComplaintCategory.ROAD_DAMAGE,
      status: ComplaintStatus.SUBMITTED,
      latitude: baseLat,
      longitude: baseLng,
      isDuplicate: false,
      duplicateReviewStatus: 'PENDING_REVIEW',
      ai: { candidateSimilarities: [] },
    };

    (ComplaintModel.findById as any).mockReturnValueOnce({
      lean: vi.fn().mockResolvedValue(complaintDoc),
    });

    await expect(
      DuplicateDetectionService.getDuplicateDetailsForComplaint(complaintId.toString(), {
        id: otherCitizenId.toString(),
        role: Role.CITIZEN,
      })
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    (ComplaintModel.findById as any).mockReturnValueOnce({
      lean: vi.fn().mockResolvedValue(complaintDoc),
    });

    await expect(
      DuplicateDetectionService.getDuplicateDetailsForComplaint(complaintId.toString(), {
        id: workerId.toString(),
        role: Role.WORKER,
      })
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
  });

  // Test 11: Dismissed suggestion privacy regression in getDuplicateDetailsForComplaint
  it('11. excludes dismissed duplicate suggestions from citizen-facing results', async () => {
    const complaintId = new mongoose.Types.ObjectId();
    const ownerCitizenId = new mongoose.Types.ObjectId();
    const dismissedCandId = new mongoose.Types.ObjectId();
    const pendingCandId = new mongoose.Types.ObjectId();

    const complaintDoc = {
      _id: complaintId,
      trackingNumber: 'CF-20261201-PRIV1',
      citizenId: ownerCitizenId,
      title: 'Pothole on Cross Street',
      category: ComplaintCategory.ROAD_DAMAGE,
      status: ComplaintStatus.SUBMITTED,
      latitude: baseLat,
      longitude: baseLng,
      isDuplicate: false,
      duplicateReviewStatus: 'PENDING_REVIEW',
      ai: {
        candidateSimilarities: [
          {
            candidateId: dismissedCandId,
            similarityScore: 0.85,
            lexicalScore: 0.85,
            sharedKeywords: ['pothole'],
            confidenceBand: 'HIGH',
            reviewStatus: 'DISMISSED',
          },
          {
            candidateId: pendingCandId,
            similarityScore: 0.72,
            lexicalScore: 0.72,
            sharedKeywords: ['street'],
            confidenceBand: 'MEDIUM',
            reviewStatus: 'PENDING',
          },
        ],
      },
    };

    const dismissedDoc = {
      _id: dismissedCandId,
      trackingNumber: 'CF-20261201-DISM',
      title: 'Dismissed candidate',
      category: ComplaintCategory.ROAD_DAMAGE,
      description: 'Private dismissed description',
      status: ComplaintStatus.SUBMITTED,
      latitude: baseLat,
      longitude: baseLng,
      address: 'Private dismissed address',
      createdAt: new Date(),
    };
    const pendingDoc = {
      _id: pendingCandId,
      trackingNumber: 'CF-20261201-PEND',
      title: 'Pending candidate',
      category: ComplaintCategory.ROAD_DAMAGE,
      description: 'Private pending description',
      status: ComplaintStatus.SUBMITTED,
      latitude: baseLat,
      longitude: baseLng,
      address: 'Private pending address',
      createdAt: new Date(),
    };

    (ComplaintModel.findById as any).mockReturnValueOnce({
      lean: vi.fn().mockResolvedValue(complaintDoc),
    });
    mockComplaintQuery([dismissedDoc, pendingDoc]);

    const partialResult = await DuplicateDetectionService.getDuplicateDetailsForComplaint(
      complaintId.toString(),
      { id: ownerCitizenId.toString(), role: Role.CITIZEN }
    );

    expect(partialResult.hasDuplicateWarning).toBe(true);
    expect(partialResult.suggestions).toHaveLength(1);
    expect(partialResult.suggestions[0].complaintId).toBe(pendingCandId.toString());

    // When overall status is DISMISSED, zero suggestions should be exposed to citizen
    (ComplaintModel.findById as any).mockReturnValueOnce({
      lean: vi.fn().mockResolvedValue({
        ...complaintDoc,
        duplicateReviewStatus: 'DISMISSED',
        ai: {
          candidateSimilarities: complaintDoc.ai.candidateSimilarities.map((c) => ({
            ...c,
            reviewStatus: 'DISMISSED',
          })),
        },
      }),
    });
    mockComplaintQuery([dismissedDoc, pendingDoc]);

    const fullyDismissedResult = await DuplicateDetectionService.getDuplicateDetailsForComplaint(
      complaintId.toString(),
      { id: ownerCitizenId.toString(), role: Role.CITIZEN }
    );

    expect(fullyDismissedResult.hasDuplicateWarning).toBe(false);
    expect(fullyDismissedResult.suggestions).toEqual([]);
  });

  // Test 12: Dismiss validation & state guards
  it('12. rejects unauthorized, empty-candidate, already-dismissed, and no-candidate dismissals', async () => {
    const complaintId = new mongoose.Types.ObjectId();
    const candId = new mongoose.Types.ObjectId();
    const adminId = new mongoose.Types.ObjectId().toString();

    await expect(
      DuplicateDetectionService.dismissDuplicateSuggestions(
        complaintId.toString(),
        { candidateId: candId.toString() },
        { id: new mongoose.Types.ObjectId().toString(), role: Role.CITIZEN }
      )
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

    // Empty candidateId rejected
    await expect(
      DuplicateDetectionService.dismissDuplicateSuggestions(
        complaintId.toString(),
        { candidateId: '   ' },
        { id: adminId, role: Role.ADMIN }
      )
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_CANDIDATE_ID' });

    // Already dismissed candidate rejected with 409
    (ComplaintModel.findById as any).mockResolvedValueOnce({
      _id: complaintId,
      isDuplicate: false,
      duplicateReviewStatus: 'DISMISSED',
      ai: { candidateSimilarities: [{ candidateId: candId, reviewStatus: 'DISMISSED' }] },
      save: vi.fn(),
    });
    await expect(
      DuplicateDetectionService.dismissDuplicateSuggestions(
        complaintId.toString(),
        { candidateId: candId.toString() },
        { id: adminId, role: Role.ADMIN }
      )
    ).rejects.toMatchObject({ statusCode: 409, code: 'ALREADY_DISMISSED' });

    // Missing candidates on bulk dismiss rejected with 400
    (ComplaintModel.findById as any).mockResolvedValueOnce({
      _id: complaintId,
      isDuplicate: false,
      duplicateReviewStatus: 'NONE',
      ai: { candidateSimilarities: [] },
      save: vi.fn(),
    });
    await expect(
      DuplicateDetectionService.dismissDuplicateSuggestions(
        complaintId.toString(),
        {},
        { id: adminId, role: Role.ADMIN }
      )
    ).rejects.toMatchObject({ statusCode: 400, code: 'NO_DUPLICATE_SUGGESTIONS' });
  });

  it('returns 409 when complaint or candidate is already confirmed as a duplicate', async () => {
    const complaintId = new mongoose.Types.ObjectId();
    const candId = new mongoose.Types.ObjectId();
    const adminId = new mongoose.Types.ObjectId().toString();

    (ComplaintModel.findById as any)
      .mockResolvedValueOnce({
        _id: complaintId,
        isDuplicate: true,
        duplicateReviewStatus: 'CONFIRMED_DUPLICATE',
        ai: { candidateSimilarities: [{ candidateId: candId, reviewStatus: 'CONFIRMED' }] },
      })
      .mockResolvedValueOnce({
        _id: complaintId,
        isDuplicate: false,
        duplicateReviewStatus: 'PENDING_REVIEW',
        ai: { candidateSimilarities: [{ candidateId: candId, reviewStatus: 'CONFIRMED' }] },
      });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(
        DuplicateDetectionService.dismissDuplicateSuggestions(
          complaintId.toString(),
          { candidateId: candId.toString() },
          { id: adminId, role: Role.ADMIN }
        )
      ).rejects.toMatchObject({ statusCode: 409, code: 'ALREADY_CONFIRMED_DUPLICATE' });
    }

    expect(ComplaintModel.updateOne).not.toHaveBeenCalled();
    expect(AuditService.log).not.toHaveBeenCalled();
  });

  // Test 13: Concurrent conflict resolution when the atomic update modifies no document
  it('13. detects concurrent dismissal race when the atomic update modifies no document and skips audit log', async () => {
    const complaintId = new mongoose.Types.ObjectId();
    const candId = new mongoose.Types.ObjectId();
    const adminId = new mongoose.Types.ObjectId().toString();

    const initialDoc = {
      _id: complaintId,
      trackingNumber: 'CF-20261201-RACE',
      isDuplicate: false,
      duplicateReviewStatus: 'PENDING_REVIEW',
      ai: { candidateSimilarities: [{ candidateId: candId, reviewStatus: 'PENDING' }] },
    };
    const concurrentlyDismissedDoc = {
      ...initialDoc,
      duplicateReviewStatus: 'DISMISSED',
      ai: { candidateSimilarities: [{ candidateId: candId, reviewStatus: 'DISMISSED' }] },
    };

    (ComplaintModel.findById as any)
      .mockResolvedValueOnce(initialDoc)
      .mockResolvedValueOnce(concurrentlyDismissedDoc);
    (ComplaintModel.updateOne as any).mockResolvedValueOnce({ matchedCount: 0, modifiedCount: 0 });

    await expect(
      DuplicateDetectionService.dismissDuplicateSuggestions(
        complaintId.toString(),
        { candidateId: candId.toString() },
        { id: adminId, role: Role.ADMIN }
      )
    ).rejects.toMatchObject({ statusCode: 409, code: 'ALREADY_DISMISSED' });

    expect(AuditService.log).not.toHaveBeenCalled();
  });
});

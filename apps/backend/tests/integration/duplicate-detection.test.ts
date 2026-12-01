import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { createApp } from '../../src/app.js';
import { Role } from '../../src/constants/roles.js';
import { ComplaintCategory, ComplaintStatus } from '../../src/constants/status.js';
import { TokenService } from '../../src/services/token.service.js';
import { DuplicateDetectionService } from '../../src/services/duplicate-detection.service.js';
import { ComplaintController } from '../../src/controllers/complaint.controller.js';
import { ComplaintModel, UserModel } from '../../src/models/index.js';

vi.mock('../../src/models/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/models/index.js')>();
  return {
    ...actual,
    UserModel: {
      ...actual.UserModel,
      findById: vi.fn(),
    },
    AuditLogModel: {
      ...actual.AuditLogModel,
      create: vi.fn().mockResolvedValue({}),
    },
  };
});

describe('Duplicate Complaint Detection HTTP Integration Tests', () => {
  const app = createApp();
  const citizenId = new mongoose.Types.ObjectId().toString();
  const otherCitizenId = new mongoose.Types.ObjectId().toString();
  const adminId = new mongoose.Types.ObjectId().toString();
  const deptAId = new mongoose.Types.ObjectId().toString();
  const deptBId = new mongoose.Types.ObjectId().toString();
  const authorityDeptAId = new mongoose.Types.ObjectId().toString();
  const authorityDeptBId = new mongoose.Types.ObjectId().toString();
  const workerId = new mongoose.Types.ObjectId().toString();
  const inactiveUserId = new mongoose.Types.ObjectId().toString();
  const complaintId = new mongoose.Types.ObjectId().toString();
  const candidateId = new mongoose.Types.ObjectId().toString();
  const secondCandidateId = new mongoose.Types.ObjectId().toString();

  const userDirectory: Record<string, { role: Role; departmentId: string | null; isActive: boolean }> = {
    [citizenId]: { role: Role.CITIZEN, departmentId: null, isActive: true },
    [otherCitizenId]: { role: Role.CITIZEN, departmentId: null, isActive: true },
    [adminId]: { role: Role.ADMIN, departmentId: null, isActive: true },
    [authorityDeptAId]: { role: Role.AUTHORITY, departmentId: deptAId, isActive: true },
    [authorityDeptBId]: { role: Role.AUTHORITY, departmentId: deptBId, isActive: true },
    [workerId]: { role: Role.WORKER, departmentId: deptAId, isActive: true },
    [inactiveUserId]: { role: Role.ADMIN, departmentId: null, isActive: false },
  };

  function getAccessToken(userId: string, role: Role, departmentId?: string) {
    return TokenService.generateAccessToken({
      sub: userId,
      email: `${userId}@example.com`,
      role,
      fullName: `Test ${role}`,
      departmentId: departmentId ?? null,
    });
  }

  function mockFindByIdLean(doc: any) {
    return {
      lean: vi.fn().mockResolvedValue(doc),
    } as any;
  }

  function mockFindSelectLean(docs: any[]) {
    return {
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue(docs),
      }),
    } as any;
  }

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    ComplaintController.setService(null);
    vi.spyOn(mongoose, 'startSession').mockRejectedValue(
      new Error('MongoDB transactions unavailable in mocked HTTP test')
    );
    (UserModel.findById as any).mockImplementation((id: string) => {
      const entry = userDirectory[id] ?? { role: Role.CITIZEN, departmentId: null, isActive: true };
      return {
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue({
            _id: id,
            isActive: entry.isActive,
            role: entry.role,
            departmentId: entry.departmentId,
          }),
        }),
        isActive: entry.isActive,
        role: entry.role,
        departmentId: entry.departmentId,
      };
    });
  });

  describe('POST /api/v1/complaints/check-duplicates', () => {
    it('returns privacy-safe duplicate suggestions for a citizen without blocking', async () => {
      vi.spyOn(DuplicateDetectionService, 'detectDuplicates').mockResolvedValueOnce({
        locationAvailable: true,
        hasPotentialDuplicates: true,
        warningMessage: 'Similar complaint(s) have already been reported near this location.',
        thresholds: { radiusMeters: 100, similarityThreshold: 0.45, timeWindowDays: 7, maxCandidates: 5 },
        suggestions: [
          {
            candidateId,
            trackingNumber: 'CF-20261201-AAA1',
            title: 'Deep pothole on Main Road',
            category: ComplaintCategory.ROAD_DAMAGE,
            description: 'Full private description',
            status: ComplaintStatus.SUBMITTED,
            location: { latitude: 12.9716, longitude: 77.5946, address: 'House #99', wardNumber: '5' },
            distanceMeters: 15.2,
            similarityScore: 0.85,
            semanticScore: null,
            lexicalScore: 0.85,
            combinedScore: 0.87,
            sharedKeywords: ['pothole', 'road'],
            confidenceBand: 'HIGH',
            reviewStatus: 'PENDING',
            createdAt: new Date(),
          },
        ],
        citizenSuggestions: [
          {
            complaintId: candidateId,
            trackingNumber: 'CF-20261201-AAA1',
            title: 'Deep pothole on Main Road',
            category: ComplaintCategory.ROAD_DAMAGE,
            status: ComplaintStatus.SUBMITTED,
            distanceMeters: 15.2,
            similarityScore: 0.85,
            confidenceBand: 'HIGH',
            sharedKeywords: ['pothole', 'road'],
            createdAt: new Date(),
          },
        ],
      });

      const token = getAccessToken(citizenId, Role.CITIZEN);
      const res = await request(app)
        .post('/api/v1/complaints/check-duplicates')
        .set('Authorization', `Bearer ${token}`)
        .send({
          title: 'Large pothole on Main Road',
          description: 'Deep pothole near main road junction',
          category: ComplaintCategory.ROAD_DAMAGE,
          latitude: 12.9716,
          longitude: 77.5946,
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.hasPotentialDuplicates).toBe(true);
      expect(res.body.data.suggestions).toHaveLength(1);
      expect(res.body.data.suggestions[0].trackingNumber).toBe('CF-20261201-AAA1');
      expect(res.body.data.suggestions[0].description).toBeUndefined();
      expect(res.body.data.suggestions[0].location).toBeUndefined();
    });

    it('handles missing coordinates gracefully with 200 OK and locationAvailable=false', async () => {
      const token = getAccessToken(citizenId, Role.CITIZEN);
      const res = await request(app)
        .post('/api/v1/complaints/check-duplicates')
        .set('Authorization', `Bearer ${token}`)
        .send({
          title: 'Large pothole on Main Road',
          description: 'Deep pothole near main road junction',
          category: ComplaintCategory.ROAD_DAMAGE,
        });

      expect(res.status).toBe(200);
      expect(res.body.data.locationAvailable).toBe(false);
      expect(res.body.data.hasPotentialDuplicates).toBe(false);
      expect(res.body.data.suggestions).toEqual([]);
    });

    it('rejects non-citizen roles (WORKER, ADMIN) on citizen pre-check endpoint with 403', async () => {
      const workerToken = getAccessToken(workerId, Role.WORKER, deptAId);
      const adminToken = getAccessToken(adminId, Role.ADMIN);

      const workerRes = await request(app)
        .post('/api/v1/complaints/check-duplicates')
        .set('Authorization', `Bearer ${workerToken}`)
        .send({
          title: 'Large pothole on Main Road',
          description: 'Deep pothole near main road junction',
          category: ComplaintCategory.ROAD_DAMAGE,
        });

      const adminRes = await request(app)
        .post('/api/v1/complaints/check-duplicates')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          title: 'Large pothole on Main Road',
          description: 'Deep pothole near main road junction',
          category: ComplaintCategory.ROAD_DAMAGE,
        });

      expect(workerRes.status).toBe(403);
      expect(adminRes.status).toBe(403);
    });
  });

  describe('Admin Duplicate Review Endpoints', () => {
    it('GET /api/v1/complaints/duplicates/pending returns pending queue for Admin', async () => {
      vi.spyOn(DuplicateDetectionService, 'listPendingDuplicateReviews').mockResolvedValueOnce({
        items: [
          {
            complaintId,
            trackingNumber: 'CF-20261201-NEW1',
            title: 'Pothole on 5th Cross',
            category: ComplaintCategory.ROAD_DAMAGE,
            description: 'Deep crater on 5th Cross',
            status: ComplaintStatus.SUBMITTED,
            location: { latitude: 12.9716, longitude: 77.5946, address: '5th Cross', wardNumber: '3' },
            duplicateReviewStatus: 'PENDING_REVIEW',
            createdAt: new Date(),
            suspectedRelatedComplaints: [
              {
                candidateId,
                trackingNumber: 'CF-20261201-OLD1',
                title: 'Road crater on 5th Cross',
                category: ComplaintCategory.ROAD_DAMAGE,
                description: 'Large crater damaging cars',
                status: ComplaintStatus.IN_PROGRESS,
                location: { latitude: 12.9716, longitude: 77.5946, address: '5th Cross', wardNumber: '3' },
                distanceMeters: 10,
                similarityScore: 0.79,
                semanticScore: null,
                lexicalScore: 0.79,
                combinedScore: 0.81,
                sharedKeywords: ['crater', 'cross'],
                confidenceBand: 'HIGH',
                reviewStatus: 'PENDING',
                createdAt: new Date(),
              },
            ],
          },
        ],
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
      });

      const token = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/complaints/duplicates/pending')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data.items).toHaveLength(1);
      expect(res.body.data.items[0].suspectedRelatedComplaints[0].trackingNumber).toBe('CF-20261201-OLD1');
    });

    it('GET /api/v1/complaints/duplicates/pending forbids CITIZEN and WORKER with 403', async () => {
      const citizenToken = getAccessToken(citizenId, Role.CITIZEN);
      const workerToken = getAccessToken(workerId, Role.WORKER, deptAId);

      const citizenRes = await request(app)
        .get('/api/v1/complaints/duplicates/pending')
        .set('Authorization', `Bearer ${citizenToken}`);

      const workerRes = await request(app)
        .get('/api/v1/complaints/duplicates/pending')
        .set('Authorization', `Bearer ${workerToken}`);

      expect(citizenRes.status).toBe(403);
      expect(workerRes.status).toBe(403);
    });

    it('POST /api/v1/complaints/:id/duplicate/dismiss allows Admin to reject duplicate suggestion', async () => {
      vi.spyOn(DuplicateDetectionService, 'dismissDuplicateSuggestions').mockResolvedValueOnce({
        complaintId,
        trackingNumber: 'CF-20261201-NEW1',
        isDuplicate: false,
        duplicateReviewStatus: 'DISMISSED',
        reviewedAt: new Date(),
      });

      const token = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate/dismiss`)
        .set('Authorization', `Bearer ${token}`)
        .send({ candidateId, reason: 'Confirmed separate issue after inspection' });

      expect(res.status).toBe(200);
      expect(res.body.data.isDuplicate).toBe(false);
      expect(res.body.data.duplicateReviewStatus).toBe('DISMISSED');
    });

    it('POST /api/v1/complaints/:id/duplicate allows Admin to confirm duplicate', async () => {
      const mockService = {
        markAsDuplicate: vi.fn().mockResolvedValue({
          id: complaintId,
          trackingNumber: 'CF-20261201-NEW1',
          isDuplicate: true,
          primaryComplaintId: candidateId,
          duplicateReviewStatus: 'CONFIRMED_DUPLICATE',
          status: ComplaintStatus.REJECTED,
        }),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate`)
        .set('Authorization', `Bearer ${token}`)
        .send({ primaryComplaintId: candidateId });

      expect(res.status).toBe(200);
      expect(res.body.data.isDuplicate).toBe(true);
      expect(res.body.data.primaryComplaintId).toBe(candidateId);
    });
  });

  describe('Citizen Ownership & Privacy Enforcement (Real Service Execution)', () => {
    function buildOwnedComplaintDoc(overrides: Record<string, any> = {}) {
      return {
        _id: new mongoose.Types.ObjectId(complaintId),
        trackingNumber: 'CF-20261201-CIT1',
        citizenId: new mongoose.Types.ObjectId(citizenId),
        departmentId: new mongoose.Types.ObjectId(deptAId),
        title: 'Pothole on Main Road',
        category: ComplaintCategory.ROAD_DAMAGE,
        status: ComplaintStatus.SUBMITTED,
        latitude: 12.9716,
        longitude: 77.5946,
        isDuplicate: false,
        duplicateReviewStatus: 'PENDING_REVIEW',
        ai: {
          candidateSimilarities: [
            {
              candidateId: new mongoose.Types.ObjectId(candidateId),
              similarityScore: 0.82,
              lexicalScore: 0.82,
              combinedScore: 0.84,
              sharedKeywords: ['pothole', 'road'],
              confidenceBand: 'HIGH',
              reviewStatus: 'PENDING',
            },
          ],
        },
        ...overrides,
      };
    }

    function buildCandidateComplaintDoc(overrides: Record<string, any> = {}) {
      return {
        _id: new mongoose.Types.ObjectId(candidateId),
        trackingNumber: 'CF-20261201-OLD1',
        citizenId: new mongoose.Types.ObjectId(otherCitizenId),
        title: 'Deep pothole near bus stand',
        category: ComplaintCategory.ROAD_DAMAGE,
        description: 'Citizen Ramesh phone +919876543210 reported outside House #14',
        status: ComplaintStatus.SUBMITTED,
        latitude: 12.9717,
        longitude: 77.5947,
        address: 'House #14, 2nd Private Lane, Ward 5',
        wardNumber: '5',
        createdAt: new Date('2026-12-01T10:00:00Z'),
        ...overrides,
      };
    }

    it('GET /api/v1/complaints/:id/duplicates enforces citizen ownership & privacy', async () => {
      // Citizen B attempts to access Citizen A's complaint duplicate details
      vi.spyOn(ComplaintModel, 'findById').mockReturnValueOnce(
        mockFindByIdLean(buildOwnedComplaintDoc())
      );

      const otherToken = getAccessToken(otherCitizenId, Role.CITIZEN);
      const forbiddenRes = await request(app)
        .get(`/api/v1/complaints/${complaintId}/duplicates`)
        .set('Authorization', `Bearer ${otherToken}`);

      expect(forbiddenRes.status).toBe(403);
      expect(forbiddenRes.body.success).toBe(false);
      expect(forbiddenRes.body.error.code).toBe('FORBIDDEN');

      // Citizen A accesses their own complaint duplicate details with strict PII & address redaction
      vi.spyOn(ComplaintModel, 'findById').mockReturnValueOnce(
        mockFindByIdLean(buildOwnedComplaintDoc())
      );
      vi.spyOn(ComplaintModel, 'find').mockReturnValueOnce(
        mockFindSelectLean([buildCandidateComplaintDoc()])
      );

      const ownerToken = getAccessToken(citizenId, Role.CITIZEN);
      const ownerRes = await request(app)
        .get(`/api/v1/complaints/${complaintId}/duplicates`)
        .set('Authorization', `Bearer ${ownerToken}`);

      expect(ownerRes.status).toBe(200);
      expect(ownerRes.body.success).toBe(true);
      expect(ownerRes.body.data.suggestions).toHaveLength(1);

      const suggestion = ownerRes.body.data.suggestions[0];
      expect(suggestion.complaintId).toBe(candidateId);
      expect(suggestion.trackingNumber).toBe('CF-20261201-OLD1');
      expect(suggestion.title).toBe('Deep pothole near bus stand');
      // Private citizen info & address must never be exposed
      expect(suggestion.citizenId).toBeUndefined();
      expect(suggestion.description).toBeUndefined();
      expect(suggestion.location).toBeUndefined();
      expect(suggestion.address).toBeUndefined();
      expect(suggestion.wardNumber).toBeUndefined();
      expect(suggestion.latitude).toBeUndefined();
      expect(suggestion.longitude).toBeUndefined();
      expect(suggestion.reviewedById).toBeUndefined();
      expect(suggestion.reviewNotes).toBeUndefined();
    });

    it('enforces 403 for WORKER and cross-department AUTHORITY, while allowing Admin full inspection', async () => {
      const workerToken = getAccessToken(workerId, Role.WORKER, deptAId);
      const workerRes = await request(app)
        .get(`/api/v1/complaints/${complaintId}/duplicates`)
        .set('Authorization', `Bearer ${workerToken}`);
      expect(workerRes.status).toBe(403);

      // Authority from Department B cannot inspect Department A complaint
      vi.spyOn(ComplaintModel, 'findById').mockReturnValueOnce(
        mockFindByIdLean(buildOwnedComplaintDoc())
      );
      const authBToken = getAccessToken(authorityDeptBId, Role.AUTHORITY, deptBId);
      const authBRes = await request(app)
        .get(`/api/v1/complaints/${complaintId}/duplicates`)
        .set('Authorization', `Bearer ${authBToken}`);
      expect(authBRes.status).toBe(403);
      expect(authBRes.body.error.code).toBe('FORBIDDEN');

      // Admin sees full location & description inspection fields
      vi.spyOn(ComplaintModel, 'findById').mockReturnValueOnce(
        mockFindByIdLean(buildOwnedComplaintDoc())
      );
      vi.spyOn(ComplaintModel, 'find').mockReturnValueOnce(
        mockFindSelectLean([buildCandidateComplaintDoc()])
      );
      const adminToken = getAccessToken(adminId, Role.ADMIN);
      const adminRes = await request(app)
        .get(`/api/v1/complaints/${complaintId}/duplicates`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(adminRes.status).toBe(200);
      expect(adminRes.body.data.suggestions[0].description).toBe(
        'Citizen Ramesh phone +919876543210 reported outside House #14'
      );
      expect(adminRes.body.data.suggestions[0].location.address).toBe(
        'House #14, 2nd Private Lane, Ward 5'
      );
    });

    it('prevents CITIZEN and WORKER from dismissing or confirming duplicate suggestions', async () => {
      const citizenToken = getAccessToken(citizenId, Role.CITIZEN);
      const workerToken = getAccessToken(workerId, Role.WORKER, deptAId);

      const citizenDismiss = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate/dismiss`)
        .set('Authorization', `Bearer ${citizenToken}`)
        .send({ candidateId });
      expect(citizenDismiss.status).toBe(403);

      const citizenConfirm = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate`)
        .set('Authorization', `Bearer ${citizenToken}`)
        .send({ primaryComplaintId: candidateId });
      expect(citizenConfirm.status).toBe(403);

      const workerDismiss = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate/dismiss`)
        .set('Authorization', `Bearer ${workerToken}`)
        .send({ candidateId });
      expect(workerDismiss.status).toBe(403);

      const workerConfirm = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate`)
        .set('Authorization', `Bearer ${workerToken}`)
        .send({ primaryComplaintId: candidateId });
      expect(workerConfirm.status).toBe(403);
    });
  });

  describe('Dismissed Suggestion Privacy Regression Tests', () => {
    it('does not expose dismissed duplicate suggestions to the owning citizen', async () => {
      const complaintDoc: any = {
        _id: new mongoose.Types.ObjectId(complaintId),
        trackingNumber: 'CF-20261201-CIT2',
        citizenId: new mongoose.Types.ObjectId(citizenId),
        departmentId: new mongoose.Types.ObjectId(deptAId),
        title: 'Pothole near park',
        category: ComplaintCategory.ROAD_DAMAGE,
        status: ComplaintStatus.SUBMITTED,
        latitude: 12.9716,
        longitude: 77.5946,
        isDuplicate: false,
        duplicateReviewStatus: 'PENDING_REVIEW',
        ai: {
          candidateSimilarities: [
            {
              candidateId: new mongoose.Types.ObjectId(candidateId),
              similarityScore: 0.85,
              lexicalScore: 0.85,
              sharedKeywords: ['pothole'],
              confidenceBand: 'HIGH',
              reviewStatus: 'PENDING',
            },
            {
              candidateId: new mongoose.Types.ObjectId(secondCandidateId),
              similarityScore: 0.72,
              lexicalScore: 0.72,
              sharedKeywords: ['park'],
              confidenceBand: 'MEDIUM',
              reviewStatus: 'PENDING',
            },
          ],
        },
        save: vi.fn().mockImplementation(async function (this: any) {
          return this;
        }),
      };

      const candidate1 = {
        _id: new mongoose.Types.ObjectId(candidateId),
        trackingNumber: 'CF-20261201-CAN1',
        title: 'First nearby pothole',
        category: ComplaintCategory.ROAD_DAMAGE,
        description: 'Private description 1',
        status: ComplaintStatus.SUBMITTED,
        latitude: 12.9716,
        longitude: 77.5946,
        address: 'Private Address 1',
        wardNumber: '5',
        createdAt: new Date(),
      };
      const candidate2 = {
        _id: new mongoose.Types.ObjectId(secondCandidateId),
        trackingNumber: 'CF-20261201-CAN2',
        title: 'Second nearby pothole',
        category: ComplaintCategory.ROAD_DAMAGE,
        description: 'Private description 2',
        status: ComplaintStatus.SUBMITTED,
        latitude: 12.9716,
        longitude: 77.5946,
        address: 'Private Address 2',
        wardNumber: '5',
        createdAt: new Date(),
      };

      const adminToken = getAccessToken(adminId, Role.ADMIN);
      const ownerToken = getAccessToken(citizenId, Role.CITIZEN);

      // Step 1: Admin dismisses only the first candidate
      vi.spyOn(ComplaintModel, 'findById')
        .mockResolvedValueOnce(complaintDoc)
        .mockResolvedValueOnce(complaintDoc);
      vi.spyOn(ComplaintModel, 'updateOne').mockImplementationOnce(async () => {
        complaintDoc.ai.candidateSimilarities[0].reviewStatus = 'DISMISSED';
        return { matchedCount: 1, modifiedCount: 1 } as any;
      });
      const dismissOneRes = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate/dismiss`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ candidateId, reason: 'Different lane' });

      expect(dismissOneRes.status).toBe(200);
      expect(dismissOneRes.body.data.duplicateReviewStatus).toBe('PENDING_REVIEW');

      // Citizen only sees the remaining non-dismissed suggestion
      vi.spyOn(ComplaintModel, 'findById').mockReturnValueOnce(mockFindByIdLean(complaintDoc));
      vi.spyOn(ComplaintModel, 'find').mockReturnValueOnce(
        mockFindSelectLean([candidate1, candidate2])
      );
      const citizenMidRes = await request(app)
        .get(`/api/v1/complaints/${complaintId}/duplicates`)
        .set('Authorization', `Bearer ${ownerToken}`);

      expect(citizenMidRes.status).toBe(200);
      expect(citizenMidRes.body.data.hasDuplicateWarning).toBe(true);
      expect(citizenMidRes.body.data.suggestions).toHaveLength(1);
      expect(citizenMidRes.body.data.suggestions[0].complaintId).toBe(secondCandidateId);

      // Step 2: Admin dismisses remaining candidate
      vi.spyOn(ComplaintModel, 'findById')
        .mockResolvedValueOnce(complaintDoc)
        .mockResolvedValueOnce(complaintDoc)
        .mockResolvedValueOnce(complaintDoc);
      vi.spyOn(ComplaintModel, 'updateOne')
        .mockImplementationOnce(async () => {
          complaintDoc.ai.candidateSimilarities[1].reviewStatus = 'DISMISSED';
          return { matchedCount: 1, modifiedCount: 1 } as any;
        })
        .mockImplementationOnce(async () => {
          complaintDoc.duplicateReviewStatus = 'DISMISSED';
          return { matchedCount: 1, modifiedCount: 1 } as any;
        });
      const dismissAllRes = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate/dismiss`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ candidateId: secondCandidateId, reason: 'Not a duplicate' });

      expect(dismissAllRes.status).toBe(200);
      expect(dismissAllRes.body.data.duplicateReviewStatus).toBe('DISMISSED');

      // Citizen sees zero suggestions and no duplicate warning once dismissed
      vi.spyOn(ComplaintModel, 'findById').mockReturnValueOnce(mockFindByIdLean(complaintDoc));
      vi.spyOn(ComplaintModel, 'find').mockReturnValueOnce(
        mockFindSelectLean([candidate1, candidate2])
      );
      const citizenAfterRes = await request(app)
        .get(`/api/v1/complaints/${complaintId}/duplicates`)
        .set('Authorization', `Bearer ${ownerToken}`);

      expect(citizenAfterRes.status).toBe(200);
      expect(citizenAfterRes.body.data.duplicateReviewStatus).toBe('DISMISSED');
      expect(citizenAfterRes.body.data.hasDuplicateWarning).toBe(false);
      expect(citizenAfterRes.body.data.suggestions).toEqual([]);
    });
  });

  describe('Duplicate Review API Validation & Error Handling', () => {
    it('rejects unauthenticated requests with 401 and deactivated accounts with 403', async () => {
      const unauthGet = await request(app).get(`/api/v1/complaints/${complaintId}/duplicates`);
      const unauthConfirm = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate`)
        .send({ primaryComplaintId: candidateId });
      const unauthDismiss = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate/dismiss`)
        .send({ candidateId });

      expect(unauthGet.status).toBe(401);
      expect(unauthConfirm.status).toBe(401);
      expect(unauthDismiss.status).toBe(401);

      const inactiveToken = getAccessToken(inactiveUserId, Role.ADMIN);
      const inactiveDismiss = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate/dismiss`)
        .set('Authorization', `Bearer ${inactiveToken}`)
        .send({ candidateId });

      expect(inactiveDismiss.status).toBe(403);
      expect(inactiveDismiss.body.error.code).toBe('ACCOUNT_DEACTIVATED');
    });

    it('rejects invalid complaint IDs across duplicate endpoints with 400 VALIDATION_ERROR', async () => {
      const adminToken = getAccessToken(adminId, Role.ADMIN);

      const getRes = await request(app)
        .get('/api/v1/complaints/invalid-id/duplicates')
        .set('Authorization', `Bearer ${adminToken}`);
      const confirmRes = await request(app)
        .post('/api/v1/complaints/invalid-id/duplicate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ primaryComplaintId: candidateId });
      const dismissRes = await request(app)
        .post('/api/v1/complaints/invalid-id/duplicate/dismiss')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ candidateId });

      expect(getRes.status).toBe(400);
      expect(getRes.body.error.code).toBe('VALIDATION_ERROR');
      expect(confirmRes.status).toBe(400);
      expect(confirmRes.body.error.code).toBe('VALIDATION_ERROR');
      expect(dismissRes.status).toBe(400);
      expect(dismissRes.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('rejects missing, empty, invalid, and non-existent candidate/primary IDs', async () => {
      const adminToken = getAccessToken(adminId, Role.ADMIN);

      // Missing primaryComplaintId on confirm
      const missingPrimaryRes = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});
      expect(missingPrimaryRes.status).toBe(400);
      expect(missingPrimaryRes.body.error.code).toBe('VALIDATION_ERROR');

      // Invalid primaryComplaintId format on confirm
      const invalidPrimaryRes = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ primaryComplaintId: 'not-a-valid-object-id' });
      expect(invalidPrimaryRes.status).toBe(400);
      expect(invalidPrimaryRes.body.error.code).toBe('VALIDATION_ERROR');

      // Empty candidateId string on dismiss must not silently dismiss all
      const emptyCandidateRes = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate/dismiss`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ candidateId: '   ' });
      expect(emptyCandidateRes.status).toBe(400);
      expect(emptyCandidateRes.body.error.code).toBe('VALIDATION_ERROR');

      // Invalid candidateId format on dismiss
      const invalidCandidateRes = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate/dismiss`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ candidateId: 'bad-candidate-id' });
      expect(invalidCandidateRes.status).toBe(400);
      expect(invalidCandidateRes.body.error.code).toBe('VALIDATION_ERROR');

      // Non-existent candidateId on existing complaint -> 404 CANDIDATE_NOT_FOUND
      vi.spyOn(ComplaintModel, 'findById').mockResolvedValueOnce({
        _id: new mongoose.Types.ObjectId(complaintId),
        trackingNumber: 'CF-20261201-EX1',
        isDuplicate: false,
        duplicateReviewStatus: 'PENDING_REVIEW',
        ai: {
          candidateSimilarities: [
            {
              candidateId: new mongoose.Types.ObjectId(candidateId),
              similarityScore: 0.8,
              lexicalScore: 0.8,
              reviewStatus: 'PENDING',
            },
          ],
        },
        save: vi.fn(),
      } as any);

      const unknownCandidateId = new mongoose.Types.ObjectId().toString();
      const missingCandidateRes = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate/dismiss`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ candidateId: unknownCandidateId });
      expect(missingCandidateRes.status).toBe(404);
      expect(missingCandidateRes.body.error.code).toBe('CANDIDATE_NOT_FOUND');

      // Omitted candidateId on complaint with zero candidate suggestions -> 400 NO_DUPLICATE_SUGGESTIONS
      vi.spyOn(ComplaintModel, 'findById').mockResolvedValueOnce({
        _id: new mongoose.Types.ObjectId(complaintId),
        trackingNumber: 'CF-20261201-EX2',
        isDuplicate: false,
        duplicateReviewStatus: 'NONE',
        ai: { candidateSimilarities: [] },
        save: vi.fn(),
      } as any);

      const noCandidatesRes = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate/dismiss`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});
      expect(noCandidatesRes.status).toBe(400);
      expect(noCandidatesRes.body.error.code).toBe('NO_DUPLICATE_SUGGESTIONS');
    });

    it('rejects already dismissed suggestions and repeated dismiss/confirm requests', async () => {
      const adminToken = getAccessToken(adminId, Role.ADMIN);

      // 1. Repeated dismiss for a specific candidate already marked DISMISSED -> 409 ALREADY_DISMISSED
      vi.spyOn(ComplaintModel, 'findById').mockResolvedValueOnce({
        _id: new mongoose.Types.ObjectId(complaintId),
        trackingNumber: 'CF-20261201-DISM1',
        isDuplicate: false,
        duplicateReviewStatus: 'DISMISSED',
        ai: {
          candidateSimilarities: [
            {
              candidateId: new mongoose.Types.ObjectId(candidateId),
              similarityScore: 0.8,
              lexicalScore: 0.8,
              reviewStatus: 'DISMISSED',
            },
          ],
        },
        save: vi.fn(),
      } as any);

      const repeatCandidateDismiss = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate/dismiss`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ candidateId });
      expect(repeatCandidateDismiss.status).toBe(409);
      expect(repeatCandidateDismiss.body.error.code).toBe('ALREADY_DISMISSED');

      // 2. Repeated bulk dismiss on an already dismissed complaint -> 409 ALREADY_DISMISSED
      vi.spyOn(ComplaintModel, 'findById').mockResolvedValueOnce({
        _id: new mongoose.Types.ObjectId(complaintId),
        trackingNumber: 'CF-20261201-DISM1',
        isDuplicate: false,
        duplicateReviewStatus: 'DISMISSED',
        ai: {
          candidateSimilarities: [
            {
              candidateId: new mongoose.Types.ObjectId(candidateId),
              similarityScore: 0.8,
              lexicalScore: 0.8,
              reviewStatus: 'DISMISSED',
            },
          ],
        },
        save: vi.fn(),
      } as any);

      const repeatBulkDismiss = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate/dismiss`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});
      expect(repeatBulkDismiss.status).toBe(409);
      expect(repeatBulkDismiss.body.error.code).toBe('ALREADY_DISMISSED');

      // 3. Dismiss on a complaint already confirmed as duplicate -> 409 ALREADY_CONFIRMED_DUPLICATE
      vi.spyOn(ComplaintModel, 'findById').mockResolvedValueOnce({
        _id: new mongoose.Types.ObjectId(complaintId),
        trackingNumber: 'CF-20261201-CONF1',
        isDuplicate: true,
        duplicateReviewStatus: 'CONFIRMED_DUPLICATE',
        ai: {
          candidateSimilarities: [
            {
              candidateId: new mongoose.Types.ObjectId(candidateId),
              similarityScore: 0.9,
              lexicalScore: 0.9,
              reviewStatus: 'CONFIRMED',
            },
          ],
        },
        save: vi.fn(),
      } as any);

      const dismissConfirmedRes = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate/dismiss`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ candidateId });
      expect(dismissConfirmedRes.status).toBe(409);
      expect(dismissConfirmedRes.body.error.code).toBe('ALREADY_CONFIRMED_DUPLICATE');

      // 4. Repeated confirm on an already marked duplicate complaint -> 409 ALREADY_MARKED_DUPLICATE
      vi.spyOn(ComplaintModel, 'findById')
        .mockResolvedValueOnce({
          _id: new mongoose.Types.ObjectId(candidateId),
          trackingNumber: 'CF-20261201-PRIM',
          isDuplicate: false,
          status: ComplaintStatus.SUBMITTED,
        } as any)
        .mockResolvedValueOnce({
          _id: new mongoose.Types.ObjectId(complaintId),
          trackingNumber: 'CF-20261201-CONF1',
          isDuplicate: true,
          status: ComplaintStatus.REJECTED,
        } as any);

      const repeatConfirmRes = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ primaryComplaintId: candidateId });
      expect(repeatConfirmRes.status).toBe(409);
      expect(repeatConfirmRes.body.error.code).toBe('ALREADY_MARKED_DUPLICATE');

      // 5. Self-duplication attempt -> 400 SELF_DUPLICATION_NOT_ALLOWED
      const selfDupRes = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ primaryComplaintId: complaintId });
      expect(selfDupRes.status).toBe(400);
      expect(selfDupRes.body.error.code).toBe('SELF_DUPLICATION_NOT_ALLOWED');
    });

    it('enforces cross-department isolation for AUTHORITY on confirm and dismiss', async () => {
      const authBToken = getAccessToken(authorityDeptBId, Role.AUTHORITY, deptBId);

      // Cross-department dismiss -> 403 FORBIDDEN
      vi.spyOn(ComplaintModel, 'findById').mockResolvedValueOnce({
        _id: new mongoose.Types.ObjectId(complaintId),
        departmentId: new mongoose.Types.ObjectId(deptAId),
        isDuplicate: false,
        duplicateReviewStatus: 'PENDING_REVIEW',
        ai: { candidateSimilarities: [] },
      } as any);

      const crossDeptDismiss = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate/dismiss`)
        .set('Authorization', `Bearer ${authBToken}`)
        .send({ candidateId });
      expect(crossDeptDismiss.status).toBe(403);
      expect(crossDeptDismiss.body.error.code).toBe('FORBIDDEN');

      // Cross-department confirm -> 403 FORBIDDEN
      vi.spyOn(ComplaintModel, 'findById')
        .mockResolvedValueOnce({
          _id: new mongoose.Types.ObjectId(complaintId),
          trackingNumber: 'CF-20261201-DEPT1',
          citizenId: new mongoose.Types.ObjectId(citizenId),
          departmentId: new mongoose.Types.ObjectId(deptAId),
          title: 'Department A complaint',
          description: 'Road issue in dept A',
          category: ComplaintCategory.ROAD_DAMAGE,
          severity: 'MEDIUM',
          latitude: 12.9716,
          longitude: 77.5946,
          isDuplicate: false,
          status: ComplaintStatus.PENDING_REVIEW,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as any)
        .mockResolvedValueOnce({
          _id: new mongoose.Types.ObjectId(candidateId),
          trackingNumber: 'CF-20261201-DEPT2',
          citizenId: new mongoose.Types.ObjectId(otherCitizenId),
          departmentId: new mongoose.Types.ObjectId(deptAId),
          title: 'Primary complaint in dept A',
          description: 'Primary road issue in dept A',
          category: ComplaintCategory.ROAD_DAMAGE,
          severity: 'MEDIUM',
          latitude: 12.9716,
          longitude: 77.5946,
          isDuplicate: false,
          status: ComplaintStatus.SUBMITTED,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as any);

      const crossDeptConfirm = await request(app)
        .post(`/api/v1/complaints/${complaintId}/duplicate`)
        .set('Authorization', `Bearer ${authBToken}`)
        .send({ primaryComplaintId: candidateId });
      expect(crossDeptConfirm.status).toBe(403);
      expect(crossDeptConfirm.body.error.code).toBe('FORBIDDEN');
    });
  });
});

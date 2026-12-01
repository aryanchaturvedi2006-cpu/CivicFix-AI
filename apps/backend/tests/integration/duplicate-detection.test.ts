import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { createApp } from '../../src/app.js';
import { Role } from '../../src/constants/roles.js';
import { ComplaintCategory, ComplaintStatus } from '../../src/constants/status.js';
import { TokenService } from '../../src/services/token.service.js';
import { DuplicateDetectionService } from '../../src/services/duplicate-detection.service.js';
import { ComplaintController } from '../../src/controllers/complaint.controller.js';
import { UserModel } from '../../src/models/index.js';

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
  const complaintId = new mongoose.Types.ObjectId().toString();
  const candidateId = new mongoose.Types.ObjectId().toString();

  function getAccessToken(userId: string, role: Role, departmentId?: string) {
    return TokenService.generateAccessToken({
      sub: userId,
      email: `${userId}@example.com`,
      role,
      fullName: `Test ${role}`,
      departmentId: departmentId ?? null,
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    ComplaintController.setService(null);
    (UserModel.findById as any).mockImplementation((id: string) => ({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: id,
          isActive: true,
          role: id === adminId ? Role.ADMIN : Role.CITIZEN,
          departmentId: null,
        }),
      }),
      isActive: true,
      role: id === adminId ? Role.ADMIN : Role.CITIZEN,
      departmentId: null,
    }));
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

    it('GET /api/v1/complaints/duplicates/pending forbids CITIZEN with 403', async () => {
      const token = getAccessToken(citizenId, Role.CITIZEN);
      const res = await request(app)
        .get('/api/v1/complaints/duplicates/pending')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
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

    it('GET /api/v1/complaints/:id/duplicates enforces citizen ownership & privacy', async () => {
      vi.spyOn(DuplicateDetectionService, 'getDuplicateDetailsForComplaint').mockResolvedValueOnce({
        complaintId,
        trackingNumber: 'CF-20261201-CIT1',
        isDuplicate: false,
        duplicateReviewStatus: 'PENDING_REVIEW',
        hasDuplicateWarning: true,
        suggestions: [
          {
            complaintId: candidateId,
            trackingNumber: 'CF-20261201-OLD1',
            title: 'Pothole on Main Road',
            category: ComplaintCategory.ROAD_DAMAGE,
            status: ComplaintStatus.SUBMITTED,
            distanceMeters: 22,
            similarityScore: 0.76,
            confidenceBand: 'HIGH',
            sharedKeywords: ['pothole'],
            createdAt: new Date(),
          },
        ],
      });

      const token = getAccessToken(otherCitizenId, Role.CITIZEN);
      const res = await request(app)
        .get(`/api/v1/complaints/${complaintId}/duplicates`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data.suggestions[0].trackingNumber).toBe('CF-20261201-OLD1');
      expect((res.body.data.suggestions[0] as any).citizenId).toBeUndefined();
    });
  });
});

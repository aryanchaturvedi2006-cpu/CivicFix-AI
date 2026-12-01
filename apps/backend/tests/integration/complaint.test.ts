import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { Role } from '../../src/constants/roles.js';
import { ComplaintCategory, ComplaintStatus, SeverityLevel } from '../../src/constants/status.js';
import { TokenService } from '../../src/services/token.service.js';
import { IStorageProvider, StoredFile } from '../../src/services/storage/storage.interface.js';
import { setStorageProvider } from '../../src/services/storage/index.js';
import { ComplaintController } from '../../src/controllers/complaint.controller.js';
import { ConflictError, ValidationError } from '../../src/utils/errors.js';

import mongoose from 'mongoose';
import { ComplaintModel, UserModel, AuditLogModel } from '../../src/models/index.js';

// Mock Mongoose models (migrated in M2 and M3)
vi.mock('../../src/models/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/models/index.js')>();
  return {
    ...actual,
    AuditLogModel: {
      ...actual.AuditLogModel,
      create: vi.fn().mockResolvedValue({}),
    },
    ComplaintModel: {
      ...actual.ComplaintModel,
      create: vi.fn(),
      findOne: vi.fn(),
      findById: vi.fn(),
    },
    UserModel: {
      ...actual.UserModel,
      findById: vi.fn(),
      findOne: vi.fn(),
    },
  };
});

describe('Complaint Intake API Integration Tests (POST /api/v1/complaints)', () => {
  const app = createApp();

  // Test image buffers with valid magic bytes
  const validJpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    0x01, 0x01, 0x00, 0x60, 0x00, 0x60, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43,
  ]);

  const validPng = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  ]);

  const validWebp = Buffer.alloc(32);
  validWebp.write('RIFF', 0, 'ascii');
  validWebp.writeUInt32LE(24, 4);
  validWebp.write('WEBP', 8, 'ascii');

  let mockStorage: IStorageProvider;
  let lastCreatedComplaint: any = null;
  let lastCreatedMedia: any[] = [];

  function getAccessToken(userId: string, role: Role = Role.CITIZEN, departmentId: string | null = null): string {
    return TokenService.generateAccessToken({
      sub: userId,
      email: `${userId}@example.com`,
      role,
      fullName: `Test ${role}`,
      departmentId,
    });
  }

  beforeAll(() => {
    mockStorage = {
      upload: vi.fn().mockImplementation(async (file: { buffer: Buffer; originalName: string; mimeType: string }) => {
        const id = `${Date.now()}-${Math.random().toString(36).substring(2, 7)}.${file.originalName.split('.').pop()}`;
        return {
          url: `/uploads/${id}`,
          publicId: id,
          filename: id,
          originalName: file.originalName,
          mimeType: file.mimeType,
          size: file.buffer.length,
        } as StoredFile;
      }),
      delete: vi.fn().mockResolvedValue(true),
    };
    setStorageProvider(mockStorage);
  });

  afterAll(() => {
    setStorageProvider(null);
    ComplaintController.setService(null);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    lastCreatedComplaint = null;
    lastCreatedMedia = [];
    ComplaintController.setService(null);

    vi.mocked(UserModel.findById).mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
      fullName: 'Test Citizen',
      role: Role.CITIZEN,
      isActive: true,
    } as any);

    vi.mocked(ComplaintModel.create).mockImplementation(async (data: any) => {
      const complaintId = 'cmp-test-' + Math.random().toString(36).substring(2, 9);
      lastCreatedComplaint = {
        _id: { toString: () => complaintId },
        id: complaintId,
        trackingNumber: data.trackingNumber || 'CF-20261124-MOCK1234',
        citizenId: data.citizenId,
        departmentId: null,
        title: data.title,
        description: data.description,
        category: data.category,
        severity: data.severity || 'MEDIUM',
        status: data.status || 'SUBMITTED',
        latitude: data.latitude,
        longitude: data.longitude,
        address: data.address ?? null,
        wardNumber: data.wardNumber ?? null,
        media: (data.media || []).map((m: any, idx: number) => ({
          _id: new mongoose.Types.ObjectId(),
          id: `med-${idx + 1}`,
          ...m,
          createdAt: new Date(),
        })),
        statusHistory: [
          {
            _id: new mongoose.Types.ObjectId(),
            fromStatus: 'SUBMITTED',
            toStatus: 'SUBMITTED',
            changedById: data.citizenId,
            comment: 'Complaint submitted by citizen',
            createdAt: new Date(),
          },
        ],
        assignments: [],
        isDuplicate: false,
        primaryComplaintId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      return lastCreatedComplaint;
    });
  });

  describe('Authentication and Authorization', () => {
    it('should reject request without Authorization header with 401 UNAUTHORIZED', async () => {
      const res = await request(app)
        .post('/api/v1/complaints')
        .field('title', 'Pothole on main road')
        .field('description', 'Severe pothole on main road causing major traffic slowdown.')
        .field('category', 'ROAD_DAMAGE')
        .field('latitude', '12.9716')
        .field('longitude', '77.5946');

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
      expect(res.body.error.message).toContain('Authentication required');
    });

    it('should reject request with invalid Bearer token with 401 TOKEN_INVALID', async () => {
      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', 'Bearer invalid.token.payload')
        .field('title', 'Pothole on main road')
        .field('description', 'Severe pothole on main road causing major traffic slowdown.')
        .field('category', 'ROAD_DAMAGE')
        .field('latitude', '12.9716')
        .field('longitude', '77.5946');

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('TOKEN_INVALID');
    });

    it('should reject request from non-citizen role (e.g. WORKER) with 403 FORBIDDEN', async () => {
      const workerToken = getAccessToken('usr-worker-1', Role.WORKER);

      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${workerToken}`)
        .field('title', 'Pothole on main road')
        .field('description', 'Severe pothole on main road causing major traffic slowdown.')
        .field('category', 'ROAD_DAMAGE')
        .field('latitude', '12.9716')
        .field('longitude', '77.5946');

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('FORBIDDEN');
      expect(res.body.error.message).toContain('Role \'WORKER\' is not authorized');
    });

    it('should reject request from AUTHORITY role with 403 FORBIDDEN', async () => {
      const authorityToken = getAccessToken('usr-authority-1', Role.AUTHORITY);

      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${authorityToken}`)
        .field('title', 'Pothole on main road')
        .field('description', 'Severe pothole on main road causing major traffic slowdown.')
        .field('category', 'ROAD_DAMAGE')
        .field('latitude', '12.9716')
        .field('longitude', '77.5946');

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });
  });

  describe('Successful Complaint Submission', () => {
    it('should submit a valid complaint without images and return 201 Created', async () => {
      const citizenToken = getAccessToken('usr-citizen-101', Role.CITIZEN);

      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${citizenToken}`)
        .field('title', 'Overflowing garbage bin near market')
        .field('description', 'Commercial garbage container has been overflowing for three days.')
        .field('category', 'GARBAGE')
        .field('latitude', '12.9245')
        .field('longitude', '77.6101')
        .field('address', 'Market Square, Block 4')
        .field('wardNumber', 'Ward 25');

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);

      const data = res.body.data;
      expect(data.id).toMatch(/^cmp-test-/);
      expect(data.trackingNumber).toMatch(/^CF-\d{8}-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{8}$/);
      expect(data.citizenId).toBe('usr-citizen-101');
      expect(data.title).toBe('Overflowing garbage bin near market');
      expect(data.description).toBe('Commercial garbage container has been overflowing for three days.');
      expect(data.category).toBe('GARBAGE');
      expect(data.severity).toBe('MEDIUM');
      expect(data.status).toBe('SUBMITTED');
      expect(data.latitude).toBe(12.9245);
      expect(data.longitude).toBe(77.6101);
      expect(data.address).toBe('Market Square, Block 4');
      expect(data.wardNumber).toBe('Ward 25');
      expect(data.media).toEqual([]);

      // Verify storage was not invoked for files
      expect(mockStorage.upload).not.toHaveBeenCalled();
      expect(mockStorage.delete).not.toHaveBeenCalled();
    });

    it('should submit a valid complaint with a single JPEG image and return 201 Created', async () => {
      const citizenToken = getAccessToken('usr-citizen-102', Role.CITIZEN);

      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${citizenToken}`)
        .field('title', 'Streetlight flickering and broken')
        .field('description', 'The sodium vapor lamp keeps flickering rapidly at night creating hazard.')
        .field('category', 'STREETLIGHT')
        .field('latitude', '12.9352')
        .field('longitude', '77.6245')
        .attach('images', validJpeg, 'streetlight.jpg');

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);

      const data = res.body.data;
      expect(data.trackingNumber).toMatch(/^CF-\d{8}-[A-Z0-9]{8}$/);
      expect(data.citizenId).toBe('usr-citizen-102');
      expect(data.media).toHaveLength(1);
      expect(data.media[0].mediaType).toBe('INITIAL');
      expect(data.media[0].mimeType).toBe('image/jpeg');
      expect(mockStorage.upload).toHaveBeenCalledTimes(1);
      expect(mockStorage.delete).not.toHaveBeenCalled();
    });

    it('should submit a valid complaint with 3 images of mixed formats (JPEG, PNG, WEBP)', async () => {
      const citizenToken = getAccessToken('usr-citizen-103', Role.CITIZEN);

      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${citizenToken}`)
        .field('title', 'Clogged storm drain flooding street')
        .field('description', 'Heavy rains caused storm drain to backup with silt and debris.')
        .field('category', 'DRAINAGE')
        .field('latitude', '12.9716')
        .field('longitude', '77.5946')
        .attach('images', validJpeg, 'drain1.jpg')
        .attach('images', validPng, 'drain2.png')
        .attach('images', validWebp, 'drain3.webp');

      expect(res.status).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.media).toHaveLength(3);
      expect(mockStorage.upload).toHaveBeenCalledTimes(3);
      expect(mockStorage.delete).not.toHaveBeenCalled();
    });

    it('should correctly set omitted optional fields (address, wardNumber) to null in response', async () => {
      const citizenToken = getAccessToken('usr-citizen-104', Role.CITIZEN);

      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${citizenToken}`)
        .field('title', 'Broken water pipe near road')
        .field('description', 'Water leaking across sidewalk and road surface continuously.')
        .field('category', 'WATER_LEAKAGE')
        .field('latitude', '12.9700')
        .field('longitude', '77.6000');

      expect(res.status).toBe(201);
      expect(res.body.data.address).toBeNull();
      expect(res.body.data.wardNumber).toBeNull();
    });

    it('should never accept or trust citizenId from request body', async () => {
      const realCitizenToken = getAccessToken('usr-real-citizen', Role.CITIZEN);

      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${realCitizenToken}`)
        .field('citizenId', 'usr-spoofed-attacker-id')
        .field('title', 'Garbage dumping on sidewalk')
        .field('description', 'Sidewalk blocked by illegal commercial waste dumping.')
        .field('category', 'GARBAGE')
        .field('latitude', '12.9716')
        .field('longitude', '77.5946');

      expect(res.status).toBe(201);
      // Confirms citizenId was taken from authenticated JWT session, NOT the body spoof attempt
      expect(res.body.data.citizenId).toBe('usr-real-citizen');
      expect(res.body.data.citizenId).not.toBe('usr-spoofed-attacker-id');
    });
  });

  describe('Request Body Validation (Zod Schema)', () => {
    let tokenIndex = 0;
    function getFreshValidationToken(): string {
      tokenIndex++;
      return getAccessToken(`usr-val-token-${tokenIndex}`, Role.CITIZEN);
    }

    it('should return 400 when title is missing', async () => {
      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${getFreshValidationToken()}`)
        .field('description', 'Description with more than fifteen characters.')
        .field('category', 'GARBAGE')
        .field('latitude', '12.9716')
        .field('longitude', '77.5946');

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: 'title' })])
      );
    });

    it('should return 400 when title is shorter than 5 characters', async () => {
      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${getFreshValidationToken()}`)
        .field('title', 'Poth')
        .field('description', 'Description with more than fifteen characters.')
        .field('category', 'ROAD_DAMAGE')
        .field('latitude', '12.9716')
        .field('longitude', '77.5946');

      expect(res.status).toBe(400);
      expect(res.body.error.details[0].message).toContain('at least 5 characters');
    });

    it('should return 400 when description is missing', async () => {
      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${getFreshValidationToken()}`)
        .field('title', 'Valid Complaint Title')
        .field('category', 'ROAD_DAMAGE')
        .field('latitude', '12.9716')
        .field('longitude', '77.5946');

      expect(res.status).toBe(400);
      expect(res.body.error.details).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: 'description' })])
      );
    });

    it('should return 400 when description is shorter than 15 characters', async () => {
      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${getFreshValidationToken()}`)
        .field('title', 'Valid Complaint Title')
        .field('description', 'Too short text')
        .field('category', 'ROAD_DAMAGE')
        .field('latitude', '12.9716')
        .field('longitude', '77.5946');

      expect(res.status).toBe(400);
      expect(res.body.error.details[0].message).toContain('at least 15 characters');
    });

    it('should return 400 when category is invalid', async () => {
      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${getFreshValidationToken()}`)
        .field('title', 'Valid Complaint Title')
        .field('description', 'Description with more than fifteen characters.')
        .field('category', 'POTHOLE_INVALID_CATEGORY')
        .field('latitude', '12.9716')
        .field('longitude', '77.5946');

      expect(res.status).toBe(400);
      expect(res.body.error.details[0].message).toContain('Invalid complaint category');
    });

    it('should return 400 when latitude is out of bounds (> 90)', async () => {
      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${getFreshValidationToken()}`)
        .field('title', 'Valid Complaint Title')
        .field('description', 'Description with more than fifteen characters.')
        .field('category', 'ROAD_DAMAGE')
        .field('latitude', '95.5')
        .field('longitude', '77.5946');

      expect(res.status).toBe(400);
      expect(res.body.error.details[0].message).toContain('between -90 and 90');
    });

    it('should return 400 when longitude is out of bounds (< -180)', async () => {
      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${getFreshValidationToken()}`)
        .field('title', 'Valid Complaint Title')
        .field('description', 'Description with more than fifteen characters.')
        .field('category', 'ROAD_DAMAGE')
        .field('latitude', '12.9716')
        .field('longitude', '-185.0');

      expect(res.status).toBe(400);
      expect(res.body.error.details[0].message).toContain('between -180 and 180');
    });

    it('should return 400 when latitude is non-numeric', async () => {
      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${getFreshValidationToken()}`)
        .field('title', 'Valid Complaint Title')
        .field('description', 'Description with more than fifteen characters.')
        .field('category', 'ROAD_DAMAGE')
        .field('latitude', 'not-a-number')
        .field('longitude', '77.5946');

      expect(res.status).toBe(400);
      expect(res.body.error.details[0].message).toMatch(/valid number|numeric value/);
    });
  });

  describe('Media Upload Validation (Multer & Magic Bytes)', () => {
    let tokenIndex = 0;
    function getFreshUploadToken(): string {
      tokenIndex++;
      return getAccessToken(`usr-upload-token-${tokenIndex}`, Role.CITIZEN);
    }

    it('should return 400 when more than 3 files are attached', async () => {
      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${getFreshUploadToken()}`)
        .field('title', 'Valid Complaint Title')
        .field('description', 'Description with more than fifteen characters.')
        .field('category', 'ROAD_DAMAGE')
        .field('latitude', '12.9716')
        .field('longitude', '77.5946')
        .attach('images', validJpeg, 'img1.jpg')
        .attach('images', validJpeg, 'img2.jpg')
        .attach('images', validJpeg, 'img3.jpg')
        .attach('images', validJpeg, 'img4.jpg');

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.message).toContain('Cannot upload more than 3 images');
    });

    it('should return 400 when an unsupported file type (.pdf) is attached', async () => {
      const pdfBuffer = Buffer.from('%PDF-1.4 mock pdf content');

      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${getFreshUploadToken()}`)
        .field('title', 'Valid Complaint Title')
        .field('description', 'Description with more than fifteen characters.')
        .field('category', 'ROAD_DAMAGE')
        .field('latitude', '12.9716')
        .field('longitude', '77.5946')
        .attach('images', pdfBuffer, 'document.pdf');

      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('Unsupported media format');
    });

    it('should return 400 when a file has invalid magic bytes (disguised text file)', async () => {
      const fakeJpeg = Buffer.from('this is plain text disguised with jpg extension');

      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${getFreshUploadToken()}`)
        .field('title', 'Valid Complaint Title')
        .field('description', 'Description with more than fifteen characters.')
        .field('category', 'ROAD_DAMAGE')
        .field('latitude', '12.9716')
        .field('longitude', '77.5946')
        .attach('images', fakeJpeg, 'fake.jpg');

      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('invalid or corrupt content');
    });

    it('should return 400 when files are submitted under an unexpected field name', async () => {
      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${getFreshUploadToken()}`)
        .field('title', 'Valid Complaint Title')
        .field('description', 'Description with more than fifteen characters.')
        .field('category', 'ROAD_DAMAGE')
        .field('latitude', '12.9716')
        .field('longitude', '77.5946')
        .attach('attachment', validJpeg, 'photo.jpg');

      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain("Unexpected field 'attachment'");
    });
  });

  describe('Rate Limiting Behavior', () => {
    it('should enforce rate limit of 5 submissions per citizen and reject 6th request with 429', async () => {
      const citizenRateTestToken = getAccessToken('usr-rate-limited-citizen', Role.CITIZEN);

      // Execute 5 successful submissions
      for (let i = 1; i <= 5; i++) {
        const res = await request(app)
          .post('/api/v1/complaints')
          .set('Authorization', `Bearer ${citizenRateTestToken}`)
          .field('title', `Complaint submission number ${i}`)
          .field('description', 'Description with more than fifteen characters for rate testing.')
          .field('category', 'OTHER')
          .field('latitude', '12.9716')
          .field('longitude', '77.5946');

        expect(res.status).toBe(201);
      }

      // 6th submission must be rejected with 429 Too Many Requests
      const rejectedRes = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${citizenRateTestToken}`)
        .field('title', 'Complaint submission number 6')
        .field('description', 'Description with more than fifteen characters for rate testing.')
        .field('category', 'OTHER')
        .field('latitude', '12.9716')
        .field('longitude', '77.5946');

      expect(rejectedRes.status).toBe(429);
      expect(rejectedRes.body.success).toBe(false);
      expect(rejectedRes.body.error.code).toBe('TOO_MANY_REQUESTS');
      expect(rejectedRes.body.error.message).toContain('Too many complaint submissions');

      // Another citizen must NOT be blocked by Citizen A's rate limit
      const differentCitizenToken = getAccessToken('usr-different-citizen', Role.CITIZEN);
      const allowedRes = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${differentCitizenToken}`)
        .field('title', 'Independent citizen complaint')
        .field('description', 'Description with more than fifteen characters for independent testing.')
        .field('category', 'OTHER')
        .field('latitude', '12.9716')
        .field('longitude', '77.5946');

      expect(allowedRes.status).toBe(201);
    });
  });

  describe('Failure Handling and Cleanup', () => {
    it('should return 500 without leaking stack traces when database transaction fails, and clean up files', async () => {
      const citizenToken = getAccessToken('usr-citizen-fail-test', Role.CITIZEN);

      // Force database transaction / document creation to fail
      vi.mocked(ComplaintModel.create).mockRejectedValueOnce(new Error('Fatal database connection drop'));

      const res = await request(app)
        .post('/api/v1/complaints')
        .set('Authorization', `Bearer ${citizenToken}`)
        .field('title', 'Broken sewer drain overflowing')
        .field('description', 'Sewage spilling over pavement requiring emergency attention.')
        .field('category', 'DRAINAGE')
        .field('latitude', '12.9716')
        .field('longitude', '77.5946')
        .attach('images', validJpeg, 'drain.jpg');

      expect(res.status).toBe(500);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('INTERNAL_SERVER_ERROR');
      expect(res.body.error.message).toBe('Failed to record complaint in database');

      // Verify no stack trace or internal SQL error was leaked
      expect(res.body).not.toHaveProperty('stack');
      expect(JSON.stringify(res.body)).not.toContain('Fatal database connection drop');

      // Verify compensating rollback: uploaded file was cleaned up from storage
      expect(mockStorage.delete).toHaveBeenCalledTimes(1);
    });
  });

  describe('GET /api/v1/complaints/:id (Retrieve Complaint by ID)', () => {
    const validComplaintId = '65f1b1b1b1b1b1b1b1b1b1b1';
    const citizenId = 'usr-citizen-owner';
    const deptId = '65f1a2a2a2a2a2a2a2a2a2a2';
    const otherDeptId = '65f1a3a3a3a3a3a3a3a3a3a3';

    const sampleComplaint = {
      id: validComplaintId,
      trackingNumber: 'CF-20261124-ABCD1234',
      citizenId,
      departmentId: deptId,
      title: 'Broken streetlamp on 4th cross',
      description: 'Streetlight has been flickering and completely off at night.',
      category: 'STREETLIGHT',
      severity: 'MEDIUM',
      status: ComplaintStatus.SUBMITTED,
      latitude: 12.9716,
      longitude: 77.5946,
      address: null,
      wardNumber: null,
      isDuplicate: false,
      primaryComplaintId: null,
      slaDeadline: null,
      slaBreached: false,
      isEscalated: false,
      escalationLevel: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      media: [],
      statusHistory: [],
      assignments: [],
    };

    it('should retrieve complaint by ID successfully for the owner citizen', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue(sampleComplaint),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(citizenId, Role.CITIZEN);
      const res = await request(app)
        .get(`/api/v1/complaints/${validComplaintId}`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.id).toBe(validComplaintId);
      expect(mockService.getComplaintById).toHaveBeenCalledWith(validComplaintId, Role.CITIZEN);
    });

    it('should reject request without Authorization header with 401 UNAUTHORIZED', async () => {
      const res = await request(app).get(`/api/v1/complaints/${validComplaintId}`);
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('should reject invalid complaint ID format with 400 VALIDATION_ERROR', async () => {
      const token = getAccessToken(citizenId, Role.CITIZEN);
      const res = await request(app)
        .get('/api/v1/complaints/invalid-complaint-id')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });

    it('should return 404 when complaint is not found in database', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue(null),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(citizenId, Role.CITIZEN);
      const res = await request(app)
        .get(`/api/v1/complaints/${validComplaintId}`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('COMPLAINT_NOT_FOUND');
    });

    it('should return 403 when a citizen attempts to access another citizen\'s complaint', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue(sampleComplaint),
      };
      ComplaintController.setService(mockService as any);

      const otherCitizenToken = getAccessToken('usr-other-citizen', Role.CITIZEN);
      const res = await request(app)
        .get(`/api/v1/complaints/${validComplaintId}`)
        .set('Authorization', `Bearer ${otherCitizenToken}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('should return 403 when an authority attempts to access complaint from another department', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue(sampleComplaint),
      };
      ComplaintController.setService(mockService as any);

      const otherDeptAuthorityToken = getAccessToken('usr-other-auth', Role.AUTHORITY, otherDeptId);
      const res = await request(app)
        .get(`/api/v1/complaints/${validComplaintId}`)
        .set('Authorization', `Bearer ${otherDeptAuthorityToken}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('should allow authority from the matching department to access complaint', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue(sampleComplaint),
      };
      ComplaintController.setService(mockService as any);

      const matchingAuthorityToken = getAccessToken('usr-match-auth', Role.AUTHORITY, deptId);
      const res = await request(app)
        .get(`/api/v1/complaints/${validComplaintId}`)
        .set('Authorization', `Bearer ${matchingAuthorityToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.id).toBe(validComplaintId);
    });

    it('should allow admin to access any complaint regardless of department or owner', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue(sampleComplaint),
      };
      ComplaintController.setService(mockService as any);

      const adminToken = getAccessToken('usr-admin-super', Role.ADMIN);
      const res = await request(app)
        .get(`/api/v1/complaints/${validComplaintId}`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });
  });

  describe('GET /api/v1/complaints/tracking/:trackingNumber (Retrieve Complaint by Tracking Number)', () => {
    const trackingNumber = 'CF-20261124-TRACK123';
    const citizenId = 'usr-citizen-owner';
    const deptId = '65f1a2a2a2a2a2a2a2a2a2a2';
    const otherDeptId = '65f1a3a3a3a3a3a3a3a3a3a3';

    const sampleComplaint = {
      id: '65f1b1b1b1b1b1b1b1b1b1b1',
      trackingNumber,
      citizenId,
      departmentId: deptId,
      title: 'Pothole on 10th main',
      description: 'Dangerous pothole near the school zone.',
      category: 'ROAD_DAMAGE',
      severity: 'HIGH',
      status: ComplaintStatus.SUBMITTED,
      latitude: 12.9716,
      longitude: 77.5946,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      media: [],
      statusHistory: [],
      assignments: [],
    };

    it('should retrieve complaint by tracking number successfully for the owner citizen', async () => {
      const mockService = {
        getComplaintByTrackingNumber: vi.fn().mockResolvedValue(sampleComplaint),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(citizenId, Role.CITIZEN);
      const res = await request(app)
        .get(`/api/v1/complaints/tracking/${trackingNumber}`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.trackingNumber).toBe(trackingNumber);
    });

    it('should return 401 when unauthenticated', async () => {
      const res = await request(app).get(`/api/v1/complaints/tracking/${trackingNumber}`);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('should return 404 when tracking number is not found', async () => {
      const mockService = {
        getComplaintByTrackingNumber: vi.fn().mockResolvedValue(null),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(citizenId, Role.CITIZEN);
      const res = await request(app)
        .get('/api/v1/complaints/tracking/CF-20261124-99999999')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('COMPLAINT_NOT_FOUND');
    });

    it('should return 403 when a citizen attempts to view another citizen\'s complaint by tracking number', async () => {
      const mockService = {
        getComplaintByTrackingNumber: vi.fn().mockResolvedValue(sampleComplaint),
      };
      ComplaintController.setService(mockService as any);

      const otherCitizenToken = getAccessToken('usr-other-citizen', Role.CITIZEN);
      const res = await request(app)
        .get(`/api/v1/complaints/tracking/${trackingNumber}`)
        .set('Authorization', `Bearer ${otherCitizenToken}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('should allow authority from the matching department to view complaint by tracking number', async () => {
      const mockService = {
        getComplaintByTrackingNumber: vi.fn().mockResolvedValue(sampleComplaint),
      };
      ComplaintController.setService(mockService as any);

      const authorityToken = getAccessToken('usr-auth', Role.AUTHORITY, deptId);
      const res = await request(app)
        .get(`/api/v1/complaints/tracking/${trackingNumber}`)
        .set('Authorization', `Bearer ${authorityToken}`);

      expect(res.status).toBe(200);
      expect(res.body.data.trackingNumber).toBe(trackingNumber);
    });

    it('should return 403 when authority from another department attempts to view complaint by tracking number', async () => {
      const mockService = {
        getComplaintByTrackingNumber: vi.fn().mockResolvedValue(sampleComplaint),
      };
      ComplaintController.setService(mockService as any);

      const otherAuthorityToken = getAccessToken('usr-auth-other', Role.AUTHORITY, otherDeptId);
      const res = await request(app)
        .get(`/api/v1/complaints/tracking/${trackingNumber}`)
        .set('Authorization', `Bearer ${otherAuthorityToken}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('should allow tracking lookups within rate limit and set standard rate limit headers', async () => {
      const mockService = {
        getComplaintByTrackingNumber: vi.fn().mockResolvedValue(sampleComplaint),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(citizenId, Role.CITIZEN);
      const testIp = '198.51.100.201';

      const res = await request(app)
        .get(`/api/v1/complaints/tracking/${trackingNumber}`)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Forwarded-For', testIp);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.headers['ratelimit-limit']).toBe('30');
      expect(res.headers['ratelimit-remaining']).toBeDefined();
    });

    it('should return 429 TOO_MANY_REQUESTS when tracking lookup rate limit is exceeded', async () => {
      const mockService = {
        getComplaintByTrackingNumber: vi.fn().mockResolvedValue(sampleComplaint),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(citizenId, Role.CITIZEN);
      const testIp = '198.51.100.202';

      let lastRes: any;
      for (let i = 0; i < 31; i++) {
        lastRes = await request(app)
          .get(`/api/v1/complaints/tracking/${trackingNumber}`)
          .set('Authorization', `Bearer ${token}`)
          .set('X-Forwarded-For', testIp);
        if (lastRes.status === 429) break;
      }

      expect(lastRes.status).toBe(429);
      expect(lastRes.body.success).toBe(false);
      expect(lastRes.body.error.code).toBe('TOO_MANY_REQUESTS');
      expect(lastRes.body.error.message).toContain('Too many tracking lookup requests');
    });

    it('should not affect unrelated complaint endpoints when tracking rate limit is exceeded for an IP', async () => {
      const mockService = {
        getComplaintByTrackingNumber: vi.fn().mockResolvedValue(sampleComplaint),
        getComplaintById: vi.fn().mockResolvedValue(sampleComplaint),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(citizenId, Role.CITIZEN);
      const testIp = '198.51.100.202'; // Already rate-limited on tracking lookup

      // Direct lookup by ID must remain unaffected
      const idRes = await request(app)
        .get(`/api/v1/complaints/${sampleComplaint.id}`)
        .set('Authorization', `Bearer ${token}`)
        .set('X-Forwarded-For', testIp);

      expect(idRes.status).toBe(200);
      expect(idRes.body.success).toBe(true);
      expect(idRes.body.data.id).toBe(sampleComplaint.id);
    });
  });

  describe('GET /api/v1/complaints/citizen/me (List Citizen Complaints)', () => {
    const citizenId = 'usr-citizen-me';

    it('should list complaints submitted by the authenticated citizen with pagination metadata', async () => {
      const mockComplaints = [
        {
          id: '65f1b1b1b1b1b1b1b1b1b1b1',
          trackingNumber: 'CF-20261124-CITIZEN1',
          citizenId,
          title: 'Issue 1',
          category: 'GARBAGE',
          status: ComplaintStatus.SUBMITTED,
        },
      ];

      const mockService = {
        listCitizenComplaints: vi.fn().mockResolvedValue({
          complaints: mockComplaints,
          total: 1,
          page: 1,
          limit: 10,
        }),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(citizenId, Role.CITIZEN);
      const res = await request(app)
        .get('/api/v1/complaints/citizen/me?page=1&limit=10')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.meta).toMatchObject({
        page: 1,
        limit: 10,
        total: 1,
        totalPages: 1,
      });
      expect(mockService.listCitizenComplaints).toHaveBeenCalledWith(citizenId, {
        page: 1,
        limit: 10,
        status: undefined,
      });
    });

    it('should strictly use authenticated JWT citizenId even if arbitrary citizenId is passed in query', async () => {
      const mockService = {
        listCitizenComplaints: vi.fn().mockResolvedValue({
          complaints: [],
          total: 0,
          page: 1,
          limit: 10,
        }),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken(citizenId, Role.CITIZEN);
      const res = await request(app)
        .get('/api/v1/complaints/citizen/me?citizenId=victim-citizen-id')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(mockService.listCitizenComplaints).toHaveBeenCalledWith(citizenId, expect.anything());
    });

    it('should reject non-citizen role (e.g. WORKER) with 403 FORBIDDEN', async () => {
      const workerToken = getAccessToken('usr-worker', Role.WORKER);
      const res = await request(app)
        .get('/api/v1/complaints/citizen/me')
        .set('Authorization', `Bearer ${workerToken}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('should reject unauthenticated request with 401 UNAUTHORIZED', async () => {
      const res = await request(app).get('/api/v1/complaints/citizen/me');
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });
  });

  describe('GET /api/v1/complaints/department/:departmentId (List Department Complaints)', () => {
    const deptId = '65f1a2a2a2a2a2a2a2a2a2a2';
    const otherDeptId = '65f1a3a3a3a3a3a3a3a3a3a3';

    it('should list department complaints for authorized department authority', async () => {
      const mockService = {
        listDepartmentComplaints: vi.fn().mockResolvedValue({
          complaints: [
            {
              id: '65f1b1b1b1b1b1b1b1b1b1b1',
              trackingNumber: 'CF-20261124-DEPT1',
              departmentId: deptId,
              status: ComplaintStatus.ASSIGNED,
            },
          ],
          total: 1,
          page: 1,
          limit: 10,
        }),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken('usr-dept-auth', Role.AUTHORITY, deptId);
      const res = await request(app)
        .get(`/api/v1/complaints/department/${deptId}?page=1&limit=10`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toHaveLength(1);
      expect(mockService.listDepartmentComplaints).toHaveBeenCalledWith(deptId, {
        page: 1,
        limit: 10,
        status: undefined,
      });
    });

    it('should return 403 when authority attempts to view complaints for another department', async () => {
      const token = getAccessToken('usr-other-auth', Role.AUTHORITY, otherDeptId);
      const res = await request(app)
        .get(`/api/v1/complaints/department/${deptId}`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('should allow admin to list complaints for any department', async () => {
      const mockService = {
        listDepartmentComplaints: vi.fn().mockResolvedValue({
          complaints: [],
          total: 0,
          page: 1,
          limit: 10,
        }),
      };
      ComplaintController.setService(mockService as any);

      const adminToken = getAccessToken('usr-admin', Role.ADMIN);
      const res = await request(app)
        .get(`/api/v1/complaints/department/${deptId}`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it('should reject citizen access to department complaints with 403 FORBIDDEN', async () => {
      const citizenToken = getAccessToken('usr-citizen', Role.CITIZEN);
      const res = await request(app)
        .get(`/api/v1/complaints/department/${deptId}`)
        .set('Authorization', `Bearer ${citizenToken}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('should reject invalid departmentId format with 400 VALIDATION_ERROR', async () => {
      const adminToken = getAccessToken('usr-admin', Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/complaints/department/invalid-dept-id')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });

  describe('PATCH /api/v1/complaints/:id/status (Update Complaint Status)', () => {
    const validComplaintId = '65f1b1b1b1b1b1b1b1b1b1b1';
    const deptId = '65f1a2a2a2a2a2a2a2a2a2a2';
    const otherDeptId = '65f1a3a3a3a3a3a3a3a3a3a3';

    it('should update complaint status successfully by authorized authority', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: deptId,
          status: ComplaintStatus.PENDING_REVIEW,
        }),
        updateComplaintStatus: vi.fn().mockResolvedValue({
          id: validComplaintId,
          status: ComplaintStatus.IN_PROGRESS,
        }),
      };
      ComplaintController.setService(mockService as any);

      const authUserId = 'usr-auth-1';
      const token = getAccessToken(authUserId, Role.AUTHORITY, deptId);
      const res = await request(app)
        .patch(`/api/v1/complaints/${validComplaintId}/status`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          status: ComplaintStatus.IN_PROGRESS,
          comment: 'Work has begun on site',
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe(ComplaintStatus.IN_PROGRESS);
      expect(mockService.updateComplaintStatus).toHaveBeenCalledWith(
        validComplaintId,
        ComplaintStatus.IN_PROGRESS,
        {
          actorId: authUserId,
          actorRole: Role.AUTHORITY,
          actorDepartmentId: deptId,
          comment: 'Work has begun on site',
        }
      );
    });

    it('should reject invalid status transition with 400 when service throws ValidationError', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: deptId,
          status: ComplaintStatus.RESOLVED,
        }),
        updateComplaintStatus: vi.fn().mockRejectedValue(
          new ValidationError('Invalid status transition from RESOLVED to SUBMITTED')
        ),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken('usr-auth-1', Role.AUTHORITY, deptId);
      const res = await request(app)
        .patch(`/api/v1/complaints/${validComplaintId}/status`)
        .set('Authorization', `Bearer ${token}`)
        .send({ status: ComplaintStatus.SUBMITTED });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('should return 409 CONCURRENT_STATUS_MODIFICATION on optimistic concurrency conflict', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: deptId,
          status: ComplaintStatus.PENDING_REVIEW,
        }),
        updateComplaintStatus: vi.fn().mockRejectedValue(
          new ConflictError(
            'Complaint status has been concurrently modified. Please refresh and retry.',
            'CONCURRENT_STATUS_MODIFICATION'
          )
        ),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken('usr-auth-1', Role.AUTHORITY, deptId);
      const res = await request(app)
        .patch(`/api/v1/complaints/${validComplaintId}/status`)
        .set('Authorization', `Bearer ${token}`)
        .send({ status: ComplaintStatus.IN_PROGRESS });

      expect(res.status).toBe(409);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('CONCURRENT_STATUS_MODIFICATION');
    });

    it('should return 403 when authority attempts to update complaint belonging to another department', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: deptId,
          status: ComplaintStatus.PENDING_REVIEW,
        }),
      };
      ComplaintController.setService(mockService as any);

      const otherAuthToken = getAccessToken('usr-other-auth', Role.AUTHORITY, otherDeptId);
      const res = await request(app)
        .patch(`/api/v1/complaints/${validComplaintId}/status`)
        .set('Authorization', `Bearer ${otherAuthToken}`)
        .send({ status: ComplaintStatus.IN_PROGRESS });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('should reject status update from CITIZEN role with 403 FORBIDDEN', async () => {
      const citizenToken = getAccessToken('usr-citizen', Role.CITIZEN);
      const res = await request(app)
        .patch(`/api/v1/complaints/${validComplaintId}/status`)
        .set('Authorization', `Bearer ${citizenToken}`)
        .send({ status: ComplaintStatus.IN_PROGRESS });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });
  });

  describe('POST /api/v1/complaints/:id/assign (Assign Worker)', () => {
    const validComplaintId = '65f1b1b1b1b1b1b1b1b1b1b1';
    const workerId = '65f1c1c1c1c1c1c1c1c1c1c1';
    const deptId = '65f1a2a2a2a2a2a2a2a2a2a2';
    const otherDeptId = '65f1a3a3a3a3a3a3a3a3a3a3';

    it('should assign worker successfully by authorized authority', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: deptId,
          status: ComplaintStatus.PENDING_REVIEW,
        }),
        assignComplaint: vi.fn().mockResolvedValue({
          id: validComplaintId,
          status: ComplaintStatus.ASSIGNED,
          departmentId: deptId,
        }),
      };
      ComplaintController.setService(mockService as any);

      const authUserId = 'usr-auth-assign';
      const token = getAccessToken(authUserId, Role.AUTHORITY, deptId);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/assign`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          workerId,
          departmentId: deptId,
          notes: 'Urgent pothole repair',
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe(ComplaintStatus.ASSIGNED);
      expect(mockService.assignComplaint).toHaveBeenCalledWith(validComplaintId, {
        workerId,
        assignedById: authUserId,
        departmentId: deptId,
        notes: 'Urgent pothole repair',
      });
    });

    it('should reject worker assignment when department is missing with 400 DEPARTMENT_REQUIRED_FOR_ASSIGNMENT', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: null,
          status: ComplaintStatus.PENDING_REVIEW,
        }),
        assignComplaint: vi.fn().mockRejectedValue(
          new ValidationError(
            'A target department is mandatory when assigning a complaint. Provide departmentId in assignment or assign to complaint first.',
            'DEPARTMENT_REQUIRED_FOR_ASSIGNMENT'
          )
        ),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken('usr-admin', Role.ADMIN);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/assign`)
        .set('Authorization', `Bearer ${token}`)
        .send({ workerId });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('DEPARTMENT_REQUIRED_FOR_ASSIGNMENT');
    });

    it('should reject assignment from CITIZEN role with 403 FORBIDDEN', async () => {
      const citizenToken = getAccessToken('usr-citizen', Role.CITIZEN);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/assign`)
        .set('Authorization', `Bearer ${citizenToken}`)
        .send({ workerId });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('should reject assignment when authority belongs to another department with 403 FORBIDDEN', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: deptId,
          status: ComplaintStatus.PENDING_REVIEW,
        }),
      };
      ComplaintController.setService(mockService as any);

      const otherAuthToken = getAccessToken('usr-other-auth', Role.AUTHORITY, otherDeptId);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/assign`)
        .set('Authorization', `Bearer ${otherAuthToken}`)
        .send({ workerId, departmentId: deptId });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });
  });

  describe('POST /api/v1/complaints/:id/duplicate (Mark Complaint as Duplicate)', () => {
    const validComplaintId = '65f1b1b1b1b1b1b1b1b1b1b1';
    const primaryComplaintId = '65f1d1d1d1d1d1d1d1d1d1d1';
    const deptId = '65f1a2a2a2a2a2a2a2a2a2a2';
    const otherDeptId = '65f1a3a3a3a3a3a3a3a3a3a3';

    it('should mark complaint as duplicate successfully by authorized authority', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: deptId,
          status: ComplaintStatus.PENDING_REVIEW,
        }),
        markAsDuplicate: vi.fn().mockResolvedValue({
          id: validComplaintId,
          isDuplicate: true,
          primaryComplaintId,
          status: ComplaintStatus.REJECTED,
        }),
      };
      ComplaintController.setService(mockService as any);

      const authUserId = 'usr-auth-dup';
      const token = getAccessToken(authUserId, Role.AUTHORITY, deptId);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/duplicate`)
        .set('Authorization', `Bearer ${token}`)
        .send({ primaryComplaintId });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.isDuplicate).toBe(true);
      expect(res.body.data.primaryComplaintId).toBe(primaryComplaintId);
      expect(res.body.data.status).toBe(ComplaintStatus.REJECTED);
      expect(mockService.markAsDuplicate).toHaveBeenCalledWith(
        validComplaintId,
        primaryComplaintId,
        {
          actorId: authUserId,
          actorRole: Role.AUTHORITY,
          actorDepartmentId: deptId,
        }
      );
    });

    it('should reject duplicate chaining with 400 DUPLICATE_CHAINING_NOT_ALLOWED', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: deptId,
          status: ComplaintStatus.PENDING_REVIEW,
        }),
        markAsDuplicate: vi.fn().mockRejectedValue(
          new ValidationError(
            'Cannot link to a primary complaint that is already marked as a duplicate',
            'DUPLICATE_CHAINING_NOT_ALLOWED'
          )
        ),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken('usr-auth', Role.AUTHORITY, deptId);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/duplicate`)
        .set('Authorization', `Bearer ${token}`)
        .send({ primaryComplaintId });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('DUPLICATE_CHAINING_NOT_ALLOWED');
    });

    it('should return 409 CONCURRENT_PRIMARY_MODIFICATION on concurrent duplicate conflict', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: deptId,
          status: ComplaintStatus.PENDING_REVIEW,
        }),
        markAsDuplicate: vi.fn().mockRejectedValue(
          new ConflictError(
            'Primary complaint has been concurrently modified or marked as a duplicate.',
            'CONCURRENT_PRIMARY_MODIFICATION'
          )
        ),
      };
      ComplaintController.setService(mockService as any);

      const token = getAccessToken('usr-auth', Role.AUTHORITY, deptId);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/duplicate`)
        .set('Authorization', `Bearer ${token}`)
        .send({ primaryComplaintId });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('CONCURRENT_PRIMARY_MODIFICATION');
    });

    it('should reject duplicate marking from CITIZEN role with 403 FORBIDDEN', async () => {
      const citizenToken = getAccessToken('usr-citizen', Role.CITIZEN);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/duplicate`)
        .set('Authorization', `Bearer ${citizenToken}`)
        .send({ primaryComplaintId });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('should return 403 when authority attempts duplicate marking on another department\'s complaint', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: deptId,
          status: ComplaintStatus.PENDING_REVIEW,
        }),
      };
      ComplaintController.setService(mockService as any);

      const otherAuthToken = getAccessToken('usr-other-auth', Role.AUTHORITY, otherDeptId);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/duplicate`)
        .set('Authorization', `Bearer ${otherAuthToken}`)
        .send({ primaryComplaintId });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });
  });

  describe('M4A Hardening — Security & Authorization Regressions', () => {
    const validComplaintId = '65f1b1b1b1b1b1b1b1b1b1b1';
    const deptId = '65f1a2a2a2a2a2a2a2a2a2a2';
    const otherDeptId = '65f1a3a3a3a3a3a3a3a3a3a3';
    const workerAId = '65f1w1w1w1w1w1w1w1w1w1w1';
    const workerBId = '65f1w2w2w2w2w2w2w2w2w2w2';
    const primaryId = '65f1d1d1d1d1d1d1d1d1d1d1';
    const trackingNum = 'CF-20261124-ABCDEFGH';

    // 1. Worker A cannot update Worker B's complaint
    it('1. should return 403 when Worker A attempts to update status on a complaint assigned to Worker B', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: deptId,
          status: ComplaintStatus.ASSIGNED,
          assignments: [
            { workerId: workerBId, isActive: true },
          ],
        }),
      };
      ComplaintController.setService(mockService as any);

      const workerAToken = getAccessToken(workerAId, Role.WORKER, deptId);
      const res = await request(app)
        .patch(`/api/v1/complaints/${validComplaintId}/status`)
        .set('Authorization', `Bearer ${workerAToken}`)
        .send({ status: ComplaintStatus.IN_PROGRESS });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    // 2. Worker cannot update an unassigned complaint
    it('2. should return 403 when a worker attempts to update status on an unassigned complaint', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: deptId,
          status: ComplaintStatus.PENDING_REVIEW,
          assignments: [],
        }),
      };
      ComplaintController.setService(mockService as any);

      const workerToken = getAccessToken(workerAId, Role.WORKER, deptId);
      const res = await request(app)
        .patch(`/api/v1/complaints/${validComplaintId}/status`)
        .set('Authorization', `Bearer ${workerToken}`)
        .send({ status: ComplaintStatus.IN_PROGRESS });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    // 3. Worker cannot update a complaint with an inactive assignment
    it('3. should return 403 when a worker attempts to update status with an inactive/superseded assignment', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: deptId,
          status: ComplaintStatus.ASSIGNED,
          assignments: [
            { workerId: workerAId, isActive: false },
          ],
        }),
      };
      ComplaintController.setService(mockService as any);

      const workerToken = getAccessToken(workerAId, Role.WORKER, deptId);
      const res = await request(app)
        .patch(`/api/v1/complaints/${validComplaintId}/status`)
        .set('Authorization', `Bearer ${workerToken}`)
        .send({ status: ComplaintStatus.IN_PROGRESS });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    // 4. Worker cannot read an unassigned complaint in their department
    it('4. should return 403 when a worker attempts to read an unassigned complaint in their department', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: deptId,
          assignments: [],
        }),
      };
      ComplaintController.setService(mockService as any);

      const workerToken = getAccessToken(workerAId, Role.WORKER, deptId);
      const res = await request(app)
        .get(`/api/v1/complaints/${validComplaintId}`)
        .set('Authorization', `Bearer ${workerToken}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    // 5. Worker cannot read another worker's complaint by ID
    it('5. should return 403 when a worker attempts to read a complaint assigned to another worker by ID', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: deptId,
          assignments: [
            { workerId: workerBId, isActive: true },
          ],
        }),
      };
      ComplaintController.setService(mockService as any);

      const workerToken = getAccessToken(workerAId, Role.WORKER, deptId);
      const res = await request(app)
        .get(`/api/v1/complaints/${validComplaintId}`)
        .set('Authorization', `Bearer ${workerToken}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    // 6. Worker cannot read another worker's complaint by tracking number
    it('6. should return 403 when a worker attempts to read a complaint assigned to another worker by tracking number', async () => {
      const mockService = {
        getComplaintByTrackingNumber: vi.fn().mockResolvedValue({
          id: validComplaintId,
          trackingNumber: trackingNum,
          departmentId: deptId,
          assignments: [
            { workerId: workerBId, isActive: true },
          ],
        }),
      };
      ComplaintController.setService(mockService as any);

      const workerToken = getAccessToken(workerAId, Role.WORKER, deptId);
      const res = await request(app)
        .get(`/api/v1/complaints/tracking/${trackingNum}`)
        .set('Authorization', `Bearer ${workerToken}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    // 7. Worker cannot access another department's complaint
    it('7. should return 403 when a worker attempts to access another department\'s complaint even if assigned', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: otherDeptId,
          assignments: [
            { workerId: workerAId, isActive: true },
          ],
        }),
      };
      ComplaintController.setService(mockService as any);

      const workerToken = getAccessToken(workerAId, Role.WORKER, deptId);
      const res = await request(app)
        .get(`/api/v1/complaints/${validComplaintId}`)
        .set('Authorization', `Bearer ${workerToken}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    // 8. Authority cannot access a department-less complaint
    it('8. should return 403 when an authority attempts to read a department-less complaint by ID or tracking', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: null,
        }),
        getComplaintByTrackingNumber: vi.fn().mockResolvedValue({
          id: validComplaintId,
          trackingNumber: trackingNum,
          departmentId: null,
        }),
      };
      ComplaintController.setService(mockService as any);

      const authToken = getAccessToken('usr-auth', Role.AUTHORITY, deptId);
      const resId = await request(app)
        .get(`/api/v1/complaints/${validComplaintId}`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(resId.status).toBe(403);
      expect(resId.body.error.code).toBe('FORBIDDEN');

      const resTrack = await request(app)
        .get(`/api/v1/complaints/tracking/${trackingNum}`)
        .set('Authorization', `Bearer ${authToken}`);
      expect(resTrack.status).toBe(403);
      expect(resTrack.body.error.code).toBe('FORBIDDEN');
    });

    // 9. Authority cannot update a department-less complaint
    it('9. should return 403 when an authority attempts to update a department-less complaint', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          departmentId: null,
          status: ComplaintStatus.SUBMITTED,
        }),
      };
      ComplaintController.setService(mockService as any);

      const authToken = getAccessToken('usr-auth', Role.AUTHORITY, deptId);
      const res = await request(app)
        .patch(`/api/v1/complaints/${validComplaintId}/status`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({ status: ComplaintStatus.PENDING_REVIEW });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    // 10. Authority cannot mark a department-less complaint as duplicate
    it('10. should return 403 when an authority attempts to mark a department-less complaint as duplicate', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockImplementation((id: string) => {
          if (id === validComplaintId) {
            return Promise.resolve({ id: validComplaintId, departmentId: null });
          }
          return Promise.resolve({ id: primaryId, departmentId: deptId });
        }),
      };
      ComplaintController.setService(mockService as any);

      const authToken = getAccessToken('usr-auth', Role.AUTHORITY, deptId);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/duplicate`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({ primaryComplaintId: primaryId });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    // 11. Authority cannot link a complaint to a primary complaint in another department
    it('11. should return 403 when an authority attempts to link duplicate to primary in another department', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockImplementation((id: string) => {
          if (id === validComplaintId) {
            return Promise.resolve({ id: validComplaintId, departmentId: deptId });
          }
          return Promise.resolve({ id: primaryId, departmentId: otherDeptId });
        }),
      };
      ComplaintController.setService(mockService as any);

      const authToken = getAccessToken('usr-auth', Role.AUTHORITY, deptId);
      const res = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/duplicate`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({ primaryComplaintId: primaryId });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    // 12. Admin retains intended cross-department permissions
    it('12. should allow admin to read, update, and mark cross-department duplicates', async () => {
      const mockService = {
        getComplaintById: vi.fn().mockImplementation((id: string) => {
          return Promise.resolve({
            id,
            departmentId: id === validComplaintId ? deptId : otherDeptId,
            status: ComplaintStatus.ASSIGNED,
          });
        }),
        updateComplaintStatus: vi.fn().mockResolvedValue({ id: validComplaintId, status: ComplaintStatus.IN_PROGRESS }),
        markAsDuplicate: vi.fn().mockResolvedValue({ id: validComplaintId, isDuplicate: true }),
      };
      ComplaintController.setService(mockService as any);

      const adminToken = getAccessToken('usr-admin', Role.ADMIN);

      // Read unrouted or other department complaint
      const readRes = await request(app)
        .get(`/api/v1/complaints/${validComplaintId}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(readRes.status).toBe(200);

      // Update status
      const updateRes = await request(app)
        .patch(`/api/v1/complaints/${validComplaintId}/status`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ status: ComplaintStatus.IN_PROGRESS });
      expect(updateRes.status).toBe(200);

      // Mark duplicate cross-department
      const dupRes = await request(app)
        .post(`/api/v1/complaints/${validComplaintId}/duplicate`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ primaryComplaintId: primaryId });
      expect(dupRes.status).toBe(200);
    });

    // 13. Citizen ownership restrictions remain intact
    it('13. should allow citizen to view own complaint but reject access to another citizen complaint', async () => {
      const ownCitizenId = 'usr-citizen-owner';
      const mockService = {
        getComplaintById: vi.fn().mockResolvedValue({
          id: validComplaintId,
          citizenId: ownCitizenId,
        }),
      };
      ComplaintController.setService(mockService as any);

      const ownerToken = getAccessToken(ownCitizenId, Role.CITIZEN);
      const otherToken = getAccessToken('usr-other-citizen', Role.CITIZEN);

      const ownRes = await request(app)
        .get(`/api/v1/complaints/${validComplaintId}`)
        .set('Authorization', `Bearer ${ownerToken}`);
      expect(ownRes.status).toBe(200);

      const otherRes = await request(app)
        .get(`/api/v1/complaints/${validComplaintId}`)
        .set('Authorization', `Bearer ${otherToken}`);
      expect(otherRes.status).toBe(403);
      expect(otherRes.body.error.code).toBe('FORBIDDEN');
    });

    // 14. Inactive user access is rejected by requireActiveUser
    it('14. should reject deactivated user with 403 ACCOUNT_DEACTIVATED via requireActiveUser', async () => {
      const inactiveUserId = '65f1a9a9a9a9a9a9a9a9a9a9';
      vi.mocked(UserModel.findById).mockReturnValue({
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue({ _id: inactiveUserId, isActive: false }),
        }),
      } as any);

      const token = getAccessToken(inactiveUserId, Role.CITIZEN);
      const res = await request(app)
        .get('/api/v1/complaints/citizen/me')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ACCOUNT_DEACTIVATED');
    });

    // 15. Tracking number validation rejects malformed values
    it('15. should reject tracking numbers with invalid format or illegal characters', async () => {
      const token = getAccessToken('usr-citizen', Role.CITIZEN);

      // Invalid prefix
      const res1 = await request(app)
        .get('/api/v1/complaints/tracking/XX-20261124-ABCDEFGH')
        .set('Authorization', `Bearer ${token}`);
      expect(res1.status).toBe(400);
      expect(res1.body.error.code).toBe('VALIDATION_ERROR');

      // Invalid date segment length
      const res2 = await request(app)
        .get('/api/v1/complaints/tracking/CF-202611-ABCDEFGH')
        .set('Authorization', `Bearer ${token}`);
      expect(res2.status).toBe(400);
      expect(res2.body.error.code).toBe('VALIDATION_ERROR');

      // Illegal characters (I, L, O, U)
      const res3 = await request(app)
        .get('/api/v1/complaints/tracking/CF-20261124-ABCDEILU')
        .set('Authorization', `Bearer ${token}`);
      expect(res3.status).toBe(400);
      expect(res3.body.error.code).toBe('VALIDATION_ERROR');

      // Invalid suffix length (too short)
      const res4 = await request(app)
        .get('/api/v1/complaints/tracking/CF-20261124-SHORT')
        .set('Authorization', `Bearer ${token}`);
      expect(res4.status).toBe(400);
      expect(res4.body.error.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('GET /api/v1/complaints (Admin Global Overview & Advanced Filtering — M4B Phase 3)', () => {
    const adminId = 'usr-admin-global';
    const citizenId = 'usr-citizen-filter';
    const deptId = '65f1a2a2a2a2a2a2a2a2a2a2';

    it('1. should allow ADMIN to list global complaints with pagination metadata', async () => {
      const mockComplaints = [
        {
          id: '65f1b1b1b1b1b1b1b1b1b1b1',
          trackingNumber: 'CF-20261124-GLOBAL1',
          citizenId: 'usr-1',
          departmentId: deptId,
          title: 'Global Pothole',
          category: ComplaintCategory.ROAD_DAMAGE,
          severity: SeverityLevel.HIGH,
          status: ComplaintStatus.SUBMITTED,
        },
        {
          id: '65f1b1b1b1b1b1b1b1b1b1b2',
          trackingNumber: 'CF-20261124-GLOBAL2',
          citizenId: 'usr-2',
          departmentId: null,
          title: 'Unrouted Waste Dump',
          category: ComplaintCategory.GARBAGE,
          severity: SeverityLevel.MEDIUM,
          status: ComplaintStatus.SUBMITTED,
        },
      ];

      const mockService = {
        listAllComplaints: vi.fn().mockResolvedValue({
          complaints: mockComplaints,
          total: 2,
          page: 1,
          limit: 10,
        }),
      };
      ComplaintController.setService(mockService as any);

      const adminToken = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/complaints?page=1&limit=10')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toHaveLength(2);
      expect(res.body.meta).toMatchObject({
        page: 1,
        limit: 10,
        total: 2,
        totalPages: 1,
      });
      expect(mockService.listAllComplaints).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, limit: 10 })
      );
    });

    it('2. should reject non-admin roles: CITIZEN with 403 FORBIDDEN', async () => {
      const token = getAccessToken('usr-citizen', Role.CITIZEN);
      const res = await request(app)
        .get('/api/v1/complaints')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('3. should reject non-admin roles: WORKER with 403 FORBIDDEN', async () => {
      const token = getAccessToken('usr-worker', Role.WORKER, deptId);
      const res = await request(app)
        .get('/api/v1/complaints')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('4. should reject non-admin roles: AUTHORITY with 403 FORBIDDEN', async () => {
      const token = getAccessToken('usr-auth', Role.AUTHORITY, deptId);
      const res = await request(app)
        .get('/api/v1/complaints')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });

    it('5. should reject unauthenticated requests with 401 UNAUTHORIZED', async () => {
      const res = await request(app).get('/api/v1/complaints');
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('6. should reject deactivated admin account with 403 ACCOUNT_DEACTIVATED', async () => {
      const inactiveAdminId = new mongoose.Types.ObjectId().toString();
      vi.mocked(UserModel.findById).mockReturnValue({
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue({ _id: inactiveAdminId, isActive: false }),
        }),
      } as any);

      const token = getAccessToken(inactiveAdminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/complaints')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ACCOUNT_DEACTIVATED');
    });

    it('7. should support unrouted complaints filter (?unrouted=true)', async () => {
      const mockService = {
        listAllComplaints: vi.fn().mockResolvedValue({
          complaints: [],
          total: 0,
          page: 1,
          limit: 10,
        }),
      };
      ComplaintController.setService(mockService as any);

      const adminToken = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/complaints?unrouted=true')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(mockService.listAllComplaints).toHaveBeenCalledWith(
        expect.objectContaining({ unrouted: true })
      );
    });

    it('8. should support specific departmentId filter (?departmentId=...)', async () => {
      const mockService = {
        listAllComplaints: vi.fn().mockResolvedValue({
          complaints: [],
          total: 0,
          page: 1,
          limit: 10,
        }),
      };
      ComplaintController.setService(mockService as any);

      const adminToken = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get(`/api/v1/complaints?departmentId=${deptId}`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(mockService.listAllComplaints).toHaveBeenCalledWith(
        expect.objectContaining({ departmentId: deptId })
      );
    });

    it('9. should support category filter (?category=ROAD_DAMAGE)', async () => {
      const mockService = {
        listAllComplaints: vi.fn().mockResolvedValue({
          complaints: [],
          total: 0,
          page: 1,
          limit: 10,
        }),
      };
      ComplaintController.setService(mockService as any);

      const adminToken = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/complaints?category=ROAD_DAMAGE')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(mockService.listAllComplaints).toHaveBeenCalledWith(
        expect.objectContaining({ category: ComplaintCategory.ROAD_DAMAGE })
      );
    });

    it('10. should support severity filter (?severity=CRITICAL)', async () => {
      const mockService = {
        listAllComplaints: vi.fn().mockResolvedValue({
          complaints: [],
          total: 0,
          page: 1,
          limit: 10,
        }),
      };
      ComplaintController.setService(mockService as any);

      const adminToken = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/complaints?severity=CRITICAL')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(mockService.listAllComplaints).toHaveBeenCalledWith(
        expect.objectContaining({ severity: SeverityLevel.CRITICAL })
      );
    });

    it('11. should support status filter (?status=ASSIGNED)', async () => {
      const mockService = {
        listAllComplaints: vi.fn().mockResolvedValue({
          complaints: [],
          total: 0,
          page: 1,
          limit: 10,
        }),
      };
      ComplaintController.setService(mockService as any);

      const adminToken = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/complaints?status=ASSIGNED')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(mockService.listAllComplaints).toHaveBeenCalledWith(
        expect.objectContaining({ status: ComplaintStatus.ASSIGNED })
      );
    });

    it('12. should support valid date range filtering (?from=2026-01-01&to=2026-01-31)', async () => {
      const mockService = {
        listAllComplaints: vi.fn().mockResolvedValue({
          complaints: [],
          total: 0,
          page: 1,
          limit: 10,
        }),
      };
      ComplaintController.setService(mockService as any);

      const adminToken = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/complaints?from=2026-01-01&to=2026-01-31')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(mockService.listAllComplaints).toHaveBeenCalledWith(
        expect.objectContaining({ from: '2026-01-01', to: '2026-01-31' })
      );
    });

    it('13. should reject invalid date range where from is later than to with 400 VALIDATION_ERROR', async () => {
      const adminToken = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/complaints?from=2026-02-01&to=2026-01-01')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('14. should reject malformed date strings with 400 VALIDATION_ERROR', async () => {
      const adminToken = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/complaints?from=not-a-valid-date')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('15. should reject invalid enum values with 400 VALIDATION_ERROR', async () => {
      const adminToken = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/complaints?category=NON_EXISTENT_CATEGORY')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('16. should support keyword search across complaint text fields', async () => {
      const mockService = {
        listAllComplaints: vi.fn().mockResolvedValue({
          complaints: [],
          total: 0,
          page: 1,
          limit: 10,
        }),
      };
      ComplaintController.setService(mockService as any);

      const adminToken = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/complaints?search=water%20leak')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(mockService.listAllComplaints).toHaveBeenCalledWith(
        expect.objectContaining({ search: 'water leak' })
      );
    });

    it('17. should reject limit exceeding maximum (100) with 400 VALIDATION_ERROR', async () => {
      const adminToken = getAccessToken(adminId, Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/complaints?limit=101')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('18. should support advanced filtering on GET /citizen/me while preserving ownership', async () => {
      const mockService = {
        listCitizenComplaints: vi.fn().mockResolvedValue({
          complaints: [],
          total: 0,
          page: 1,
          limit: 10,
        }),
      };
      ComplaintController.setService(mockService as any);

      const citizenToken = getAccessToken(citizenId, Role.CITIZEN);
      const res = await request(app)
        .get('/api/v1/complaints/citizen/me?category=GARBAGE&severity=LOW&search=overflow')
        .set('Authorization', `Bearer ${citizenToken}`);

      expect(res.status).toBe(200);
      expect(mockService.listCitizenComplaints).toHaveBeenCalledWith(
        citizenId,
        expect.objectContaining({
          category: ComplaintCategory.GARBAGE,
          severity: SeverityLevel.LOW,
          search: 'overflow',
        })
      );
    });

    it('19. should support advanced filtering on GET /department/:departmentId while preserving department isolation', async () => {
      const mockService = {
        listDepartmentComplaints: vi.fn().mockResolvedValue({
          complaints: [],
          total: 0,
          page: 1,
          limit: 10,
        }),
      };
      ComplaintController.setService(mockService as any);

      const authDeptToken = getAccessToken('usr-dept-head', Role.AUTHORITY, deptId);
      const res = await request(app)
        .get(`/api/v1/complaints/department/${deptId}?category=DRAINAGE&status=ASSIGNED&search=clogged`)
        .set('Authorization', `Bearer ${authDeptToken}`);

      expect(res.status).toBe(200);
      expect(mockService.listDepartmentComplaints).toHaveBeenCalledWith(
        deptId,
        expect.objectContaining({
          category: ComplaintCategory.DRAINAGE,
          status: ComplaintStatus.ASSIGNED,
          search: 'clogged',
        })
      );
    });

    it('20. should reject impossible calendar date with 400 VALIDATION_ERROR on GET /api/v1/complaints', async () => {
      const adminToken = getAccessToken('usr-admin-m4c', Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/complaints?to=2026-02-31')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('21. should reject reversed date range with 400 VALIDATION_ERROR on GET /api/v1/complaints', async () => {
      const adminToken = getAccessToken('usr-admin-m4c', Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/complaints?from=2026-02-01&to=2026-01-31')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('22. should accept single-day date-only filter from=2026-01-31&to=2026-01-31 with 200 OK', async () => {
      const mockService = {
        listAllComplaints: vi.fn().mockResolvedValue({
          complaints: [],
          total: 0,
          page: 1,
          limit: 10,
        }),
      };
      ComplaintController.setService(mockService as any);

      const adminToken = getAccessToken('usr-admin-m4c', Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/complaints?from=2026-01-31&to=2026-01-31')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(mockService.listAllComplaints).toHaveBeenCalledWith(
        expect.objectContaining({
          from: '2026-01-31',
          to: '2026-01-31',
        })
      );
    });

    it('23. should accept full ISO timestamp with timezone offset with 200 OK', async () => {
      const mockService = {
        listAllComplaints: vi.fn().mockResolvedValue({
          complaints: [],
          total: 0,
          page: 1,
          limit: 10,
        }),
      };
      ComplaintController.setService(mockService as any);

      const adminToken = getAccessToken('usr-admin-m4c', Role.ADMIN);
      const res = await request(app)
        .get('/api/v1/complaints?to=2026-01-31T23:59:59.999%2B05:30')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(mockService.listAllComplaints).toHaveBeenCalledWith(
        expect.objectContaining({
          to: '2026-01-31T23:59:59.999+05:30',
        })
      );
    });
  });
});

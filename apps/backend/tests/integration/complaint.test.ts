import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/prisma.js';
import { Role } from '../../src/constants/roles.js';
import { TokenService } from '../../src/services/token.service.js';
import { IStorageProvider, StoredFile } from '../../src/services/storage/storage.interface.js';
import { setStorageProvider } from '../../src/services/storage/index.js';
import { ComplaintController } from '../../src/controllers/complaint.controller.js';

import mongoose from 'mongoose';
import { ComplaintModel, UserModel, AuditLogModel } from '../../src/models/index.js';

// Mock Prisma
vi.mock('../../src/config/prisma.js', () => {
  return {
    prisma: {
      $transaction: vi.fn(),
      auditLog: {
        create: vi.fn().mockResolvedValue({}),
      },
    },
  };
});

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

  const mockTx = {
    complaint: {
      create: vi.fn().mockImplementation(async ({ data }) => {
        lastCreatedComplaint = {
          id: 'cmp-test-' + Math.random().toString(36).substring(2, 9),
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        return lastCreatedComplaint;
      }),
      findUniqueOrThrow: vi.fn().mockImplementation(async ({ where }) => {
        return {
          ...lastCreatedComplaint,
          id: where.id || lastCreatedComplaint?.id,
          media: lastCreatedMedia,
        };
      }),
    },
    complaintMedia: {
      createMany: vi.fn().mockImplementation(async ({ data }) => {
        lastCreatedMedia = data.map((item: any, idx: number) => ({
          id: `med-${idx + 1}`,
          ...item,
          createdAt: new Date(),
        }));
        return { count: data.length };
      }),
    },
    complaintStatusHistory: {
      create: vi.fn().mockResolvedValue({ id: 'hist-1' }),
    },
  };

  function getAccessToken(userId: string, role: Role = Role.CITIZEN): string {
    return TokenService.generateAccessToken({
      sub: userId,
      email: `${userId}@example.com`,
      role,
      fullName: `Test ${role}`,
      departmentId: null,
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
    (prisma.$transaction as any).mockImplementation(async (cb: (tx: any) => Promise<any>) => cb(mockTx));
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
      (prisma.$transaction as any).mockRejectedValueOnce(new Error('Fatal database connection drop'));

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
});

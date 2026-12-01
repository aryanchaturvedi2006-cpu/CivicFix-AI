import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import request from 'supertest';
import { env } from '../../src/config/env.js';
import { createApp } from '../../src/app.js';
import {
  AuditLogModel,
  ComplaintModel,
  DepartmentModel,
  UpvoteModel,
  UserModel,
} from '../../src/models/index.js';
import { ComplaintCategory, ComplaintStatus, SeverityLevel } from '../../src/constants/status.js';
import { Role } from '../../src/constants/roles.js';
import { ComplaintService } from '../../src/services/complaint.service.js';
import { DuplicateDetectionService } from '../../src/services/duplicate-detection.service.js';
import { TokenService } from '../../src/services/token.service.js';
import { ConflictError } from '../../src/utils/errors.js';

describe('Real MongoDB duplicate detection integration (replica set)', () => {
  const testDbUri = env.MONGODB_URI.replace(
    /\/[a-zA-Z0-9_-]+(\?|$)/,
    '/civicfix_test_duplicate_detection$1'
  );
  const app = createApp();
  const service = new ComplaintService({
    upload: vi.fn(),
    delete: vi.fn().mockResolvedValue(true),
  } as any);

  let citizen: any;
  let admin: any;

  const actor = () => ({ id: admin._id.toString(), role: Role.ADMIN });

  async function createComplaint(options: {
    citizenId?: mongoose.Types.ObjectId;
    status?: ComplaintStatus;
    candidateIds?: mongoose.Types.ObjectId[];
    reviewStatuses?: Array<'PENDING' | 'CONFIRMED' | 'DISMISSED'>;
    duplicateReviewStatus?: 'NONE' | 'PENDING_REVIEW' | 'CONFIRMED_DUPLICATE' | 'DISMISSED';
    upvoteCount?: number;
  } = {}) {
    const candidateIds = options.candidateIds || [];
    return ComplaintModel.create({
      trackingNumber: `CF-20261202-${new mongoose.Types.ObjectId().toString().slice(-8)}`,
      citizenId: options.citizenId || citizen._id,
      title: 'Pothole near the public park',
      description: 'A deep pothole is creating a dangerous hazard for road users.',
      category: ComplaintCategory.ROAD_DAMAGE,
      severity: SeverityLevel.MEDIUM,
      status: options.status || ComplaintStatus.PENDING_REVIEW,
      latitude: 12.9716,
      longitude: 77.5946,
      duplicateReviewStatus: options.duplicateReviewStatus || 'PENDING_REVIEW',
      upvoteCount: options.upvoteCount || 0,
      ai: {
        confidence: 0.9,
        keywords: ['pothole', 'road'],
        duplicateScore: 0.8,
        modelVersion: 'mongo-integration-test',
        isProcessed: true,
        attemptedAt: new Date(),
        candidateSimilarities: candidateIds.map((candidateId, index) => ({
          candidateId,
          similarityScore: 0.8 - index / 10,
          lexicalScore: 0.8 - index / 10,
          sharedKeywords: ['pothole'],
          confidenceBand: 'HIGH',
          reviewStatus: options.reviewStatuses?.[index] || 'PENDING',
        })),
      },
    });
  }

  async function countAuditLogs(complaintId: mongoose.Types.ObjectId | string) {
    return AuditLogModel.countDocuments({
      entity: 'Complaint',
      entityId: complaintId.toString(),
    });
  }

  function citizenToken() {
    return TokenService.generateAccessToken({
      sub: citizen._id.toString(),
      email: citizen.email,
      role: Role.CITIZEN,
      fullName: citizen.fullName,
      departmentId: null,
    });
  }

  beforeAll(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }

    await mongoose.connect(testDbUri);
    if (!mongoose.connection.db) {
      throw new Error('MongoDB test connection did not expose a database handle');
    }
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    expect(hello.setName).toBeDefined();

    await ComplaintModel.syncIndexes();
    await UpvoteModel.syncIndexes();
    await UserModel.syncIndexes();
    await DepartmentModel.syncIndexes();
    await AuditLogModel.syncIndexes();
  }, 30000);

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.db?.dropDatabase();
      await mongoose.disconnect();
    }
  }, 30000);

  beforeEach(async () => {
    vi.restoreAllMocks();
    await ComplaintModel.deleteMany({});
    await UpvoteModel.deleteMany({});
    await UserModel.deleteMany({});
    await DepartmentModel.deleteMany({});
    await AuditLogModel.deleteMany({});
    citizen = await UserModel.create({
      email: 'duplicate-citizen.mongo@civicfix.org',
      fullName: 'Duplicate Test Citizen',
      passwordHash: 'mongo-test-password-hash',
      role: Role.CITIZEN,
      isActive: true,
    });
    admin = await UserModel.create({
      email: 'duplicate-admin.mongo@civicfix.org',
      fullName: 'Duplicate Test Admin',
      passwordHash: 'mongo-test-password-hash',
      role: Role.ADMIN,
      isActive: true,
    });
  });

  it('persists an individual candidate dismissal', async () => {
    const candidates = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    const complaint = await createComplaint({ candidateIds: candidates });

    await DuplicateDetectionService.dismissDuplicateSuggestions(
      complaint._id.toString(),
      { candidateId: candidates[0].toString(), reason: 'Different location' },
      actor()
    );

    const persisted = await ComplaintModel.findById(complaint._id);
    expect(persisted?.ai?.candidateSimilarities?.[0].reviewStatus).toBe('DISMISSED');
    expect(persisted?.ai?.candidateSimilarities?.[0].reviewNotes).toBe('Different location');
    expect(persisted?.ai?.candidateSimilarities?.[1].reviewStatus).toBe('PENDING');
    expect(persisted?.duplicateReviewStatus).toBe('PENDING_REVIEW');
    expect(await countAuditLogs(complaint._id)).toBe(1);
  });

  it('persists a bulk dismissal for all pending candidates', async () => {
    const candidates = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    const complaint = await createComplaint({ candidateIds: candidates });

    await DuplicateDetectionService.dismissDuplicateSuggestions(
      complaint._id.toString(),
      { reason: 'Not duplicates' },
      actor()
    );

    const persisted = await ComplaintModel.findById(complaint._id);
    expect(persisted?.ai?.candidateSimilarities?.map((candidate) => candidate.reviewStatus)).toEqual([
      'DISMISSED',
      'DISMISSED',
    ]);
    expect(persisted?.duplicateReviewStatus).toBe('DISMISSED');
    expect(await countAuditLogs(complaint._id)).toBe(1);
  });

  it('preserves both candidate states when different candidates are dismissed concurrently', async () => {
    const candidates = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    const complaint = await createComplaint({ candidateIds: candidates });

    const results = await Promise.allSettled(
      candidates.map((candidateId) =>
        DuplicateDetectionService.dismissDuplicateSuggestions(
          complaint._id.toString(),
          { candidateId: candidateId.toString() },
          actor()
        )
      )
    );

    expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
    const persisted = await ComplaintModel.findById(complaint._id);
    expect(persisted?.ai?.candidateSimilarities?.map((candidate) => candidate.reviewStatus)).toEqual([
      'DISMISSED',
      'DISMISSED',
    ]);
    expect(persisted?.duplicateReviewStatus).toBe('DISMISSED');
    expect(await countAuditLogs(complaint._id)).toBe(2);
  });

  it('allows only one concurrent dismissal of the same candidate and writes one audit log', async () => {
    const candidateId = new mongoose.Types.ObjectId();
    const complaint = await createComplaint({ candidateIds: [candidateId] });

    const results = await Promise.allSettled([
      DuplicateDetectionService.dismissDuplicateSuggestions(
        complaint._id.toString(),
        { candidateId: candidateId.toString() },
        actor()
      ),
      DuplicateDetectionService.dismissDuplicateSuggestions(
        complaint._id.toString(),
        { candidateId: candidateId.toString() },
        actor()
      ),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(ConflictError);
    const persisted = await ComplaintModel.findById(complaint._id);
    expect(persisted?.ai?.candidateSimilarities?.[0].reviewStatus).toBe('DISMISSED');
    expect(await countAuditLogs(complaint._id)).toBe(1);
  });

  it('keeps state and audit logs consistent during concurrent dismissal and duplicate confirmation', async () => {
    const primary = await createComplaint({ status: ComplaintStatus.SUBMITTED });
    const target = await createComplaint({
      candidateIds: [primary._id],
      status: ComplaintStatus.PENDING_REVIEW,
    });

    const results = await Promise.allSettled([
      DuplicateDetectionService.dismissDuplicateSuggestions(
        target._id.toString(),
        { candidateId: primary._id.toString() },
        actor()
      ),
      service.markAsDuplicate(target._id.toString(), primary._id.toString(), {
        actorId: admin._id.toString(),
        actorRole: Role.ADMIN,
      }),
    ]);

    expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
    const persisted = await ComplaintModel.findById(target._id);
    const candidateStatus = persisted?.ai?.candidateSimilarities?.[0].reviewStatus;
    if (persisted?.isDuplicate) {
      expect(persisted.duplicateReviewStatus).toBe('CONFIRMED_DUPLICATE');
      expect(candidateStatus).toBe('CONFIRMED');
    } else {
      expect(persisted?.duplicateReviewStatus).toBe('DISMISSED');
      expect(candidateStatus).toBe('DISMISSED');
    }

    const successfulTransitions = results.filter((result) => result.status === 'fulfilled').length;
    expect(await countAuditLogs(target._id)).toBe(successfulTransitions);
  });

  it('leaves complaint state, primary guard, upvotes, and audit logs unchanged after a failed mark', async () => {
    const primary = await createComplaint({ status: ComplaintStatus.SUBMITTED });
    const target = await createComplaint({
      candidateIds: [primary._id],
      status: ComplaintStatus.SUBMITTED,
    });
    const primaryVersion = primary.__v;

    await expect(
      service.markAsDuplicate(target._id.toString(), primary._id.toString(), {
        actorId: admin._id.toString(),
        actorRole: Role.ADMIN,
      })
    ).rejects.toMatchObject({ statusCode: 400 });

    const [persistedPrimary, persistedTarget] = await Promise.all([
      ComplaintModel.findById(primary._id),
      ComplaintModel.findById(target._id),
    ]);
    expect(persistedPrimary?.__v).toBe(primaryVersion);
    expect(persistedTarget?.isDuplicate).toBe(false);
    expect(persistedTarget?.status).toBe(ComplaintStatus.SUBMITTED);
    expect(await UpvoteModel.countDocuments({ complaintId: primary._id })).toBe(0);
    expect(await countAuditLogs(target._id)).toBe(0);
  });

  it('does not duplicate an existing citizen upvote when marking a complaint duplicate', async () => {
    const primary = await createComplaint({
      status: ComplaintStatus.SUBMITTED,
      upvoteCount: 1,
    });
    const target = await createComplaint({
      candidateIds: [primary._id],
      status: ComplaintStatus.PENDING_REVIEW,
    });
    await UpvoteModel.create({ complaintId: primary._id, citizenId: target.citizenId });

    await service.markAsDuplicate(target._id.toString(), primary._id.toString(), {
      actorId: admin._id.toString(),
      actorRole: Role.ADMIN,
    });

    const persistedPrimary = await ComplaintModel.findById(primary._id);
    expect(await UpvoteModel.countDocuments({ complaintId: primary._id, citizenId: target.citizenId })).toBe(1);
    expect(persistedPrimary?.upvoteCount).toBe(1);
    expect(persistedPrimary?.priorityScore).toBe(0);
  });

  it('writes one audit record per successful transition and none for a repeated dismissal', async () => {
    const candidateId = new mongoose.Types.ObjectId();
    const complaint = await createComplaint({ candidateIds: [candidateId] });

    await DuplicateDetectionService.dismissDuplicateSuggestions(
      complaint._id.toString(),
      { candidateId: candidateId.toString() },
      actor()
    );
    await expect(
      DuplicateDetectionService.dismissDuplicateSuggestions(
        complaint._id.toString(),
        { candidateId: candidateId.toString() },
        actor()
      )
    ).rejects.toMatchObject({ statusCode: 409 });

    const logs = await AuditLogModel.find({
      action: 'DUPLICATE_SUGGESTION_DISMISSED',
      entityId: complaint._id.toString(),
    });
    expect(logs).toHaveLength(1);
    expect(logs[0].newValues?.candidateId).toBe(candidateId.toString());
  });

  it('hides dismissed review data from citizen list, ID, and tracking endpoints only', async () => {
    const candidateIds = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    const complaint = await createComplaint({
      candidateIds,
      reviewStatuses: ['DISMISSED', 'PENDING'],
    });
    const auth = { Authorization: `Bearer ${citizenToken()}` };

    const responses = await Promise.all([
      request(app).get('/api/v1/complaints/citizen/me').set(auth),
      request(app).get(`/api/v1/complaints/${complaint._id}`).set(auth),
      request(app).get(`/api/v1/complaints/tracking/${complaint.trackingNumber}`).set(auth),
    ]);

    for (const response of responses) {
      expect(response.status).toBe(200);
      const result = Array.isArray(response.body.data) ? response.body.data[0] : response.body.data;
      expect(result.duplicateReviewStatus).toBeUndefined();
      expect(result.ai.candidateSimilarities).toHaveLength(1);
      expect(result.ai.candidateSimilarities[0].candidateId).toBe(candidateIds[1].toString());
      expect(result.ai.candidateSimilarities[0].reviewStatus).toBeUndefined();
    }

    const internalResult = await service.getComplaintById(complaint._id.toString(), Role.ADMIN);
    expect(internalResult?.duplicateReviewStatus).toBe('PENDING_REVIEW');
    expect(internalResult?.ai?.candidateSimilarities).toHaveLength(2);
    expect(internalResult?.ai?.candidateSimilarities?.[0].reviewStatus).toBe('DISMISSED');
  });
});

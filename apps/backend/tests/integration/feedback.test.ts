import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { createApp } from '../../src/app.js';

const app = createApp();
import { env } from '../../src/config/env.js';
import { Role } from '../../src/constants/roles.js';
import { ComplaintStatus } from '../../src/constants/status.js';
import { ComplaintModel } from '../../src/models/complaint.model.js';
import { FeedbackModel } from '../../src/models/feedback.model.js';

function makeToken(payload: { sub: string; role: Role; departmentId?: string | null }) {
  return jwt.sign(
    {
      sub: payload.sub,
      email: `${payload.role.toLowerCase()}@test.local`,
      role: payload.role,
      fullName: `Test ${payload.role}`,
      departmentId: payload.departmentId ?? null,
    },
    env.JWT_ACCESS_SECRET,
    { expiresIn: '15m' }
  );
}

describe('Citizen Feedback API Integration Tests (/api/v1/feedback)', () => {
  const citizenId = new mongoose.Types.ObjectId().toString();
  const otherCitizenId = new mongoose.Types.ObjectId().toString();
  const deptA = new mongoose.Types.ObjectId().toString();
  const deptB = new mongoose.Types.ObjectId().toString();
  const complaintId = new mongoose.Types.ObjectId().toString();

  const citizenToken = makeToken({ sub: citizenId, role: Role.CITIZEN });
  const otherCitizenToken = makeToken({ sub: otherCitizenId, role: Role.CITIZEN });
  const adminToken = makeToken({ sub: new mongoose.Types.ObjectId().toString(), role: Role.ADMIN });
  const authorityToken = makeToken({
    sub: new mongoose.Types.ObjectId().toString(),
    role: Role.AUTHORITY,
    departmentId: deptA,
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('1. Citizen can submit feedback for own resolved complaint', async () => {
    vi.spyOn(ComplaintModel, 'findById').mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: complaintId,
        citizenId,
        departmentId: deptA,
        status: ComplaintStatus.RESOLVED,
      }),
    } as any);
    vi.spyOn(FeedbackModel, 'findOne').mockReturnValue({
      lean: vi.fn().mockResolvedValue(null),
    } as any);
    vi.spyOn(FeedbackModel, 'create').mockResolvedValue({
      _id: new mongoose.Types.ObjectId().toString(),
      complaintId,
      citizenId,
      departmentId: deptA,
      rating: 5,
      satisfaction: 'SATISFIED',
      comment: 'Quick resolution',
    } as any);

    const res = await request(app)
      .post(`/api/v1/feedback/${complaintId}`)
      .set('Authorization', `Bearer ${citizenToken}`)
      .send({ rating: 5, satisfaction: 'SATISFIED', comment: 'Quick resolution' });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.rating).toBe(5);
  });

  it('2. Unresolved complaint feedback is rejected with 400', async () => {
    vi.spyOn(ComplaintModel, 'findById').mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: complaintId,
        citizenId,
        status: ComplaintStatus.IN_PROGRESS,
      }),
    } as any);

    const res = await request(app)
      .post(`/api/v1/feedback/${complaintId}`)
      .set('Authorization', `Bearer ${citizenToken}`)
      .send({ rating: 4, satisfaction: 'SATISFIED' });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('3. Citizen cannot submit feedback for another user complaint (403)', async () => {
    vi.spyOn(ComplaintModel, 'findById').mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: complaintId,
        citizenId,
        status: ComplaintStatus.RESOLVED,
      }),
    } as any);

    const res = await request(app)
      .post(`/api/v1/feedback/${complaintId}`)
      .set('Authorization', `Bearer ${otherCitizenToken}`)
      .send({ rating: 4, satisfaction: 'SATISFIED' });

    expect(res.status).toBe(403);
    expect(res.body.success).toBe(false);
  });

  it('4. Duplicate feedback returns 409', async () => {
    vi.spyOn(ComplaintModel, 'findById').mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: complaintId,
        citizenId,
        status: ComplaintStatus.RESOLVED,
      }),
    } as any);
    vi.spyOn(FeedbackModel, 'findOne').mockReturnValue({
      lean: vi.fn().mockResolvedValue({ _id: 'existing-fb', complaintId }),
    } as any);

    const res = await request(app)
      .post(`/api/v1/feedback/${complaintId}`)
      .set('Authorization', `Bearer ${citizenToken}`)
      .send({ rating: 5, satisfaction: 'SATISFIED' });

    expect(res.status).toBe(409);
    expect(res.body.success).toBe(false);
  });

  it('5. Rating outside 1-5 is rejected with 400', async () => {
    const res = await request(app)
      .post(`/api/v1/feedback/${complaintId}`)
      .set('Authorization', `Bearer ${citizenToken}`)
      .send({ rating: 6, satisfaction: 'SATISFIED' });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('6. Unauthorized users cannot submit feedback (401 / 403)', async () => {
    const unauth = await request(app)
      .post(`/api/v1/feedback/${complaintId}`)
      .send({ rating: 5, satisfaction: 'SATISFIED' });
    expect(unauth.status).toBe(401);

    const adminSubmit = await request(app)
      .post(`/api/v1/feedback/${complaintId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ rating: 5, satisfaction: 'SATISFIED' });
    expect(adminSubmit.status).toBe(403);
  });

  it('7. Admin can fetch feedback and correct average rating/distribution', async () => {
    const mockItems = [
      { _id: '1', rating: 5, satisfaction: 'SATISFIED', departmentId: deptA },
      { _id: '2', rating: 3, satisfaction: 'PARTIALLY_SATISFIED', departmentId: deptB },
    ];
    const chain = {
      populate: vi.fn().mockReturnThis(),
      sort: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue(mockItems),
    };
    vi.spyOn(FeedbackModel, 'find').mockReturnValue(chain as any);

    const res = await request(app)
      .get('/api/v1/feedback/admin')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.totalCount).toBe(2);
    expect(res.body.data.averageRating).toBe(4);
    expect(res.body.data.ratingDistribution).toEqual({ 1: 0, 2: 0, 3: 1, 4: 0, 5: 1 });
  });

  it('8. Authority sees only department-scoped feedback', async () => {
    const chain = {
      populate: vi.fn().mockReturnThis(),
      sort: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([]),
    };
    const findSpy = vi.spyOn(FeedbackModel, 'find').mockReturnValue(chain as any);

    const res = await request(app)
      .get('/api/v1/feedback/admin')
      .set('Authorization', `Bearer ${authorityToken}`);

    expect(res.status).toBe(200);
    const filterArg = findSpy.mock.calls[0][0] as Record<string, any>;
    expect(filterArg.departmentId.toString()).toBe(deptA);
  });
});

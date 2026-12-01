import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import { Role } from '../../src/constants/roles.js';
import { UserModel } from '../../src/models/index.js';
import { TokenService } from '../../src/services/token.service.js';
import { AuditService } from '../../src/services/audit.service.js';

const app = createApp();

function mockGoogleTokenInfo(payload: Record<string, any>, ok = true) {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok,
    json: async () => ({ aud: env.GOOGLE_CLIENT_ID, ...payload }),
  } as any);
}

describe('Google OAuth Integration Tests (POST /api/v1/auth/google)', () => {
  const futureExp = Math.floor(Date.now() / 1000) + 3600;
  const pastExp = Math.floor(Date.now() / 1000) - 3600;

  beforeEach(() => {
    vi.restoreAllMocks();
    (env as any).GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';
    vi.spyOn(AuditService, 'log').mockResolvedValue(undefined as any);
    vi.spyOn(TokenService, 'createSession').mockResolvedValue({
      accessToken: 'mock-access-token',
      refreshToken: 'mock-refresh-token',
      expiresIn: '15m',
    } as any);
  });

  it('1. Citizen Google signup creates a CITIZEN account and returns tokens', async () => {
    mockGoogleTokenInfo({
      sub: 'google-sub-1',
      email: 'newcitizen@gmail.com',
      email_verified: 'true',
      name: 'New Citizen',
      exp: String(futureExp),
    });
    vi.spyOn(UserModel, 'findOne').mockResolvedValue(null);
    const createSpy = vi.spyOn(UserModel, 'create').mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
      email: 'newcitizen@gmail.com',
      fullName: 'New Citizen',
      role: Role.CITIZEN,
      isActive: true,
      createdAt: new Date(),
    } as any);

    const res = await request(app).post('/api/v1/auth/google').send({ idToken: 'valid-token' });
    expect(res.status).toBe(200);
    expect(res.body.data.user.role).toBe(Role.CITIZEN);
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({ role: Role.CITIZEN, googleId: 'google-sub-1' })
    );
  });

  it('2. Existing Citizen Google login succeeds without overwriting role', async () => {
    mockGoogleTokenInfo({
      sub: 'google-sub-2',
      email: 'existing@gmail.com',
      email_verified: true,
      exp: futureExp,
    });
    const saveMock = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(UserModel, 'findOne').mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
      email: 'existing@gmail.com',
      fullName: 'Existing Citizen',
      role: Role.CITIZEN,
      isActive: true,
      googleId: null,
      save: saveMock,
      createdAt: new Date(),
    } as any);

    const res = await request(app).post('/api/v1/auth/google').send({ idToken: 'valid-token' });
    expect(res.status).toBe(200);
    expect(res.body.data.user.role).toBe(Role.CITIZEN);
    expect(saveMock).toHaveBeenCalled();
  });

  it('3. Invalid Google token is rejected with 401', async () => {
    mockGoogleTokenInfo({}, false);
    const res = await request(app).post('/api/v1/auth/google').send({ idToken: 'bad-token' });
    expect(res.status).toBe(401);
  });

  it('4. Expired Google token is rejected with 401', async () => {
    mockGoogleTokenInfo({
      sub: 'google-sub-exp',
      email: 'exp@gmail.com',
      email_verified: 'true',
      exp: String(pastExp),
    });
    const res = await request(app).post('/api/v1/auth/google').send({ idToken: 'expired-token' });
    expect(res.status).toBe(401);
  });

  it('5. ADMIN Google authentication is rejected with 403', async () => {
    mockGoogleTokenInfo({
      sub: 'google-sub-admin',
      email: 'admin@civicfix.gov',
      email_verified: 'true',
      exp: String(futureExp),
    });
    vi.spyOn(UserModel, 'findOne').mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
      email: 'admin@civicfix.gov',
      role: Role.ADMIN,
      isActive: true,
    } as any);

    const res = await request(app).post('/api/v1/auth/google').send({ idToken: 'admin-token' });
    expect(res.status).toBe(403);
  });

  it('6. AUTHORITY Google authentication is rejected with 403', async () => {
    mockGoogleTokenInfo({
      sub: 'google-sub-auth',
      email: 'officer@civicfix.gov',
      email_verified: 'true',
      exp: String(futureExp),
    });
    vi.spyOn(UserModel, 'findOne').mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
      email: 'officer@civicfix.gov',
      role: Role.AUTHORITY,
      isActive: true,
    } as any);

    const res = await request(app).post('/api/v1/auth/google').send({ idToken: 'auth-token' });
    expect(res.status).toBe(403);
  });

  it('7. WORKER Google authentication is rejected with 403', async () => {
    mockGoogleTokenInfo({
      sub: 'google-sub-worker',
      email: 'worker@civicfix.gov',
      email_verified: 'true',
      exp: String(futureExp),
    });
    vi.spyOn(UserModel, 'findOne').mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
      email: 'worker@civicfix.gov',
      role: Role.WORKER,
      isActive: true,
    } as any);

    const res = await request(app).post('/api/v1/auth/google').send({ idToken: 'worker-token' });
    expect(res.status).toBe(403);
  });

  it('8. Duplicate account / mismatched googleId is rejected with 401', async () => {
    mockGoogleTokenInfo({
      sub: 'google-sub-different',
      email: 'existing@gmail.com',
      email_verified: 'true',
      exp: String(futureExp),
    });
    vi.spyOn(UserModel, 'findOne').mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
      email: 'existing@gmail.com',
      role: Role.CITIZEN,
      isActive: true,
      googleId: 'google-sub-original',
    } as any);

    const res = await request(app).post('/api/v1/auth/google').send({ idToken: 'mismatch-token' });
    expect(res.status).toBe(401);
  });

  it('9. Inactive account is rejected with 401', async () => {
    mockGoogleTokenInfo({
      sub: 'google-sub-inactive',
      email: 'inactive@gmail.com',
      email_verified: 'true',
      exp: String(futureExp),
    });
    vi.spyOn(UserModel, 'findOne').mockResolvedValue({
      _id: new mongoose.Types.ObjectId(),
      email: 'inactive@gmail.com',
      role: Role.CITIZEN,
      isActive: false,
    } as any);

    const res = await request(app).post('/api/v1/auth/google').send({ idToken: 'inactive-token' });
    expect(res.status).toBe(401);
  });
});

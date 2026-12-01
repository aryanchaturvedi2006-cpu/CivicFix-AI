import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { UserModel } from '../../src/models/user.model.js';

const TEST_MONGO_URI =
  process.env.TEST_MONGO_URI ||
  'mongodb://localhost:27017/civicfix_test_google_index?replicaSet=rs0&directConnection=true';

describe('UserModel googleId partial unique index (MongoDB)', () => {
  beforeAll(async () => {
    await mongoose.connect(TEST_MONGO_URI);
    await UserModel.syncIndexes();
  });

  beforeEach(async () => {
    await UserModel.deleteMany({});
  });

  afterAll(async () => {
    await UserModel.deleteMany({});
    await mongoose.disconnect();
  });

  it('allows multiple email/password users without googleId (default null) to coexist', async () => {
    const user1 = await UserModel.create({
      email: 'citizen1@example.com',
      passwordHash: 'hashed-pw-1',
      fullName: 'Citizen One',
      role: 'CITIZEN',
    });
    const user2 = await UserModel.create({
      email: 'citizen2@example.com',
      passwordHash: 'hashed-pw-2',
      fullName: 'Citizen Two',
      role: 'CITIZEN',
    });

    expect(user1.googleId).toBeNull();
    expect(user2.googleId).toBeNull();
  });

  it('allows multiple users with explicit null googleId to coexist', async () => {
    const user1 = await UserModel.create({
      email: 'authority1@example.com',
      passwordHash: 'hashed-pw-1',
      fullName: 'Authority One',
      role: 'AUTHORITY',
      googleId: null,
    });
    const user2 = await UserModel.create({
      email: 'worker1@example.com',
      passwordHash: 'hashed-pw-2',
      fullName: 'Worker One',
      role: 'WORKER',
      googleId: null,
    });

    expect(user1.googleId).toBeNull();
    expect(user2.googleId).toBeNull();
  });

  it('allows creating a Google user with a string googleId and rejects duplicate non-null googleId', async () => {
    const googleUser = await UserModel.create({
      email: 'google.user1@example.com',
      passwordHash: 'hashed-pw-1',
      fullName: 'Google User One',
      role: 'CITIZEN',
      googleId: 'google-sub-12345',
    });

    expect(googleUser.googleId).toBe('google-sub-12345');

    await expect(
      UserModel.create({
        email: 'google.user2@example.com',
        passwordHash: 'hashed-pw-2',
        fullName: 'Google User Two',
        role: 'CITIZEN',
        googleId: 'google-sub-12345',
      })
    ).rejects.toThrow(/E11000/);
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import mongoose from 'mongoose';
import {
  connectDatabase,
  disconnectDatabase,
  isDatabaseConnected,
  getDatabaseState,
  sanitizeMongoUri,
} from '../../src/config/database.js';
import { env } from '../../src/config/env.js';

describe('Database Connection Module (Mongoose Infrastructure)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
  });

  describe('URI Sanitization', () => {
    it('should sanitize credentials from standard mongodb URIs', () => {
      const uri = 'mongodb://app_user:secret_password@localhost:27017/civicfix_db';
      const sanitized = sanitizeMongoUri(uri);
      expect(sanitized).toBe('mongodb://***:***@localhost:27017/civicfix_db');
    });

    it('should sanitize credentials from mongodb+srv Atlas URIs', () => {
      const uri = 'mongodb+srv://admin:P%40ssw0rd!@cluster0.abcde.mongodb.net/civicfix_db?retryWrites=true';
      const sanitized = sanitizeMongoUri(uri);
      expect(sanitized).toBe('mongodb+srv://***:***@cluster0.abcde.mongodb.net/civicfix_db?retryWrites=true');
    });

    it('should return unchanged URI when no credentials are present', () => {
      const uri = 'mongodb://localhost:27017/civicfix_db?replicaSet=rs0';
      const sanitized = sanitizeMongoUri(uri);
      expect(sanitized).toBe(uri);
    });
  });

  describe('Connection Lifecycle', () => {
    it('should establish connection using default env.MONGODB_URI', async () => {
      vi.spyOn(mongoose, 'connect').mockResolvedValue(mongoose as any);
      const originalReadyState = mongoose.connection.readyState;
      Object.defineProperty(mongoose.connection, 'readyState', { value: 0, configurable: true });

      await connectDatabase();

      expect(mongoose.connect).toHaveBeenCalledWith(
        env.MONGODB_URI,
        expect.objectContaining({
          serverSelectionTimeoutMS: 5000,
          autoIndex: true,
        })
      );

      Object.defineProperty(mongoose.connection, 'readyState', { value: originalReadyState, configurable: true });
    });

    it('should not reconnect if already connected (readyState = 1)', async () => {
      vi.spyOn(mongoose, 'connect').mockResolvedValue(mongoose as any);
      const originalReadyState = mongoose.connection.readyState;
      Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });

      await connectDatabase();

      expect(mongoose.connect).not.toHaveBeenCalled();

      Object.defineProperty(mongoose.connection, 'readyState', { value: originalReadyState, configurable: true });
    });

    it('should propagate connection failure on connect error', async () => {
      const connectionError = new Error('Connection timed out');
      vi.spyOn(mongoose, 'connect').mockRejectedValue(connectionError);
      const originalReadyState = mongoose.connection.readyState;
      Object.defineProperty(mongoose.connection, 'readyState', { value: 0, configurable: true });

      await expect(connectDatabase('mongodb://invalid-host:27017/db')).rejects.toThrow('Connection timed out');

      Object.defineProperty(mongoose.connection, 'readyState', { value: originalReadyState, configurable: true });
    });

    it('should cleanly disconnect when connection is active', async () => {
      vi.spyOn(mongoose, 'disconnect').mockResolvedValue();
      const originalReadyState = mongoose.connection.readyState;
      Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });

      await disconnectDatabase();

      expect(mongoose.disconnect).toHaveBeenCalledTimes(1);

      Object.defineProperty(mongoose.connection, 'readyState', { value: originalReadyState, configurable: true });
    });

    it('should no-op when disconnecting while already disconnected (readyState = 0)', async () => {
      vi.spyOn(mongoose, 'disconnect').mockResolvedValue();
      const originalReadyState = mongoose.connection.readyState;
      Object.defineProperty(mongoose.connection, 'readyState', { value: 0, configurable: true });

      await disconnectDatabase();

      expect(mongoose.disconnect).not.toHaveBeenCalled();

      Object.defineProperty(mongoose.connection, 'readyState', { value: originalReadyState, configurable: true });
    });

    it('should correctly report database connection status and state', () => {
      const originalReadyState = mongoose.connection.readyState;

      Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
      expect(isDatabaseConnected()).toBe(true);
      expect(getDatabaseState()).toBe('connected');

      Object.defineProperty(mongoose.connection, 'readyState', { value: 0, configurable: true });
      expect(isDatabaseConnected()).toBe(false);
      expect(getDatabaseState()).toBe('disconnected');

      Object.defineProperty(mongoose.connection, 'readyState', { value: 2, configurable: true });
      expect(isDatabaseConnected()).toBe(false);
      expect(getDatabaseState()).toBe('connecting');

      Object.defineProperty(mongoose.connection, 'readyState', { value: 3, configurable: true });
      expect(isDatabaseConnected()).toBe(false);
      expect(getDatabaseState()).toBe('disconnecting');

      Object.defineProperty(mongoose.connection, 'readyState', { value: originalReadyState, configurable: true });
    });
  });
});

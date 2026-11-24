import mongoose from 'mongoose';
import { env } from './env.js';
import { logger } from '../utils/logger.util.js';

let listenersAttached = false;

/**
 * Sanitizes a MongoDB connection URI to prevent credential leakage in logs.
 */
export function sanitizeMongoUri(uri: string): string {
  try {
    return uri.replace(/\/\/[^:]+:[^@]+@/, '//***:***@');
  } catch {
    return '[REDACTED_URI]';
  }
}

/**
 * Attaches Mongoose connection event listeners once.
 */
function attachConnectionListeners(): void {
  if (listenersAttached) {
    return;
  }

  mongoose.connection.on('connected', () => {
    logger.info('MongoDB connection established successfully');
  });

  mongoose.connection.on('error', (err) => {
    logger.error('MongoDB connection runtime error', err);
  });

  mongoose.connection.on('disconnected', () => {
    logger.warn('MongoDB connection lost or disconnected');
  });

  listenersAttached = true;
}

/**
 * Establishes a connection to MongoDB using Mongoose.
 * Avoids duplicate connections if already connected or in the process of connecting.
 */
export async function connectDatabase(
  uri: string = env.MONGODB_URI,
  options: mongoose.ConnectOptions = {}
): Promise<typeof mongoose> {
  attachConnectionListeners();

  // If already connected, return existing connection
  if (mongoose.connection.readyState === 1) {
    logger.debug('MongoDB already connected. Reusing existing connection.');
    return mongoose;
  }

  // If connecting, wait for connection to settle
  if (mongoose.connection.readyState === 2) {
    logger.debug('MongoDB connection is already in progress. Awaiting settlement.');
    await new Promise<void>((resolve, reject) => {
      mongoose.connection.once('connected', () => resolve());
      mongoose.connection.once('error', (err) => reject(err));
    });
    return mongoose;
  }

  const defaultOptions: mongoose.ConnectOptions = {
    serverSelectionTimeoutMS: 5000,
    autoIndex: true,
    ...options,
  };

  const sanitizedUri = sanitizeMongoUri(uri);
  logger.info(`Connecting to MongoDB at ${sanitizedUri}...`);

  try {
    const conn = await mongoose.connect(uri, defaultOptions);
    return conn;
  } catch (error) {
    logger.error(`Failed to connect to MongoDB at ${sanitizedUri}`, error);
    throw error;
  }
}

/**
 * Disconnects from MongoDB cleanly if a connection is currently active.
 */
export async function disconnectDatabase(): Promise<void> {
  if (mongoose.connection.readyState === 0) {
    logger.debug('MongoDB already disconnected.');
    return;
  }

  try {
    await mongoose.disconnect();
    logger.info('MongoDB disconnected cleanly');
  } catch (error) {
    logger.error('Error during MongoDB disconnection', error);
    throw error;
  }
}

/**
 * Helper checking whether MongoDB is currently connected.
 */
export function isDatabaseConnected(): boolean {
  return mongoose.connection.readyState === 1;
}

/**
 * Helper returning the human-readable connection state.
 */
export function getDatabaseState(): 'disconnected' | 'connected' | 'connecting' | 'disconnecting' | 'uninitialized' {
  switch (mongoose.connection.readyState) {
    case 0:
      return 'disconnected';
    case 1:
      return 'connected';
    case 2:
      return 'connecting';
    case 3:
      return 'disconnecting';
    default:
      return 'uninitialized';
  }
}

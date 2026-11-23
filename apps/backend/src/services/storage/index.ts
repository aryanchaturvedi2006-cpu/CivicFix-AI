import { IStorageProvider, StoredFile } from './storage.interface.js';
import { LocalStorageProvider } from './local.storage.js';
import { env } from '../../config/env.js';
import { logger } from '../../utils/logger.util.js';

let defaultStorageProvider: IStorageProvider | null = null;

/**
 * Returns the configured storage provider instance.
 */
export function getStorageProvider(): IStorageProvider {
  if (!defaultStorageProvider) {
    if (env.STORAGE_PROVIDER === 'local') {
      defaultStorageProvider = new LocalStorageProvider();
    } else {
      // Future cloud providers (e.g. Cloudinary) can be registered here
      logger.warn(`Storage provider ${env.STORAGE_PROVIDER} not yet implemented, falling back to local storage`);
      defaultStorageProvider = new LocalStorageProvider();
    }
  }
  return defaultStorageProvider;
}

/**
 * Overrides the default storage provider instance (primarily for testing).
 */
export function setStorageProvider(provider: IStorageProvider | null): void {
  defaultStorageProvider = provider;
}

/**
 * Safely cleans up uploaded files in case of downstream failures.
 * Ensures failures during cleanup are logged without masking original errors.
 */
export async function cleanupUploadedFiles(
  files: (StoredFile | string)[],
  provider: IStorageProvider = getStorageProvider()
): Promise<void> {
  if (!files || files.length === 0) {
    return;
  }

  for (const item of files) {
    const publicId = typeof item === 'string' ? item : item.publicId;
    if (!publicId) continue;

    try {
      await provider.delete(publicId);
    } catch (error) {
      logger.warn('Failed to clean up uploaded file during rollback', {
        publicId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export * from './storage.interface.js';
export * from './local.storage.js';

import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { IStorageProvider, StoredFile, UploadFileOptions } from './storage.interface.js';
import { env } from '../../config/env.js';
import { getExtensionForMimeType } from '../../utils/file-signature.util.js';
import { AppError, ValidationError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.util.js';

export class LocalStorageProvider implements IStorageProvider {
  private readonly baseDir: string;

  constructor(customBaseDir?: string) {
    this.baseDir = path.resolve(customBaseDir || path.resolve(process.cwd(), env.UPLOAD_DIR));
  }

  /**
   * Returns the absolute base directory for storage.
   */
  public getBaseDir(): string {
    return this.baseDir;
  }

  /**
   * Verifies that the target path is strictly within the allowed base directory.
   * Prevents path traversal and directory escape attacks.
   */
  private isSafePath(targetPath: string): boolean {
    const resolvedTarget = path.resolve(targetPath);
    const relative = path.relative(this.baseDir, resolvedTarget);

    return (
      relative !== '' &&
      !relative.startsWith('..') &&
      !path.isAbsolute(relative)
    );
  }

  /**
   * Ensures the storage destination directory exists.
   */
  private async ensureBaseDir(): Promise<void> {
    try {
      await fs.promises.mkdir(this.baseDir, { recursive: true });
    } catch (error) {
      logger.error('Failed to create storage directory', error as Error, { baseDir: this.baseDir });
      throw new AppError('Storage subsystem failed to initialize destination directory', 500);
    }
  }

  /**
   * Persists an uploaded buffer to local storage under a unique filename.
   */
  public async upload(file: UploadFileOptions): Promise<StoredFile> {
    if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
      throw new ValidationError('File upload buffer is empty or invalid');
    }

    await this.ensureBaseDir();

    // Determine safe extension strictly from validated MIME type
    const extension = getExtensionForMimeType(file.mimeType);
    if (!extension) {
      throw new ValidationError(`Unsupported media format '${file.mimeType}' cannot be stored`);
    }
    const uniqueFilename = `${Date.now()}-${randomUUID()}${extension}`;
    const destinationPath = path.resolve(this.baseDir, uniqueFilename);

    if (!this.isSafePath(destinationPath)) {
      logger.error('Path traversal detected during file upload', undefined, { destinationPath, baseDir: this.baseDir });
      throw new ValidationError('Security violation: invalid file destination path');
    }

    try {
      // flag: 'wx' ensures atomic write and guarantees existing files cannot be overwritten
      await fs.promises.writeFile(destinationPath, file.buffer, { flag: 'wx' });
    } catch (error: unknown) {
      const nodeError = error as NodeJS.ErrnoException;
      if (nodeError.code === 'EEXIST') {
        logger.error('File collision detected during file write', nodeError, { destinationPath });
        throw new AppError('File storage collision: destination file already exists', 500);
      }
      logger.error('Failed to write uploaded file to disk', nodeError, { destinationPath });
      throw new AppError('Failed to persist uploaded media file', 500);
    }

    const sanitizedOriginalName = path.basename(file.originalName || uniqueFilename);

    return {
      url: `/uploads/${uniqueFilename}`,
      publicId: uniqueFilename,
      filename: uniqueFilename,
      originalName: sanitizedOriginalName,
      mimeType: file.mimeType,
      size: file.buffer.length,
    };
  }

  /**
   * Deletes a stored file by its public identifier (filename).
   * Validates path traversal boundaries before deletion.
   */
  public async delete(publicId: string): Promise<boolean> {
    if (!publicId || typeof publicId !== 'string') {
      return false;
    }

    // Ensure publicId is strictly a flat filename and contains no directory separators
    if (path.basename(publicId) !== publicId || publicId.trim() === '') {
      logger.warn('Path traversal or invalid file identifier prevented during deletion', { publicId, baseDir: this.baseDir });
      throw new ValidationError('Security violation: invalid file identifier');
    }

    // Sanitize and resolve target path
    const targetPath = path.resolve(this.baseDir, publicId);

    if (!this.isSafePath(targetPath)) {
      logger.warn('Path traversal attempt prevented during file deletion', { publicId, baseDir: this.baseDir });
      throw new ValidationError('Security violation: invalid file identifier');
    }

    try {
      await fs.promises.unlink(targetPath);
      return true;
    } catch (error: unknown) {
      const nodeError = error as NodeJS.ErrnoException;
      if (nodeError.code === 'ENOENT') {
        // File does not exist
        return false;
      }
      logger.error('Failed to delete file from local storage', nodeError, { targetPath });
      throw new AppError('Failed to remove stored media file', 500);
    }
  }
}

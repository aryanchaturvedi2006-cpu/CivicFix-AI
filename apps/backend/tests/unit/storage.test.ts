import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { LocalStorageProvider } from '../../src/services/storage/local.storage.js';
import { cleanupUploadedFiles } from '../../src/services/storage/index.js';
import { ValidationError } from '../../src/utils/errors.js';

describe('Local Storage Provider & Subsystem', () => {
  const testStorageDir = path.resolve(process.cwd(), 'tests/tmp-storage-test');
  let storageProvider: LocalStorageProvider;

  beforeAll(async () => {
    // Ensure clean state before tests
    if (fs.existsSync(testStorageDir)) {
      await fs.promises.rm(testStorageDir, { recursive: true, force: true });
    }
    storageProvider = new LocalStorageProvider(testStorageDir);
  });

  afterAll(async () => {
    // Cleanup temporary directory after tests
    if (fs.existsSync(testStorageDir)) {
      await fs.promises.rm(testStorageDir, { recursive: true, force: true });
    }
  });

  describe('upload', () => {
    it('should successfully store a valid buffer and return proper metadata', async () => {
      const buffer = Buffer.from('mock-jpeg-content-data');
      const result = await storageProvider.upload({
        buffer,
        originalName: 'pothole.jpg',
        mimeType: 'image/jpeg',
      });

      expect(result).toBeDefined();
      expect(result.filename).toMatch(/^[0-9]+-[a-f0-9-]+\.jpg$/);
      expect(result.publicId).toBe(result.filename);
      expect(result.url).toBe(`/uploads/${result.filename}`);
      expect(result.originalName).toBe('pothole.jpg');
      expect(result.mimeType).toBe('image/jpeg');
      expect(result.size).toBe(buffer.length);

      // Verify file genuinely exists on disk
      const filePath = path.resolve(testStorageDir, result.filename);
      expect(fs.existsSync(filePath)).toBe(true);

      const diskContent = await fs.promises.readFile(filePath);
      expect(diskContent.equals(buffer)).toBe(true);
    });

    it('should reject empty or invalid buffers with ValidationError', async () => {
      await expect(
        storageProvider.upload({
          buffer: Buffer.alloc(0),
          originalName: 'empty.jpg',
          mimeType: 'image/jpeg',
        })
      ).rejects.toThrow(ValidationError);
    });

    it('should reject unsupported media formats with ValidationError', async () => {
      await expect(
        storageProvider.upload({
          buffer: Buffer.from('malicious-script'),
          originalName: 'script.sh',
          mimeType: 'application/x-sh',
        })
      ).rejects.toThrow(ValidationError);
    });

    it('should sanitize path traversal in originalName and keep storage confined', async () => {
      const buffer = Buffer.from('malicious-name-data');
      const result = await storageProvider.upload({
        buffer,
        originalName: '../../../etc/passwd.jpg',
        mimeType: 'image/jpeg',
      });

      // Filename must be server-generated and stay strictly within testStorageDir
      const resolvedPath = path.resolve(testStorageDir, result.filename);
      expect(fs.existsSync(resolvedPath)).toBe(true);
      expect(result.originalName).toBe('passwd.jpg');
    });
  });

  describe('delete', () => {
    it('should delete an existing stored file and return true', async () => {
      const buffer = Buffer.from('file-to-delete');
      const uploadResult = await storageProvider.upload({
        buffer,
        originalName: 'delete-me.png',
        mimeType: 'image/png',
      });

      const filePath = path.resolve(testStorageDir, uploadResult.filename);
      expect(fs.existsSync(filePath)).toBe(true);

      const deleted = await storageProvider.delete(uploadResult.publicId);
      expect(deleted).toBe(true);
      expect(fs.existsSync(filePath)).toBe(false);
    });

    it('should return false when deleting a non-existent file', async () => {
      const deleted = await storageProvider.delete('non-existent-file-id.jpg');
      expect(deleted).toBe(false);
    });

    it('should prevent path traversal attacks during file deletion', async () => {
      await expect(
        storageProvider.delete('../../package.json')
      ).rejects.toThrow(ValidationError);

      await expect(
        storageProvider.delete('..\\..\\package.json')
      ).rejects.toThrow(ValidationError);

      await expect(
        storageProvider.delete('nested/file.jpg')
      ).rejects.toThrow(ValidationError);
    });

    it('should return false for empty or non-string publicId', async () => {
      // @ts-expect-error testing invalid type
      expect(await storageProvider.delete(null)).toBe(false);
      // @ts-expect-error testing invalid type
      expect(await storageProvider.delete(undefined)).toBe(false);
      expect(await storageProvider.delete('')).toBe(false);
    });
  });

  describe('cleanupUploadedFiles', () => {
    it('should clean up multiple stored files safely', async () => {
      const file1 = await storageProvider.upload({
        buffer: Buffer.from('clean1'),
        originalName: 'clean1.jpg',
        mimeType: 'image/jpeg',
      });
      const file2 = await storageProvider.upload({
        buffer: Buffer.from('clean2'),
        originalName: 'clean2.png',
        mimeType: 'image/png',
      });

      expect(fs.existsSync(path.resolve(testStorageDir, file1.filename))).toBe(true);
      expect(fs.existsSync(path.resolve(testStorageDir, file2.filename))).toBe(true);

      await cleanupUploadedFiles([file1, file2], storageProvider);

      expect(fs.existsSync(path.resolve(testStorageDir, file1.filename))).toBe(false);
      expect(fs.existsSync(path.resolve(testStorageDir, file2.filename))).toBe(false);
    });

    it('should not throw if some files in cleanup list do not exist', async () => {
      await expect(
        cleanupUploadedFiles(['nonexistent-1.jpg', 'nonexistent-2.png'], storageProvider)
      ).resolves.not.toThrow();
    });
  });
});

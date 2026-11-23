import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express, { Express, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { uploadComplaintImages, createUploadMiddleware } from '../../src/middlewares/upload.middleware.js';
import { errorHandler } from '../../src/middlewares/error.middleware.js';
import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';

describe('Upload Middleware & Media Security', () => {
  // Test express app configured with upload middleware
  const testApp: Express = express();

  // Helper buffers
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

  beforeAll(() => {
    testApp.use(express.json());

    testApp.post(
      '/test-upload',
      uploadComplaintImages,
      (req: Request, res: Response) => {
        const files = req.files as Express.Multer.File[] | undefined;
        res.status(200).json({
          success: true,
          count: files ? files.length : 0,
          files: files ? files.map((f) => ({ originalName: f.originalname, size: f.size })) : [],
        });
      }
    );

    // Custom single file endpoint for specific edge cases
    testApp.post(
      '/test-custom-upload',
      createUploadMiddleware({ fieldName: 'document', maxCount: 1, maxFileSize: 1024 }),
      (req: Request, res: Response) => {
        const files = req.files as Express.Multer.File[] | undefined;
        res.status(200).json({ success: true, count: files ? files.length : 0 });
      }
    );

    testApp.use(errorHandler);
  });

  describe('Valid File Uploads', () => {
    it('should accept 1 valid JPEG image', async () => {
      const res = await request(testApp)
        .post('/test-upload')
        .attach('images', validJpeg, 'photo.jpg');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.count).toBe(1);
      expect(res.body.files[0].originalName).toBe('photo.jpg');
    });

    it('should accept up to 3 valid images of mixed types (JPEG, PNG, WEBP)', async () => {
      const res = await request(testApp)
        .post('/test-upload')
        .attach('images', validJpeg, 'pothole.jpg')
        .attach('images', validPng, 'streetlight.png')
        .attach('images', validWebp, 'garbage.webp');

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.count).toBe(3);
    });

    it('should pass cleanly when no files are uploaded', async () => {
      const res = await request(testApp)
        .post('/test-upload')
        .send({ description: 'No images attached' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.count).toBe(0);
    });
  });

  describe('File Count and Size Limits', () => {
    it('should reject requests with more than 3 files', async () => {
      const res = await request(testApp)
        .post('/test-upload')
        .attach('images', validJpeg, 'img1.jpg')
        .attach('images', validJpeg, 'img2.jpg')
        .attach('images', validJpeg, 'img3.jpg')
        .attach('images', validJpeg, 'img4.jpg');

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.message).toMatch(/Cannot upload more than 3 images/);
    });

    it('should reject files exceeding the maximum file size limit', async () => {
      // 1025 bytes on endpoint limited to 1024 bytes
      const oversizedBuffer = Buffer.alloc(1025);
      oversizedBuffer.write('RIFF', 0, 'ascii');
      oversizedBuffer.write('WEBP', 8, 'ascii');

      const res = await request(testApp)
        .post('/test-custom-upload')
        .attach('document', oversizedBuffer, 'oversized.webp');

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.message).toMatch(/File size exceeds the limit/);
    });
  });

  describe('MIME Type and Extension Whitelist', () => {
    it('should reject disallowed file extensions (e.g. .pdf)', async () => {
      const pdfBuffer = Buffer.from('%PDF-1.4 mock pdf content');
      const res = await request(testApp)
        .post('/test-upload')
        .attach('images', pdfBuffer, 'document.pdf');

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.message).toMatch(/Unsupported media format|Invalid file extension/);
    });

    it('should reject disallowed file extensions (e.g. .exe)', async () => {
      const exeBuffer = Buffer.from('MZ mock executable content');
      const res = await request(testApp)
        .post('/test-upload')
        .attach('images', exeBuffer, 'malware.exe');

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('should reject files submitted under an unexpected field name', async () => {
      const res = await request(testApp)
        .post('/test-upload')
        .attach('profilePicture', validJpeg, 'photo.jpg');

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.message).toMatch(/Unexpected field 'profilePicture'/);
    });
  });

  describe('Deep Content Inspection (Magic Bytes)', () => {
    it('should reject disguised text file claiming to be JPEG', async () => {
      const fakeJpeg = Buffer.from('Hello, this is just plain text, not a real image!');
      const res = await request(testApp)
        .post('/test-upload')
        .attach('images', fakeJpeg, 'fake.jpg');

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.message).toMatch(/invalid or corrupt content/);
    });

    it('should reject file when magic bytes contradict declared MIME type', async () => {
      // PNG buffer uploaded with image/jpeg header
      const res = await request(testApp)
        .post('/test-upload')
        .attach('images', validPng, {
          filename: 'mismatched.png',
          contentType: 'image/jpeg',
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.message).toMatch(/signature.*does not match declared MIME type/);
    });

    it('should reject file when extension does not match verified signature', async () => {
      // Valid JPEG buffer named file.png with image/jpeg MIME
      const res = await request(testApp)
        .post('/test-upload')
        .attach('images', validJpeg, {
          filename: 'extension-lie.png',
          contentType: 'image/jpeg',
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.message).toMatch(/extension does not match verified image format/);
    });
  });

  describe('Static Asset Serving (/uploads)', () => {
    const fullApp = createApp();
    const uploadDirPath = path.resolve(process.cwd(), env.UPLOAD_DIR);
    const testFileName = 'static-test-sample.jpg';
    const testFilePath = path.resolve(uploadDirPath, testFileName);

    beforeAll(async () => {
      if (!fs.existsSync(uploadDirPath)) {
        await fs.promises.mkdir(uploadDirPath, { recursive: true });
      }
      await fs.promises.writeFile(testFilePath, validJpeg);
    });

    afterAll(async () => {
      if (fs.existsSync(testFilePath)) {
        await fs.promises.unlink(testFilePath);
      }
    });

    it('should serve an existing uploaded file with 200 OK', async () => {
      const res = await request(fullApp).get(`/uploads/${testFileName}`);
      expect(res.status).toBe(200);
      expect(res.header['content-type']).toMatch(/image\/jpeg/);
    });

    it('should return 404 for non-existent file in /uploads', async () => {
      const res = await request(fullApp).get('/uploads/does-not-exist.jpg');
      expect(res.status).toBe(404);
    });

    it('should not allow directory browsing on /uploads', async () => {
      const res = await request(fullApp).get('/uploads/');
      expect(res.status).toBe(404);
    });
  });
});

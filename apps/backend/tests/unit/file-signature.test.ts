import { describe, it, expect } from 'vitest';
import {
  validateFileSignature,
  verifyBufferMatchesMime,
  matchesFileExtension,
  getExtensionForMimeType,
} from '../../src/utils/file-signature.util.js';

describe('File Signature Utility (Magic Bytes)', () => {
  // Helper to create valid headers
  const createJpegBuffer = (length = 32): Buffer => {
    const buf = Buffer.alloc(length);
    buf[0] = 0xff;
    buf[1] = 0xd8;
    buf[2] = 0xff;
    buf[3] = 0xe0;
    return buf;
  };

  const createPngBuffer = (length = 32): Buffer => {
    const buf = Buffer.alloc(length);
    const pngHeader = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    for (let i = 0; i < pngHeader.length; i++) {
      buf[i] = pngHeader[i];
    }
    return buf;
  };

  const createWebpBuffer = (length = 32): Buffer => {
    const buf = Buffer.alloc(length);
    // 'RIFF' at 0..3
    buf.write('RIFF', 0, 'ascii');
    // File size at 4..7 (dummy)
    buf.writeUInt32LE(length - 8, 4);
    // 'WEBP' at 8..11
    buf.write('WEBP', 8, 'ascii');
    return buf;
  };

  describe('validateFileSignature', () => {
    it('should accurately identify genuine JPEG magic bytes', () => {
      const buffer = createJpegBuffer();
      const result = validateFileSignature(buffer);

      expect(result.isValid).toBe(true);
      expect(result.mimeType).toBe('image/jpeg');
      expect(result.extension).toBe('.jpg');
    });

    it('should accurately identify genuine PNG magic bytes', () => {
      const buffer = createPngBuffer();
      const result = validateFileSignature(buffer);

      expect(result.isValid).toBe(true);
      expect(result.mimeType).toBe('image/png');
      expect(result.extension).toBe('.png');
    });

    it('should accurately identify genuine WEBP magic bytes', () => {
      const buffer = createWebpBuffer();
      const result = validateFileSignature(buffer);

      expect(result.isValid).toBe(true);
      expect(result.mimeType).toBe('image/webp');
      expect(result.extension).toBe('.webp');
    });

    it('should reject truncated buffers smaller than 12 bytes', () => {
      const truncatedJpeg = Buffer.from([0xff, 0xd8, 0xff]);
      expect(validateFileSignature(truncatedJpeg).isValid).toBe(false);

      const empty = Buffer.alloc(0);
      expect(validateFileSignature(empty).isValid).toBe(false);
    });

    it('should reject non-buffer or falsy inputs gracefully', () => {
      // @ts-expect-error testing invalid type
      expect(validateFileSignature(null).isValid).toBe(false);
      // @ts-expect-error testing invalid type
      expect(validateFileSignature(undefined).isValid).toBe(false);
      // @ts-expect-error testing invalid type
      expect(validateFileSignature('not-a-buffer').isValid).toBe(false);
    });

    it('should reject disguised shell scripts or executable headers', () => {
      // ELF executable header
      const elfBuffer = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]);
      expect(validateFileSignature(elfBuffer).isValid).toBe(false);

      // Windows MZ executable header
      const mzBuffer = Buffer.from('MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00\xff\xff', 'binary');
      expect(validateFileSignature(mzBuffer).isValid).toBe(false);

      // PHP shell script
      const phpBuffer = Buffer.from('<?php echo "evil payload"; ?>', 'utf-8');
      expect(validateFileSignature(phpBuffer).isValid).toBe(false);
    });
  });

  describe('verifyBufferMatchesMime', () => {
    it('should return true when buffer magic bytes match declared MIME type', () => {
      expect(verifyBufferMatchesMime(createJpegBuffer(), 'image/jpeg')).toBe(true);
      expect(verifyBufferMatchesMime(createPngBuffer(), 'image/png')).toBe(true);
      expect(verifyBufferMatchesMime(createWebpBuffer(), 'image/webp')).toBe(true);
    });

    it('should return false when buffer magic bytes contradict declared MIME type', () => {
      // Claiming JPEG but providing PNG
      expect(verifyBufferMatchesMime(createPngBuffer(), 'image/jpeg')).toBe(false);
      // Claiming PNG but providing WEBP
      expect(verifyBufferMatchesMime(createWebpBuffer(), 'image/png')).toBe(false);
      // Claiming WEBP but providing JPEG
      expect(verifyBufferMatchesMime(createJpegBuffer(), 'image/webp')).toBe(false);
    });
  });

  describe('matchesFileExtension', () => {
    it('should return true for compatible file extensions', () => {
      expect(matchesFileExtension('report.jpg', 'image/jpeg')).toBe(true);
      expect(matchesFileExtension('report.jpeg', 'image/jpeg')).toBe(true);
      expect(matchesFileExtension('pothole.PNG', 'image/png')).toBe(true);
      expect(matchesFileExtension('evidence.webp', 'image/webp')).toBe(true);
    });

    it('should return false for mismatched extensions', () => {
      expect(matchesFileExtension('report.png', 'image/jpeg')).toBe(false);
      expect(matchesFileExtension('report.exe', 'image/jpeg')).toBe(false);
      expect(matchesFileExtension('report.php', 'image/png')).toBe(false);
      expect(matchesFileExtension('report.sh', 'image/webp')).toBe(false);
    });
  });

  describe('getExtensionForMimeType', () => {
    it('should return expected extension for supported MIME types', () => {
      expect(getExtensionForMimeType('image/jpeg')).toBe('.jpg');
      expect(getExtensionForMimeType('image/png')).toBe('.png');
      expect(getExtensionForMimeType('image/webp')).toBe('.webp');
    });

    it('should return empty string for unsupported MIME types', () => {
      expect(getExtensionForMimeType('application/pdf')).toBe('');
      expect(getExtensionForMimeType('text/plain')).toBe('');
    });
  });
});

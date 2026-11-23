import path from 'path';

export interface FileSignatureResult {
  isValid: boolean;
  mimeType?: string;
  extension?: string;
}

const MIME_EXTENSION_MAP: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

/**
 * Validates the magic bytes of an in-memory buffer to verify actual file format.
 * Supported formats: JPEG, PNG, WEBP.
 */
export function validateFileSignature(buffer: Buffer): FileSignatureResult {
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length < 12) {
    return { isValid: false };
  }

  // 1. JPEG Check: 0xFF, 0xD8, 0xFF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return {
      isValid: true,
      mimeType: 'image/jpeg',
      extension: '.jpg',
    };
  }

  // 2. PNG Check: 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return {
      isValid: true,
      mimeType: 'image/png',
      extension: '.png',
    };
  }

  // 3. WEBP Check: 'RIFF' at 0..3 and 'WEBP' at 8..11
  // 'RIFF': 0x52, 0x49, 0x46, 0x46
  // 'WEBP': 0x57, 0x45, 0x42, 0x50
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return {
      isValid: true,
      mimeType: 'image/webp',
      extension: '.webp',
    };
  }

  return { isValid: false };
}

/**
 * Checks whether the buffer matches an expected MIME type and extension.
 */
export function verifyBufferMatchesMime(buffer: Buffer, claimedMimeType: string): boolean {
  const detected = validateFileSignature(buffer);
  if (!detected.isValid || !detected.mimeType) {
    return false;
  }
  return detected.mimeType.toLowerCase() === claimedMimeType.toLowerCase();
}

/**
 * Sanitizes and normalizes an image file extension based on verified MIME type.
 */
export function getExtensionForMimeType(mimeType: string): string {
  return MIME_EXTENSION_MAP[mimeType.toLowerCase()] || '';
}

/**
 * Validates if the file extension matches the verified MIME type.
 */
export function matchesFileExtension(filename: string, verifiedMimeType: string): boolean {
  const ext = path.extname(filename).toLowerCase();
  const normalizedMime = verifiedMimeType.toLowerCase();

  if (normalizedMime === 'image/jpeg') {
    return ext === '.jpg' || ext === '.jpeg';
  }
  if (normalizedMime === 'image/png') {
    return ext === '.png';
  }
  if (normalizedMime === 'image/webp') {
    return ext === '.webp';
  }

  return false;
}

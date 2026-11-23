import crypto from 'crypto';

/**
 * Crockford's Base32 alphabet.
 * Excludes ambiguous characters: 'I', 'L', 'O', and 'U' (to prevent accidental profanity and visual ambiguity).
 * Contains exactly 32 symbols: 0-9 and 22 uppercase letters.
 */
export const CROCKFORD_BASE32_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const RANDOM_SUFFIX_LENGTH = 8;
const TRACKING_NUMBER_REGEX = /^CF-\d{8}-[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{8}$/;

/**
 * Generates an 8-character random string from Crockford Base32 alphabet
 * using cryptographically secure randomness (crypto.randomBytes).
 * Because 32 divides 256 evenly (256 / 32 = 8), masking byte & 0x1F has zero modulo bias.
 */
export function generateRandomSuffix(length = RANDOM_SUFFIX_LENGTH): string {
  const randomBytes = crypto.randomBytes(length);
  let result = '';

  for (let i = 0; i < length; i++) {
    const byte = randomBytes[i];
    if (byte === undefined) {
      throw new Error('Entropy buffer index out of bounds');
    }
    // 0x1F is 31 in decimal (binary 00011111), selecting index 0..31 with uniform distribution
    result += CROCKFORD_BASE32_ALPHABET[byte & 0x1f];
  }

  return result;
}

/**
 * Formats a Date object into UTC YYYYMMDD string.
 * Strictly verifies the input is a valid Date instance before extracting UTC components.
 */
export function formatUtcDatePrefix(date: Date): string {
  if (!(date instanceof Date) || isNaN(date.getTime())) {
    throw new TypeError('Invalid Date provided for tracking number generation');
  }

  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}${month}${day}`;
}

/**
 * Generates a citizen-friendly, unguessable, collision-resistant tracking number.
 * Format: CF-YYYYMMDD-XXXXXXXX
 *
 * @param date Optional date for deterministic generation in tests (defaults to current UTC time)
 */
export function generateTrackingNumber(date: Date = new Date()): string {
  const datePrefix = formatUtcDatePrefix(date);
  const suffix = generateRandomSuffix(RANDOM_SUFFIX_LENGTH);
  return `CF-${datePrefix}-${suffix}`;
}

/**
 * Validates whether a string matches the required tracking number format.
 */
export function isValidTrackingNumber(trackingNumber: string): boolean {
  if (!trackingNumber || typeof trackingNumber !== 'string') {
    return false;
  }
  return TRACKING_NUMBER_REGEX.test(trackingNumber);
}

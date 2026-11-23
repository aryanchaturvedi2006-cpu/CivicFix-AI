import rateLimit from 'express-rate-limit';
import { Request, Response } from 'express';
import { sendError } from '../utils/response.util.js';

export const COMPLAINT_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const COMPLAINT_RATE_LIMIT_MAX = 5; // 5 submissions per 15 minutes

export interface ComplaintRateLimiterOptions {
  windowMs?: number;
  max?: number;
  skip?: (req: Request) => boolean;
}

/**
 * Key generator prioritizing authenticated user ID, falling back to client IP.
 * Guarantees per-citizen quota accounting regardless of network NAT or dynamic IP changes.
 */
export function getComplaintRateLimitKey(req: Request): string {
  if (req.user && req.user.id) {
    return `user:${req.user.id}`;
  }
  return `ip:${req.ip || 'unknown'}`;
}

/**
 * Factory function creating a complaint submission rate limiter.
 * Enables isolated instances with custom limits/windows for testing.
 *
 * NOTE ON STORAGE ARCHITECTURE:
 * This limiter utilizes express-rate-limit's default in-memory MemoryStore.
 * While fully appropriate for single-instance Node.js processes, development, and unit testing,
 * an in-memory store does not share counters across multiple clustered worker processes or containers.
 * For horizontally scaled multi-instance production deployments, a distributed store
 * (such as rate-limit-redis) must be configured.
 */
export function createComplaintRateLimiter(customOptions: ComplaintRateLimiterOptions = {}) {
  const windowMs = customOptions.windowMs ?? COMPLAINT_RATE_LIMIT_WINDOW_MS;
  const max = customOptions.max ?? COMPLAINT_RATE_LIMIT_MAX;

  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: getComplaintRateLimitKey,
    skip: customOptions.skip,
    handler: (_req: Request, res: Response): void => {
      sendError(
        res,
        'Too many complaint submissions. Please try again after 15 minutes.',
        429,
        'TOO_MANY_REQUESTS'
      );
    },
  });
}

/**
 * Default complaint submission rate limiter.
 * Configured for 5 submissions per 15-minute window.
 * Must be mounted BEFORE Multer multipart parsing to prevent memory consumption on rejected requests.
 */
export const complaintSubmissionLimiter = createComplaintRateLimiter();

import rateLimit from 'express-rate-limit';
import { env } from '../config/env.js';

export const globalRateLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: env.RATE_LIMIT_MAX_REQUESTS,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: {
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many requests from this IP, please try again later.',
    },
  },
});

export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: env.AUTH_RATE_LIMIT_MAX_REQUESTS,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: {
      code: 'AUTH_RATE_LIMIT_EXCEEDED',
      message: 'Too many authentication attempts, please try again after 15 minutes.',
    },
  },
});

export const TRACKING_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const TRACKING_RATE_LIMIT_MAX = 30; // 30 requests per 15-minute window per IP

export interface TrackingRateLimiterOptions {
  windowMs?: number;
  max?: number;
  skip?: (req: import('express').Request) => boolean;
}

/**
 * Factory for creating tracking lookup rate limiters.
 * Enforces per-IP limits to prevent tracking number enumeration.
 */
export function createTrackingRateLimiter(customOptions: TrackingRateLimiterOptions = {}) {
  const windowMs = customOptions.windowMs ?? TRACKING_RATE_LIMIT_WINDOW_MS;
  const max = customOptions.max ?? TRACKING_RATE_LIMIT_MAX;

  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      error: {
        code: 'TOO_MANY_REQUESTS',
        message: 'Too many tracking lookup requests. Please try again after 15 minutes.',
      },
    },
    ...customOptions,
  });
}

/**
 * Dedicated tracking rate limiter.
 * Mounted on GET /api/v1/complaints/tracking/:trackingNumber.
 */
export const trackingRateLimiter = createTrackingRateLimiter();

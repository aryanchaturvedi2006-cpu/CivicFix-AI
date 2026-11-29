import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import express, { Express, Request, Response, NextFunction } from 'express';
import {
  createComplaintRateLimiter,
  getComplaintRateLimitKey,
  COMPLAINT_RATE_LIMIT_MAX,
  COMPLAINT_RATE_LIMIT_WINDOW_MS,
  complaintSubmissionLimiter,
} from '../../src/middlewares/complaint-rate-limit.middleware.js';
import {
  createTrackingRateLimiter,
  TRACKING_RATE_LIMIT_MAX,
  TRACKING_RATE_LIMIT_WINDOW_MS,
  trackingRateLimiter,
} from '../../src/middlewares/rate-limit.middleware.js';
import { Role } from '../../src/constants/roles.js';

describe('Complaint Submission Rate Limiter Middleware', () => {
  describe('Default Production Configuration Constants', () => {
    it('should have standard production limits of 5 submissions per 15-minute window', () => {
      expect(COMPLAINT_RATE_LIMIT_MAX).toBe(5);
      expect(COMPLAINT_RATE_LIMIT_WINDOW_MS).toBe(15 * 60 * 1000);
    });

    it('should allow 5 submissions and reject the 6th request with 429 on default limiter', async () => {
      const prodApp = express();
      prodApp.set('trust proxy', 1);

      prodApp.post('/prod-complaint-submit', complaintSubmissionLimiter, (_req: Request, res: Response) => {
        res.status(201).json({ success: true, message: 'Complaint accepted' });
      });

      const testIp = '198.51.100.77';

      // First 5 requests must be allowed
      for (let i = 1; i <= 5; i++) {
        const res = await request(prodApp)
          .post('/prod-complaint-submit')
          .set('X-Forwarded-For', testIp);

        expect(res.status).toBe(201);
        expect(res.body.success).toBe(true);
        expect(res.headers['ratelimit-remaining']).toBe(String(5 - i));
      }

      // 6th request must be rejected with 429 Too Many Requests
      const rejectedRes = await request(prodApp)
        .post('/prod-complaint-submit')
        .set('X-Forwarded-For', testIp);

      expect(rejectedRes.status).toBe(429);
      expect(rejectedRes.body.success).toBe(false);
      expect(rejectedRes.body.error.code).toBe('TOO_MANY_REQUESTS');
      expect(rejectedRes.body.error.message).toContain('Too many complaint submissions');
    });
  });
  describe('getComplaintRateLimitKey', () => {
    it('should use authenticated citizen user ID as primary key', () => {
      const mockReq = {
        user: {
          id: 'usr-citizen-123',
          email: 'citizen@example.com',
          role: Role.CITIZEN,
          fullName: 'Jane Citizen',
        },
        ip: '192.168.1.50',
      } as unknown as Request;

      expect(getComplaintRateLimitKey(mockReq)).toBe('user:usr-citizen-123');
    });

    it('should fall back to client IP when user is unauthenticated', () => {
      const mockReq = {
        ip: '203.0.113.195',
      } as unknown as Request;

      expect(getComplaintRateLimitKey(mockReq)).toBe('ip:203.0.113.195');
    });

    it('should handle undefined IP gracefully', () => {
      const mockReq = {} as unknown as Request;
      expect(getComplaintRateLimitKey(mockReq)).toBe('ip:unknown');
    });
  });

  describe('Rate Limiting Enforcement', () => {
    let app: Express;
    let currentUser: { id: string; email: string; role: Role; fullName: string } | null = null;

    beforeEach(() => {
      app = express();
      // Match production Express proxy configuration (app.set('trust proxy', 1) in src/app.ts)
      app.set('trust proxy', 1);
      currentUser = null;

      // Mock authentication simulator middleware
      app.use((req: Request, _res: Response, next: NextFunction) => {
        if (currentUser) {
          req.user = currentUser;
        }
        next();
      });

      // Dedicated isolated test limiter: 3 requests per 1000ms
      const testLimiter = createComplaintRateLimiter({
        windowMs: 1000,
        max: 3,
      });

      app.post('/test-complaint-submit', testLimiter, (_req: Request, res: Response) => {
        res.status(201).json({ success: true, message: 'Complaint submitted' });
      });
    });

    it('should allow requests within the configured threshold', async () => {
      currentUser = {
        id: 'usr-citizen-allow',
        email: 'allow@example.com',
        role: Role.CITIZEN,
        fullName: 'Allow Citizen',
      };

      for (let i = 1; i <= 3; i++) {
        const res = await request(app).post('/test-complaint-submit');
        expect(res.status).toBe(201);
        expect(res.body.success).toBe(true);
        expect(res.headers['ratelimit-remaining']).toBe(String(3 - i));
      }
    });

    it('should block requests exceeding the configured test threshold (4th request blocked when max: 3 in test instance)', async () => {
      currentUser = {
        id: 'usr-citizen-block',
        email: 'block@example.com',
        role: Role.CITIZEN,
        fullName: 'Block Citizen',
      };

      // Send 3 allowed requests
      for (let i = 0; i < 3; i++) {
        const res = await request(app).post('/test-complaint-submit');
        expect(res.status).toBe(201);
      }

      // 4th request must be rejected
      const blockedRes = await request(app).post('/test-complaint-submit');
      expect(blockedRes.status).toBe(429);
      expect(blockedRes.body.success).toBe(false);
      expect(blockedRes.body.error).toBeDefined();
      expect(blockedRes.body.error.code).toBe('TOO_MANY_REQUESTS');
      expect(blockedRes.body.error.message).toContain('Too many complaint submissions');
    });

    it('should track rate limits independently across different authenticated users', async () => {
      // User 1 exhausts their 3 requests
      currentUser = {
        id: 'usr-citizen-user1',
        email: 'user1@example.com',
        role: Role.CITIZEN,
        fullName: 'User One',
      };

      for (let i = 0; i < 3; i++) {
        const res = await request(app).post('/test-complaint-submit');
        expect(res.status).toBe(201);
      }

      // User 1 is blocked on 4th request
      const blockedUser1 = await request(app).post('/test-complaint-submit');
      expect(blockedUser1.status).toBe(429);

      // User 2 makes a request - must NOT be affected by User 1's exhaustion
      currentUser = {
        id: 'usr-citizen-user2',
        email: 'user2@example.com',
        role: Role.CITIZEN,
        fullName: 'User Two',
      };

      const allowedUser2 = await request(app).post('/test-complaint-submit');
      expect(allowedUser2.status).toBe(201);
      expect(allowedUser2.body.success).toBe(true);
    });

    it('should track unauthenticated rate limits independently across different client IP addresses', async () => {
      currentUser = null; // Unauthenticated requests trigger IP fallback keying
      const ipAddressA = '203.0.113.10';
      const ipAddressB = '203.0.113.20';

      // IP A exhausts its 3 allowed submissions
      for (let i = 1; i <= 3; i++) {
        const res = await request(app)
          .post('/test-complaint-submit')
          .set('X-Forwarded-For', ipAddressA);
        expect(res.status).toBe(201);
      }

      // IP A is blocked on its 4th request
      const blockedResA = await request(app)
        .post('/test-complaint-submit')
        .set('X-Forwarded-For', ipAddressA);
      expect(blockedResA.status).toBe(429);
      expect(blockedResA.body.error.code).toBe('TOO_MANY_REQUESTS');

      // IP B submits requests independently; IP A's exhaustion must NOT consume IP B's quota
      for (let i = 1; i <= 3; i++) {
        const resB = await request(app)
          .post('/test-complaint-submit')
          .set('X-Forwarded-For', ipAddressB);
        expect(resB.status).toBe(201);
        expect(resB.body.success).toBe(true);
      }

      // IP B is blocked only when reaching its own 4th request
      const blockedResB = await request(app)
        .post('/test-complaint-submit')
        .set('X-Forwarded-For', ipAddressB);
      expect(blockedResB.status).toBe(429);
    });

    it('should reset limit after windowMs elapses', async () => {
      // Short window limiter: 2 requests per 200ms (resilient against CPU scheduling contention)
      const shortWindowApp = express();
      const shortLimiter = createComplaintRateLimiter({
        windowMs: 200,
        max: 2,
      });

      shortWindowApp.post('/test-short', shortLimiter, (_req: Request, res: Response) => {
        res.status(200).json({ success: true });
      });

      // Exhaust limit
      await request(shortWindowApp).post('/test-short');
      await request(shortWindowApp).post('/test-short');
      const blocked = await request(shortWindowApp).post('/test-short');
      expect(blocked.status).toBe(429);

      // Wait for window to expire
      await new Promise((resolve) => setTimeout(resolve, 250));

      // Next request should succeed
      const allowedAfterReset = await request(shortWindowApp).post('/test-short');
      expect(allowedAfterReset.status).toBe(200);
    });
  });

  describe('Tracking Lookup Rate Limiter Configuration and Behavior', () => {
    it('should have standard policy constants of 30 requests per 15-minute window', () => {
      expect(TRACKING_RATE_LIMIT_MAX).toBe(30);
      expect(TRACKING_RATE_LIMIT_WINDOW_MS).toBe(15 * 60 * 1000);
    });

    it('should create configurable tracking rate limiter with custom thresholds', async () => {
      const customLimiter = createTrackingRateLimiter({ max: 2, windowMs: 60 * 1000 });
      const testApp = express();
      testApp.set('trust proxy', 1);
      testApp.get('/test-tracking-limit', customLimiter, (_req: Request, res: Response) => {
        res.status(200).json({ success: true, tracking: 'CF-123' });
      });

      const testIp = '198.51.100.222';
      const res1 = await request(testApp).get('/test-tracking-limit').set('X-Forwarded-For', testIp);
      expect(res1.status).toBe(200);

      const res2 = await request(testApp).get('/test-tracking-limit').set('X-Forwarded-For', testIp);
      expect(res2.status).toBe(200);

      const res3 = await request(testApp).get('/test-tracking-limit').set('X-Forwarded-For', testIp);
      expect(res3.status).toBe(429);
      expect(res3.body.success).toBe(false);
      expect(res3.body.error.code).toBe('TOO_MANY_REQUESTS');
      expect(res3.body.error.message).toContain('Too many tracking lookup requests');
    });
  });
});

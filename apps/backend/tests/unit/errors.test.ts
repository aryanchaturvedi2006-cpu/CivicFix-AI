import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import { z } from 'zod';
import { errorHandler } from '../../src/middlewares/error.middleware.js';
import {
  AppError,
  NotFoundError,
  UnauthorizedError,
  ForbiddenError,
  ValidationError,
  ConflictError,
  BadGatewayError,
} from '../../src/utils/errors.js';

describe('Error Hierarchy Unit Tests', () => {
  it('should initialize AppError with expected defaults', () => {
    const error = new AppError('Server error', 500, 'CUSTOM_ERROR', ['detail']);
    expect(error.message).toBe('Server error');
    expect(error.statusCode).toBe(500);
    expect(error.code).toBe('CUSTOM_ERROR');
    expect(error.details).toEqual(['detail']);
    expect(error.isOperational).toBe(true);
  });

  it('should instantiate NotFoundError as 404', () => {
    const error = new NotFoundError('Item not found');
    expect(error.statusCode).toBe(404);
    expect(error.code).toBe('NOT_FOUND');
  });

  it('should instantiate UnauthorizedError as 401', () => {
    const error = new UnauthorizedError();
    expect(error.statusCode).toBe(401);
    expect(error.code).toBe('UNAUTHORIZED');
  });

  it('should instantiate ForbiddenError as 403', () => {
    const error = new ForbiddenError();
    expect(error.statusCode).toBe(403);
    expect(error.code).toBe('FORBIDDEN');
  });

  it('should instantiate ValidationError as 400', () => {
    const error = new ValidationError('Bad request', [{ field: 'email' }]);
    expect(error.statusCode).toBe(400);
    expect(error.code).toBe('VALIDATION_ERROR');
    expect(error.details).toHaveLength(1);
  });

  it('should instantiate ConflictError as 409', () => {
    const error = new ConflictError('Duplicate key');
    expect(error.statusCode).toBe(409);
    expect(error.code).toBe('CONFLICT');
  });

  it('should instantiate BadGatewayError as 502', () => {
    const error = new BadGatewayError();
    expect(error.statusCode).toBe(502);
    expect(error.code).toBe('BAD_GATEWAY');
  });
});

describe('Centralized errorHandler Middleware Tests', () => {
  it('should map Mongoose ValidationError to HTTP 400 with VALIDATION_ERROR', async () => {
    const app = express();
    app.get('/test-mongoose-val', (_req, _res, next) => {
      const err = {
        name: 'ValidationError',
        message: 'Validation failed',
        errors: {
          email: { path: 'email', message: 'Invalid email address format' },
        },
      };
      next(err);
    });
    app.use(errorHandler);

    const res = await request(app).get('/test-mongoose-val');
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.message).toBe('Validation failed');
    expect(res.body.error.details).toEqual([
      { path: 'email', message: 'Invalid email address format' },
    ]);
    expect(res.body.error.stack).toBeUndefined();
  });

  it('should correctly represent multiple invalid fields from Mongoose ValidationError', async () => {
    const app = express();
    app.get('/test-multi-val', (_req, _res, next) => {
      const err = {
        name: 'ValidationError',
        message: 'Validation failed: email, title',
        errors: {
          email: { path: 'email', message: 'Invalid email address format' },
          title: { path: 'title', message: 'Title is required' },
          category: { path: 'category', message: 'Invalid category' },
        },
      };
      next(err);
    });
    app.use(errorHandler);

    const res = await request(app).get('/test-multi-val');
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details).toHaveLength(3);
    expect(res.body.error.details).toEqual([
      { path: 'email', message: 'Invalid email address format' },
      { path: 'title', message: 'Title is required' },
      { path: 'category', message: 'Invalid category' },
    ]);
  });

  it('should not expose stack traces or database internals in the response envelope', async () => {
    const app = express();
    app.get('/test-leak', (_req, _res, next) => {
      const err = {
        name: 'ValidationError',
        message: 'Validation failed',
        stack: 'Error at /mongoose/models/complaint.js:42:15 \n at Connection.open ...',
        errors: {
          code: { path: 'code', message: 'Code is required' },
        },
        _internalTopology: { servers: ['127.0.0.1:27017'] },
      };
      next(err);
    });
    app.use(errorHandler);

    const res = await request(app).get('/test-leak');
    expect(res.status).toBe(400);
    expect(res.body.stack).toBeUndefined();
    expect(res.body.error.stack).toBeUndefined();
    expect(res.body._internalTopology).toBeUndefined();
    expect(res.body.error._internalTopology).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('mongoose/models');
  });

  it('should preserve ZodError mapping to HTTP 400 with VALIDATION_ERROR', async () => {
    const app = express();
    app.get('/test-zod', (_req, _res, next) => {
      const schema = z.object({ count: z.number() });
      try {
        schema.parse({ count: 'not-a-number' });
      } catch (zodErr) {
        next(zodErr);
      }
    });
    app.use(errorHandler);

    const res = await request(app).get('/test-zod');
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details).toBeDefined();
    expect(res.body.error.details[0].path).toBe('count');
  });

  it('should preserve Mongoose CastError mapping to HTTP 400 with INVALID_IDENTIFIER', async () => {
    const app = express();
    app.get('/test-cast', (_req, _res, next) => {
      next({ name: 'CastError', path: 'complaintId', value: '123' });
    });
    app.use(errorHandler);

    const res = await request(app).get('/test-cast');
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('INVALID_IDENTIFIER');
    expect(res.body.error.message).toContain('complaintId');
  });

  it('should preserve MongoDB 11000 duplicate key error mapping to HTTP 409 with DUPLICATE_RESOURCE', async () => {
    const app = express();
    app.get('/test-dup', (_req, _res, next) => {
      next({ code: 11000, keyPattern: { email: 1 } });
    });
    app.use(errorHandler);

    const res = await request(app).get('/test-dup');
    expect(res.status).toBe(409);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('DUPLICATE_RESOURCE');
    expect(res.body.error.message).toContain('email');
  });

  it('should map unhandled generic Error to HTTP 500 INTERNAL_SERVER_ERROR', async () => {
    const app = express();
    app.get('/test-500', (_req, _res, next) => {
      next(new Error('Unexpected disk failure'));
    });
    app.use(errorHandler);

    const res = await request(app).get('/test-500');
    expect(res.status).toBe(500);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('INTERNAL_SERVER_ERROR');
  });
});

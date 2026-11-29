import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../utils/errors.js';
import { sendError } from '../utils/response.util.js';
import { logger } from '../utils/logger.util.js';
import { env } from '../config/env.js';

export function errorHandler(
  err: Error | AppError,
  req: Request,
  res: Response,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _next: NextFunction
): void {
  // Capture request contextual metadata (omit passwords/tokens)
  const reqContext = {
    method: req.method,
    url: req.originalUrl,
    ip: req.ip,
  };

  // 1. Handled Domain AppError
  if (err instanceof AppError) {
    if (err.statusCode >= 500) {
      logger.error(`Server error during ${req.method} ${req.originalUrl}: ${err.message}`, err, reqContext);
    } else {
      logger.warn(`Operational warning during ${req.method} ${req.originalUrl}: ${err.message}`, {
        code: err.code,
        statusCode: err.statusCode,
        ...reqContext,
      });
    }

    sendError(res, err.message, err.statusCode, err.code, err.details);
    return;
  }

  // 2. Zod Validation Errors
  if (err instanceof ZodError) {
    const formattedDetails = err.errors.map((e) => ({
      path: e.path.join('.'),
      message: e.message,
    }));
    logger.warn(`Validation failure on ${req.method} ${req.originalUrl}`, { details: formattedDetails, ...reqContext });
    sendError(res, 'Request validation failed', 400, 'VALIDATION_ERROR', formattedDetails);
    return;
  }

  // 3. Malformed JSON Body
  if (err instanceof SyntaxError && 'body' in err) {
    logger.warn(`Malformed JSON body on ${req.method} ${req.originalUrl}`, reqContext);
    sendError(res, 'Malformed JSON in request payload', 400, 'INVALID_JSON_BODY');
    return;
  }

  // 4. Database Specific Error handling (MongoDB 11000)
  if (err && typeof err === 'object' && 'code' in err) {
    const errorCode = (err as { code: unknown }).code;
    if (errorCode === 11000) {
      const keyPattern = (err as { keyPattern?: Record<string, unknown> }).keyPattern;
      const fields = keyPattern ? Object.keys(keyPattern).join(', ') : 'field';
      logger.warn(`MongoDB unique constraint failure on [${fields}]`, reqContext);
      sendError(res, `A record with this ${fields} already exists`, 409, 'DUPLICATE_RESOURCE');
      return;
    }
  }

  // 5. Mongoose CastError (e.g. invalid ObjectId in query parameters)
  if (err && typeof err === 'object' && (err as { name?: string }).name === 'CastError') {
    const castError = err as { path?: string; value?: unknown };
    logger.warn(`Mongoose CastError on [${castError.path}]`, reqContext);
    sendError(res, `Invalid format for identifier '${castError.path}'`, 400, 'INVALID_IDENTIFIER');
    return;
  }

  // 6. Mongoose Schema Validation Errors (mongoose.Error.ValidationError)
  if (
    err &&
    typeof err === 'object' &&
    (err as { name?: string }).name === 'ValidationError' &&
    'errors' in err &&
    typeof (err as { errors: unknown }).errors === 'object' &&
    (err as { errors: Record<string, unknown> }).errors !== null
  ) {
    const mongooseErrors = (err as { errors: Record<string, { path?: string; message?: string }> }).errors;
    const formattedDetails = Object.entries(mongooseErrors).map(([key, val]) => ({
      path: val?.path || key,
      message: val?.message || 'Validation failed',
    }));
    logger.warn(`Mongoose validation failure on ${req.method} ${req.originalUrl}`, {
      details: formattedDetails,
      ...reqContext,
    });
    sendError(res, 'Validation failed', 400, 'VALIDATION_ERROR', formattedDetails);
    return;
  }

  // 7. Unhandled / Unexpected Errors
  logger.error(`Unhandled internal server error: ${err.message}`, err, reqContext);

  const safeMessage = env.NODE_ENV === 'production'
    ? 'An unexpected internal server error occurred'
    : err.message;

  sendError(res, safeMessage, 500, 'INTERNAL_SERVER_ERROR');
}

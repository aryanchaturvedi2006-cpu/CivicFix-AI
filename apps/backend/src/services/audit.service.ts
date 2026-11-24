import mongoose from 'mongoose';
import { AuditLogModel } from '../models/index.js';
import { logger } from '../utils/logger.util.js';

export interface AuditLogParams {
  userId?: string | null;
  action: string;
  entity: string;
  entityId: string;
  oldValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

const REDACTED_KEYS = new Set([
  'password',
  'passwordhash',
  'token',
  'accesstoken',
  'refreshtoken',
  'tokenhash',
  'secret',
  'authorization',
]);

function sanitizeValues(obj: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!obj) return null;
  const sanitized: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(obj)) {
    if (REDACTED_KEYS.has(key.toLowerCase())) {
      sanitized[key] = '[REDACTED]';
    } else if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      sanitized[key] = sanitizeValues(value as Record<string, unknown>);
    } else {
      sanitized[key] = value;
    }
  }

  return sanitized;
}

export class AuditService {
  /**
   * Safely records an audit log entry in the database.
   */
  public static async log(params: AuditLogParams): Promise<void> {
    try {
      const sanitizedOld = sanitizeValues(params.oldValues);
      const sanitizedNew = sanitizeValues(params.newValues);

      const parsedUserId =
        params.userId && mongoose.Types.ObjectId.isValid(params.userId)
          ? new mongoose.Types.ObjectId(params.userId)
          : null;

      await AuditLogModel.create({
        userId: parsedUserId,
        action: params.action,
        entity: params.entity,
        entityId: String(params.entityId),
        oldValues: sanitizedOld,
        newValues: sanitizedNew,
        ipAddress: params.ipAddress ?? null,
        userAgent: params.userAgent ?? null,
      });

      logger.info(`Audit Log: [${params.action}] on ${params.entity}:${params.entityId}`, {
        userId: params.userId,
        ip: params.ipAddress,
      });
    } catch (error) {
      // Never let an audit logging failure crash the primary business transaction, but log the failure
      logger.error('Failed to write audit log entry', error, {
        action: params.action,
        entity: params.entity,
        entityId: params.entityId,
      });
    }
  }
}

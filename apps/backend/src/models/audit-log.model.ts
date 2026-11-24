import mongoose, { Schema, Model } from 'mongoose';

export interface IAuditLog {
  userId?: mongoose.Types.ObjectId | null;
  action: string;
  entity: string;
  entityId: string;
  oldValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  createdAt: Date;
}

export type AuditLogModelType = Model<IAuditLog>;

const AuditLogSchema = new Schema<IAuditLog>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    action: {
      type: String,
      required: [true, 'Audit action is required'],
      trim: true,
      index: true,
    },
    entity: {
      type: String,
      required: [true, 'Entity name is required'],
      trim: true,
    },
    entityId: {
      type: String,
      required: [true, 'Entity ID is required'],
      trim: true,
    },
    oldValues: {
      type: Schema.Types.Mixed,
      default: null,
    },
    newValues: {
      type: Schema.Types.Mixed,
      default: null,
    },
    ipAddress: {
      type: String,
      default: null,
    },
    userAgent: {
      type: String,
      default: null,
    },
    createdAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  {
    timestamps: false,
    collection: 'audit_logs',
    bufferCommands: false,
  }
);

// Compound index for querying audit history by entity and specific entity ID
AuditLogSchema.index({ entity: 1, entityId: 1 });
AuditLogSchema.index({ createdAt: -1 });

export const AuditLogModel: AuditLogModelType =
  (mongoose.models.AuditLog as AuditLogModelType) ||
  mongoose.model<IAuditLog>('AuditLog', AuditLogSchema);

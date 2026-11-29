import mongoose, { Schema, Model } from 'mongoose';
import { EscalationLevel } from '../constants/status.js';

export interface IEscalationRecord {
  complaintId: mongoose.Types.ObjectId;
  level: EscalationLevel;
  overdueHours: number;
  reason: string;
  departmentId?: mongoose.Types.ObjectId | null;
  escalatedAt: Date;
  metadata?: Record<string, unknown> | null;
  createdAt: Date;
  updatedAt: Date;
}

export type EscalationRecordModelType = Model<IEscalationRecord>;

export const EscalationRecordSchema = new Schema<IEscalationRecord>(
  {
    complaintId: {
      type: Schema.Types.ObjectId,
      ref: 'Complaint',
      required: [true, 'Complaint ID is required'],
      index: true,
    },
    level: {
      type: String,
      enum: {
        values: Object.values(EscalationLevel),
        message: 'Invalid escalation level: {VALUE}',
      },
      required: [true, 'Escalation level is required'],
    },
    overdueHours: {
      type: Number,
      required: [true, 'Overdue hours is required'],
      min: [0, 'Overdue hours must be non-negative'],
    },
    reason: {
      type: String,
      required: [true, 'Escalation reason is required'],
      trim: true,
    },
    departmentId: {
      type: Schema.Types.ObjectId,
      ref: 'Department',
      default: null,
      index: true,
    },
    escalatedAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: null,
    },
  },
  {
    timestamps: true,
    collection: 'escalations',
  }
);

// Database-level unique constraint: A complaint cannot be escalated to the same level more than once
EscalationRecordSchema.index({ complaintId: 1, level: 1 }, { unique: true });

export const EscalationRecordModel: EscalationRecordModelType =
  (mongoose.models.EscalationRecord as EscalationRecordModelType) ||
  mongoose.model<IEscalationRecord>('EscalationRecord', EscalationRecordSchema);

import mongoose, { Schema, Model } from 'mongoose';

export enum NotificationType {
  COMPLAINT_SUBMITTED = 'COMPLAINT_SUBMITTED',
  COMPLAINT_ASSIGNED = 'COMPLAINT_ASSIGNED',
  STATUS_CHANGED = 'STATUS_CHANGED',
  PROOF_SUBMITTED = 'PROOF_SUBMITTED',
  COMPLAINT_RESOLVED = 'COMPLAINT_RESOLVED',
  SLA_BREACHED = 'SLA_BREACHED',
  SLA_ESCALATED = 'SLA_ESCALATED',
  SYSTEM = 'SYSTEM',
}

export interface INotification {
  userId: mongoose.Types.ObjectId;
  complaintId?: mongoose.Types.ObjectId | null;
  type: NotificationType;
  title: string;
  message: string;
  isRead: boolean;
  readAt?: Date | null;
  idempotencyKey?: string | null;
  metadata?: Record<string, unknown> | null;
  createdAt: Date;
}

export type NotificationModelType = Model<INotification>;

const NotificationSchema = new Schema<INotification>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User ID is required'],
      index: true,
    },
    complaintId: {
      type: Schema.Types.ObjectId,
      ref: 'Complaint',
      default: null,
      index: true,
    },
    type: {
      type: String,
      enum: {
        values: Object.values(NotificationType),
        message: 'Invalid notification type: {VALUE}',
      },
      default: NotificationType.SYSTEM,
      index: true,
    },
    title: {
      type: String,
      required: [true, 'Notification title is required'],
      trim: true,
    },
    message: {
      type: String,
      required: [true, 'Notification message is required'],
      trim: true,
    },
    isRead: {
      type: Boolean,
      default: false,
      index: true,
    },
    readAt: {
      type: Date,
      default: null,
    },
    idempotencyKey: {
      type: String,
      default: null,
      trim: true,
    },
    metadata: {
      type: Schema.Types.Mixed,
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
    collection: 'notifications',
  }
);

// Compound index for querying a user's unread notifications ordered by latest
NotificationSchema.index({ userId: 1, isRead: 1, createdAt: -1 });

// Compound index for paginated listing of all notifications for a user
NotificationSchema.index({ userId: 1, createdAt: -1 });

// Unique compound index with partial filter expression to guarantee idempotent notification creation per user
NotificationSchema.index(
  { userId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);

export const NotificationModel: NotificationModelType =
  (mongoose.models.Notification as NotificationModelType) ||
  mongoose.model<INotification>('Notification', NotificationSchema);

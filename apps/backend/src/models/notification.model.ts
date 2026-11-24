import mongoose, { Schema, Model } from 'mongoose';

export interface INotification {
  userId: mongoose.Types.ObjectId;
  complaintId?: mongoose.Types.ObjectId | null;
  title: string;
  message: string;
  isRead: boolean;
  readAt?: Date | null;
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
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: false,
    collection: 'notifications',
  }
);

// Compound index for querying a user's unread notifications ordered by latest
NotificationSchema.index({ userId: 1, isRead: 1, createdAt: -1 });

export const NotificationModel: NotificationModelType =
  (mongoose.models.Notification as NotificationModelType) ||
  mongoose.model<INotification>('Notification', NotificationSchema);

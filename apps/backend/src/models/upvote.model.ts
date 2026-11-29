import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IUpvote {
  complaintId: mongoose.Types.ObjectId;
  citizenId: mongoose.Types.ObjectId;
  createdAt: Date;
}

export type UpvoteDocument = IUpvote & Document;
export type UpvoteModelType = Model<IUpvote>;

const UpvoteSchema = new Schema<IUpvote>(
  {
    complaintId: {
      type: Schema.Types.ObjectId,
      ref: 'Complaint',
      required: [true, 'Complaint ID is required'],
      index: true,
    },
    citizenId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Citizen ID is required'],
      index: true,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: false,
    collection: 'upvotes',
  }
);

// Database-enforced unique constraint: one upvote per citizen per complaint
UpvoteSchema.index({ complaintId: 1, citizenId: 1 }, { unique: true });

export const UpvoteModel: UpvoteModelType =
  (mongoose.models.Upvote as UpvoteModelType) ||
  mongoose.model<IUpvote>('Upvote', UpvoteSchema);

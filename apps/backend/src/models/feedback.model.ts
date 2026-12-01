import mongoose, { Schema, Document } from 'mongoose';

export type SatisfactionLevel = 'SATISFIED' | 'PARTIALLY_SATISFIED' | 'NOT_SATISFIED';

export interface IFeedback extends Document {
  complaintId: mongoose.Types.ObjectId;
  citizenId: mongoose.Types.ObjectId;
  departmentId?: mongoose.Types.ObjectId | null;
  rating: number;
  satisfaction: SatisfactionLevel;
  comment?: string;
  createdAt: Date;
  updatedAt: Date;
}

const FeedbackSchema = new Schema<IFeedback>(
  {
    complaintId: {
      type: Schema.Types.ObjectId,
      ref: 'Complaint',
      required: true,
      unique: true,
      index: true,
    },
    citizenId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    departmentId: {
      type: Schema.Types.ObjectId,
      ref: 'Department',
      default: null,
      index: true,
    },
    rating: {
      type: Number,
      required: true,
      min: 1,
      max: 5,
    },
    satisfaction: {
      type: String,
      enum: ['SATISFIED', 'PARTIALLY_SATISFIED', 'NOT_SATISFIED'],
      required: true,
    },
    comment: {
      type: String,
      trim: true,
      maxlength: 1000,
      default: '',
    },
  },
  {
    timestamps: true,
  }
);

export const FeedbackModel =
  mongoose.models.Feedback || mongoose.model<IFeedback>('Feedback', FeedbackSchema);

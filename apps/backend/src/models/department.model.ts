import mongoose, { Schema, Model } from 'mongoose';
import { ComplaintCategory, SeverityLevel } from '../constants/status.js';

export interface ISLAPolicy {
  category: ComplaintCategory;
  severity: SeverityLevel;
  targetHours: number;
}

export interface IDepartment {
  name: string;
  code: string;
  description?: string | null;
  isActive?: boolean;
  slaPolicies: ISLAPolicy[];
  createdAt: Date;
  updatedAt: Date;
}

export type DepartmentModelType = Model<IDepartment>;

const SLAPolicySubSchema = new Schema<ISLAPolicy>(
  {
    category: {
      type: String,
      enum: {
        values: Object.values(ComplaintCategory),
        message: 'Invalid SLA policy category: {VALUE}',
      },
      required: [true, 'SLA policy category is required'],
    },
    severity: {
      type: String,
      enum: {
        values: Object.values(SeverityLevel),
        message: 'Invalid SLA policy severity: {VALUE}',
      },
      required: [true, 'SLA policy severity is required'],
    },
    targetHours: {
      type: Number,
      required: [true, 'Target hours is required'],
      min: [1, 'Target hours must be at least 1 hour'],
    },
  },
  {
    _id: false,
  }
);

const DepartmentSchema = new Schema<IDepartment>(
  {
    name: {
      type: String,
      required: [true, 'Department name is required'],
      unique: true,
      trim: true,
    },
    code: {
      type: String,
      required: [true, 'Department code is required'],
      unique: true,
      trim: true,
      uppercase: true,
    },
    description: {
      type: String,
      trim: true,
      default: null,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    slaPolicies: {
      type: [SLAPolicySubSchema],
      default: [],
    },
  },
  {
    timestamps: true,
    collection: 'departments',
  }
);

export const DepartmentModel: DepartmentModelType =
  (mongoose.models.Department as DepartmentModelType) ||
  mongoose.model<IDepartment>('Department', DepartmentSchema);

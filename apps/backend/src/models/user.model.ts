import mongoose, { Schema, Model } from 'mongoose';
import { Role } from '../constants/roles.js';

export interface IUser {
  email: string;
  phone?: string | null;
  googleId?: string | null;
  passwordHash: string;
  fullName: string;
  role: Role;
  isActive: boolean;
  departmentId?: mongoose.Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

export type UserModelType = Model<IUser>;

const UserSchema = new Schema<IUser>(
  {
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Invalid email address format'],
    },
    phone: {
      type: String,
      trim: true,
      default: null,
    },
    passwordHash: {
      type: String,
      required: [true, 'Password hash is required'],
      select: false,
    },
    googleId: {
      type: String,
      default: null,
    },
    fullName: {
      type: String,
      required: [true, 'Full name is required'],
      trim: true,
      minlength: [2, 'Full name must be at least 2 characters'],
    },
    role: {
      type: String,
      enum: {
        values: Object.values(Role),
        message: 'Invalid user role: {VALUE}',
      },
      default: Role.CITIZEN,
      index: true,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    departmentId: {
      type: Schema.Types.ObjectId,
      ref: 'Department',
      default: null,
      index: true,
    },
  },
  {
    timestamps: true,
    collection: 'users',
  }
);

// Unique partial index on phone: only enforces uniqueness when phone is an actual string (excludes null/undefined)
UserSchema.index(
  { phone: 1 },
  {
    unique: true,
    partialFilterExpression: { phone: { $type: 'string' } },
  }
);

// Unique partial index on googleId: only enforces uniqueness when googleId is an actual string (excludes null/undefined)
UserSchema.index(
  { googleId: 1 },
  {
    unique: true,
    partialFilterExpression: { googleId: { $type: 'string' } },
  }
);

export const UserModel: UserModelType =
  (mongoose.models.User as UserModelType) ||
  mongoose.model<IUser>('User', UserSchema);

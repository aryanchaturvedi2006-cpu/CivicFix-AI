import mongoose, { Schema, Model } from 'mongoose';
import {
  ComplaintCategory,
  SeverityLevel,
  ComplaintStatus,
  EscalationLevel,
  MediaType,
} from '../constants/status.js';

export interface IComplaintMedia {
  _id?: mongoose.Types.ObjectId;
  url: string;
  publicId?: string | null;
  mediaType: MediaType;
  mimeType: string;
  sizeBytes: number;
  uploadedById?: mongoose.Types.ObjectId | null;
  createdAt: Date;
}

export interface IComplaintStatusHistory {
  _id?: mongoose.Types.ObjectId;
  fromStatus: ComplaintStatus;
  toStatus: ComplaintStatus;
  changedById?: mongoose.Types.ObjectId | null;
  comment?: string | null;
  createdAt: Date;
}

export interface IComplaintAssignment {
  _id?: mongoose.Types.ObjectId;
  workerId: mongoose.Types.ObjectId;
  assignedById: mongoose.Types.ObjectId;
  assignedAt: Date;
  notes?: string | null;
  isActive: boolean;
}

export interface IGeoJSONPoint {
  type: 'Point';
  coordinates: [number, number]; // [longitude, latitude]
}

export type DuplicateCandidateReviewStatus = 'PENDING' | 'CONFIRMED' | 'DISMISSED';
export type DuplicateReviewStatus = 'NONE' | 'PENDING_REVIEW' | 'CONFIRMED_DUPLICATE' | 'DISMISSED';

export interface IAICandidateSimilarity {
  candidateId: mongoose.Types.ObjectId;
  similarityScore: number;
  semanticScore?: number | null;
  lexicalScore: number;
  sharedKeywords: string[];
  confidenceBand: 'LOW' | 'MEDIUM' | 'HIGH';
  distanceMeters?: number | null;
  combinedScore?: number | null;
  reviewStatus?: DuplicateCandidateReviewStatus;
  reviewedById?: mongoose.Types.ObjectId | null;
  reviewedAt?: Date | null;
  reviewNotes?: string | null;
}

export interface IAIMetadata {
  confidence: number;
  departmentCode?: string | null;
  keywords: string[];
  duplicateScore: number;
  modelVersion: string;
  isProcessed: boolean;
  attemptedAt: Date;
  processedAt?: Date | null;
  error?: string | null;
  candidateSimilarities?: IAICandidateSimilarity[];
}

export interface IComplaint {
  trackingNumber: string;
  citizenId: mongoose.Types.ObjectId;
  departmentId?: mongoose.Types.ObjectId | null;
  title: string;
  description: string;
  category: ComplaintCategory;
  suggestedCategory?: ComplaintCategory | null;
  severity: SeverityLevel;
  suggestedSeverity?: SeverityLevel | null;
  status: ComplaintStatus;

  // AI Prediction Metadata
  ai?: IAIMetadata | null;

  // Geospatial Information
  latitude: number;
  longitude: number;
  location: IGeoJSONPoint;
  address?: string | null;
  wardNumber?: string | null;

  // Duplicate Tracking
  isDuplicate: boolean;
  primaryComplaintId?: mongoose.Types.ObjectId | null;
  duplicateReviewStatus?: DuplicateReviewStatus;
  duplicateReviewedById?: mongoose.Types.ObjectId | null;
  duplicateReviewedAt?: Date | null;
  duplicateReviewNotes?: string | null;

  // Citizen Upvotes
  upvoteCount: number;
  priorityScore: number;

  // SLA and Escalation
  slaDeadline?: Date | null;
  slaBreached: boolean;
  breachedAt?: Date | null;
  isEscalated: boolean;
  escalatedAt?: Date | null;
  escalationLevel?: EscalationLevel | null;

  // Embedded Subdocuments
  media: IComplaintMedia[];
  statusHistory: IComplaintStatusHistory[];
  assignments: IComplaintAssignment[];

  createdAt: Date;
  updatedAt: Date;
}

export type ComplaintModelType = Model<IComplaint>;

const ComplaintMediaSubSchema = new Schema<IComplaintMedia>(
  {
    url: {
      type: String,
      required: [true, 'Media URL is required'],
      trim: true,
    },
    publicId: {
      type: String,
      default: null,
      trim: true,
    },
    mediaType: {
      type: String,
      enum: {
        values: Object.values(MediaType),
        message: 'Invalid media type: {VALUE}',
      },
      default: MediaType.INITIAL,
    },
    mimeType: {
      type: String,
      required: [true, 'MIME type is required'],
      trim: true,
    },
    sizeBytes: {
      type: Number,
      required: [true, 'Size in bytes is required'],
      min: [0, 'Size must be a non-negative number'],
    },
    uploadedById: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: true }
);

const ComplaintStatusHistorySubSchema = new Schema<IComplaintStatusHistory>(
  {
    fromStatus: {
      type: String,
      enum: {
        values: Object.values(ComplaintStatus),
        message: 'Invalid fromStatus: {VALUE}',
      },
      required: [true, 'fromStatus is required'],
    },
    toStatus: {
      type: String,
      enum: {
        values: Object.values(ComplaintStatus),
        message: 'Invalid toStatus: {VALUE}',
      },
      required: [true, 'toStatus is required'],
    },
    changedById: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    comment: {
      type: String,
      default: null,
      trim: true,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: true }
);

const ComplaintAssignmentSubSchema = new Schema<IComplaintAssignment>(
  {
    workerId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Worker ID is required'],
    },
    assignedById: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'AssignedBy ID is required'],
    },
    assignedAt: {
      type: Date,
      default: Date.now,
    },
    notes: {
      type: String,
      default: null,
      trim: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  { _id: true }
);

const GeoJSONPointSchema = new Schema<IGeoJSONPoint>(
  {
    type: {
      type: String,
      enum: ['Point'],
      default: 'Point',
      required: true,
    },
    coordinates: {
      type: [Number], // [longitude, latitude]
      required: true,
      validate: {
        validator: function (coords: number[]) {
          return (
            Array.isArray(coords) &&
            coords.length === 2 &&
            coords[0] >= -180 &&
            coords[0] <= 180 &&
            coords[1] >= -90 &&
            coords[1] <= 90
          );
        },
        message: 'Coordinates must be [longitude (-180..180), latitude (-90..90)]',
      },
    },
  },
  { _id: false }
);

const AICandidateSimilaritySubSchema = new Schema<IAICandidateSimilarity>(
  {
    candidateId: {
      type: Schema.Types.ObjectId,
      ref: 'Complaint',
      required: [true, 'Candidate ID is required'],
    },
    similarityScore: {
      type: Number,
      min: [0, 'Similarity score must be between 0 and 1'],
      max: [1, 'Similarity score must be between 0 and 1'],
      required: [true, 'Similarity score is required'],
    },
    semanticScore: {
      type: Number,
      min: [0, 'Semantic score must be between 0 and 1'],
      max: [1, 'Semantic score must be between 0 and 1'],
      default: null,
    },
    lexicalScore: {
      type: Number,
      min: [0, 'Lexical score must be between 0 and 1'],
      max: [1, 'Lexical score must be between 0 and 1'],
      required: [true, 'Lexical score is required'],
    },
    sharedKeywords: {
      type: [String],
      default: [],
    },
    confidenceBand: {
      type: String,
      enum: {
        values: ['LOW', 'MEDIUM', 'HIGH'],
        message: 'Invalid confidence band: {VALUE}',
      },
      default: 'LOW',
    },
    distanceMeters: {
      type: Number,
      min: [0, 'Distance cannot be negative'],
      default: null,
    },
    combinedScore: {
      type: Number,
      min: [0, 'Combined score must be between 0 and 1'],
      max: [1, 'Combined score must be between 0 and 1'],
      default: null,
    },
    reviewStatus: {
      type: String,
      enum: {
        values: ['PENDING', 'CONFIRMED', 'DISMISSED'],
        message: 'Invalid candidate review status: {VALUE}',
      },
      default: 'PENDING',
    },
    reviewedById: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    reviewNotes: {
      type: String,
      default: null,
      trim: true,
      maxlength: [500, 'Review notes cannot exceed 500 characters'],
    },
  },
  { _id: false }
);

const AIMetadataSubSchema = new Schema<IAIMetadata>(
  {
    confidence: {
      type: Number,
      min: [0, 'Confidence must be between 0 and 1'],
      max: [1, 'Confidence must be between 0 and 1'],
      default: 0,
    },
    departmentCode: {
      type: String,
      default: null,
      trim: true,
    },
    keywords: {
      type: [String],
      default: [],
    },
    duplicateScore: {
      type: Number,
      min: [0, 'Duplicate score must be non-negative'],
      default: 0,
    },
    modelVersion: {
      type: String,
      default: null,
      trim: true,
    },
    isProcessed: {
      type: Boolean,
      default: false,
    },
    attemptedAt: {
      type: Date,
      default: Date.now,
    },
    processedAt: {
      type: Date,
      default: null,
    },
    error: {
      type: String,
      default: null,
      trim: true,
    },
    candidateSimilarities: {
      type: [AICandidateSimilaritySubSchema],
      default: [],
    },
  },
  { _id: false }
);

const ComplaintSchema = new Schema<IComplaint>(
  {
    trackingNumber: {
      type: String,
      required: [true, 'Tracking number is required'],
      unique: true,
      uppercase: true,
      trim: true,
    },
    citizenId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Citizen ID is required'],
      index: true,
    },
    departmentId: {
      type: Schema.Types.ObjectId,
      ref: 'Department',
      default: null,
      index: true,
    },
    title: {
      type: String,
      required: [true, 'Title is required'],
      trim: true,
      minlength: [5, 'Title must be at least 5 characters long'],
      maxlength: [100, 'Title cannot exceed 100 characters'],
    },
    description: {
      type: String,
      required: [true, 'Description is required'],
      trim: true,
      minlength: [15, 'Description must be at least 15 characters long'],
      maxlength: [2000, 'Description cannot exceed 2000 characters'],
    },
    category: {
      type: String,
      enum: {
        values: Object.values(ComplaintCategory),
        message: 'Invalid complaint category: {VALUE}',
      },
      required: [true, 'Category is required'],
      index: true,
    },
    suggestedCategory: {
      type: String,
      enum: {
        values: Object.values(ComplaintCategory),
        message: 'Invalid suggested category: {VALUE}',
      },
      default: null,
    },
    severity: {
      type: String,
      enum: {
        values: Object.values(SeverityLevel),
        message: 'Invalid severity level: {VALUE}',
      },
      default: SeverityLevel.MEDIUM,
      index: true,
    },
    suggestedSeverity: {
      type: String,
      enum: {
        values: Object.values(SeverityLevel),
        message: 'Invalid suggested severity: {VALUE}',
      },
      default: null,
    },
    status: {
      type: String,
      enum: {
        values: Object.values(ComplaintStatus),
        message: 'Invalid complaint status: {VALUE}',
      },
      default: ComplaintStatus.SUBMITTED,
      index: true,
    },
    ai: {
      type: AIMetadataSubSchema,
      default: null,
    },

    // Geospatial Coordinates
    latitude: {
      type: Number,
      required: [true, 'Latitude is required'],
      min: [-90, 'Latitude must be between -90 and 90 degrees'],
      max: [90, 'Latitude must be between -90 and 90 degrees'],
    },
    longitude: {
      type: Number,
      required: [true, 'Longitude is required'],
      min: [-180, 'Longitude must be between -180 and 180 degrees'],
      max: [180, 'Longitude must be between -180 and 180 degrees'],
    },
    location: {
      type: GeoJSONPointSchema,
      default: function (this: any) {
        if (this && typeof this.latitude === 'number' && typeof this.longitude === 'number') {
          return {
            type: 'Point',
            coordinates: [this.longitude, this.latitude],
          };
        }
        return undefined;
      },
      required: [true, 'Geospatial location is required'],
    },
    address: {
      type: String,
      default: null,
      trim: true,
      maxlength: [255, 'Address cannot exceed 255 characters'],
    },
    wardNumber: {
      type: String,
      default: null,
      trim: true,
      maxlength: [50, 'Ward number cannot exceed 50 characters'],
    },

    // Duplicate Tracking
    isDuplicate: {
      type: Boolean,
      default: false,
    },
    primaryComplaintId: {
      type: Schema.Types.ObjectId,
      ref: 'Complaint',
      default: null,
    },
    duplicateReviewStatus: {
      type: String,
      enum: {
        values: ['NONE', 'PENDING_REVIEW', 'CONFIRMED_DUPLICATE', 'DISMISSED'],
        message: 'Invalid duplicate review status: {VALUE}',
      },
      default: 'NONE',
      index: true,
    },
    duplicateReviewedById: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    duplicateReviewedAt: {
      type: Date,
      default: null,
    },
    duplicateReviewNotes: {
      type: String,
      default: null,
      trim: true,
      maxlength: [1000, 'Duplicate review notes cannot exceed 1000 characters'],
    },

    // Citizen Upvotes
    upvoteCount: {
      type: Number,
      default: 0,
      min: [0, 'Upvote count cannot be negative'],
      index: true,
    },
    priorityScore: {
      type: Number,
      default: 0,
      min: [0, 'Priority score cannot be negative'],
      index: true,
    },

    // Decoupled SLA and Escalation
    slaDeadline: {
      type: Date,
      default: null,
      index: true,
    },
    slaBreached: {
      type: Boolean,
      default: false,
    },
    breachedAt: {
      type: Date,
      default: null,
    },
    isEscalated: {
      type: Boolean,
      default: false,
      index: true,
    },
    escalatedAt: {
      type: Date,
      default: null,
    },
    escalationLevel: {
      type: String,
      enum: {
        values: Object.values(EscalationLevel),
        message: 'Invalid escalation level: {VALUE}',
      },
      default: null,
    },

    // Embedded Subdocument Arrays
    media: {
      type: [ComplaintMediaSubSchema],
      default: [],
    },
    statusHistory: {
      type: [ComplaintStatusHistorySubSchema],
      default: [],
    },
    assignments: {
      type: [ComplaintAssignmentSubSchema],
      default: [],
    },
  },
  {
    timestamps: true,
    collection: 'complaints',
  }
);

// Pre-validation middleware: auto-sync GeoJSON location from latitude/longitude or vice versa
ComplaintSchema.pre('validate', function () {
  if (this.latitude !== undefined && this.longitude !== undefined) {
    if (!this.location || !this.location.coordinates || this.location.coordinates.length !== 2) {
      this.location = {
        type: 'Point',
        coordinates: [this.longitude, this.latitude],
      };
    } else {
      // Keep coordinates aligned with latitude and longitude fields
      this.location.coordinates = [this.longitude, this.latitude];
    }
  } else if (this.location && Array.isArray(this.location.coordinates) && this.location.coordinates.length === 2) {
    this.longitude = this.location.coordinates[0];
    this.latitude = this.location.coordinates[1];
  }
});

// Indexes for query optimization
ComplaintSchema.index({ citizenId: 1, createdAt: -1 });
ComplaintSchema.index({ status: 1, departmentId: 1 });
ComplaintSchema.index({ departmentId: 1, createdAt: -1 });
ComplaintSchema.index({ category: 1, createdAt: -1 });
ComplaintSchema.index({ location: '2dsphere' });
ComplaintSchema.index({ createdAt: -1 });

export const ComplaintModel: ComplaintModelType =
  (mongoose.models.Complaint as ComplaintModelType) ||
  mongoose.model<IComplaint>('Complaint', ComplaintSchema);

import type {} from 'multer';
import mongoose from 'mongoose';
import {
  ComplaintCategory,
  ComplaintStatus,
  SeverityLevel,
  EscalationLevel,
  MediaType,
} from '../constants/status.js';
import { Role } from '../constants/roles.js';
import { ComplaintModel, UserModel, DepartmentModel, UpvoteModel, DuplicateReviewStatus } from '../models/index.js';
import { env } from '../config/env.js';
import { DuplicateDetectionService, CitizenDuplicateSuggestion } from './duplicate-detection.service.js';
import { SubmitComplaintInput } from '../validators/complaint.validator.js';
import { IStorageProvider, StoredFile } from './storage/storage.interface.js';
import { getStorageProvider, cleanupUploadedFiles } from './storage/index.js';
import { AuditService } from './audit.service.js';
import { NotificationService } from './notification.service.js';
import { generateTrackingNumber } from '../utils/tracking.util.js';
import { parseDateBoundary } from '../utils/date.util.js';
import { calculateHaversineDistance } from '../utils/geo.util.js';
import { calculateSlaDeadline } from '../config/sla.config.js';
import { AppError, NotFoundError, ValidationError, ConflictError, InternalServerError, ForbiddenError, BadGatewayError } from '../utils/errors.js';
import { logger } from '../utils/logger.util.js';
import { ComplaintStateMachine, SYSTEM_ROLE } from './state-machine.service.js';
import { AIClient } from './ai-client.service.js';
import {
  assessComplaintPriority,
  getPriorityLevel,
  ComplaintPriorityAssessment,
  ComplaintPriorityLevel,
  getPriorityScoreRange,
} from './priority-scoring.service.js';

export const DEFAULT_DUPLICATE_RADIUS_METRES = env.DUPLICATE_RADIUS_METERS;
export const DEFAULT_DUPLICATE_TIME_WINDOW_DAYS = env.DUPLICATE_TIME_WINDOW_DAYS;

/**
 * Service input contract for complaint submission.
 * Aligns with the validated request body structure from complaint.validator.
 */
export interface SubmitComplaintServiceInput extends SubmitComplaintInput {
  title: string;
  description: string;
  category: ComplaintCategory;
  latitude: number;
  longitude: number;
  address?: string;
  wardNumber?: string;
}

/**
 * Generic shape of an uploaded media file accepted by the service context.
 * Compatible with Express.Multer.File while allowing lightweight test mocks.
 */
export interface ComplaintMediaFileInput {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size?: number;
}

/**
 * Execution context provided alongside complaint submission input.
 * Contains citizen identity from authenticated session, optional uploaded media files,
 * and request origin metadata for audit logging.
 */
export interface SubmitComplaintContext {
  citizenId: string;
  files?: Express.Multer.File[] | ComplaintMediaFileInput[];
  ipAddress?: string;
  userAgent?: string;
  autoDetectDuplicates?: boolean;
  duplicateRadiusMeters?: number;
  skipAi?: boolean;
}

/**
 * Representation of a persisted media attachment associated with a complaint.
 * Reflects database entity properties without exposing internal storage implementation paths.
 */
export interface StoredMediaResult {
  id: string;
  complaintId: string;
  url: string;
  publicId: string | null;
  mediaType: MediaType;
  mimeType: string;
  sizeBytes: number;
  uploadedById?: string | null;
  createdAt: Date;
}

/**
 * Immutable response contract returned upon successful complaint submission and retrieval.
 */
export interface ComplaintSubmissionResult {
  id: string;
  trackingNumber: string;
  citizenId: string;
  departmentId?: string | null;
  title: string;
  description: string;
  category: ComplaintCategory;
  suggestedCategory?: ComplaintCategory | null;
  severity: SeverityLevel;
  suggestedSeverity?: SeverityLevel | null;
  status: ComplaintStatus;
  latitude: number;
  longitude: number;
  address: string | null;
  wardNumber: string | null;
  isDuplicate?: boolean;
  primaryComplaintId?: string | null;
  duplicateReviewStatus?: DuplicateReviewStatus;
  duplicateWarning?: {
    hasPotentialDuplicates: boolean;
    message: string;
    suggestions: CitizenDuplicateSuggestion[];
  } | null;
  primaryComplaint?: {
    id: string;
    trackingNumber: string;
    title: string;
    category: ComplaintCategory;
    upvoteCount: number;
  } | null;
  upvoteCount?: number;
  priorityScore?: number;
  priority: ComplaintPriorityAssessment;
  slaDeadline?: Date | null;
  slaBreached?: boolean;
  isEscalated?: boolean;
  escalationLevel?: EscalationLevel | null;
  ai?: {
    confidence: number;
    departmentCode?: string | null;
    keywords: string[];
    duplicateScore: number;
    modelVersion: string;
    isProcessed: boolean;
    attemptedAt: Date;
    processedAt?: Date | null;
    error?: string | null;
    candidateSimilarities?: Array<{
      candidateId: string;
      similarityScore: number;
      semanticScore: number | null;
      lexicalScore: number;
      sharedKeywords: string[];
      confidenceBand: 'LOW' | 'MEDIUM' | 'HIGH';
      distanceMeters?: number | null;
      combinedScore?: number | null;
      reviewStatus?: 'PENDING' | 'CONFIRMED' | 'DISMISSED';
    }>;
  } | null;
  createdAt: Date;
  updatedAt: Date;
  media: StoredMediaResult[];
  statusHistory?: Array<{
    id?: string;
    fromStatus: ComplaintStatus;
    toStatus: ComplaintStatus;
    changedById?: string | null;
    comment?: string | null;
    createdAt: Date;
  }>;
  assignments?: Array<{
    id?: string;
    workerId: string;
    assignedById: string;
    assignedAt: Date;
    notes?: string | null;
    isActive: boolean;
  }>;
}

/**
 * Filtered task representation returned by the worker task queue.
 */
export interface WorkerTaskResult {
  id: string;
  trackingNumber: string;
  title: string;
  description: string;
  category: ComplaintCategory;
  severity: SeverityLevel;
  status: ComplaintStatus;
  location: {
    type: 'Point';
    coordinates: [number, number];
  };
  latitude: number;
  longitude: number;
  address: string | null;
  wardNumber: string | null;
  upvoteCount?: number;
  priorityScore?: number;
  slaDeadline: Date | null;
  slaBreached: boolean;
  isEscalated: boolean;
  escalationLevel: EscalationLevel | null;
  assignment: {
    workerId: string;
    assignedAt: Date;
    notes: string | null;
    assignedById: string;
  } | null;
  media: StoredMediaResult[];
  statusHistory: Array<{
    id?: string;
    fromStatus: ComplaintStatus;
    toStatus: ComplaintStatus;
    changedById: string | null;
    comment: string | null;
    createdAt: Date;
  }>;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Query filter options for complaint listings (Admin global, Citizen, and Department listings).
 */
export interface ComplaintFilterOptions {
  page?: number;
  limit?: number;
  status?: ComplaintStatus;
  category?: ComplaintCategory;
  severity?: SeverityLevel;
  priority?: ComplaintPriorityLevel;
  sort?: 'priority' | 'newest';
  from?: string | Date;
  to?: string | Date;
  search?: string;
  unrouted?: boolean;
  departmentId?: string;
}

/**
 * Maximum number of attempts allowed for generating and committing a unique tracking number.
 */
const MAX_TRACKING_ATTEMPTS = 3;

/**
 * Core business service for managing the lifecycle of civic complaints.
 * Migrated to Mongoose for MongoDB Atlas / MongoDB 7 storage with embedded subdocuments.
 */
export class ComplaintService {
  private readonly storage: IStorageProvider;

  /**
   * Calculates the baseline 0-100 score before text-derived safety and impact adjustments.
   * Severity is the strongest signal, followed by upvotes, complaint age,
   * and a category-specific municipal response weight.
   */
  public static calculatePriorityScore(
    category: ComplaintCategory,
    severity: SeverityLevel,
    upvotes: number,
    createdAt: Date | string,
    evaluatedAt: Date | string = new Date()
  ): number {
    const severityWeight: Record<SeverityLevel, number> = {
      [SeverityLevel.LOW]: 10,
      [SeverityLevel.MEDIUM]: 20,
      [SeverityLevel.HIGH]: 35,
      [SeverityLevel.CRITICAL]: 50,
    };
    const categoryWeight: Record<ComplaintCategory, number> = {
      [ComplaintCategory.WATER_LEAKAGE]: 25,
      [ComplaintCategory.DRAINAGE]: 25,
      [ComplaintCategory.ROAD_DAMAGE]: 20,
      [ComplaintCategory.STREETLIGHT]: 15,
      [ComplaintCategory.GARBAGE]: 15,
      [ComplaintCategory.OTHER]: 10,
    };

    const safeCategory = categoryWeight[category] === undefined ? ComplaintCategory.OTHER : category;
    const safeSeverity = severityWeight[severity] === undefined ? SeverityLevel.MEDIUM : severity;
    const parsedCreatedAt = new Date(createdAt).getTime();
    const parsedEvaluationTime = new Date(evaluatedAt).getTime();
    const ageMs = Number.isFinite(parsedCreatedAt) && Number.isFinite(parsedEvaluationTime)
      ? Math.max(0, parsedEvaluationTime - parsedCreatedAt)
      : 0;
    const ageHours = ageMs / (60 * 60 * 1000);
    const ageScore = Math.min(20, ageHours * 0.25);
    const safeUpvotes = Number.isFinite(upvotes) ? Math.max(0, upvotes) : 0;
    const upvoteScore = Math.min(15, safeUpvotes * 1.5);
    return Math.min(
      100,
      Math.round(severityWeight[safeSeverity] + upvoteScore + ageScore + categoryWeight[safeCategory])
    );
  }

  /**
   * Initializes ComplaintService with an optional storage provider.
   */
  constructor(storageProvider?: IStorageProvider) {
    this.storage = storageProvider ?? getStorageProvider();
  }

  /**
   * Returns the configured storage provider instance.
   */
  public getStorageProvider(): IStorageProvider {
    return this.storage;
  }

  /**
   * Best-effort cleanup of stored files during rollback.
   * Ensures cleanup failures are logged without masking the root cause error.
   */
  private async safeCleanup(files: StoredFile[]): Promise<void> {
    if (files.length === 0) {
      return;
    }
    try {
      await cleanupUploadedFiles(files, this.storage);
    } catch (cleanupError) {
      logger.warn('Unexpected error during media cleanup rollback', {
        error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
      });
    }
  }

  /**
   * Checks whether a caught error is a unique constraint violation on trackingNumber
   * (supporting native MongoDB error 11000).
   */
  public isTrackingCollision(error: unknown): boolean {
    if (typeof error === 'object' && error !== null) {
      if ('code' in error) {
        const code = (error as { code: unknown }).code;
        // Native MongoDB duplicate key error 11000
        if (code === 11000) {
          const keyPattern = (error as { keyPattern?: Record<string, unknown> }).keyPattern;
          if (keyPattern && 'trackingNumber' in keyPattern) {
            return true;
          }
          const message = (error as { message?: string }).message || '';
          if (message.includes('trackingNumber')) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /**
   * Maps an internal Mongoose Complaint document to the standardized DTO response.
   */
  public static mapDocToResult(doc: any, viewerRole?: Role): ComplaintSubmissionResult {
    const isCitizen = viewerRole === Role.CITIZEN;
    const complaintId = doc._id ? doc._id.toString() : (doc.id?.toString ? doc.id.toString() : String(doc.id));
    const citizenIdStr = doc.citizenId?._id
      ? doc.citizenId._id.toString()
      : (doc.citizenId?.toString ? doc.citizenId.toString() : String(doc.citizenId));
    const deptIdStr = doc.departmentId?._id
      ? doc.departmentId._id.toString()
      : (doc.departmentId?.toString ? doc.departmentId.toString() : (doc.departmentId ?? null));

    const mediaList: StoredMediaResult[] = Array.isArray(doc.media)
      ? doc.media.map((m: any) => ({
          id: m._id ? m._id.toString() : (m.id?.toString ? m.id.toString() : String(m.id)),
          complaintId,
          url: m.url,
          publicId: m.publicId ?? null,
          mediaType: m.mediaType,
          mimeType: m.mimeType,
          sizeBytes: m.sizeBytes,
          uploadedById: m.uploadedById?._id
            ? m.uploadedById._id.toString()
            : (m.uploadedById?.toString ? m.uploadedById.toString() : (m.uploadedById ?? null)),
          createdAt: m.createdAt instanceof Date ? m.createdAt : new Date(m.createdAt),
        }))
      : [];

    const historyList = Array.isArray(doc.statusHistory)
      ? doc.statusHistory.map((h: any) => ({
          id: h._id ? h._id.toString() : (h.id?.toString ? h.id.toString() : String(h.id)),
          fromStatus: h.fromStatus,
          toStatus: h.toStatus,
          changedById: h.changedById?._id
            ? h.changedById._id.toString()
            : (h.changedById?.toString ? h.changedById.toString() : (h.changedById ?? null)),
          comment: h.comment ?? null,
          createdAt: h.createdAt instanceof Date ? h.createdAt : new Date(h.createdAt),
        }))
      : [];

    const assignmentsList = Array.isArray(doc.assignments)
      ? doc.assignments.map((a: any) => ({
          id: a._id ? a._id.toString() : (a.id?.toString ? a.id.toString() : String(a.id)),
          workerId: a.workerId?._id ? a.workerId._id.toString() : a.workerId?.toString(),
          assignedById: a.assignedById?._id ? a.assignedById._id.toString() : a.assignedById?.toString(),
          assignedAt: a.assignedAt instanceof Date ? a.assignedAt : new Date(a.assignedAt),
          notes: a.notes ?? null,
          isActive: a.isActive ?? true,
        }))
      : [];

    const category = Object.values(ComplaintCategory).includes(doc.category)
      ? doc.category
      : ComplaintCategory.OTHER;
    const severity = Object.values(SeverityLevel).includes(doc.suggestedSeverity)
      ? doc.suggestedSeverity
      : Object.values(SeverityLevel).includes(doc.severity)
        ? doc.severity
        : SeverityLevel.MEDIUM;
    const upvoteCount = typeof doc.upvoteCount === 'number' && Number.isFinite(doc.upvoteCount)
      ? doc.upvoteCount
      : 0;
    const createdAt = doc.createdAt ? new Date(doc.createdAt) : new Date();
    const hasStoredPriorityScore = typeof doc.priorityScore === 'number' && Number.isFinite(doc.priorityScore);
    const computedPriority = assessComplaintPriority({
      category,
      severity,
      title: doc.title,
      description: doc.description,
      upvotes: upvoteCount,
      baseScore: ComplaintService.calculatePriorityScore(category, severity, upvoteCount, createdAt),
    });
    const priorityScore = hasStoredPriorityScore ? doc.priorityScore : computedPriority.score;
    const priority = hasStoredPriorityScore
      ? {
          ...computedPriority,
          score: priorityScore,
          level: getPriorityLevel(priorityScore),
        }
      : computedPriority;

    return {
      id: complaintId,
      trackingNumber: doc.trackingNumber,
      citizenId: citizenIdStr,
      departmentId: deptIdStr,
      title: doc.title,
      description: doc.description,
      category: doc.category,
      suggestedCategory: doc.suggestedCategory ?? null,
      severity: doc.severity,
      suggestedSeverity: doc.suggestedSeverity ?? null,
      status: doc.status,
      latitude: doc.latitude,
      longitude: doc.longitude,
      address: doc.address ?? null,
      wardNumber: doc.wardNumber ?? null,
      isDuplicate: doc.isDuplicate ?? false,
      primaryComplaintId: doc.primaryComplaintId ? (doc.primaryComplaintId._id ? doc.primaryComplaintId._id.toString() : doc.primaryComplaintId.toString()) : null,
      ...(!isCitizen ? { duplicateReviewStatus: doc.duplicateReviewStatus ?? 'NONE' } : {}),
      primaryComplaint: doc.primaryComplaintId && typeof doc.primaryComplaintId === 'object' && doc.primaryComplaintId.trackingNumber
        ? {
            id: doc.primaryComplaintId._id ? doc.primaryComplaintId._id.toString() : (doc.primaryComplaintId.id?.toString ? doc.primaryComplaintId.id.toString() : String(doc.primaryComplaintId.id)),
            trackingNumber: doc.primaryComplaintId.trackingNumber,
            title: doc.primaryComplaintId.title,
            category: doc.primaryComplaintId.category,
            upvoteCount: typeof doc.primaryComplaintId.upvoteCount === 'number' ? doc.primaryComplaintId.upvoteCount : 0,
          }
        : null,
      upvoteCount,
      priorityScore,
      priority,
      slaDeadline: doc.slaDeadline ? new Date(doc.slaDeadline) : null,
      slaBreached: doc.slaBreached ?? false,
      isEscalated: doc.isEscalated ?? false,
      escalationLevel: doc.escalationLevel ?? null,
      ai: doc.ai
        ? {
            confidence: typeof doc.ai.confidence === 'number' ? doc.ai.confidence : 0,
            departmentCode: doc.ai.departmentCode ?? null,
            keywords: Array.isArray(doc.ai.keywords) ? doc.ai.keywords : [],
            duplicateScore: typeof doc.ai.duplicateScore === 'number' ? doc.ai.duplicateScore : 0,
            modelVersion: doc.ai.modelVersion || 'rule-engine-v1',
            isProcessed: Boolean(doc.ai.isProcessed),
            attemptedAt: doc.ai.attemptedAt instanceof Date ? doc.ai.attemptedAt : new Date(doc.ai.attemptedAt || doc.createdAt || Date.now()),
            processedAt: doc.ai.processedAt ? (doc.ai.processedAt instanceof Date ? doc.ai.processedAt : new Date(doc.ai.processedAt)) : null,
            error: doc.ai.error ?? null,
            candidateSimilarities: Array.isArray(doc.ai.candidateSimilarities)
              ? doc.ai.candidateSimilarities
                  .filter((cs: any) => !isCitizen || cs.reviewStatus !== 'DISMISSED')
                  .map((cs: any) => ({
                  candidateId: cs.candidateId?._id
                    ? cs.candidateId._id.toString()
                    : (cs.candidateId?.toString ? cs.candidateId.toString() : String(cs.candidateId)),
                  similarityScore: typeof cs.similarityScore === 'number' ? cs.similarityScore : 0,
                  semanticScore: typeof cs.semanticScore === 'number' ? cs.semanticScore : null,
                  lexicalScore: typeof cs.lexicalScore === 'number' ? cs.lexicalScore : 0,
                  sharedKeywords: Array.isArray(cs.sharedKeywords) ? cs.sharedKeywords : [],
                  confidenceBand: cs.confidenceBand || 'LOW',
                  ...(typeof cs.distanceMeters === 'number' ? { distanceMeters: cs.distanceMeters } : {}),
                  ...(typeof cs.combinedScore === 'number' ? { combinedScore: cs.combinedScore } : {}),
                  ...(!isCitizen && cs.reviewStatus ? { reviewStatus: cs.reviewStatus } : {}),
                }))
              : [],
          }
        : null,
      createdAt: doc.createdAt instanceof Date ? doc.createdAt : new Date(doc.createdAt),
      updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt : new Date(doc.updatedAt),
      media: mediaList,
      statusHistory: historyList,
      assignments: assignmentsList,
    };
  }

  /**
   * Maps an internal Mongoose Complaint document to the worker task dashboard DTO.
   * Extracts the active assignment belonging to the specified worker and excludes sensitive internal fields.
   */
  public static mapDocToWorkerTask(doc: any, workerId: string): WorkerTaskResult {
    const complaintId = doc._id ? doc._id.toString() : (doc.id?.toString ? doc.id.toString() : String(doc.id));

    const mediaList: StoredMediaResult[] = Array.isArray(doc.media)
      ? doc.media.map((m: any) => ({
          id: m._id ? m._id.toString() : (m.id?.toString ? m.id.toString() : String(m.id)),
          complaintId,
          url: m.url,
          publicId: m.publicId ?? null,
          mediaType: m.mediaType,
          mimeType: m.mimeType,
          sizeBytes: m.sizeBytes,
          uploadedById: m.uploadedById?._id
            ? m.uploadedById._id.toString()
            : (m.uploadedById?.toString ? m.uploadedById.toString() : (m.uploadedById ?? null)),
          createdAt: m.createdAt instanceof Date ? m.createdAt : new Date(m.createdAt),
        }))
      : [];

    const historyList = Array.isArray(doc.statusHistory)
      ? doc.statusHistory.map((h: any) => ({
          id: h._id ? h._id.toString() : (h.id?.toString ? h.id.toString() : String(h.id)),
          fromStatus: h.fromStatus,
          toStatus: h.toStatus,
          changedById: h.changedById?._id
            ? h.changedById._id.toString()
            : (h.changedById?.toString ? h.changedById.toString() : (h.changedById ?? null)),
          comment: h.comment ?? null,
          createdAt: h.createdAt instanceof Date ? h.createdAt : new Date(h.createdAt),
        }))
      : [];

    const activeAssignment = Array.isArray(doc.assignments)
      ? doc.assignments.find(
          (a: any) =>
            a.isActive === true &&
            ((a.workerId?._id ? a.workerId._id.toString() : (a.workerId?.toString ? a.workerId.toString() : String(a.workerId))) === workerId)
        )
      : null;

    return {
      id: complaintId,
      trackingNumber: doc.trackingNumber,
      title: doc.title,
      description: doc.description,
      category: doc.category,
      severity: doc.severity,
      status: doc.status,
      location: doc.location ?? {
        type: 'Point',
        coordinates: [doc.longitude ?? 0, doc.latitude ?? 0],
      },
      latitude: doc.latitude,
      longitude: doc.longitude,
      address: doc.address ?? null,
      wardNumber: doc.wardNumber ?? null,
      upvoteCount: typeof doc.upvoteCount === 'number' ? doc.upvoteCount : 0,
      priorityScore: typeof doc.priorityScore === 'number'
        ? doc.priorityScore
        : ComplaintService.calculatePriorityScore(doc.category, doc.severity, doc.upvoteCount ?? 0, doc.createdAt),
      slaDeadline: doc.slaDeadline ? new Date(doc.slaDeadline) : null,
      slaBreached: doc.slaBreached ?? false,
      isEscalated: doc.isEscalated ?? false,
      escalationLevel: doc.escalationLevel ?? null,
      assignment: activeAssignment
        ? {
            workerId,
            assignedAt: activeAssignment.assignedAt instanceof Date ? activeAssignment.assignedAt : new Date(activeAssignment.assignedAt),
            notes: activeAssignment.notes ?? null,
            assignedById: activeAssignment.assignedById?._id
              ? activeAssignment.assignedById._id.toString()
              : (activeAssignment.assignedById?.toString ? activeAssignment.assignedById.toString() : String(activeAssignment.assignedById)),
          }
        : null,
      media: mediaList,
      statusHistory: historyList,
      createdAt: doc.createdAt instanceof Date ? doc.createdAt : new Date(doc.createdAt),
      updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt : new Date(doc.updatedAt),
    };
  }

  /**
   * Submits a civic complaint with optional media attachments.
   *
   * Flow:
   * 1. Validates citizen identity context before performing any I/O.
   * 2. Sequentially stores uploaded files via the storage provider.
   * 3. Executes an atomic Mongoose Complaint document creation with embedded media and statusHistory.
   * 4. Implements bounded retry on tracking number uniqueness collisions (up to 3x).
   * 5. Cleans up stored media files on unrecoverable database or storage failure.
   * 6. Performs non-blocking audit logging post-transaction.
   */
  public async submitComplaint(
    input: SubmitComplaintServiceInput,
    context: SubmitComplaintContext
  ): Promise<ComplaintSubmissionResult> {
    // Step 0: Validate citizenId context before any storage uploads or DB operations
    if (
      !context ||
      typeof context.citizenId !== 'string' ||
      context.citizenId.trim() === ''
    ) {
      throw new AppError(
        'Valid citizenId is required for complaint submission',
        400,
        'INVALID_CITIZEN_ID'
      );
    }

    const trimmedCitizenId = context.citizenId.trim();
    const files = context.files ?? [];
    const storedFiles: StoredFile[] = [];

    // Step 1: Upload media files sequentially
    for (const file of files) {
      try {
        const stored = await this.storage.upload({
          buffer: file.buffer,
          originalName: file.originalname,
          mimeType: file.mimetype,
        });
        storedFiles.push(stored);
      } catch (uploadError) {
        logger.error('Failed to upload complaint media file', uploadError as Error, {
          citizenId: context.citizenId,
          filename: file.originalname,
        });

        // Compensating rollback: delete all files successfully stored so far
        await this.safeCleanup(storedFiles);

        if (uploadError instanceof AppError) {
          throw uploadError;
        }
        throw new AppError('Failed to persist uploaded media file', 500);
      }
    }

    // Step 2: Citizen verification (if connected to database)
    const citizenObjectId = mongoose.Types.ObjectId.isValid(trimmedCitizenId)
      ? new mongoose.Types.ObjectId(trimmedCitizenId)
      : (trimmedCitizenId as any);

    if (mongoose.Types.ObjectId.isValid(trimmedCitizenId) && mongoose.connection.readyState === 1) {
      try {
        const citizen = await UserModel.findById(citizenObjectId);
        if (!citizen) {
          await this.safeCleanup(storedFiles);
          throw new AppError(
            'The authenticated citizen account does not exist or has been removed',
            400,
            'CITIZEN_NOT_FOUND'
          );
        }
      } catch (userLookupErr) {
        if (userLookupErr instanceof AppError) {
          throw userLookupErr;
        }
      }
    }

    // Step 2.5: Optional automatic duplicate detection
    let duplicatePrimary: any = null;
    if (context.autoDetectDuplicates === true) {
      const radius = context.duplicateRadiusMeters ?? DEFAULT_DUPLICATE_RADIUS_METRES;
      duplicatePrimary = await this.findDuplicateCandidate(
        {
          category: input.category,
          latitude: input.latitude,
          longitude: input.longitude,
        },
        radius,
        DEFAULT_DUPLICATE_TIME_WINDOW_DAYS
      );
    }

    // Step 3: Database atomic document creation with tracking collision retry
    let createdResult: ComplaintSubmissionResult | null = null;

    for (let attempt = 1; attempt <= MAX_TRACKING_ATTEMPTS; attempt++) {
      const trackingNumber = generateTrackingNumber();

      try {
        const initialComment = duplicatePrimary
          ? `Complaint submitted by citizen. Automatically linked as duplicate of complaint #${duplicatePrimary.trackingNumber}`
          : 'Complaint submitted by citizen';

        const slaDeadline = duplicatePrimary
          ? (duplicatePrimary.slaDeadline ? new Date(duplicatePrimary.slaDeadline) : calculateSlaDeadline(input.category, SeverityLevel.MEDIUM, duplicatePrimary.createdAt))
          : calculateSlaDeadline(input.category, SeverityLevel.MEDIUM);

        const complaint = await ComplaintModel.create({
          trackingNumber,
          citizenId: citizenObjectId,
          title: input.title.trim(),
          description: input.description.trim(),
          category: input.category,
          severity: SeverityLevel.MEDIUM,
          priorityScore: assessComplaintPriority({
            category: input.category,
            severity: SeverityLevel.MEDIUM,
            title: input.title,
            description: input.description,
            baseScore: ComplaintService.calculatePriorityScore(
              input.category,
              SeverityLevel.MEDIUM,
              0,
              new Date()
            ),
          }).score,
          status: ComplaintStatus.SUBMITTED,
          latitude: input.latitude,
          longitude: input.longitude,
          address: input.address ? input.address.trim() : null,
          wardNumber: input.wardNumber ? input.wardNumber.trim() : null,
          isDuplicate: duplicatePrimary !== null,
          primaryComplaintId: duplicatePrimary ? duplicatePrimary._id : null,
          upvoteCount: 0,
          slaDeadline,
          slaBreached: false,
          isEscalated: false,
          escalationLevel: null,
          media: storedFiles.map((sf) => ({
            url: sf.url,
            publicId: sf.publicId,
            mediaType: MediaType.INITIAL,
            mimeType: sf.mimeType,
            sizeBytes: sf.size,
            createdAt: new Date(),
          })),
          statusHistory: [
            {
              fromStatus: ComplaintStatus.SUBMITTED,
              toStatus: ComplaintStatus.SUBMITTED,
              changedById: citizenObjectId,
              comment: initialComment,
              createdAt: new Date(),
            },
          ],
          assignments: [],
        });

        createdResult = ComplaintService.mapDocToResult(complaint);

        // Step 3.5: Concurrent Duplicate Race Condition Guard (Part A2)
        // If this complaint was created as a primary, check if a concurrent submission near the same spot
        // was created at the exact same moment. If so, determine deterministic winner by ObjectId timestamp.
        if (!duplicatePrimary && context.autoDetectDuplicates === true) {
          const radius = context.duplicateRadiusMeters ?? DEFAULT_DUPLICATE_RADIUS_METRES;
          const concurrentCandidate = await this.findDuplicateCandidate(
            {
              category: input.category,
              latitude: input.latitude,
              longitude: input.longitude,
            },
            radius,
            DEFAULT_DUPLICATE_TIME_WINDOW_DAYS,
            complaint._id
          );

          if (concurrentCandidate) {
            const thisId = complaint._id.toString();
            const candId = concurrentCandidate._id.toString();
            if (candId < thisId) {
              // The concurrent candidate was created slightly earlier; link this complaint to it as duplicate
              const rootPrimary =
                concurrentCandidate.isDuplicate && concurrentCandidate.primaryComplaintId
                  ? (await ComplaintModel.findById(concurrentCandidate.primaryComplaintId)) || concurrentCandidate
                  : concurrentCandidate;

              complaint.isDuplicate = true;
              complaint.primaryComplaintId = rootPrimary._id;
              if (rootPrimary.slaDeadline) {
                complaint.slaDeadline = rootPrimary.slaDeadline;
              }
              await complaint.save();

              try {
                await UpvoteModel.create([
                  {
                    complaintId: rootPrimary._id,
                    citizenId: citizenObjectId,
                  },
                ]);
                await ComplaintModel.findByIdAndUpdate(rootPrimary._id, {
                  $inc: { upvoteCount: 1, priorityScore: 1.5 },
                });
              } catch {
                // Ignore collision if already upvoted
              }

              createdResult = ComplaintService.mapDocToResult(complaint);
              createdResult.isDuplicate = true;
              createdResult.primaryComplaintId = rootPrimary._id.toString();
              createdResult.primaryComplaint = {
                id: rootPrimary._id.toString(),
                trackingNumber: rootPrimary.trackingNumber,
                title: rootPrimary.title,
                category: rootPrimary.category,
                upvoteCount: (rootPrimary.upvoteCount ?? 0) + 1,
              };

              try {
                await AuditService.log({
                  userId: context.citizenId,
                  action: 'COMPLAINT_DUPLICATE_AUTO_DETECTED',
                  entity: 'Complaint',
                  entityId: complaint._id.toString(),
                  newValues: {
                    primaryComplaintId: rootPrimary._id.toString(),
                    primaryTrackingNumber: rootPrimary.trackingNumber,
                    concurrentResolution: true,
                  },
                  ipAddress: context.ipAddress,
                  userAgent: context.userAgent,
                });
              } catch {
                // Non-blocking audit log
              }
            }
          }
        }

        if (duplicatePrimary) {
          try {
            await UpvoteModel.create([
              {
                complaintId: duplicatePrimary._id,
                citizenId: citizenObjectId,
              },
            ]);
            await ComplaintModel.findByIdAndUpdate(duplicatePrimary._id, {
              $inc: { upvoteCount: 1, priorityScore: 1.5 },
            });
          } catch {
            // Already upvoted primary issue by this citizen; ignore collision
          }

          createdResult.isDuplicate = true;
          createdResult.primaryComplaintId = duplicatePrimary._id.toString();
          createdResult.primaryComplaint = {
            id: duplicatePrimary._id.toString(),
            trackingNumber: duplicatePrimary.trackingNumber,
            title: duplicatePrimary.title,
            category: duplicatePrimary.category,
            upvoteCount: (duplicatePrimary.upvoteCount ?? 0) + 1,
          };

          try {
            await AuditService.log({
              userId: context.citizenId,
              action: 'COMPLAINT_DUPLICATE_AUTO_DETECTED',
              entity: 'Complaint',
              entityId: complaint._id.toString(),
              newValues: {
                primaryComplaintId: duplicatePrimary._id.toString(),
                primaryTrackingNumber: duplicatePrimary.trackingNumber,
              },
              ipAddress: context.ipAddress,
              userAgent: context.userAgent,
            });
          } catch (auditErr) {
            logger.warn('Failed to record duplicate auto-detection audit log', {
              error: (auditErr as Error).message,
            });
          }
        }

        // Step 3.6: AI Classification & Enrichment (M5.6)
        if (context.skipAi !== true) {
          const attemptedAt = new Date();
          try {
            let imageUrl: string | undefined;
            if (storedFiles.length > 0 && storedFiles[0].url) {
              const u = storedFiles[0].url;
              if (u.startsWith('http://') || u.startsWith('https://')) {
                imageUrl = u;
              }
            }

            const aiResponse = await AIClient.classify({
              title: input.title.trim(),
              description: input.description.trim(),
              latitude: input.latitude,
              longitude: input.longitude,
              imageUrl,
            });

            if (
              aiResponse &&
              typeof aiResponse.category === 'string' &&
              typeof aiResponse.severity === 'string'
            ) {
              const processedAt = new Date();
              ComplaintStateMachine.validateTransition(
                complaint.status,
                ComplaintStatus.AI_PROCESSED,
                SYSTEM_ROLE
              );

              complaint.suggestedCategory = (
                Object.values(ComplaintCategory) as string[]
              ).includes(aiResponse.category)
                ? (aiResponse.category as ComplaintCategory)
                : null;
              complaint.suggestedSeverity = (
                Object.values(SeverityLevel) as string[]
              ).includes(aiResponse.severity)
                ? (aiResponse.severity as SeverityLevel)
                : null;

              complaint.ai = {
                confidence:
                  typeof aiResponse.confidence === 'number'
                    ? Math.max(0, Math.min(1, aiResponse.confidence))
                    : 0,
                departmentCode:
                  typeof aiResponse.departmentCode === 'string'
                    ? aiResponse.departmentCode
                    : null,
                keywords: Array.isArray(aiResponse.keywords)
                  ? aiResponse.keywords
                  : [],
                duplicateScore:
                  typeof aiResponse.duplicateScore === 'number'
                    ? Math.max(0, aiResponse.duplicateScore)
                    : 0,
                modelVersion: aiResponse.modelVersion || 'rule-engine-v1',
                isProcessed: true,
                attemptedAt,
                processedAt,
                error: null,
              };

              complaint.status = ComplaintStatus.AI_PROCESSED;
              complaint.priorityScore = assessComplaintPriority({
                category: complaint.category,
                severity: complaint.suggestedSeverity ?? complaint.severity,
                title: complaint.title,
                description: complaint.description,
                upvotes: complaint.upvoteCount ?? 0,
                baseScore: ComplaintService.calculatePriorityScore(
                  complaint.category,
                  complaint.suggestedSeverity ?? complaint.severity,
                  complaint.upvoteCount ?? 0,
                  complaint.createdAt
                ),
              }).score;
              complaint.statusHistory.push({
                fromStatus: ComplaintStatus.SUBMITTED,
                toStatus: ComplaintStatus.AI_PROCESSED,
                changedById: null,
                comment: `AI classification complete: suggested category ${aiResponse.category}, severity ${aiResponse.severity} (confidence: ${((aiResponse.confidence ?? 0) * 100).toFixed(1)}%)`,
                createdAt: processedAt,
              });

              await complaint.save();

              const prevPrimary = createdResult?.primaryComplaint;
              createdResult = ComplaintService.mapDocToResult(complaint);
              if (prevPrimary && createdResult) {
                createdResult.primaryComplaint = prevPrimary;
              }

              try {
                await AuditService.log({
                  userId: context.citizenId,
                  action: 'AI_PROCESS_COMPLAINT',
                  entity: 'Complaint',
                  entityId: complaint._id.toString(),
                  newValues: {
                    suggestedCategory: complaint.suggestedCategory,
                    suggestedSeverity: complaint.suggestedSeverity,
                    confidence: complaint.ai.confidence,
                    departmentCode: complaint.ai.departmentCode,
                    keywords: complaint.ai.keywords,
                    duplicateScore: complaint.ai.duplicateScore,
                    modelVersion: complaint.ai.modelVersion,
                  },
                  ipAddress: context.ipAddress ?? null,
                  userAgent: context.userAgent ?? null,
                });
              } catch (auditErr) {
                logger.warn('Failed to record AI classification audit log', {
                  complaintId: complaint._id.toString(),
                  error: (auditErr as Error).message,
                });
              }
            } else {
              // Invalid AI response format; preserve SUBMITTED status and record error
              complaint.ai = {
                confidence: 0,
                departmentCode: null,
                keywords: [],
                duplicateScore: 0,
                modelVersion: 'rule-engine-v1',
                isProcessed: false,
                attemptedAt,
                processedAt: null,
                error: 'INVALID_AI_RESPONSE',
              };
              await complaint.save();

              const prevPrimary = createdResult?.primaryComplaint;
              createdResult = ComplaintService.mapDocToResult(complaint);
              if (prevPrimary && createdResult) {
                createdResult.primaryComplaint = prevPrimary;
              }
            }
          } catch (aiError) {
            const safeErrorCode =
              aiError instanceof BadGatewayError
                ? aiError.code
                : (aiError as any)?.code || 'AI_SERVICE_UNAVAILABLE';
            logger.warn(
              'AI classification skipped or failed during complaint intake',
              {
                complaintId: complaint._id.toString(),
                error: (aiError as Error).message,
                code: safeErrorCode,
              }
            );

            try {
              complaint.ai = {
                confidence: 0,
                departmentCode: null,
                keywords: [],
                duplicateScore: 0,
                modelVersion: 'rule-engine-v1',
                isProcessed: false,
                attemptedAt,
                processedAt: null,
                error: safeErrorCode,
              };
              await complaint.save();

              const prevPrimary = createdResult?.primaryComplaint;
              createdResult = ComplaintService.mapDocToResult(complaint);
              if (prevPrimary && createdResult) {
                createdResult.primaryComplaint = prevPrimary;
              }
            } catch {
              // Document remains in SUBMITTED with null/default ai metadata
            }
          }
        }

        // Step 3.7: Advisory Similarity Comparison (M5.7C)
        if (context.skipAi !== true) {
          try {
            const advisoryCandidates = await this.findAdvisorySimilarityCandidates(
              {
                category: input.category,
                latitude: input.latitude,
                longitude: input.longitude,
              },
              context.duplicateRadiusMeters ?? DEFAULT_DUPLICATE_RADIUS_METRES,
              DEFAULT_DUPLICATE_TIME_WINDOW_DAYS,
              complaint._id,
              5
            );

            if (advisoryCandidates.length > 0) {
              const simResponse = await AIClient.compareSimilarity({
                target: {
                  id: complaint._id.toString(),
                  title: input.title.trim(),
                  description: input.description.trim(),
                },
                candidates: advisoryCandidates,
              });

              if (simResponse && Array.isArray(simResponse.comparisons)) {
                if (!complaint.ai) {
                  complaint.ai = {
                    confidence: 0,
                    departmentCode: null,
                    keywords: [],
                    duplicateScore: 0,
                    modelVersion: simResponse.modelVersion || 'rule-engine-v1',
                    isProcessed: false,
                    attemptedAt: new Date(),
                    processedAt: null,
                    error: null,
                    candidateSimilarities: [],
                  };
                }
                const candidateMetaById = new Map<string, any>();
                try {
                  const candidateIds = simResponse.comparisons.map(
                    (c) => new mongoose.Types.ObjectId(c.candidateId)
                  );
                  const metaQuery = ComplaintModel.find({ _id: { $in: candidateIds } });
                  const metaDocs =
                    metaQuery && typeof (metaQuery as any).select === 'function'
                      ? await (metaQuery as any)
                          .select('trackingNumber title category status latitude longitude createdAt')
                          .lean()
                      : Array.isArray(metaQuery)
                        ? metaQuery
                        : [];
                  if (Array.isArray(metaDocs)) {
                    for (const md of metaDocs) {
                      if (md && md._id) {
                        candidateMetaById.set(md._id.toString(), md);
                      }
                    }
                  }
                } catch {
                  // Safe fallback when ComplaintModel.find is mocked without chaining
                }

                const radiusUsed = context.duplicateRadiusMeters ?? DEFAULT_DUPLICATE_RADIUS_METRES;
                complaint.ai.candidateSimilarities = simResponse.comparisons.map((c) => {
                  const meta = candidateMetaById.get(c.candidateId);
                  const dist =
                    meta &&
                    typeof meta.latitude === 'number' &&
                    typeof meta.longitude === 'number'
                      ? Number(
                          calculateHaversineDistance(
                            input.latitude,
                            input.longitude,
                            meta.latitude,
                            meta.longitude
                          ).toFixed(2)
                        )
                      : null;
                  const combined =
                    dist !== null && meta?.category && meta?.status
                      ? DuplicateDetectionService.computeCombinedScore({
                          textSimilarity: c.similarityScore,
                          distanceMeters: dist,
                          radiusMeters: radiusUsed,
                          categoryA: input.category,
                          categoryB: meta.category,
                          candidateStatus: meta.status,
                        })
                      : null;

                  return {
                    candidateId: new mongoose.Types.ObjectId(c.candidateId),
                    similarityScore: c.similarityScore,
                    semanticScore: c.semanticScore,
                    lexicalScore: c.lexicalScore,
                    sharedKeywords: c.sharedKeywords,
                    confidenceBand: c.confidenceBand,
                    distanceMeters: dist,
                    combinedScore: combined,
                    reviewStatus: 'PENDING' as const,
                  };
                });

                const flaggedComparisons = simResponse.comparisons.filter((c) => {
                  const stored = complaint.ai?.candidateSimilarities?.find(
                    (cs) => cs.candidateId.toString() === c.candidateId
                  );
                  const effectiveScore =
                    typeof stored?.combinedScore === 'number'
                      ? stored.combinedScore
                      : c.similarityScore;
                  return (
                    c.similarityScore >= env.DUPLICATE_SIMILARITY_THRESHOLD &&
                    effectiveScore >= env.DUPLICATE_SIMILARITY_THRESHOLD
                  );
                });
                if (flaggedComparisons.length > 0 && !complaint.isDuplicate) {
                  complaint.duplicateReviewStatus = 'PENDING_REVIEW';
                }

                await complaint.save();

                const prevPrimary = createdResult?.primaryComplaint;
                createdResult = ComplaintService.mapDocToResult(complaint);
                if (prevPrimary && createdResult) {
                  createdResult.primaryComplaint = prevPrimary;
                }
                if (flaggedComparisons.length > 0 && createdResult) {
                  const candidateById = new Map(advisoryCandidates.map((ac) => [ac.id, ac]));
                  createdResult.duplicateWarning = {
                    hasPotentialDuplicates: true,
                    message:
                      'Similar complaint(s) were found nearby. Your complaint has been registered with its own tracking number and flagged for admin review.',
                    suggestions: flaggedComparisons.map((fc) => {
                      const cand = candidateById.get(fc.candidateId) as any;
                      const meta = candidateMetaById.get(fc.candidateId);
                      const stored = complaint.ai?.candidateSimilarities?.find(
                        (cs) => cs.candidateId.toString() === fc.candidateId
                      );
                      return {
                        complaintId: fc.candidateId,
                        trackingNumber: meta?.trackingNumber || cand?.trackingNumber || '',
                        title: meta?.title || cand?.title || '',
                        category: meta?.category || cand?.category || input.category,
                        status: meta?.status || cand?.status || ComplaintStatus.SUBMITTED,
                        distanceMeters:
                          typeof stored?.distanceMeters === 'number'
                            ? stored.distanceMeters
                            : typeof cand?.distanceMeters === 'number'
                              ? cand.distanceMeters
                              : 0,
                        similarityScore: fc.similarityScore,
                        confidenceBand: fc.confidenceBand,
                        sharedKeywords: fc.sharedKeywords,
                        createdAt: meta?.createdAt
                          ? new Date(meta.createdAt)
                          : cand?.createdAt
                            ? new Date(cand.createdAt)
                            : new Date(),
                      };
                    }),
                  };
                }
              }
            }
          } catch (simErr) {
            logger.warn(
              'AI similarity comparison failed during intake; continuing without advisory similarity scores',
              {
                complaintId: complaint._id.toString(),
                error: (simErr as Error).message,
              }
            );
          }
        }

        break;
      } catch (error) {
        if (this.isTrackingCollision(error) && attempt < MAX_TRACKING_ATTEMPTS) {
          logger.warn(
            `Tracking number collision for '${trackingNumber}' on attempt ${attempt} of ${MAX_TRACKING_ATTEMPTS}. Retrying with new tracking number...`,
            { trackingNumber, attempt }
          );
          continue;
        }

        // Permanent failure: clean up uploaded files and propagate error
        await this.safeCleanup(storedFiles);

        if (error instanceof AppError) {
          throw error;
        }

        if (this.isTrackingCollision(error)) {
          logger.error('Exhausted maximum retry attempts for tracking number collision', error as Error, {
            attempts: MAX_TRACKING_ATTEMPTS,
          });
          throw new AppError(
            'Unable to generate a unique tracking number after multiple attempts. Please try again.',
            500,
            'TRACKING_COLLISION_EXHAUSTED'
          );
        }

        logger.error('Database transaction failed during complaint submission', error as Error, {
          citizenId: context.citizenId,
        });
        throw new AppError('Failed to record complaint in database', 500);
      }
    }

    if (!createdResult) {
      throw new AppError('Unexpected failure during complaint creation', 500);
    }

    // Step 4: Post-transaction audit logging (non-blocking)
    try {
      await AuditService.log({
        userId: context.citizenId,
        action: 'COMPLAINT_SUBMITTED',
        entity: 'Complaint',
        entityId: createdResult.id,
        newValues: {
          trackingNumber: createdResult.trackingNumber,
          category: createdResult.category,
          title: createdResult.title,
          mediaCount: storedFiles.length,
        },
        ipAddress: context.ipAddress ?? null,
        userAgent: context.userAgent ?? null,
      });
    } catch (auditError) {
      logger.warn('Failed to record audit log for complaint submission', {
        complaintId: createdResult.id,
        error: auditError instanceof Error ? auditError.message : String(auditError),
      });
    }

    // Step 5: Post-transaction notification dispatch (non-blocking)
    try {
      const notifService = new NotificationService();
      await notifService.notifyComplaintSubmitted({
        _id: createdResult.id,
        citizenId: context.citizenId,
        trackingNumber: createdResult.trackingNumber,
      });
    } catch (notifErr) {
      logger.warn('Failed to dispatch notification for complaint submission', {
        complaintId: createdResult.id,
        error: notifErr instanceof Error ? notifErr.message : String(notifErr),
      });
    }

    return createdResult;
  }

  /**
   * Retrieves a complaint by its human-readable tracking number.
   */
  public async getComplaintByTrackingNumber(
    trackingNumber: string,
    viewerRole?: Role
  ): Promise<ComplaintSubmissionResult | null> {
    if (!trackingNumber || trackingNumber.trim() === '') {
      return null;
    }

    const doc = await ComplaintModel.findOne({
      trackingNumber: trackingNumber.trim().toUpperCase(),
    });

    if (!doc) {
      return null;
    }

    return ComplaintService.mapDocToResult(doc, viewerRole);
  }

  /**
   * Retrieves a complaint by its database ID.
   */
  public async getComplaintById(id: string, viewerRole?: Role): Promise<ComplaintSubmissionResult | null> {
    if (!id || (typeof id === 'string' && id.trim() === '')) {
      return null;
    }

    const query = mongoose.Types.ObjectId.isValid(id) ? { _id: id } : { _id: id };
    const doc = await ComplaintModel.findById(query._id);

    if (!doc) {
      return null;
    }

    return ComplaintService.mapDocToResult(doc, viewerRole);
  }

  /**
   * Helper that builds a parameterized, injection-safe Mongoose filter query
   * combining base authorization constraints (e.g. citizenId or departmentId)
   * with validated optional filters (status, category, severity, date range, search, unrouted).
   */
  public static buildFilterQuery(
    baseFilter: Record<string, unknown>,
    options: ComplaintFilterOptions = {}
  ): Record<string, unknown> {
    const filter: Record<string, unknown> = { ...baseFilter };

    if (options.status) {
      filter.status = options.status;
    }

    if (options.category) {
      filter.category = options.category;
    }

    if (options.severity) {
      filter.severity = options.severity;
    }

    if (options.priority) {
      const [minScore, maxScore] = getPriorityScoreRange(options.priority);
      filter.priorityScore = maxScore === 100
        ? { $gte: minScore }
        : { $gte: minScore, $lte: maxScore };
    }

    if (options.from || options.to) {
      const dateQuery: Record<string, unknown> = {};
      if (options.from) {
        dateQuery.$gte = parseDateBoundary(options.from, 'start');
      }
      if (options.to) {
        dateQuery.$lte = parseDateBoundary(options.to, 'end');
      }
      filter.createdAt = dateQuery;
    }

    if (options.search && typeof options.search === 'string' && options.search.trim().length > 0) {
      const escaped = options.search.trim().replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');
      const regex = new RegExp(escaped, 'i');
      filter.$or = [
        { title: regex },
        { description: regex },
        { address: regex },
        { trackingNumber: regex },
      ];
    }

    // unrouted and departmentId filters only apply when not constrained by an existing baseFilter
    if (!baseFilter.departmentId && !baseFilter.citizenId) {
      if (options.unrouted === true) {
        filter.departmentId = null;
      } else if (options.departmentId) {
        const deptObjId = mongoose.Types.ObjectId.isValid(options.departmentId)
          ? new mongoose.Types.ObjectId(options.departmentId)
          : options.departmentId;
        filter.departmentId = deptObjId;
      }
    }

    return filter;
  }

  /**
   * Lists complaints submitted by a specific citizen with pagination and advanced filters.
   * Citizen ownership constraint is always preserved.
   */
  public async listCitizenComplaints(
    citizenId: string,
    options: ComplaintFilterOptions = {}
  ): Promise<{ complaints: ComplaintSubmissionResult[]; total: number; page: number; limit: number }> {
    const page = Math.max(1, options.page || 1);
    const limit = Math.min(100, Math.max(1, options.limit || 10));
    const skip = (page - 1) * limit;

    const citizenObjId = mongoose.Types.ObjectId.isValid(citizenId)
      ? new mongoose.Types.ObjectId(citizenId)
      : citizenId;

    const filter = ComplaintService.buildFilterQuery({ citizenId: citizenObjId }, options);

    const [docs, total] = await Promise.all([
      ComplaintModel.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      ComplaintModel.countDocuments(filter),
    ]);

    return {
      complaints: docs.map((d) => ComplaintService.mapDocToResult(d, Role.CITIZEN)),
      total,
      page,
      limit,
    };
  }

  /**
   * Lists complaints assigned or routed to a specific department with pagination and advanced filters.
   * Department isolation constraint is always preserved.
   */
  public async listDepartmentComplaints(
    departmentId: string,
    options: ComplaintFilterOptions = {}
  ): Promise<{ complaints: ComplaintSubmissionResult[]; total: number; page: number; limit: number }> {
    const page = Math.max(1, options.page || 1);
    const limit = Math.min(100, Math.max(1, options.limit || 10));
    const skip = (page - 1) * limit;

    const deptObjId = mongoose.Types.ObjectId.isValid(departmentId)
      ? new mongoose.Types.ObjectId(departmentId)
      : departmentId;

    const filter = ComplaintService.buildFilterQuery({ departmentId: deptObjId }, options);

    const [docs, total] = await Promise.all([
      ComplaintModel.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      ComplaintModel.countDocuments(filter),
    ]);

    return {
      complaints: docs.map((d) => ComplaintService.mapDocToResult(d)),
      total,
      page,
      limit,
    };
  }

  /**
   * Lists complaints globally across all departments (with support for unrouted, department, and advanced filters).
   * Intended exclusively for administrators.
   */
  public async listAllComplaints(
    options: ComplaintFilterOptions = {}
  ): Promise<{ complaints: ComplaintSubmissionResult[]; total: number; page: number; limit: number }> {
    const page = Math.max(1, options.page || 1);
    const limit = Math.min(100, Math.max(1, options.limit || 10));
    const skip = (page - 1) * limit;

    const filter = ComplaintService.buildFilterQuery({}, options);
    const sort: Record<string, 1 | -1> = options.sort === 'priority'
      ? { priorityScore: -1, createdAt: -1 }
      : { createdAt: -1 };

    const [docs, total] = await Promise.all([
      ComplaintModel.find(filter)
        .sort(sort)
        .skip(skip)
        .limit(limit),
      ComplaintModel.countDocuments(filter),
    ]);

    return {
      complaints: docs.map((d) => ComplaintService.mapDocToResult(d)),
      total,
      page,
      limit,
    };
  }

  /**
   * Retrieves paginated tasks actively assigned to the authenticated worker.
   * Scopes strictly to the worker identity using atomic $elemMatch on active assignments.
   */
  public async listWorkerTasks(
    workerId: string,
    options: ComplaintFilterOptions = {}
  ): Promise<{
    complaints: WorkerTaskResult[];
    total: number;
    page: number;
    limit: number;
  }> {
    if (!workerId || !mongoose.Types.ObjectId.isValid(workerId)) {
      throw new ValidationError('Invalid worker ID format', 'INVALID_WORKER_ID');
    }

    const page = Math.max(1, options.page || 1);
    const limit = Math.min(100, Math.max(1, options.limit || 10));
    const skip = (page - 1) * limit;

    const baseFilter: Record<string, unknown> = {
      assignments: {
        $elemMatch: {
          workerId: new mongoose.Types.ObjectId(workerId),
          isActive: true,
        },
      },
    };

    const filter = ComplaintService.buildFilterQuery(baseFilter, options);

    const [docs, total] = await Promise.all([
      ComplaintModel.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      ComplaintModel.countDocuments(filter),
    ]);

    return {
      complaints: docs.map((d) => ComplaintService.mapDocToWorkerTask(d, workerId)),
      total,
      page,
      limit,
    };
  }

  /**
   * Uploads an after-resolution photograph for an assigned complaint.
   * Validates worker assignment, resolvable lifecycle state, stores proof file,
   * associates proof with the complaint and worker, and rolls back files on database error.
   */
  public async uploadResolutionProof(
    complaintId: string,
    file: Express.Multer.File | ComplaintMediaFileInput,
    context: {
      workerId: string;
      ipAddress?: string;
      userAgent?: string;
    }
  ): Promise<{ complaint: ComplaintSubmissionResult; proof: StoredMediaResult }> {
    if (!complaintId || !mongoose.Types.ObjectId.isValid(complaintId)) {
      throw new ValidationError('Invalid complaint ID format', 'INVALID_COMPLAINT_ID');
    }

    if (!context.workerId || !mongoose.Types.ObjectId.isValid(context.workerId)) {
      throw new ValidationError('Invalid worker ID format', 'INVALID_WORKER_ID');
    }

    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new ValidationError('Resolution proof photograph is required', 'PROOF_IMAGE_REQUIRED');
    }

    const doc = await ComplaintModel.findById(complaintId);
    if (!doc) {
      throw new NotFoundError(`Complaint with ID '${complaintId}' not found`, 'COMPLAINT_NOT_FOUND');
    }

    // Check uploader account active status and role
    const uploader = await UserModel.findById(context.workerId).select('isActive role');
    if (!uploader || !uploader.isActive) {
      throw new ForbiddenError('Account is inactive', 'WORKER_INACTIVE');
    }

    const isAdminOrAuthority = uploader.role === Role.ADMIN || uploader.role === Role.AUTHORITY;

    // Lifecycle check: Admin/Authority can upload proof for active complaints; workers only for ASSIGNED or IN_PROGRESS
    const allowedStatuses = isAdminOrAuthority
      ? [
          ComplaintStatus.SUBMITTED,
          ComplaintStatus.AI_PROCESSED,
          ComplaintStatus.PENDING_REVIEW,
          ComplaintStatus.ASSIGNED,
          ComplaintStatus.IN_PROGRESS,
        ]
      : [ComplaintStatus.ASSIGNED, ComplaintStatus.IN_PROGRESS];

    if (!allowedStatuses.includes(doc.status as ComplaintStatus)) {
      throw new ValidationError(
        `Cannot upload resolution proof for complaint in '${doc.status}' status.`,
        'INVALID_COMPLAINT_STATUS'
      );
    }

    if (!isAdminOrAuthority) {
      const isAssigned = doc.assignments?.some(
        (a) =>
          a.isActive === true &&
          (a.workerId?.toString ? a.workerId.toString() : String(a.workerId)) === context.workerId
      );

      if (!isAssigned) {
        throw new ForbiddenError(
          'Access denied. You are not assigned to this complaint.',
          'FORBIDDEN'
        );
      }
    }

    // Store file via storage provider
    const storedFile = await this.storage.upload({
      buffer: file.buffer,
      originalName: file.originalname,
      mimeType: file.mimetype,
    });

    try {
      const proofMediaDoc = {
        url: storedFile.url,
        publicId: storedFile.publicId,
        mediaType: MediaType.RESOLUTION,
        mimeType: storedFile.mimeType,
        sizeBytes: storedFile.size,
        uploadedById: new mongoose.Types.ObjectId(context.workerId),
        createdAt: new Date(),
      };

      const updated = await ComplaintModel.findByIdAndUpdate(
        complaintId,
        {
          $push: { media: proofMediaDoc },
        },
        { returnDocument: 'after' }
      );

      if (!updated) {
        throw new NotFoundError(`Complaint with ID '${complaintId}' not found during proof attachment`);
      }

      await AuditService.log({
        userId: context.workerId,
        action: 'COMPLAINT_PROOF_UPLOADED',
        entity: 'Complaint',
        entityId: complaintId,
        newValues: {
          mediaType: proofMediaDoc.mediaType,
          url: proofMediaDoc.url,
        },
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      });

      const mappedComplaint = ComplaintService.mapDocToResult(updated);
      const newlyAddedProof = mappedComplaint.media[mappedComplaint.media.length - 1];

      try {
        const notifService = new NotificationService();
        await notifService.notifyProofUploaded(updated, context.workerId);
      } catch (notifErr) {
        logger.warn('Failed to dispatch notification for proof upload', {
          complaintId,
          error: (notifErr as Error).message,
        });
      }

      return {
        complaint: mappedComplaint,
        proof: newlyAddedProof,
      };
    } catch (err) {
      // Avoid orphaned media: clean up stored file if database write fails
      try {
        await this.storage.delete(storedFile.publicId);
      } catch (cleanupErr) {
        logger.warn('Failed to clean up stored proof file during rollback', {
          publicId: storedFile.publicId,
          error: (cleanupErr as Error).message,
        });
      }
      throw err;
    }
  }

  /**
   * Transitions complaint status with state machine enforcement and optimistic concurrency.
   */
  public async updateComplaintStatus(
    complaintId: string,
    targetStatus: ComplaintStatus,
    context: {
      actorId: string;
      actorRole: Role | typeof SYSTEM_ROLE;
      actorDepartmentId?: string | null;
      comment?: string;
    }
  ): Promise<ComplaintSubmissionResult> {
    const doc = await ComplaintModel.findById(complaintId);
    if (!doc) {
      throw new NotFoundError(`Complaint with ID '${complaintId}' not found`);
    }

    // Enforce transition rules via state machine
    ComplaintStateMachine.validateTransition(
      doc.status,
      targetStatus,
      context.actorRole,
      context.comment
    );

    // Mandatory Resolution Proof validation before transition to RESOLVED
    if (targetStatus === ComplaintStatus.RESOLVED) {
      const hasResolutionProof = doc.media && doc.media.some(
        (m: any) => m.mediaType === MediaType.RESOLUTION || m.mediaType === MediaType.AFTER
      );
      if (!hasResolutionProof) {
        throw new ValidationError(
          'Cannot resolve complaint without resolution proof. Please upload an after-resolution photograph before marking the complaint as resolved.',
          'RESOLUTION_PROOF_REQUIRED'
        );
      }
    }

    // Enforce worker active assignment authorization
    if (context.actorRole === Role.WORKER) {
      const activeAssignment = doc.assignments?.find(
        (a) =>
          (a.workerId?.toString ? a.workerId.toString() : String(a.workerId)) === context.actorId &&
          a.isActive === true
      );

      if (!activeAssignment) {
        throw new ForbiddenError(
          'Access denied. You do not have an active assignment on this complaint.',
          'FORBIDDEN'
        );
      }

      // Department check for worker: reject cross-department even if inconsistent assignment exists
      if (
        doc.departmentId &&
        context.actorDepartmentId &&
        doc.departmentId.toString() !== context.actorDepartmentId.toString()
      ) {
        throw new ForbiddenError(
          'Access denied. You cannot modify complaints belonging to another department.',
          'FORBIDDEN'
        );
      }

      // Check if worker account is active
      if (mongoose.Types.ObjectId.isValid(context.actorId)) {
        const workerDoc = await UserModel.findById(context.actorId).select('isActive');
        if (workerDoc && !workerDoc.isActive) {
          throw new ForbiddenError('Worker account is inactive', 'WORKER_INACTIVE');
        }
      }
    }

    // Enforce authority department isolation
    if (context.actorRole === Role.AUTHORITY && context.actorDepartmentId) {
      if (!doc.departmentId) {
        throw new ForbiddenError(
          'Access denied. Departmental authorities cannot modify unrouted department-less complaints.',
          'FORBIDDEN'
        );
      }
      if (doc.departmentId.toString() !== context.actorDepartmentId.toString()) {
        throw new ForbiddenError(
          'Access denied. You cannot modify complaints belonging to another department.',
          'FORBIDDEN'
        );
      }
    }

    const actorObjId = mongoose.Types.ObjectId.isValid(context.actorId)
      ? new mongoose.Types.ObjectId(context.actorId)
      : null;

    const previousStatus = doc.status;

    const findFilter: Record<string, unknown> = { _id: complaintId, status: previousStatus };
    if (targetStatus === ComplaintStatus.RESOLVED) {
      findFilter['media.mediaType'] = { $in: [MediaType.RESOLUTION, MediaType.AFTER] };
    }

    const updated = await ComplaintModel.findOneAndUpdate(
      findFilter,
      {
        $set: { status: targetStatus },
        $push: {
          statusHistory: {
            fromStatus: previousStatus,
            toStatus: targetStatus,
            changedById: actorObjId,
            comment: context.comment ?? null,
            createdAt: new Date(),
          },
        },
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      const exists = await ComplaintModel.findById(complaintId);
      if (!exists) {
        throw new NotFoundError(`Complaint with ID '${complaintId}' not found`);
      }
      if (targetStatus === ComplaintStatus.RESOLVED) {
        const hasResolutionProof = exists.media && exists.media.some(
          (m: any) => m.mediaType === MediaType.RESOLUTION || m.mediaType === MediaType.AFTER
        );
        if (!hasResolutionProof) {
          throw new ValidationError(
            'Cannot resolve complaint without resolution proof. Please upload an after-resolution photograph before marking the complaint as resolved.',
            'RESOLUTION_PROOF_REQUIRED'
          );
        }
      }
      throw new ConflictError(
        `Complaint status has been concurrently modified from '${previousStatus}'. Please refresh and retry.`,
        'CONCURRENT_STATUS_MODIFICATION'
      );
    }

    await AuditService.log({
      userId: context.actorId,
      action: 'COMPLAINT_STATUS_UPDATED',
      entity: 'Complaint',
      entityId: updated._id.toString(),
      oldValues: { status: previousStatus },
      newValues: { status: targetStatus, comment: context.comment },
    });

    try {
      const notifService = new NotificationService();
      await notifService.notifyStatusChanged(updated, previousStatus, targetStatus);
    } catch (notifErr) {
      logger.warn('Failed to dispatch notification for status update', {
        complaintId: updated._id.toString(),
        error: (notifErr as Error).message,
      });
    }

    return ComplaintService.mapDocToResult(updated);
  }

  /**
   * Assigns complaint to a worker, marking any prior active assignments inactive.
   * Atomically executes in a MongoDB replica-set transaction session with optimistic concurrency and worker authorization.
   */
  public async assignComplaint(
    complaintId: string,
    assignment: {
      workerId: string;
      assignedById: string;
      notes?: string;
      departmentId?: string;
    }
  ): Promise<ComplaintSubmissionResult> {
    const doc = await ComplaintModel.findById(complaintId);
    if (!doc) {
      throw new NotFoundError(`Complaint with ID '${complaintId}' not found`);
    }

    // Role check: Authority or Admin can assign
    ComplaintStateMachine.validateTransition(
      doc.status,
      ComplaintStatus.ASSIGNED,
      Role.AUTHORITY
    );

    // Validate worker authorization
    if (!assignment.workerId || !mongoose.Types.ObjectId.isValid(assignment.workerId)) {
      throw new ValidationError('Invalid worker ID format', 'INVALID_WORKER_ID');
    }

    const worker = await UserModel.findById(assignment.workerId);
    if (!worker) {
      throw new NotFoundError('Assigned worker not found', 'WORKER_NOT_FOUND');
    }

    if (!worker.isActive) {
      throw new ValidationError('Cannot assign an inactive worker', 'WORKER_INACTIVE');
    }

    if (worker.role !== Role.WORKER) {
      throw new ValidationError('Assigned user must have the WORKER role', 'INVALID_WORKER_ROLE');
    }

    const targetDeptId = assignment.departmentId || (doc.departmentId ? doc.departmentId.toString() : null);

    if (!targetDeptId) {
      throw new ValidationError(
        'A target department is mandatory when assigning a complaint. Provide departmentId in assignment or assign to complaint first.',
        'DEPARTMENT_REQUIRED_FOR_ASSIGNMENT'
      );
    }

    if (!mongoose.Types.ObjectId.isValid(targetDeptId)) {
      throw new ValidationError('Invalid department ID format', 'INVALID_DEPARTMENT_ID');
    }

    const dept = await DepartmentModel.findById(targetDeptId);
    if (!dept) {
      throw new NotFoundError('Department not found', 'DEPARTMENT_NOT_FOUND');
    }

    if (!worker.departmentId || worker.departmentId.toString() !== targetDeptId.toString()) {
      throw new ValidationError('Worker does not belong to the target department', 'WORKER_DEPARTMENT_MISMATCH');
    }

    const workerObjId = worker._id;
    const assignedByObjId = mongoose.Types.ObjectId.isValid(assignment.assignedById)
      ? new mongoose.Types.ObjectId(assignment.assignedById)
      : (assignment.assignedById as any);

    const deptObjId = new mongoose.Types.ObjectId(targetDeptId);

    const previousStatus = doc.status;

    let session: mongoose.ClientSession | null = null;
    try {
      session = await mongoose.startSession();
      session.startTransaction();
    } catch (sessionErr) {
      if (session) {
        try {
          await (session as mongoose.ClientSession).endSession();
        } catch {
          // ignore
        }
        session = null;
      }
      if (process.env.NODE_ENV === 'production') {
        logger.error('Failed to initiate database transaction for complaint assignment in production', sessionErr as Error, {
          complaintId,
        });
        throw new InternalServerError('Database transaction initialization failed');
      }
      logger.warn('MongoDB transactions unavailable or session start failed in non-production; proceeding without transaction', {
        error: (sessionErr as Error).message,
      });
      session = null;
    }

    try {
      const sessionOpt = session ? { session } : {};

      // First mark existing active assignments as inactive
      await ComplaintModel.updateOne(
        { _id: complaintId },
        {
          $set: { 'assignments.$[elem].isActive': false },
        },
        { arrayFilters: [{ 'elem.isActive': true }], ...sessionOpt }
      );

      // Push new assignment and update status atomically with optimistic concurrency check
      const updated = await ComplaintModel.findOneAndUpdate(
        { _id: complaintId, status: previousStatus },
        {
          $set: {
            status: ComplaintStatus.ASSIGNED,
            departmentId: deptObjId,
          },
          $push: {
            assignments: {
              workerId: workerObjId,
              assignedById: assignedByObjId,
              assignedAt: new Date(),
              notes: assignment.notes ?? null,
              isActive: true,
            },
            statusHistory: {
              fromStatus: previousStatus,
              toStatus: ComplaintStatus.ASSIGNED,
              changedById: assignedByObjId,
              comment: assignment.notes ?? 'Assigned to worker',
              createdAt: new Date(),
            },
          },
        },
        { returnDocument: 'after', ...sessionOpt }
      );

      if (!updated) {
        const exists = await ComplaintModel.findById(complaintId);
        if (!exists) {
          throw new NotFoundError(`Complaint with ID '${complaintId}' not found`);
        }
        throw new ConflictError(
          'Complaint status has been concurrently modified. Assignment aborted.',
          'CONCURRENT_STATUS_MODIFICATION'
        );
      }

      if (session) {
        await session.commitTransaction();
      }

      await AuditService.log({
        userId: assignment.assignedById,
        action: 'COMPLAINT_ASSIGNED',
        entity: 'Complaint',
        entityId: updated._id.toString(),
        newValues: {
          workerId: assignment.workerId,
          notes: assignment.notes,
          status: ComplaintStatus.ASSIGNED,
        },
      });

      try {
        const notifService = new NotificationService();
        await notifService.notifyComplaintAssigned(updated, assignment.workerId, assignment.notes);
      } catch (notifErr) {
        logger.warn('Failed to dispatch notification for assignment', {
          complaintId: updated._id.toString(),
          error: (notifErr as Error).message,
        });
      }

      return ComplaintService.mapDocToResult(updated);
    } catch (error) {
      if (session) {
        try {
          await session.abortTransaction();
        } catch (abortErr) {
          logger.warn('Failed to abort assignment transaction', { error: (abortErr as Error).message });
        }
      }
      if (error instanceof AppError) {
        throw error;
      }
      logger.error('Failed to assign complaint within transaction', error as Error);
      throw new InternalServerError('Failed to assign complaint', 'ASSIGNMENT_TRANSACTION_FAILED');
    } finally {
      if (session) {
        try {
          await session.endSession();
        } catch {
          // ignore
        }
      }
    }
  }

  /**
   * Marks a complaint as duplicate of a primary complaint.
   * Enforces self-duplication rejection, duplicate chaining prevention, state machine transition to REJECTED,
   * exclusive primary conditional write guard, and optimistic concurrency within a MongoDB replica-set transaction.
   */
  public async markAsDuplicate(
    complaintId: string,
    primaryComplaintId: string,
    context: { actorId: string; actorRole: Role; actorDepartmentId?: string | null }
  ): Promise<ComplaintSubmissionResult> {
    if (complaintId === primaryComplaintId) {
      throw new ValidationError('A complaint cannot be marked as a duplicate of itself', 'SELF_DUPLICATION_NOT_ALLOWED');
    }

    let session: mongoose.ClientSession | null = null;
    try {
      session = await mongoose.startSession();
      session.startTransaction();
    } catch (sessionErr) {
      if (session) {
        try {
          await (session as mongoose.ClientSession).endSession();
        } catch {
          // ignore
        }
        session = null;
      }
      if (process.env.NODE_ENV === 'production') {
        logger.error('Failed to initiate database transaction for duplicate marking in production', sessionErr as Error, {
          complaintId,
          primaryComplaintId,
        });
        throw new InternalServerError('Database transaction initialization failed');
      }
      logger.warn('MongoDB transactions unavailable or session start failed in non-production; proceeding without transaction', {
        error: (sessionErr as Error).message,
      });
      session = null;
    }

    try {
      const sessionOpt = session ? { session } : {};

      const primary = await ComplaintModel.findById(primaryComplaintId, null, sessionOpt);
      if (!primary) {
        throw new NotFoundError(`Primary complaint with ID '${primaryComplaintId}' not found`, 'PRIMARY_COMPLAINT_NOT_FOUND');
      }

      if (primary.isDuplicate) {
        throw new ValidationError(
          'Cannot link to a primary complaint that is already marked as a duplicate',
          'DUPLICATE_CHAINING_NOT_ALLOWED'
        );
      }

      const complaint = await ComplaintModel.findById(complaintId, null, sessionOpt);
      if (!complaint) {
        throw new NotFoundError(`Complaint with ID '${complaintId}' not found`, 'COMPLAINT_NOT_FOUND');
      }

      // Authority department isolation check: both complaints must have department matching authority department
      if (context.actorRole === Role.AUTHORITY && context.actorDepartmentId) {
        if (!complaint.departmentId || !primary.departmentId) {
          throw new ForbiddenError(
            'Access denied. Departmental authorities cannot mark duplicates on department-less complaints.',
            'FORBIDDEN'
          );
        }
        if (
          complaint.departmentId.toString() !== context.actorDepartmentId.toString() ||
          primary.departmentId.toString() !== context.actorDepartmentId.toString()
        ) {
          throw new ForbiddenError(
            'Access denied. Both complaints must belong to your assigned department.',
            'FORBIDDEN'
          );
        }
      }

      if (complaint.isDuplicate) {
        throw new ConflictError(
          'Complaint has already been confirmed as a duplicate.',
          'ALREADY_MARKED_DUPLICATE'
        );
      }

      const comment = `Marked as duplicate of complaint #${primary.trackingNumber}`;

      // Validate transition to REJECTED via state machine
      ComplaintStateMachine.validateTransition(
        complaint.status,
        ComplaintStatus.REJECTED,
        context.actorRole,
        comment
      );

      // Primary document write guard: conditional write on primary requiring isDuplicate: false.
      // In MongoDB replica set transactions, writing to primary acquires an exclusive document write lock,
      // causing concurrent competing transactions on the primary document to experience an immediate
      // write conflict (or conditional filter mismatch).
      const primaryGuard = await ComplaintModel.findOneAndUpdate(
        { _id: primaryComplaintId, isDuplicate: false },
        { $inc: { __v: 1 } },
        { returnDocument: 'after', ...sessionOpt }
      );

      if (!primaryGuard) {
        throw new ConflictError(
          'Primary complaint has been concurrently modified or marked as a duplicate.',
          'CONCURRENT_PRIMARY_MODIFICATION'
        );
      }

      const previousStatus = complaint.status;
      const actorObjId = mongoose.Types.ObjectId.isValid(context.actorId)
        ? new mongoose.Types.ObjectId(context.actorId)
        : null;

      const confirmedAt = new Date();
      const updated = await ComplaintModel.findOneAndUpdate(
        { _id: complaintId, status: previousStatus, isDuplicate: false },
        {
          $set: {
            isDuplicate: true,
            primaryComplaintId: primary._id,
            status: ComplaintStatus.REJECTED,
            duplicateReviewStatus: 'CONFIRMED_DUPLICATE',
            duplicateReviewedById: actorObjId,
            duplicateReviewedAt: confirmedAt,
          },
          $push: {
            statusHistory: {
              fromStatus: previousStatus,
              toStatus: ComplaintStatus.REJECTED,
              changedById: actorObjId,
              comment,
              createdAt: confirmedAt,
            },
          },
        },
        { returnDocument: 'after', ...sessionOpt }
      );

      if (!updated) {
        const exists = await ComplaintModel.findById(complaintId, null, sessionOpt);
        if (!exists) {
          throw new NotFoundError(`Complaint with ID '${complaintId}' not found`, 'COMPLAINT_NOT_FOUND');
        }
        throw new ConflictError(
          'Complaint has been concurrently modified. Duplicate marking aborted.',
          'CONCURRENT_COMPLAINT_MODIFICATION'
        );
      }

      // Mark matching candidate similarity entry as CONFIRMED if present
      if (Array.isArray(updated.ai?.candidateSimilarities)) {
        const matchedCand = updated.ai.candidateSimilarities.find(
          (cs: any) => cs.candidateId?.toString() === primary._id.toString()
        );
        if (matchedCand) {
          matchedCand.reviewStatus = 'CONFIRMED';
          matchedCand.reviewedById = actorObjId;
          matchedCand.reviewedAt = confirmedAt;
          if (typeof updated.save === 'function') {
            await updated.save(sessionOpt);
          }
        }
      }

      // Register an upvote once; duplicate-key errors must escape so the transaction can abort.
      const upvoteResult = await UpvoteModel.updateOne(
        { complaintId: primary._id, citizenId: complaint.citizenId },
        {
          $setOnInsert: {
            complaintId: primary._id,
            citizenId: complaint.citizenId,
          },
        },
        { upsert: true, ...sessionOpt }
      );
      if (upvoteResult.upsertedCount === 1) {
        const primaryWithUpvote = await ComplaintModel.findByIdAndUpdate(
          primary._id,
          { $inc: { upvoteCount: 1, priorityScore: 1.5 } },
          sessionOpt
        );
        if (!primaryWithUpvote) {
          throw new ConflictError(
            'Primary complaint changed while registering the duplicate upvote.',
            'PRIMARY_UPVOTE_UPDATE_FAILED'
          );
        }
      }

      if (session) {
        await session.commitTransaction();
      }

      await AuditService.log({
        userId: context.actorId,
        action: 'COMPLAINT_MARKED_DUPLICATE',
        entity: 'Complaint',
        entityId: updated._id.toString(),
        newValues: {
          isDuplicate: true,
          primaryComplaintId: primary.trackingNumber,
        },
      });

      return ComplaintService.mapDocToResult(updated);
    } catch (error) {
      if (session) {
        try {
          await session.abortTransaction();
        } catch (abortErr) {
          logger.warn('Failed to abort duplicate marking transaction', { error: (abortErr as Error).message });
        }
      }
      if (
        (error as any)?.hasErrorLabel?.('TransientTransactionError') ||
        (error as any)?.code === 112 ||
        (error as any)?.message?.includes('WriteConflict')
      ) {
        throw new ConflictError(
          'Concurrent modification detected on complaint. Please retry.',
          'CONCURRENT_PRIMARY_MODIFICATION'
        );
      }
      if ((error as any)?.code === 11000) {
        throw new ConflictError(
          'A concurrent operation already registered this upvote. Please retry.',
          'CONCURRENT_UPVOTE'
        );
      }
      if (error instanceof AppError) {
        throw error;
      }
      logger.error('Failed to mark complaint as duplicate within transaction', error as Error);
      throw new InternalServerError('Failed to mark complaint as duplicate', 'DUPLICATE_TRANSACTION_FAILED');
    } finally {
      if (session) {
        try {
          await session.endSession();
        } catch {
          // ignore
        }
      }
    }
  }

  /**
   * Discovers candidate duplicate complaints within a geographic radius (default 100m)
   * and time window (default 7 days) matching the same category.
   * Traverses candidate duplicate links to ensure no duplicate chains are formed.
   */
  public async findDuplicateCandidate(
    input: {
      category: ComplaintCategory;
      latitude: number;
      longitude: number;
      title?: string;
      description?: string;
    },
    radiusMeters = DEFAULT_DUPLICATE_RADIUS_METRES,
    windowDays = DEFAULT_DUPLICATE_TIME_WINDOW_DAYS,
    excludeComplaintId?: mongoose.Types.ObjectId | string
  ): Promise<any | null> {
    if (!ComplaintModel || typeof ComplaintModel.find !== 'function') {
      return null;
    }

    const timeWindowStart = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);

    const filter: any = {
      category: input.category,
      status: { $nin: [ComplaintStatus.REJECTED] },
      createdAt: { $gte: timeWindowStart },
      location: {
        $geoWithin: {
          $centerSphere: [
            [input.longitude, input.latitude],
            radiusMeters / 6371000,
          ],
        },
      },
    };

    if (excludeComplaintId) {
      filter._id = {
        $ne: mongoose.Types.ObjectId.isValid(excludeComplaintId)
          ? new mongoose.Types.ObjectId(excludeComplaintId)
          : excludeComplaintId,
      };
    }

    // Geospatial candidate discovery using 2dsphere index with $geoWithin $centerSphere
    const candidates = await ComplaintModel.find(filter)
      .sort({ createdAt: 1 })
      .limit(20);

    for (const candidate of candidates) {
      if (excludeComplaintId && candidate._id.toString() === excludeComplaintId.toString()) {
        continue;
      }

      const distance = calculateHaversineDistance(
        input.latitude,
        input.longitude,
        candidate.latitude,
        candidate.longitude
      );

      if (distance <= radiusMeters) {
        // If candidate is already a duplicate, resolve its root primary complaint (no duplicate chaining)
        if (candidate.isDuplicate && candidate.primaryComplaintId) {
          const rootPrimary = await ComplaintModel.findById(candidate.primaryComplaintId);
          if (rootPrimary && !rootPrimary.isDuplicate && rootPrimary.status !== ComplaintStatus.REJECTED) {
            return rootPrimary;
          }
        } else if (!candidate.isDuplicate) {
          return candidate;
        }
      }
    }

    return null;
  }

  /**
   * Discovers candidate complaints for advisory AI similarity comparison.
   * Finds up to maxCandidates (default 5) within geographic radius and time window,
   * resolving duplicate candidates to their root primaries, deduplicating,
   * and verifying root primaries satisfy both radius and time window constraints.
   * Excludes REJECTED complaints and the current complaint itself.
   * Returns only non-PII fields: id, title, description.
   */
  public async findAdvisorySimilarityCandidates(
    input: {
      category: ComplaintCategory;
      latitude: number;
      longitude: number;
    },
    radiusMeters = DEFAULT_DUPLICATE_RADIUS_METRES,
    windowDays = DEFAULT_DUPLICATE_TIME_WINDOW_DAYS,
    excludeComplaintId?: mongoose.Types.ObjectId | string,
    maxCandidates = 5
  ): Promise<Array<{ id: string; title: string; description: string }>> {
    if (!ComplaintModel || typeof ComplaintModel.find !== 'function') {
      return [];
    }

    const timeWindowStart = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
    const filter: any = {
      category: input.category,
      status: { $nin: [ComplaintStatus.REJECTED] },
      createdAt: { $gte: timeWindowStart },
      location: {
        $geoWithin: {
          $centerSphere: [
            [input.longitude, input.latitude],
            radiusMeters / 6371000,
          ],
        },
      },
    };

    if (excludeComplaintId) {
      filter._id = {
        $ne: mongoose.Types.ObjectId.isValid(excludeComplaintId)
          ? new mongoose.Types.ObjectId(excludeComplaintId)
          : excludeComplaintId,
      };
    }

    const findResult = ComplaintModel.find(filter);
    if (!findResult) {
      return [];
    }
    const query = typeof (findResult as any).sort === 'function' ? (findResult as any).sort({ createdAt: 1 }) : findResult;
    const rawCandidates = typeof (query as any).limit === 'function' ? await (query as any).limit(20) : await query;
    if (!Array.isArray(rawCandidates)) {
      return [];
    }

    const seenPrimaryIds = new Set<string>();
    const advisoryList: Array<{ id: string; title: string; description: string }> = [];

    for (const candidate of rawCandidates) {
      if (excludeComplaintId && candidate._id.toString() === excludeComplaintId.toString()) {
        continue;
      }

      let targetDoc = candidate;
      if (candidate.isDuplicate && candidate.primaryComplaintId) {
        const rootPrimary = await ComplaintModel.findById(candidate.primaryComplaintId);
        if (
          !rootPrimary ||
          rootPrimary.isDuplicate ||
          rootPrimary.status === ComplaintStatus.REJECTED
        ) {
          continue;
        }
        if (excludeComplaintId && rootPrimary._id.toString() === excludeComplaintId.toString()) {
          continue;
        }
        // Validate root primary satisfies time window
        const rootCreated =
          rootPrimary.createdAt instanceof Date
            ? rootPrimary.createdAt
            : new Date(rootPrimary.createdAt);
        if (rootCreated < timeWindowStart) {
          continue;
        }
        // Validate root primary satisfies radius
        const rootDist = calculateHaversineDistance(
          input.latitude,
          input.longitude,
          rootPrimary.latitude,
          rootPrimary.longitude
        );
        if (rootDist > radiusMeters) {
          continue;
        }
        targetDoc = rootPrimary;
      } else {
        const candDist = calculateHaversineDistance(
          input.latitude,
          input.longitude,
          candidate.latitude,
          candidate.longitude
        );
        if (candDist > radiusMeters) {
          continue;
        }
      }

      const primaryIdStr = targetDoc._id.toString();
      if (seenPrimaryIds.has(primaryIdStr)) {
        continue;
      }
      seenPrimaryIds.add(primaryIdStr);

      advisoryList.push({
        id: primaryIdStr,
        title: targetDoc.title,
        description: targetDoc.description,
      });

      if (advisoryList.length >= maxCandidates) {
        break;
      }
    }

    return advisoryList;
  }

  /**
   * Records an upvote on a complaint by an authenticated active citizen.
   * Uses UpvoteModel compound unique index { complaintId: 1, citizenId: 1 } to prevent
   * duplicate upvotes and ensure concurrency safety without lost updates.
   */
  public async upvoteComplaint(
    complaintId: string,
    citizenId: string
  ): Promise<ComplaintSubmissionResult> {
    if (!complaintId || !mongoose.Types.ObjectId.isValid(complaintId)) {
      throw new ValidationError('Invalid complaint ID format', 'INVALID_COMPLAINT_ID');
    }

    if (!citizenId || !mongoose.Types.ObjectId.isValid(citizenId)) {
      throw new ValidationError('Invalid citizen ID format', 'INVALID_CITIZEN_ID');
    }

    const citizen = await UserModel.findById(citizenId);
    if (!citizen || !citizen.isActive) {
      throw new ForbiddenError('Citizen account is inactive or not found', 'ACCOUNT_INACTIVE');
    }
    if (citizen.role !== Role.CITIZEN) {
      throw new ForbiddenError('Only citizens can upvote complaints', 'FORBIDDEN');
    }

    const complaint = await ComplaintModel.findById(complaintId);
    if (!complaint) {
      throw new NotFoundError(`Complaint with ID '${complaintId}' not found`, 'COMPLAINT_NOT_FOUND');
    }

    const complaintObjId = new mongoose.Types.ObjectId(complaintId);
    const citizenObjId = new mongoose.Types.ObjectId(citizenId);

    // Primary Execution: When connected to MongoDB Replica Set, execute inside an ACID transaction
    // with automatic retry on transient write conflicts via session.withTransaction().
    if (mongoose.connection.readyState === 1) {
      const session = await mongoose.startSession();
      try {
        let updatedDoc: any = null;
        await session.withTransaction(async () => {
          try {
            await UpvoteModel.create(
              [
                {
                  complaintId: complaintObjId,
                  citizenId: citizenObjId,
                },
              ],
              { session }
            );
          } catch (err: any) {
            if (
              err.code === 11000 ||
              (err.message && err.message.includes('duplicate key')) ||
              (err.message && err.message.includes('E11000'))
            ) {
              throw new ConflictError(
                'You have already upvoted this complaint',
                'ALREADY_UPVOTED'
              );
            }
            throw err;
          }

          const updated = await ComplaintModel.findByIdAndUpdate(
            complaintObjId,
            { $inc: { upvoteCount: 1, priorityScore: 1.5 } },
            { returnDocument: 'after', session }
          );

          if (!updated) {
            throw new NotFoundError(`Complaint with ID '${complaintId}' not found`);
          }
          updatedDoc = updated;
        });

        await AuditService.log({
          userId: citizenId,
          action: 'COMPLAINT_UPVOTED',
          entity: 'Complaint',
          entityId: complaintId,
          newValues: { upvoteCount: updatedDoc.upvoteCount },
        });

        return ComplaintService.mapDocToResult(updatedDoc);
      } finally {
        await session.endSession().catch(() => {});
      }
    }

    // Fallback Execution: Mock / unconnected unit test environments
    try {
      await UpvoteModel.create({
        complaintId: complaintObjId,
        citizenId: citizenObjId,
      });
    } catch (err: any) {
      if (
        err.code === 11000 ||
        (err.message && err.message.includes('duplicate key')) ||
        (err.message && err.message.includes('E11000'))
      ) {
        throw new ConflictError(
          'You have already upvoted this complaint',
          'ALREADY_UPVOTED'
        );
      }
      throw err;
    }

    let updated;
    try {
      updated = await ComplaintModel.findByIdAndUpdate(
        complaintObjId,
        { $inc: { upvoteCount: 1, priorityScore: 1.5 } },
        { returnDocument: 'after' }
      );
    } catch (updateErr) {
      await UpvoteModel.deleteOne({
        complaintId: complaintObjId,
        citizenId: citizenObjId,
      }).catch(() => {});
      throw updateErr;
    }

    if (!updated) {
      await UpvoteModel.deleteOne({
        complaintId: complaintObjId,
        citizenId: citizenObjId,
      }).catch(() => {});
      throw new NotFoundError(`Complaint with ID '${complaintId}' not found`);
    }

    await AuditService.log({
      userId: citizenId,
      action: 'COMPLAINT_UPVOTED',
      entity: 'Complaint',
      entityId: complaintId,
      newValues: { upvoteCount: updated.upvoteCount },
    });

    return ComplaintService.mapDocToResult(updated);
  }
}

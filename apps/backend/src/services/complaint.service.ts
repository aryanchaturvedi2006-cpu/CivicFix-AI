import type {} from 'multer';
import mongoose from 'mongoose';
import { PrismaClient } from '@prisma/client';
import { prisma } from '../config/prisma.js';
import {
  ComplaintCategory,
  ComplaintStatus,
  SeverityLevel,
  EscalationLevel,
  MediaType,
} from '../constants/status.js';
import { Role } from '../constants/roles.js';
import { ComplaintModel, UserModel, DepartmentModel } from '../models/index.js';
import { SubmitComplaintInput } from '../validators/complaint.validator.js';
import { IStorageProvider, StoredFile } from './storage/storage.interface.js';
import { getStorageProvider, cleanupUploadedFiles } from './storage/index.js';
import { AuditService } from './audit.service.js';
import { generateTrackingNumber } from '../utils/tracking.util.js';
import { AppError, NotFoundError, ValidationError, ConflictError, InternalServerError, ForbiddenError } from '../utils/errors.js';
import { logger } from '../utils/logger.util.js';
import { ComplaintStateMachine, SYSTEM_ROLE } from './state-machine.service.js';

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
  severity: SeverityLevel;
  status: ComplaintStatus;
  latitude: number;
  longitude: number;
  address: string | null;
  wardNumber: string | null;
  isDuplicate?: boolean;
  primaryComplaintId?: string | null;
  slaDeadline?: Date | null;
  slaBreached?: boolean;
  isEscalated?: boolean;
  escalationLevel?: EscalationLevel | null;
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
 * Maximum number of attempts allowed for generating and committing a unique tracking number.
 */
const MAX_TRACKING_ATTEMPTS = 3;

/**
 * Core business service for managing the lifecycle of civic complaints.
 * Migrated to Mongoose for MongoDB Atlas / MongoDB 7 storage with embedded subdocuments.
 */
export class ComplaintService {
  private readonly storage: IStorageProvider;
  private readonly db: PrismaClient;

  /**
   * Initializes ComplaintService with an optional storage provider and transitional Prisma client.
   */
  constructor(storageProvider?: IStorageProvider, prismaClient: PrismaClient = prisma) {
    this.storage = storageProvider ?? getStorageProvider();
    this.db = prismaClient;
  }

  /**
   * Returns the configured storage provider instance.
   */
  public getStorageProvider(): IStorageProvider {
    return this.storage;
  }

  /**
   * Returns transitional Prisma client instance.
   */
  public getPrismaClient(): PrismaClient {
    return this.db;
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
   * (supporting native MongoDB error 11000 and transitional Prisma P2002).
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
        // Transitional Prisma P2002 error
        if (code === 'P2002') {
          const target = (error as { meta?: { target?: unknown } }).meta?.target;
          if (Array.isArray(target) && target.includes('trackingNumber')) {
            return true;
          }
          if (
            typeof target === 'string' &&
            (target.includes('trackingNumber') ||
              target.includes('complaints_trackingNumber_key'))
          ) {
            return true;
          }
        }
      }
    }
    return false;
  }

  /**
   * Checks whether a caught error is a foreign key / reference constraint violation on citizenId.
   */
  public isCitizenForeignKeyError(error: unknown): boolean {
    if (typeof error === 'object' && error !== null) {
      if ('code' in error && (error as { code: string }).code === 'P2003') {
        const meta = (error as { meta?: Record<string, unknown> }).meta;
        const fieldName = meta?.field_name;
        const target = meta?.target;

        if (typeof fieldName === 'string') {
          if (
            fieldName.includes('citizenId') ||
            fieldName.includes('changedById') ||
            fieldName.includes('CitizenComplaints') ||
            fieldName.includes('complaints_citizenId_fkey')
          ) {
            return true;
          }
        }

        if (
          Array.isArray(target) &&
          (target.includes('citizenId') || target.includes('changedById'))
        ) {
          return true;
        }

        if (typeof target === 'string') {
          if (
            target.includes('citizenId') ||
            target.includes('changedById') ||
            target.includes('complaints_citizenId_fkey')
          ) {
            return true;
          }
        }
      }
      if (
        (error as { name?: string }).name === 'CastError' &&
        (error as { path?: string }).path === 'citizenId'
      ) {
        return true;
      }
      if ((error as { name?: string }).name === 'ValidationError') {
        const errors = (error as { errors?: Record<string, any> }).errors;
        if (errors?.citizenId || errors?.['statusHistory.0.changedById']) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Maps an internal Mongoose Complaint document to the standardized DTO response.
   */
  public static mapDocToResult(doc: any): ComplaintSubmissionResult {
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

    return {
      id: complaintId,
      trackingNumber: doc.trackingNumber,
      citizenId: citizenIdStr,
      departmentId: deptIdStr,
      title: doc.title,
      description: doc.description,
      category: doc.category,
      severity: doc.severity,
      status: doc.status,
      latitude: doc.latitude,
      longitude: doc.longitude,
      address: doc.address ?? null,
      wardNumber: doc.wardNumber ?? null,
      isDuplicate: doc.isDuplicate ?? false,
      primaryComplaintId: doc.primaryComplaintId ? doc.primaryComplaintId.toString() : null,
      slaDeadline: doc.slaDeadline ? new Date(doc.slaDeadline) : null,
      slaBreached: doc.slaBreached ?? false,
      isEscalated: doc.isEscalated ?? false,
      escalationLevel: doc.escalationLevel ?? null,
      createdAt: doc.createdAt instanceof Date ? doc.createdAt : new Date(doc.createdAt),
      updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt : new Date(doc.updatedAt),
      media: mediaList,
      statusHistory: historyList,
      assignments: assignmentsList,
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

    // Step 3: Database atomic document creation with tracking collision retry
    let createdResult: ComplaintSubmissionResult | null = null;

    for (let attempt = 1; attempt <= MAX_TRACKING_ATTEMPTS; attempt++) {
      const trackingNumber = generateTrackingNumber();

      try {
        const complaint = await ComplaintModel.create({
          trackingNumber,
          citizenId: citizenObjectId,
          title: input.title.trim(),
          description: input.description.trim(),
          category: input.category,
          severity: SeverityLevel.MEDIUM,
          status: ComplaintStatus.SUBMITTED,
          latitude: input.latitude,
          longitude: input.longitude,
          address: input.address ? input.address.trim() : null,
          wardNumber: input.wardNumber ? input.wardNumber.trim() : null,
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
              comment: 'Complaint submitted by citizen',
              createdAt: new Date(),
            },
          ],
          assignments: [],
        });

        createdResult = ComplaintService.mapDocToResult(complaint);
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

        if (this.isCitizenForeignKeyError(error)) {
          logger.warn('Citizen foreign key constraint violation during complaint submission', {
            citizenId: context.citizenId,
          });
          throw new AppError(
            'The authenticated citizen account does not exist or has been removed',
            400,
            'CITIZEN_NOT_FOUND'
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

    return createdResult;
  }

  /**
   * Retrieves a complaint by its human-readable tracking number.
   */
  public async getComplaintByTrackingNumber(
    trackingNumber: string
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

    return ComplaintService.mapDocToResult(doc);
  }

  /**
   * Retrieves a complaint by its database ID.
   */
  public async getComplaintById(id: string): Promise<ComplaintSubmissionResult | null> {
    if (!id || (typeof id === 'string' && id.trim() === '')) {
      return null;
    }

    const query = mongoose.Types.ObjectId.isValid(id) ? { _id: id } : { _id: id };
    const doc = await ComplaintModel.findById(query._id);

    if (!doc) {
      return null;
    }

    return ComplaintService.mapDocToResult(doc);
  }

  /**
   * Lists complaints submitted by a specific citizen with pagination and status filter.
   */
  public async listCitizenComplaints(
    citizenId: string,
    options: { page?: number; limit?: number; status?: ComplaintStatus } = {}
  ): Promise<{ complaints: ComplaintSubmissionResult[]; total: number; page: number; limit: number }> {
    const page = Math.max(1, options.page || 1);
    const limit = Math.min(100, Math.max(1, options.limit || 10));
    const skip = (page - 1) * limit;

    const citizenObjId = mongoose.Types.ObjectId.isValid(citizenId)
      ? new mongoose.Types.ObjectId(citizenId)
      : citizenId;

    const filter: Record<string, unknown> = {
      citizenId: citizenObjId,
    };
    if (options.status) {
      filter.status = options.status;
    }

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
   * Lists complaints assigned or routed to a specific department with pagination and status filter.
   */
  public async listDepartmentComplaints(
    departmentId: string,
    options: { page?: number; limit?: number; status?: ComplaintStatus } = {}
  ): Promise<{ complaints: ComplaintSubmissionResult[]; total: number; page: number; limit: number }> {
    const page = Math.max(1, options.page || 1);
    const limit = Math.min(100, Math.max(1, options.limit || 10));
    const skip = (page - 1) * limit;

    const deptObjId = mongoose.Types.ObjectId.isValid(departmentId)
      ? new mongoose.Types.ObjectId(departmentId)
      : departmentId;

    const filter: Record<string, unknown> = {
      departmentId: deptObjId,
    };
    if (options.status) {
      filter.status = options.status;
    }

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

    const updated = await ComplaintModel.findOneAndUpdate(
      { _id: complaintId, status: previousStatus },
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
      { new: true }
    );

    if (!updated) {
      const exists = await ComplaintModel.findById(complaintId);
      if (!exists) {
        throw new NotFoundError(`Complaint with ID '${complaintId}' not found`);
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
        { new: true, ...sessionOpt }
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
        { new: true, ...sessionOpt }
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

      const updated = await ComplaintModel.findOneAndUpdate(
        { _id: complaintId, status: previousStatus, isDuplicate: false },
        {
          $set: {
            isDuplicate: true,
            primaryComplaintId: primary._id,
            status: ComplaintStatus.REJECTED,
          },
          $push: {
            statusHistory: {
              fromStatus: previousStatus,
              toStatus: ComplaintStatus.REJECTED,
              changedById: actorObjId,
              comment,
              createdAt: new Date(),
            },
          },
        },
        { new: true, ...sessionOpt }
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
}

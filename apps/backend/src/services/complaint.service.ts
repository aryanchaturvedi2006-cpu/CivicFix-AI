import type {} from 'multer';
import {
  Prisma,
  PrismaClient,
  ComplaintCategory,
  ComplaintStatus,
  SeverityLevel,
  MediaType,
} from '@prisma/client';
import { prisma } from '../config/prisma.js';
import { ComplaintCategory as ValidationCategory } from '../constants/status.js';
import { SubmitComplaintInput } from '../validators/complaint.validator.js';
import { IStorageProvider, StoredFile } from './storage/storage.interface.js';
import { getStorageProvider, cleanupUploadedFiles } from './storage/index.js';
import { AuditService } from './audit.service.js';
import { generateTrackingNumber } from '../utils/tracking.util.js';
import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.util.js';

/**
 * Service input contract for complaint submission.
 * Aligns with the validated request body structure from complaint.validator.
 */
export interface SubmitComplaintServiceInput extends SubmitComplaintInput {
  title: string;
  description: string;
  category: ValidationCategory;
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
 * Immutable response contract returned upon successful complaint submission.
 * Uses Prisma-generated types for database enum properties.
 */
export interface ComplaintSubmissionResult {
  id: string;
  trackingNumber: string;
  citizenId: string;
  title: string;
  description: string;
  category: ComplaintCategory;
  severity: SeverityLevel;
  status: ComplaintStatus;
  latitude: number;
  longitude: number;
  address: string | null;
  wardNumber: string | null;
  createdAt: Date;
  updatedAt: Date;
  media: StoredMediaResult[];
}

/**
 * Maximum number of attempts allowed for generating and committing a unique tracking number.
 */
const MAX_TRACKING_ATTEMPTS = 3;

/**
 * Core business service for managing the lifecycle of civic complaints.
 * Coordinates storage uploads, database transactions, tracking number collision retries,
 * compensating rollbacks, and audit logging.
 */
export class ComplaintService {
  private readonly storage: IStorageProvider;
  private readonly db: PrismaClient;

  /**
   * Initializes ComplaintService with an optional storage provider and Prisma client.
   * Defaults to the singleton storage factory provider and default Prisma client.
   */
  constructor(storageProvider?: IStorageProvider, prismaClient: PrismaClient = prisma) {
    this.storage = storageProvider ?? getStorageProvider();
    this.db = prismaClient;
  }

  /**
   * Returns the configured storage provider instance.
   * Used for verification and inspection within test harnesses.
   */
  public getStorageProvider(): IStorageProvider {
    return this.storage;
  }

  /**
   * Returns the configured Prisma client instance.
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
   * Checks whether a caught error is a Prisma P2002 unique constraint violation
   * specifically involving the trackingNumber field or unique constraint.
   */
  private isTrackingCollision(error: unknown): boolean {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError ||
      (typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code: string }).code === 'P2002')
    ) {
      const knownError = error as { code: string; meta?: { target?: unknown } };
      if (knownError.code === 'P2002') {
        const target = knownError.meta?.target;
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
    return false;
  }

  /**
   * Checks whether a caught error is a Prisma P2003 foreign key constraint violation
   * specifically involving the citizenId / User reference.
   */
  private isCitizenForeignKeyError(error: unknown): boolean {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError ||
      (typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code: string }).code === 'P2003')
    ) {
      const knownError = error as { code: string; meta?: Record<string, unknown> };
      if (knownError.code === 'P2003') {
        const meta = knownError.meta;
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
    }
    return false;
  }

  /**
   * Submits a civic complaint with optional media attachments.
   *
   * Flow:
   * 1. Validates citizen identity context before performing any I/O.
   * 2. Sequentially stores uploaded files via the storage provider.
   * 3. Executes an atomic Prisma transaction creating Complaint, ComplaintMedia,
   *    and ComplaintStatusHistory records.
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

    // Map input.category (from constants enum) safely to Prisma-generated enum
    const prismaCategory = input.category as unknown as ComplaintCategory;

    // Step 2: Database transaction with tracking number collision retry
    let createdResult: ComplaintSubmissionResult | null = null;

    for (let attempt = 1; attempt <= MAX_TRACKING_ATTEMPTS; attempt++) {
      const trackingNumber = generateTrackingNumber();

      try {
        createdResult = await this.db.$transaction(async (tx) => {
          // 1. Create Complaint record
          const complaint = await tx.complaint.create({
            data: {
              trackingNumber,
              citizenId: context.citizenId,
              title: input.title,
              description: input.description,
              category: prismaCategory,
              severity: SeverityLevel.MEDIUM,
              status: ComplaintStatus.SUBMITTED,
              latitude: input.latitude,
              longitude: input.longitude,
              address: input.address ?? null,
              wardNumber: input.wardNumber ?? null,
            },
          });

          // 2. Create ComplaintMedia records if files were uploaded
          if (storedFiles.length > 0) {
            await tx.complaintMedia.createMany({
              data: storedFiles.map((sf) => ({
                complaintId: complaint.id,
                url: sf.url,
                publicId: sf.publicId,
                mediaType: MediaType.INITIAL,
                mimeType: sf.mimeType,
                sizeBytes: sf.size,
              })),
            });
          }

          // 3. Create initial status history entry
          await tx.complaintStatusHistory.create({
            data: {
              complaintId: complaint.id,
              fromStatus: ComplaintStatus.SUBMITTED,
              toStatus: ComplaintStatus.SUBMITTED,
              changedById: context.citizenId,
              comment: 'Complaint submitted by citizen',
            },
          });

          // 4. Retrieve complete complaint with associated media
          const persistedComplaint = await tx.complaint.findUniqueOrThrow({
            where: { id: complaint.id },
            include: {
              media: true,
            },
          });

          return {
            id: persistedComplaint.id,
            trackingNumber: persistedComplaint.trackingNumber,
            citizenId: persistedComplaint.citizenId,
            title: persistedComplaint.title,
            description: persistedComplaint.description,
            category: persistedComplaint.category,
            severity: persistedComplaint.severity,
            status: persistedComplaint.status,
            latitude: persistedComplaint.latitude,
            longitude: persistedComplaint.longitude,
            address: persistedComplaint.address,
            wardNumber: persistedComplaint.wardNumber,
            createdAt: persistedComplaint.createdAt,
            updatedAt: persistedComplaint.updatedAt,
            media: persistedComplaint.media.map((m) => ({
              id: m.id,
              complaintId: m.complaintId,
              url: m.url,
              publicId: m.publicId,
              mediaType: m.mediaType,
              mimeType: m.mimeType,
              sizeBytes: m.sizeBytes,
              createdAt: m.createdAt,
            })),
          };
        });

        // Transaction succeeded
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

    // Step 3: Post-transaction audit logging (non-blocking)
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
}

import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import {
  UserModel,
  DepartmentModel,
  ComplaintModel,
  RefreshTokenModel,
  AuditLogModel,
  NotificationModel,
} from '../../src/models/index.js';
import { Role } from '../../src/constants/roles.js';
import {
  ComplaintCategory,
  SeverityLevel,
  ComplaintStatus,
  MediaType,
} from '../../src/constants/status.js';

/**
 * Asynchronously validates a Mongoose document, catching and returning any ValidationError.
 * Replaces deprecated synchronous validateSync().
 */
async function getValidationError(doc: any): Promise<mongoose.Error.ValidationError | undefined> {
  try {
    await doc.validate();
    return undefined;
  } catch (err) {
    return err as mongoose.Error.ValidationError;
  }
}

describe('Mongoose Models and Schemas Unit Tests (Milestone M1)', () => {
  describe('1. User Model Schema', () => {
    it('should validate a valid user document with defaults', async () => {
      const user = new UserModel({
        email: 'Citizen.Test@Example.Com',
        fullName: 'Jane Doe',
        passwordHash: '$2b$10$hashedpasswordstringsample',
      });

      const err = await getValidationError(user);
      expect(err).toBeUndefined();
      expect(user.email).toBe('citizen.test@example.com'); // lowercase
      expect(user.role).toBe(Role.CITIZEN); // default
      expect(user.isActive).toBe(true); // default
      expect(user.departmentId).toBeNull();
      expect(user.phone).toBeNull();
    });

    it('should require email, passwordHash, and fullName', async () => {
      const user = new UserModel({});
      const err = await getValidationError(user);

      expect(err).toBeDefined();
      expect(err?.errors.email).toBeDefined();
      expect(err?.errors.passwordHash).toBeDefined();
      expect(err?.errors.fullName).toBeDefined();
    });

    it('should reject invalid email format', async () => {
      const user = new UserModel({
        email: 'invalid-email-string',
        fullName: 'Jane Doe',
        passwordHash: 'hash',
      });

      const err = await getValidationError(user);
      expect(err?.errors.email).toBeDefined();
    });

    it('should enforce Role enum and reject unauthorized roles', async () => {
      const user = new UserModel({
        email: 'valid@example.com',
        fullName: 'Valid Name',
        passwordHash: 'hash',
        role: 'SUPERUSER' as any,
      });

      const err = await getValidationError(user);
      expect(err?.errors.role).toBeDefined();
    });

    it('should configure unique partial index on phone field', () => {
      const indexes = UserModel.schema.indexes();
      const phoneIndex = indexes.find((idx) => 'phone' in idx[0]);

      expect(phoneIndex).toBeDefined();
      expect(phoneIndex?.[1]?.unique).toBe(true);
      expect(phoneIndex?.[1]?.partialFilterExpression).toEqual({
        phone: { $type: 'string' },
      });
    });
  });

  describe('2. Department Model Schema', () => {
    it('should validate a valid department with SLA policies', async () => {
      const dept = new DepartmentModel({
        name: 'Road Infrastructure',
        code: 'rds',
        description: 'Roads and highway maintenance department',
        slaPolicies: [
          {
            category: ComplaintCategory.ROAD_DAMAGE,
            severity: SeverityLevel.HIGH,
            targetHours: 24,
          },
          {
            category: ComplaintCategory.ROAD_DAMAGE,
            severity: SeverityLevel.CRITICAL,
            targetHours: 6,
          },
        ],
      });

      const err = await getValidationError(dept);
      expect(err).toBeUndefined();
      expect(dept.code).toBe('RDS'); // uppercase
      expect(dept.slaPolicies).toHaveLength(2);
    });

    it('should require name and code', async () => {
      const dept = new DepartmentModel({});
      const err = await getValidationError(dept);

      expect(err?.errors.name).toBeDefined();
      expect(err?.errors.code).toBeDefined();
    });

    it('should reject invalid category or severity in SLA policy subdocuments', async () => {
      const dept = new DepartmentModel({
        name: 'Sanitation',
        code: 'SWM',
        slaPolicies: [
          {
            category: 'INVALID_CAT' as any,
            severity: SeverityLevel.LOW,
            targetHours: 12,
          },
        ],
      });

      const err = await getValidationError(dept);
      expect(err?.errors['slaPolicies.0.category']).toBeDefined();
    });

    it('should reject targetHours less than 1', async () => {
      const dept = new DepartmentModel({
        name: 'Sanitation',
        code: 'SWM',
        slaPolicies: [
          {
            category: ComplaintCategory.GARBAGE,
            severity: SeverityLevel.LOW,
            targetHours: 0,
          },
        ],
      });

      const err = await getValidationError(dept);
      expect(err?.errors['slaPolicies.0.targetHours']).toBeDefined();
    });
  });

  describe('3. Complaint Model Schema', () => {
    const validComplaintData = {
      trackingNumber: 'CF-20261124-ABCD1234',
      citizenId: new mongoose.Types.ObjectId(),
      title: 'Deep pothole on 5th Main Road',
      description: 'Dangerous pothole causing severe traffic hazard and vehicle damage.',
      category: ComplaintCategory.ROAD_DAMAGE,
      latitude: 12.9716,
      longitude: 77.5946,
    };

    it('should validate a complete complaint and auto-populate GeoJSON location point', async () => {
      const complaint = new ComplaintModel(validComplaintData);

      const err = await getValidationError(complaint);
      expect(err).toBeUndefined();
      expect(complaint.location).toBeDefined();
      expect(complaint.location.type).toBe('Point');
      expect(complaint.location.coordinates).toEqual([77.5946, 12.9716]); // [longitude, latitude]
      expect(complaint.severity).toBe(SeverityLevel.MEDIUM); // default
      expect(complaint.status).toBe(ComplaintStatus.SUBMITTED); // default
      expect(complaint.isDuplicate).toBe(false); // default
      expect(complaint.slaBreached).toBe(false); // default
      expect(complaint.isEscalated).toBe(false); // default
      expect(complaint.media).toHaveLength(0);
      expect(complaint.statusHistory).toHaveLength(0);
      expect(complaint.assignments).toHaveLength(0);
    });

    it('should enforce field length constraints on title and description', async () => {
      const shortComplaint = new ComplaintModel({
        ...validComplaintData,
        title: 'Bad', // < 5
        description: 'Short desc', // < 15
      });

      const err = await getValidationError(shortComplaint);
      expect(err?.errors.title).toBeDefined();
      expect(err?.errors.description).toBeDefined();
    });

    it('should reject out-of-bounds latitude and longitude values', async () => {
      const invalidLat = new ComplaintModel({
        ...validComplaintData,
        latitude: 95.0, // > 90
      });
      const errLat = await getValidationError(invalidLat);
      expect(errLat?.errors.latitude).toBeDefined();

      const invalidLng = new ComplaintModel({
        ...validComplaintData,
        longitude: 190.0, // > 180
      });
      const errLng = await getValidationError(invalidLng);
      expect(errLng?.errors.longitude).toBeDefined();
    });

    it('should validate embedded media attachments correctly', async () => {
      const complaint = new ComplaintModel({
        ...validComplaintData,
        media: [
          {
            url: 'https://storage.civicfix.gov/media/pothole1.jpg',
            publicId: 'pothole1',
            mediaType: MediaType.INITIAL,
            mimeType: 'image/jpeg',
            sizeBytes: 102400,
          },
        ],
      });

      const err = await getValidationError(complaint);
      expect(err).toBeUndefined();
      expect(complaint.media[0].mediaType).toBe(MediaType.INITIAL);
      expect(complaint.media[0]._id).toBeDefined(); // subdocument ObjectId
    });

    it('should reject invalid media subdocuments (e.g. missing url or negative size)', async () => {
      const complaint = new ComplaintModel({
        ...validComplaintData,
        media: [
          {
            url: '',
            mimeType: 'image/jpeg',
            sizeBytes: -10,
          },
        ],
      });

      const err = await getValidationError(complaint);
      expect(err?.errors['media.0.url']).toBeDefined();
      expect(err?.errors['media.0.sizeBytes']).toBeDefined();
    });

    it('should validate embedded status history subdocuments', async () => {
      const complaint = new ComplaintModel({
        ...validComplaintData,
        statusHistory: [
          {
            fromStatus: ComplaintStatus.SUBMITTED,
            toStatus: ComplaintStatus.AI_PROCESSED,
            changedById: new mongoose.Types.ObjectId(),
            comment: 'Auto-triaged by AI classifier',
          },
        ],
      });

      const err = await getValidationError(complaint);
      expect(err).toBeUndefined();
      expect(complaint.statusHistory).toHaveLength(1);
      expect(complaint.statusHistory[0].fromStatus).toBe(ComplaintStatus.SUBMITTED);
      expect(complaint.statusHistory[0].toStatus).toBe(ComplaintStatus.AI_PROCESSED);
    });

    it('should validate embedded worker assignments subdocuments', async () => {
      const workerId = new mongoose.Types.ObjectId();
      const authorityId = new mongoose.Types.ObjectId();

      const complaint = new ComplaintModel({
        ...validComplaintData,
        assignments: [
          {
            workerId,
            assignedById: authorityId,
            notes: 'Please inspect site before 2 PM',
            isActive: true,
          },
        ],
      });

      const err = await getValidationError(complaint);
      expect(err).toBeUndefined();
      expect(complaint.assignments[0].workerId).toEqual(workerId);
      expect(complaint.assignments[0].isActive).toBe(true);
    });

    it('should verify 2dsphere index configuration on location', () => {
      const indexes = ComplaintModel.schema.indexes();
      const geoIndex = indexes.find((idx) => idx[0].location === '2dsphere');
      expect(geoIndex).toBeDefined();
    });

    it('should verify unique index on trackingNumber', () => {
      expect(ComplaintModel.schema.paths.trackingNumber.options.unique).toBe(true);
    });
  });

  describe('4. RefreshToken Model Schema', () => {
    it('should validate a valid refresh token document', async () => {
      const session = new RefreshTokenModel({
        userId: new mongoose.Types.ObjectId(),
        tokenHash: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        userAgent: 'Mozilla/5.0 Chrome/120.0',
        ipAddress: '127.0.0.1',
      });

      const err = await getValidationError(session);
      expect(err).toBeUndefined();
      expect(session.revokedAt).toBeNull();
      expect(session.replacedByTokenHash).toBeNull();
      expect(session.createdAt).toBeInstanceOf(Date);
    });

    it('should require userId, tokenHash, and expiresAt', async () => {
      const session = new RefreshTokenModel({});
      const err = await getValidationError(session);

      expect(err?.errors.userId).toBeDefined();
      expect(err?.errors.tokenHash).toBeDefined();
      expect(err?.errors.expiresAt).toBeDefined();
    });

    it('should configure TTL index with expireAfterSeconds: 0 on expiresAt', () => {
      const indexes = RefreshTokenModel.schema.indexes();
      const ttlIndex = indexes.find((idx) => 'expiresAt' in idx[0]);

      expect(ttlIndex).toBeDefined();
      expect(ttlIndex?.[1]?.expireAfterSeconds).toBe(0);
    });
  });

  describe('5. AuditLog Model Schema', () => {
    it('should validate a valid audit log entry with arbitrary JSON values', async () => {
      const audit = new AuditLogModel({
        userId: new mongoose.Types.ObjectId(),
        action: 'COMPLAINT_SUBMITTED',
        entity: 'Complaint',
        entityId: 'CF-20261124-ABCD1234',
        oldValues: null,
        newValues: {
          category: ComplaintCategory.ROAD_DAMAGE,
          priority: SeverityLevel.MEDIUM,
          mediaCount: 2,
        },
        ipAddress: '192.168.1.100',
        userAgent: 'Mobile CivicApp v1.0',
      });

      const err = await getValidationError(audit);
      expect(err).toBeUndefined();
      expect(audit.newValues).toEqual({
        category: ComplaintCategory.ROAD_DAMAGE,
        priority: SeverityLevel.MEDIUM,
        mediaCount: 2,
      });
      expect(audit.createdAt).toBeInstanceOf(Date);
    });

    it('should require action, entity, and entityId', async () => {
      const audit = new AuditLogModel({});
      const err = await getValidationError(audit);

      expect(err?.errors.action).toBeDefined();
      expect(err?.errors.entity).toBeDefined();
      expect(err?.errors.entityId).toBeDefined();
    });

    it('should configure compound index on entity and entityId', () => {
      const indexes = AuditLogModel.schema.indexes();
      const entityIndex = indexes.find((idx) => idx[0].entity === 1 && idx[0].entityId === 1);
      expect(entityIndex).toBeDefined();
    });
  });

  describe('6. Notification Model Schema', () => {
    it('should validate a valid notification entry with defaults', async () => {
      const notif = new NotificationModel({
        userId: new mongoose.Types.ObjectId(),
        complaintId: new mongoose.Types.ObjectId(),
        title: 'Status Update',
        message: 'Your complaint has been assigned to a field worker.',
      });

      const err = await getValidationError(notif);
      expect(err).toBeUndefined();
      expect(notif.isRead).toBe(false); // default
      expect(notif.readAt).toBeNull();
      expect(notif.createdAt).toBeInstanceOf(Date);
    });

    it('should require userId, title, and message', async () => {
      const notif = new NotificationModel({});
      const err = await getValidationError(notif);

      expect(err?.errors.userId).toBeDefined();
      expect(err?.errors.title).toBeDefined();
      expect(err?.errors.message).toBeDefined();
    });

    it('should configure compound index on userId, isRead, and createdAt', () => {
      const indexes = NotificationModel.schema.indexes();
      const userNotifIndex = indexes.find(
        (idx) => idx[0].userId === 1 && idx[0].isRead === 1 && idx[0].createdAt === -1
      );
      expect(userNotifIndex).toBeDefined();
    });
  });
});

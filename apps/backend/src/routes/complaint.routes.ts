import { Router } from 'express';
import { ComplaintController } from '../controllers/complaint.controller.js';
import { authenticate, authorize, requireActiveUser } from '../middlewares/auth.middleware.js';
import { complaintSubmissionLimiter } from '../middlewares/complaint-rate-limit.middleware.js';
import { uploadComplaintImages } from '../middlewares/upload.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';
import {
  submitComplaintSchema,
  getComplaintByIdSchema,
  getComplaintByTrackingSchema,
  listCitizenComplaintsSchema,
  listDepartmentComplaintsSchema,
  updateComplaintStatusSchema,
  assignComplaintSchema,
  markDuplicateSchema,
} from '../validators/complaint.validator.js';
import { Role } from '../constants/roles.js';

const router = Router();

/**
 * 1. POST /api/v1/complaints
 * Submits a new civic complaint with optional media attachments.
 */
router.post(
  '/',
  authenticate,
  requireActiveUser,
  authorize([Role.CITIZEN]),
  complaintSubmissionLimiter,
  uploadComplaintImages,
  validate(submitComplaintSchema),
  ComplaintController.submitComplaint
);

/**
 * 2. GET /api/v1/complaints/citizen/me
 * Lists complaints submitted by the authenticated citizen.
 * Placed before dynamic /:id to prevent routing conflict.
 */
router.get(
  '/citizen/me',
  authenticate,
  requireActiveUser,
  authorize([Role.CITIZEN]),
  validate(listCitizenComplaintsSchema),
  ComplaintController.listCitizenComplaints
);

/**
 * 3. GET /api/v1/complaints/tracking/:trackingNumber
 * Retrieves a complaint by tracking number.
 * Placed before dynamic /:id to prevent routing conflict.
 */
router.get(
  '/tracking/:trackingNumber',
  authenticate,
  requireActiveUser,
  validate(getComplaintByTrackingSchema),
  ComplaintController.getComplaintByTrackingNumber
);

/**
 * 4. GET /api/v1/complaints/department/:departmentId
 * Lists complaints assigned or routed to a specific department.
 * Restricted to department authorities and admins.
 * Placed before dynamic /:id to prevent routing conflict.
 */
router.get(
  '/department/:departmentId',
  authenticate,
  requireActiveUser,
  authorize([Role.AUTHORITY, Role.ADMIN]),
  validate(listDepartmentComplaintsSchema),
  ComplaintController.listDepartmentComplaints
);

/**
 * 5. GET /api/v1/complaints/:id
 * Retrieves a complaint by database ID with RBAC and ownership enforcement.
 */
router.get(
  '/:id',
  authenticate,
  requireActiveUser,
  validate(getComplaintByIdSchema),
  ComplaintController.getComplaintById
);

/**
 * 6. PATCH /api/v1/complaints/:id/status
 * Transitions complaint status with state-machine validation and optimistic concurrency.
 * Restricted to authorities, admins, and workers.
 */
router.patch(
  '/:id/status',
  authenticate,
  requireActiveUser,
  authorize([Role.AUTHORITY, Role.ADMIN, Role.WORKER]),
  validate(updateComplaintStatusSchema),
  ComplaintController.updateComplaintStatus
);

/**
 * 7. POST /api/v1/complaints/:id/assign
 * Assigns complaint to a worker with mandatory department verification.
 * Restricted to authorities and admins.
 */
router.post(
  '/:id/assign',
  authenticate,
  requireActiveUser,
  authorize([Role.AUTHORITY, Role.ADMIN]),
  validate(assignComplaintSchema),
  ComplaintController.assignComplaint
);

/**
 * 8. POST /api/v1/complaints/:id/duplicate
 * Marks a complaint as duplicate with primary document transactional guard.
 * Restricted to authorities and admins.
 */
router.post(
  '/:id/duplicate',
  authenticate,
  requireActiveUser,
  authorize([Role.AUTHORITY, Role.ADMIN]),
  validate(markDuplicateSchema),
  ComplaintController.markAsDuplicate
);

export const complaintRoutes = router;

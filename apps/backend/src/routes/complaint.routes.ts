import { Router } from 'express';
import { ComplaintController } from '../controllers/complaint.controller.js';
import { authenticate, authorize, requireActiveUser } from '../middlewares/auth.middleware.js';
import { complaintSubmissionLimiter } from '../middlewares/complaint-rate-limit.middleware.js';
import { trackingRateLimiter } from '../middlewares/rate-limit.middleware.js';
import { uploadComplaintImages, uploadResolutionProof } from '../middlewares/upload.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';
import {
  submitComplaintSchema,
  getComplaintByIdSchema,
  getComplaintByTrackingSchema,
  listAllComplaintsSchema,
  listCitizenComplaintsSchema,
  listDepartmentComplaintsSchema,
  updateComplaintStatusSchema,
  assignComplaintSchema,
  markDuplicateSchema,
  uploadResolutionProofSchema,
  upvoteComplaintSchema,
  checkDuplicatesSchema,
  listPendingDuplicatesSchema,
  getComplaintDuplicatesSchema,
  dismissDuplicateSchema,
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
 * 2. GET /api/v1/complaints
 * Global complaint overview across all departments with advanced filters.
 * Restricted strictly to system administrators.
 */
router.get(
  '/',
  authenticate,
  requireActiveUser,
  authorize([Role.ADMIN]),
  validate(listAllComplaintsSchema),
  ComplaintController.listAllComplaints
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
  trackingRateLimiter,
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
 * 4b. POST /api/v1/complaints/check-duplicates
 * Pre-submission advisory duplicate check for citizens.
 * Placed before dynamic /:id to prevent routing conflict.
 */
router.post(
  '/check-duplicates',
  authenticate,
  requireActiveUser,
  authorize([Role.CITIZEN]),
  validate(checkDuplicatesSchema),
  ComplaintController.checkDuplicates
);

/**
 * 4c. GET /api/v1/complaints/duplicates/pending
 * Lists complaints with pending duplicate suggestions for Admin / Authority review.
 * Placed before dynamic /:id to prevent routing conflict.
 */
router.get(
  '/duplicates/pending',
  authenticate,
  requireActiveUser,
  authorize([Role.AUTHORITY, Role.ADMIN]),
  validate(listPendingDuplicatesSchema),
  ComplaintController.listPendingDuplicates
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

/**
 * 8b. GET /api/v1/complaints/:id/duplicates
 * Inspects suspected duplicate complaints for a complaint.
 * Citizens see privacy-safe summaries on their own complaint; Admins/Authorities see full details.
 */
router.get(
  '/:id/duplicates',
  authenticate,
  requireActiveUser,
  authorize([Role.CITIZEN, Role.AUTHORITY, Role.ADMIN]),
  validate(getComplaintDuplicatesSchema),
  ComplaintController.getComplaintDuplicates
);

/**
 * 8c. POST /api/v1/complaints/:id/duplicate/dismiss
 * Rejects/dismisses duplicate suggestion(s) on a complaint without closing or deleting it.
 * Restricted to authorities and admins.
 */
router.post(
  '/:id/duplicate/dismiss',
  authenticate,
  requireActiveUser,
  authorize([Role.AUTHORITY, Role.ADMIN]),
  validate(dismissDuplicateSchema),
  ComplaintController.dismissDuplicateSuggestions
);

/**
 * 9. POST /api/v1/complaints/:id/proof
 * Uploads resolution proof photograph.
 * Restricted to assigned active workers.
 */
router.post(
  '/:id/proof',
  authenticate,
  requireActiveUser,
  authorize([Role.WORKER, Role.AUTHORITY, Role.ADMIN]),
  validate(uploadResolutionProofSchema),
  uploadResolutionProof,
  ComplaintController.uploadResolutionProof
);

/**
 * 10. POST /api/v1/complaints/:id/upvote
 * Records a citizen upvote on a complaint.
 * Restricted strictly to active authenticated citizens.
 */
router.post(
  '/:id/upvote',
  authenticate,
  requireActiveUser,
  authorize([Role.CITIZEN]),
  validate(upvoteComplaintSchema),
  ComplaintController.upvoteComplaint
);

export const complaintRoutes = router;

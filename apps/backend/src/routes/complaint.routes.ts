import { Router } from 'express';
import { ComplaintController } from '../controllers/complaint.controller.js';
import { authenticate, authorize } from '../middlewares/auth.middleware.js';
import { complaintSubmissionLimiter } from '../middlewares/complaint-rate-limit.middleware.js';
import { uploadComplaintImages } from '../middlewares/upload.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';
import { submitComplaintSchema } from '../validators/complaint.validator.js';
import { Role } from '../constants/roles.js';

const router = Router();

/**
 * POST /api/v1/complaints
 * Submits a new civic complaint with optional media attachments.
 *
 * Middleware pipeline order:
 * 1. authenticate - Verifies JWT Bearer token and attaches req.user
 * 2. authorize([Role.CITIZEN]) - Restricts intake to Citizen role
 * 3. complaintSubmissionLimiter - Rate-limits submissions (5 per 15 min per user/IP) before Multer buffering
 * 4. uploadComplaintImages - Parses multipart/form-data with up to 3 images, performs magic byte inspection
 * 5. validate(submitComplaintSchema) - Validates body fields populated by Multer
 * 6. ComplaintController.submitComplaint - Orchestrates submission and returns 201 Created
 */
router.post(
  '/',
  authenticate,
  authorize([Role.CITIZEN]),
  complaintSubmissionLimiter,
  uploadComplaintImages,
  validate(submitComplaintSchema),
  ComplaintController.submitComplaint
);

export const complaintRoutes = router;

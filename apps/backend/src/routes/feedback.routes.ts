import { Router, Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { authenticate, authorize } from '../middlewares/auth.middleware.js';
import { Role } from '../constants/roles.js';
import { ComplaintStatus } from '../constants/status.js';
import { ComplaintModel } from '../models/complaint.model.js';
import { FeedbackModel } from '../models/feedback.model.js';
import { sendCreated, sendSuccess } from '../utils/response.util.js';
import {
  ValidationError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from '../utils/errors.js';

const router = Router();

const createFeedbackSchema = z.object({
  rating: z.number().int().min(1).max(5),
  satisfaction: z.enum(['SATISFIED', 'PARTIALLY_SATISFIED', 'NOT_SATISFIED']),
  comment: z.string().trim().max(1000).optional(),
});

/**
 * POST /api/v1/feedback/:complaintId
 * Citizen submits feedback for their own resolved/closed complaint.
 */
router.post(
  '/:complaintId',
  authenticate,
  authorize([Role.CITIZEN]),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.id) throw new UnauthorizedError('Authentication required.');
      const { complaintId } = req.params;
      if (!mongoose.isValidObjectId(complaintId)) {
        throw new ValidationError('Invalid complaint ID.');
      }

      const parsed = createFeedbackSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError('Invalid feedback payload.');
      }

      const complaint = await ComplaintModel.findById(complaintId).lean();
      if (!complaint) {
        throw new NotFoundError('Complaint not found.');
      }

      if (complaint.citizenId?.toString() !== req.user.id) {
        throw new ForbiddenError('You can only submit feedback for your own complaints.');
      }

      if (
        complaint.status !== ComplaintStatus.RESOLVED &&
        String(complaint.status) !== 'CLOSED'
      ) {
        throw new ValidationError('Feedback is only allowed for resolved or closed complaints.');
      }

      const existing = await FeedbackModel.findOne({ complaintId }).lean();
      if (existing) {
        throw new ConflictError('Feedback has already been submitted for this complaint.');
      }

      const feedback = await FeedbackModel.create({
        complaintId: complaint._id,
        citizenId: new mongoose.Types.ObjectId(req.user.id),
        departmentId: complaint.departmentId || null,
        rating: parsed.data.rating,
        satisfaction: parsed.data.satisfaction,
        comment: parsed.data.comment || '',
      });

      sendCreated(res, feedback);
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/feedback/complaint/:complaintId
 * Fetch feedback for a specific complaint (owner citizen or admin/authority).
 */
router.get(
  '/complaint/:complaintId',
  authenticate,
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user?.id) throw new UnauthorizedError('Authentication required.');
      const { complaintId } = req.params;
      if (!mongoose.isValidObjectId(complaintId)) {
        throw new ValidationError('Invalid complaint ID.');
      }

      const complaint = await ComplaintModel.findById(complaintId).lean();
      if (!complaint) {
        throw new NotFoundError('Complaint not found.');
      }

      if (req.user.role === Role.CITIZEN && complaint.citizenId?.toString() !== req.user.id) {
        throw new ForbiddenError('Access denied.');
      }

      const feedback = await FeedbackModel.findOne({ complaintId }).lean();
      sendSuccess(res, { feedback: feedback || null });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/feedback/admin
 * Admin/Authority view of all feedback, average rating, distribution, and filters.
 */
router.get(
  '/admin',
  authenticate,
  authorize([Role.ADMIN, Role.AUTHORITY]),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const filter: Record<string, any> = {};
      if (req.query.rating) {
        const r = Number(req.query.rating);
        if (!Number.isInteger(r) || r < 1 || r > 5) {
          throw new ValidationError('Rating filter must be between 1 and 5.');
        }
        filter.rating = r;
      }
      if (req.query.departmentId) {
        const deptId = String(req.query.departmentId);
        if (!mongoose.isValidObjectId(deptId)) {
          throw new ValidationError('Invalid departmentId filter.');
        }
        filter.departmentId = new mongoose.Types.ObjectId(deptId);
      }
      if (req.user?.role === Role.AUTHORITY && req.user.departmentId) {
        filter.departmentId = new mongoose.Types.ObjectId(req.user.departmentId);
      }

      const items = await FeedbackModel.find(filter)
        .populate('complaintId', 'trackingNumber title category status')
        .populate('departmentId', 'name code')
        .sort({ createdAt: -1 })
        .lean();

      const totalCount = items.length;
      const sum = items.reduce((acc, f) => acc + (Number(f.rating) || 0), 0);
      const averageRating = totalCount > 0 ? Number((sum / totalCount).toFixed(2)) : 0;

      const ratingDistribution: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
      for (const f of items) {
        const r = Number(f.rating);
        if (r >= 1 && r <= 5) ratingDistribution[r] += 1;
      }

      sendSuccess(res, {
        items,
        totalCount,
        averageRating,
        ratingDistribution,
      });
    } catch (error) {
      next(error);
    }
  }
);

export default router;

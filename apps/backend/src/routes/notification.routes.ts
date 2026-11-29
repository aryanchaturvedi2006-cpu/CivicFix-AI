import { Router } from 'express';
import { NotificationController } from '../controllers/notification.controller.js';
import { authenticate, requireActiveUser } from '../middlewares/auth.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';
import {
  listNotificationsQuerySchema,
  markNotificationReadParamsSchema,
} from '../validators/notification.validator.js';

const router = Router();

// All notification endpoints require authenticated and active user accounts
router.use(authenticate, requireActiveUser);

/**
 * GET /api/v1/notifications
 * Lists paginated notifications for the authenticated user.
 */
router.get(
  '/',
  validate({ query: listNotificationsQuerySchema }),
  NotificationController.listNotifications
);

/**
 * GET /api/v1/notifications/unread-count
 * Returns the count of unread notifications for the authenticated user.
 */
router.get(
  '/unread-count',
  NotificationController.getUnreadCount
);

/**
 * PATCH /api/v1/notifications/read-all
 * Marks all unread notifications for the authenticated user as read.
 */
router.patch(
  '/read-all',
  NotificationController.markAllAsRead
);

/**
 * PATCH /api/v1/notifications/:id/read
 * Marks a specific notification as read, enforcing user ownership.
 */
router.patch(
  '/:id/read',
  validate({ params: markNotificationReadParamsSchema }),
  NotificationController.markAsRead
);

export const notificationRoutes = router;

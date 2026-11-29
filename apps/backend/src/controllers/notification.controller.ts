import { Request, Response, NextFunction } from 'express';
import { NotificationService } from '../services/notification.service.js';
import { sendSuccess } from '../utils/response.util.js';
import { UnauthorizedError } from '../utils/errors.js';

let defaultNotificationService: NotificationService | null = null;

function getNotificationService(): NotificationService {
  if (!defaultNotificationService) {
    defaultNotificationService = new NotificationService();
  }
  return defaultNotificationService;
}

export class NotificationController {
  /**
   * Overrides the NotificationService instance (for testing and dependency injection).
   */
  public static setService(service: NotificationService | null): void {
    defaultNotificationService = service;
  }

  /**
   * GET /api/v1/notifications
   * Retrieves paginated notifications belonging to the authenticated user.
   */
  public static async listNotifications(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.user || !req.user.id) {
        throw new UnauthorizedError('Authentication required. Missing user session.');
      }

      const service = getNotificationService();
      const result = await service.listUserNotifications(req.user.id, req.query as any);

      const totalPages = Math.ceil(result.total / result.limit) || 1;

      sendSuccess(res, result.notifications, 200, {
        page: result.page,
        limit: result.limit,
        total: result.total,
        totalPages,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/v1/notifications/unread-count
   * Returns the count of unread notifications for the authenticated user.
   */
  public static async getUnreadCount(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.user || !req.user.id) {
        throw new UnauthorizedError('Authentication required. Missing user session.');
      }

      const service = getNotificationService();
      const unreadCount = await service.getUnreadCount(req.user.id);

      sendSuccess(res, { unreadCount });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/v1/notifications/read-all
   * Marks all unread notifications belonging to the authenticated user as read.
   */
  public static async markAllAsRead(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.user || !req.user.id) {
        throw new UnauthorizedError('Authentication required. Missing user session.');
      }

      const service = getNotificationService();
      const result = await service.markAllAsRead(req.user.id);

      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/v1/notifications/:id/read
   * Marks a specific notification as read, enforcing strict ownership by the authenticated user.
   */
  public static async markAsRead(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.user || !req.user.id) {
        throw new UnauthorizedError('Authentication required. Missing user session.');
      }

      const service = getNotificationService();
      const result = await service.markAsRead(req.params.id, req.user.id);

      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  }
}

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { createApp } from '../../src/app.js';
import { NotificationController } from '../../src/controllers/notification.controller.js';
import { UserModel, NotificationModel } from '../../src/models/index.js';
import { TokenService } from '../../src/services/token.service.js';
import { Role } from '../../src/constants/roles.js';
import { NotificationType } from '../../src/models/notification.model.js';
import { NotFoundError, ForbiddenError } from '../../src/utils/errors.js';

vi.mock('../../src/models/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/models/index.js')>();
  return {
    ...actual,
    UserModel: {
      ...actual.UserModel,
      findById: vi.fn(),
    },
    NotificationModel: {
      ...actual.NotificationModel,
      find: vi.fn(),
      findById: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      countDocuments: vi.fn(),
    },
  };
});

describe('Notification HTTP API Integration Tests — M5.4', () => {
  const app = createApp();

  const citizenId = new mongoose.Types.ObjectId().toString();
  const otherUserId = new mongoose.Types.ObjectId().toString();
  const validNotificationId = new mongoose.Types.ObjectId().toString();

  function getAccessToken(userId: string, role: Role = Role.CITIZEN): string {
    return TokenService.generateAccessToken({
      sub: userId,
      email: `${userId}@example.com`,
      role,
      fullName: `User ${userId}`,
      departmentId: null,
    });
  }

  beforeAll(() => {
    NotificationController.setService(null);
  });

  afterAll(() => {
    NotificationController.setService(null);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    NotificationController.setService(null);

    vi.mocked(UserModel.findById).mockImplementation((id: any) => {
      const idStr = id?.toString ? id.toString() : String(id);
      return Promise.resolve({
        _id: new mongoose.Types.ObjectId(idStr),
        fullName: 'Active Test User',
        role: Role.CITIZEN,
        isActive: true,
      } as any);
    });
  });

  describe('GET /api/v1/notifications', () => {
    it('1. should return 200 with paginated notifications for authenticated user', async () => {
      const mockResult = {
        notifications: [
          {
            id: validNotificationId,
            userId: citizenId,
            complaintId: null,
            type: NotificationType.COMPLAINT_SUBMITTED,
            title: 'Complaint Submitted',
            message: 'Your complaint has been received.',
            isRead: false,
            readAt: null,
            createdAt: new Date(),
          },
        ],
        total: 1,
        page: 1,
        limit: 20,
      };

      const mockService = {
        listUserNotifications: vi.fn().mockResolvedValue(mockResult),
      };
      NotificationController.setService(mockService as any);

      const token = getAccessToken(citizenId);
      const res = await request(app)
        .get('/api/v1/notifications')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.meta.page).toBe(1);
      expect(res.body.meta.total).toBe(1);
      expect(mockService.listUserNotifications).toHaveBeenCalledWith(citizenId, expect.anything());
    });

    it('2. should reject unauthenticated request with 401 Unauthorized', async () => {
      const res = await request(app).get('/api/v1/notifications');
      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
    });

    it('3. should pass isRead filter query parameter to service', async () => {
      const mockService = {
        listUserNotifications: vi.fn().mockResolvedValue({
          notifications: [],
          total: 0,
          page: 1,
          limit: 20,
        }),
      };
      NotificationController.setService(mockService as any);

      const token = getAccessToken(citizenId);
      const res = await request(app)
        .get('/api/v1/notifications?isRead=false')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(mockService.listUserNotifications).toHaveBeenCalledWith(
        citizenId,
        expect.objectContaining({ isRead: false })
      );
    });

    it('4. should reject invalid pagination query params with 400 Bad Request', async () => {
      const token = getAccessToken(citizenId);
      const res = await request(app)
        .get('/api/v1/notifications?limit=500') // limit max is 100
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });

  describe('GET /api/v1/notifications/unread-count', () => {
    it('5. should return 200 with unread notification count', async () => {
      const mockService = {
        getUnreadCount: vi.fn().mockResolvedValue(4),
      };
      NotificationController.setService(mockService as any);

      const token = getAccessToken(citizenId);
      const res = await request(app)
        .get('/api/v1/notifications/unread-count')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.unreadCount).toBe(4);
      expect(mockService.getUnreadCount).toHaveBeenCalledWith(citizenId);
    });
  });

  describe('PATCH /api/v1/notifications/read-all', () => {
    it('6. should mark all unread notifications as read and return 200', async () => {
      const mockService = {
        markAllAsRead: vi.fn().mockResolvedValue({ markedReadCount: 3 }),
      };
      NotificationController.setService(mockService as any);

      const token = getAccessToken(citizenId);
      const res = await request(app)
        .patch('/api/v1/notifications/read-all')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.markedReadCount).toBe(3);
      expect(mockService.markAllAsRead).toHaveBeenCalledWith(citizenId);
    });
  });

  describe('PATCH /api/v1/notifications/:id/read', () => {
    it('7. should mark single notification as read and return 200', async () => {
      const mockResult = {
        id: validNotificationId,
        userId: citizenId,
        complaintId: null,
        type: NotificationType.SYSTEM,
        title: 'Notice',
        message: 'Message',
        isRead: true,
        readAt: new Date(),
        createdAt: new Date(),
      };

      const mockService = {
        markAsRead: vi.fn().mockResolvedValue(mockResult),
      };
      NotificationController.setService(mockService as any);

      const token = getAccessToken(citizenId);
      const res = await request(app)
        .patch(`/api/v1/notifications/${validNotificationId}/read`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.isRead).toBe(true);
      expect(mockService.markAsRead).toHaveBeenCalledWith(validNotificationId, citizenId);
    });

    it('8. should return 400 Bad Request on invalid notification ID format', async () => {
      const token = getAccessToken(citizenId);
      const res = await request(app)
        .patch('/api/v1/notifications/invalid-id/read')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });

    it('9. should return 404 Not Found when notification does not exist', async () => {
      const mockService = {
        markAsRead: vi.fn().mockRejectedValue(new NotFoundError('Notification not found')),
      };
      NotificationController.setService(mockService as any);

      const token = getAccessToken(citizenId);
      const res = await request(app)
        .patch(`/api/v1/notifications/${validNotificationId}/read`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(404);
      expect(res.body.success).toBe(false);
    });

    it('10. should return 403 Forbidden when attempting to mark another user notification as read', async () => {
      const mockService = {
        markAsRead: vi
          .fn()
          .mockRejectedValue(
            new ForbiddenError('Access denied. You do not own this notification.')
          ),
      };
      NotificationController.setService(mockService as any);

      const token = getAccessToken(citizenId);
      const res = await request(app)
        .patch(`/api/v1/notifications/${validNotificationId}/read`)
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
    });
  });
});

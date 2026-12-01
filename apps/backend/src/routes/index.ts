import { Router, Request, Response, NextFunction } from 'express';
import { authRoutes } from './auth.routes.js';
import { complaintRoutes } from './complaint.routes.js';
import { departmentRoutes } from './department.routes.js';
import { workerRoutes } from './worker.routes.js';
import { notificationRoutes } from './notification.routes.js';
import { analyticsRoutes } from './analytics.routes.js';
import feedbackRoutes from './feedback.routes.js';
import { AIClient } from '../services/ai-client.service.js';
import { sendSuccess } from '../utils/response.util.js';

const router = Router();

// Health check endpoint
router.get('/health', (_req: Request, res: Response) => {
  sendSuccess(res, {
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
  });
});

// AI Health check endpoint
router.get('/ai/health', async (_req: Request, res: Response) => {
  sendSuccess(res, {
    aiServiceAvailable: await AIClient.health(),
  });
});

router.post('/ai/predict', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const latitude = Number(req.body.latitude);
    const longitude = Number(req.body.longitude);
    const prediction = await AIClient.classify({
      title: req.body.title,
      description: req.body.description,
      latitude,
      longitude,
      imageUrl: req.body.imageUrl,
    });
    sendSuccess(res, prediction);
  } catch (error) {
    next(error);
  }
});

// Mount modules
router.use('/auth', authRoutes);
router.use('/complaints', complaintRoutes);
router.use('/departments', departmentRoutes);
router.use('/worker', workerRoutes);
router.use('/notifications', notificationRoutes);
router.use('/analytics', analyticsRoutes);
router.use('/feedback', feedbackRoutes);

export const apiRouter = router;

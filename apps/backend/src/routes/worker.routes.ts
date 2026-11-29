import { Router } from 'express';
import { WorkerController } from '../controllers/worker.controller.js';
import { authenticate, authorize, requireActiveUser } from '../middlewares/auth.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';
import { listWorkerTasksSchema } from '../validators/worker.validator.js';
import { Role } from '../constants/roles.js';

const router = Router();

/**
 * GET /api/v1/worker/tasks
 * Retrieves active assigned tasks for the authenticated worker.
 * Restricted strictly to active workers.
 */
router.get(
  '/tasks',
  authenticate,
  requireActiveUser,
  authorize([Role.WORKER]),
  validate(listWorkerTasksSchema),
  WorkerController.getAssignedTasks
);

export const workerRoutes = router;

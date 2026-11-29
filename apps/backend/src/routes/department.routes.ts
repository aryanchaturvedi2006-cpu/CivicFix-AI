import { Router } from 'express';
import { DepartmentController } from '../controllers/department.controller.js';
import { authenticate, requireActiveUser, authorize } from '../middlewares/auth.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';
import {
  getDepartmentByIdSchema,
  getDepartmentWorkersSchema,
  listDepartmentsSchema,
} from '../validators/department.validator.js';
import { Role } from '../constants/roles.js';

const router = Router();

/**
 * GET /api/v1/departments
 * Public/authenticated discovery of active departments with SLA policies and safe fields.
 */
router.get(
  '/',
  validate(listDepartmentsSchema),
  DepartmentController.listDepartments
);

/**
 * GET /api/v1/departments/:id/workers
 * Protected worker discovery for a specific department.
 * Restricted to ADMIN (system-wide) or AUTHORITY (own department only).
 * Defined before `/:id` to avoid any route shadowing.
 */
router.get(
  '/:id/workers',
  authenticate,
  requireActiveUser,
  authorize([Role.ADMIN, Role.AUTHORITY]),
  validate(getDepartmentWorkersSchema),
  DepartmentController.listDepartmentWorkers
);

/**
 * GET /api/v1/departments/:id
 * Public/authenticated retrieval of department details by ObjectId.
 */
router.get(
  '/:id',
  validate(getDepartmentByIdSchema),
  DepartmentController.getDepartmentById
);

export const departmentRoutes = router;

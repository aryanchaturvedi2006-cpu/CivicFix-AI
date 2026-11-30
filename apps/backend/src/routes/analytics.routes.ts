import { Router } from 'express';
import { AnalyticsController } from '../controllers/analytics.controller.js';
import { authenticate, authorize, requireActiveUser } from '../middlewares/auth.middleware.js';
import { validate } from '../middlewares/validate.middleware.js';
import { Role } from '../constants/roles.js';
import { analyticsFilterQuerySchema } from '../validators/analytics.validator.js';

const router = Router();

// Analytics APIs are restricted to authenticated, active ADMIN and AUTHORITY accounts
router.use(authenticate, requireActiveUser, authorize([Role.ADMIN, Role.AUTHORITY]));

/**
 * GET /api/v1/analytics/overview
 * Overall complaint lifecycle metrics, pending/in-progress/resolved/overdue breakdown, and resolution rate.
 */
router.get(
  '/overview',
  validate({ query: analyticsFilterQuerySchema }),
  AnalyticsController.getOverview
);

/**
 * GET /api/v1/analytics/categories
 * Metrics grouped by category sorted descending by total complaint count.
 */
router.get(
  '/categories',
  validate({ query: analyticsFilterQuerySchema }),
  AnalyticsController.getCategoryAnalytics
);

/**
 * GET /api/v1/analytics/departments
 * Metrics grouped by department, including total assigned, resolution rate, and avg resolution time.
 */
router.get(
  '/departments',
  validate({ query: analyticsFilterQuerySchema }),
  AnalyticsController.getDepartmentAnalytics
);

/**
 * GET /api/v1/analytics/sla
 * SLA compliance rate, compliant vs breached counts, currently overdue complaints, and escalations by level.
 */
router.get(
  '/sla',
  validate({ query: analyticsFilterQuerySchema }),
  AnalyticsController.getSlaAnalytics
);

/**
 * GET /api/v1/analytics/resolution-trends
 * Summary resolution duration (avg/min/max) and date-wise resolution count and duration trend.
 */
router.get(
  '/resolution-trends',
  validate({ query: analyticsFilterQuerySchema }),
  AnalyticsController.getResolutionTrends
);

/**
 * GET /api/v1/analytics/resolution-times
 * Alias for resolution time analytics.
 */
router.get(
  '/resolution-times',
  validate({ query: analyticsFilterQuerySchema }),
  AnalyticsController.getResolutionTrends
);

router.get(
  '/heatmap',
  validate({ query: analyticsFilterQuerySchema }),
  AnalyticsController.getHeatmap
);

export const analyticsRoutes = router;

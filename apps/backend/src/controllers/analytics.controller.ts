import { Request, Response, NextFunction } from 'express';
import { AnalyticsService } from '../services/analytics.service.js';
import { sendSuccess } from '../utils/response.util.js';
import { ForbiddenError, UnauthorizedError } from '../utils/errors.js';
import { Role } from '../constants/roles.js';
import { AnalyticsFilterQuery } from '../validators/analytics.validator.js';

let defaultAnalyticsService: AnalyticsService | null = null;

function getAnalyticsService(): AnalyticsService {
  if (!defaultAnalyticsService) {
    defaultAnalyticsService = new AnalyticsService();
  }
  return defaultAnalyticsService;
}

export class AnalyticsController {
  /**
   * Overrides the AnalyticsService instance (for testing and dependency injection).
   */
  public static setService(service: AnalyticsService | null): void {
    defaultAnalyticsService = service;
  }

  /**
   * Enforces department scoping on query filters based on the caller's role.
   */
  private static resolveAuthorizedFilter(req: Request): AnalyticsFilterQuery {
    if (!req.user) {
      throw new UnauthorizedError('Authentication required.');
    }

    const query = (req.query || {}) as unknown as AnalyticsFilterQuery;

    if (req.user.role === Role.AUTHORITY) {
      if (!req.user.departmentId) {
        throw new ForbiddenError(
          'Access denied. Authority account has no assigned department.',
          'AUTHORITY_NO_DEPARTMENT'
        );
      }

      const userDeptId = String(req.user.departmentId);

      if (query.departmentId && query.departmentId !== userDeptId) {
        throw new ForbiddenError(
          'Access denied. You can only view analytics for your assigned department.',
          'DEPARTMENT_ACCESS_RESTRICTED'
        );
      }

      return {
        ...query,
        departmentId: userDeptId,
      };
    }

    if (req.user.role === Role.ADMIN) {
      return query;
    }

    throw new ForbiddenError('Access denied. Insufficient permissions for analytics.');
  }

  /**
   * GET /api/v1/analytics/overview
   * Returns overall complaint lifecycle statistics and resolution rate.
   */
  public static async getOverview(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const filter = AnalyticsController.resolveAuthorizedFilter(req);
      const service = getAnalyticsService();
      const data = await service.getOverview(filter);
      sendSuccess(res, data);
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/v1/analytics/categories
   * Returns complaint metrics grouped by category.
   */
  public static async getCategoryAnalytics(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const filter = AnalyticsController.resolveAuthorizedFilter(req);
      const service = getAnalyticsService();
      const data = await service.getCategoryAnalytics(filter);
      sendSuccess(res, data);
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/v1/analytics/departments
   * Returns complaint volume and resolution duration metrics grouped by department.
   */
  public static async getDepartmentAnalytics(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const filter = AnalyticsController.resolveAuthorizedFilter(req);
      const service = getAnalyticsService();
      const data = await service.getDepartmentAnalytics(filter);
      sendSuccess(res, data);
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/v1/analytics/sla
   * Returns SLA compliance percentage, overdue counts, and escalations by level.
   */
  public static async getSlaAnalytics(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const filter = AnalyticsController.resolveAuthorizedFilter(req);
      const service = getAnalyticsService();
      const data = await service.getSlaAnalytics(filter);
      sendSuccess(res, data);
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/v1/analytics/resolution-trends
   * Returns overall resolution time summary (avg/min/max) and daily resolution trends.
   */
  public static async getResolutionTrends(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const filter = AnalyticsController.resolveAuthorizedFilter(req);
      const service = getAnalyticsService();
      const data = await service.getResolutionTimeAnalytics(filter);
      sendSuccess(res, data);
    } catch (error) {
      next(error);
    }
  }

  public static async getHeatmap(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const filter = AnalyticsController.resolveAuthorizedFilter(req);
      const service = getAnalyticsService();
      const data = await service.getHeatmap(filter);
      sendSuccess(res, data);
    } catch (error) {
      next(error);
    }
  }
}

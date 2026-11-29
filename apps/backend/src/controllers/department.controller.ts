import { Request, Response, NextFunction } from 'express';
import { DepartmentService } from '../services/department.service.js';
import { sendSuccess } from '../utils/response.util.js';
import { UnauthorizedError, ForbiddenError } from '../utils/errors.js';
import { Role } from '../constants/roles.js';

let defaultDepartmentService: DepartmentService | null = null;

function getDepartmentService(): DepartmentService {
  if (!defaultDepartmentService) {
    defaultDepartmentService = new DepartmentService();
  }
  return defaultDepartmentService;
}

export class DepartmentController {
  /**
   * Overrides the DepartmentService instance (primarily for testing and dependency injection).
   */
  public static setService(service: DepartmentService | null): void {
    defaultDepartmentService = service;
  }

  /**
   * GET /api/v1/departments
   * Retrieves all active departments.
   */
  public static async listDepartments(
    _req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const service = getDepartmentService();
      const departments = await service.listDepartments();
      sendSuccess(res, departments);
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/v1/departments/:id
   * Retrieves a single department by ID.
   */
  public static async getDepartmentById(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const { id } = req.params;
      const service = getDepartmentService();
      const department = await service.getDepartmentById(id);
      sendSuccess(res, department);
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/v1/departments/:id/workers
   * Retrieves active workers for the specified department.
   * Enforces strict RBAC:
   * - ADMIN: access to any department's workers
   * - AUTHORITY: access strictly restricted to own department
   * - CITIZEN / WORKER: forbidden (HTTP 403)
   */
  public static async listDepartmentWorkers(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.user || !req.user.id) {
        throw new UnauthorizedError('Authentication required.');
      }

      const { id } = req.params;

      if (req.user.role === Role.ADMIN) {
        // ADMIN has system-wide worker visibility across all departments
      } else if (req.user.role === Role.AUTHORITY) {
        // AUTHORITY can only view workers in their assigned department
        if (!req.user.departmentId || req.user.departmentId.toString() !== id) {
          throw new ForbiddenError(
            'Access denied. You can only view workers in your assigned department.',
            'FORBIDDEN'
          );
        }
      } else {
        // CITIZEN, WORKER, or any other role is forbidden
        throw new ForbiddenError(
          'Access denied. You do not have permission to view worker rosters.',
          'FORBIDDEN'
        );
      }

      const service = getDepartmentService();
      const workers = await service.listDepartmentWorkers(id);
      sendSuccess(res, workers);
    } catch (error) {
      next(error);
    }
  }
}

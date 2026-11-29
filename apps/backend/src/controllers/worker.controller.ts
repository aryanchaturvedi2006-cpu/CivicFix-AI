import { Request, Response, NextFunction } from 'express';
import { ComplaintService } from '../services/complaint.service.js';
import { sendSuccess } from '../utils/response.util.js';
import { UnauthorizedError } from '../utils/errors.js';

let defaultComplaintService: ComplaintService | null = null;

function getComplaintService(): ComplaintService {
  if (!defaultComplaintService) {
    defaultComplaintService = new ComplaintService();
  }
  return defaultComplaintService;
}

export class WorkerController {
  /**
   * Overrides the ComplaintService instance (primarily for testing and dependency injection).
   */
  public static setService(service: ComplaintService | null): void {
    defaultComplaintService = service;
  }

  /**
   * GET /api/v1/worker/tasks
   * Lists complaints actively assigned to the authenticated worker with pagination and filters.
   */
  public static async getAssignedTasks(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.user || !req.user.id) {
        throw new UnauthorizedError('Authentication required. Missing user session.');
      }

      const service = getComplaintService();
      const result = await service.listWorkerTasks(req.user.id, req.query as any);

      const totalPages = Math.ceil(result.total / result.limit) || 1;

      sendSuccess(res, result.complaints, 200, {
        page: result.page,
        limit: result.limit,
        total: result.total,
        totalPages,
      });
    } catch (error) {
      next(error);
    }
  }
}

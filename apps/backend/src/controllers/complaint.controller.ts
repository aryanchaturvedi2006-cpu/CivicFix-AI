import { Request, Response, NextFunction } from 'express';
import { ComplaintService } from '../services/complaint.service.js';
import { sendCreated } from '../utils/response.util.js';
import { UnauthorizedError } from '../utils/errors.js';

let defaultComplaintService: ComplaintService | null = null;

function getComplaintService(): ComplaintService {
  if (!defaultComplaintService) {
    defaultComplaintService = new ComplaintService();
  }
  return defaultComplaintService;
}

export class ComplaintController {
  /**
   * Overrides the ComplaintService instance (primarily for testing and dependency injection).
   */
  public static setService(service: ComplaintService | null): void {
    defaultComplaintService = service;
  }

  /**
   * Handles complaint submission: POST /api/v1/complaints
   */
  public static async submitComplaint(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.user || !req.user.id) {
        throw new UnauthorizedError('Authentication required. Missing user session.');
      }

      // Safely extract uploaded files from Multer
      let files: Express.Multer.File[] | undefined;
      if (Array.isArray(req.files)) {
        files = req.files;
      } else if (req.files && typeof req.files === 'object') {
        files = Object.values(req.files).flat();
      }

      const userAgent = req.headers['user-agent'];
      const ipAddress = req.ip || req.socket.remoteAddress;

      const service = getComplaintService();
      const result = await service.submitComplaint(req.body, {
        citizenId: req.user.id,
        files,
        ipAddress,
        userAgent,
      });

      sendCreated(res, result);
    } catch (error) {
      next(error);
    }
  }
}

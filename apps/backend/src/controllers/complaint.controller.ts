import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { ComplaintService } from '../services/complaint.service.js';
import { sendCreated, sendSuccess } from '../utils/response.util.js';
import { UnauthorizedError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { Role } from '../constants/roles.js';
import { ComplaintStatus } from '../constants/status.js';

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

  /**
   * GET /api/v1/complaints/:id
   * Retrieves a complaint by database ID with RBAC and ownership enforcement
   */
  public static async getComplaintById(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError('Authentication required.');
      }

      const { id } = req.params;
      if (!mongoose.Types.ObjectId.isValid(id)) {
        throw new ValidationError('Invalid complaint ID format', 'INVALID_COMPLAINT_ID');
      }

      const service = getComplaintService();
      const complaint = await service.getComplaintById(id);

      if (!complaint) {
        throw new NotFoundError(`Complaint with ID '${id}' not found`, 'COMPLAINT_NOT_FOUND');
      }

      // Ownership and Role Access Enforcement
      if (req.user.role === Role.CITIZEN) {
        if (complaint.citizenId !== req.user.id) {
          throw new ForbiddenError('Access denied. You do not own this complaint.');
        }
      } else if (req.user.role === Role.AUTHORITY) {
        if (!complaint.departmentId) {
          throw new ForbiddenError(
            'Access denied. Departmental authorities cannot view unrouted department-less complaints.',
            'FORBIDDEN'
          );
        }
        if (
          !req.user.departmentId ||
          complaint.departmentId.toString() !== req.user.departmentId.toString()
        ) {
          throw new ForbiddenError(
            'Access denied. You do not have permission to view complaints for another department.',
            'FORBIDDEN'
          );
        }
      } else if (req.user.role === Role.WORKER) {
        const isAssigned = complaint.assignments?.some(
          (a) =>
            (a.workerId?.toString ? a.workerId.toString() : String(a.workerId)) === req.user?.id &&
            a.isActive === true
        );
        if (!isAssigned) {
          throw new ForbiddenError(
            'Access denied. You do not have an active assignment on this complaint.',
            'FORBIDDEN'
          );
        }
        if (
          complaint.departmentId &&
          req.user.departmentId &&
          complaint.departmentId.toString() !== req.user.departmentId.toString()
        ) {
          throw new ForbiddenError(
            'Access denied. You do not have permission to view complaints for another department.',
            'FORBIDDEN'
          );
        }
      }

      sendSuccess(res, complaint);
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/v1/complaints/tracking/:trackingNumber
   * Retrieves a complaint by tracking number with RBAC and ownership enforcement
   */
  public static async getComplaintByTrackingNumber(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError('Authentication required.');
      }

      const { trackingNumber } = req.params;
      if (!trackingNumber || trackingNumber.trim() === '') {
        throw new ValidationError('Tracking number is required', 'INVALID_TRACKING_NUMBER');
      }

      const service = getComplaintService();
      const complaint = await service.getComplaintByTrackingNumber(trackingNumber);

      if (!complaint) {
        throw new NotFoundError(
          `Complaint with tracking number '${trackingNumber}' not found`,
          'COMPLAINT_NOT_FOUND'
        );
      }

      // Ownership and Role Access Enforcement
      if (req.user.role === Role.CITIZEN) {
        if (complaint.citizenId !== req.user.id) {
          throw new ForbiddenError('Access denied. You do not own this complaint.');
        }
      } else if (req.user.role === Role.AUTHORITY) {
        if (!complaint.departmentId) {
          throw new ForbiddenError(
            'Access denied. Departmental authorities cannot view unrouted department-less complaints.',
            'FORBIDDEN'
          );
        }
        if (
          !req.user.departmentId ||
          complaint.departmentId.toString() !== req.user.departmentId.toString()
        ) {
          throw new ForbiddenError(
            'Access denied. You do not have permission to view complaints for another department.',
            'FORBIDDEN'
          );
        }
      } else if (req.user.role === Role.WORKER) {
        const isAssigned = complaint.assignments?.some(
          (a) =>
            (a.workerId?.toString ? a.workerId.toString() : String(a.workerId)) === req.user?.id &&
            a.isActive === true
        );
        if (!isAssigned) {
          throw new ForbiddenError(
            'Access denied. You do not have an active assignment on this complaint.',
            'FORBIDDEN'
          );
        }
        if (
          complaint.departmentId &&
          req.user.departmentId &&
          complaint.departmentId.toString() !== req.user.departmentId.toString()
        ) {
          throw new ForbiddenError(
            'Access denied. You do not have permission to view complaints for another department.',
            'FORBIDDEN'
          );
        }
      }

      sendSuccess(res, complaint);
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/v1/complaints/citizen/me
   * Lists complaints submitted by the authenticated citizen
   */
  public static async listCitizenComplaints(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.user || !req.user.id) {
        throw new UnauthorizedError('Authentication required.');
      }

      // Strictly enforce citizen identity from JWT context
      const citizenId = req.user.id;
      const page = req.query.page ? Math.max(1, parseInt(String(req.query.page), 10) || 1) : 1;
      const limit = req.query.limit
        ? Math.min(100, Math.max(1, parseInt(String(req.query.limit), 10) || 10))
        : 10;
      const status = req.query.status as ComplaintStatus | undefined;

      const service = getComplaintService();
      const result = await service.listCitizenComplaints(citizenId, { page, limit, status });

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

  /**
   * GET /api/v1/complaints/department/:departmentId
   * Lists complaints routed to a specific department
   */
  public static async listDepartmentComplaints(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError('Authentication required.');
      }

      const { departmentId } = req.params;
      if (!mongoose.Types.ObjectId.isValid(departmentId)) {
        throw new ValidationError('Invalid department ID format', 'INVALID_DEPARTMENT_ID');
      }

      // Department isolation: Authority can only query their own department
      if (req.user.role === Role.AUTHORITY) {
        if (!req.user.departmentId || req.user.departmentId.toString() !== departmentId.toString()) {
          throw new ForbiddenError(
            'Access denied. You can only view complaints for your assigned department.'
          );
        }
      }

      const page = req.query.page ? Math.max(1, parseInt(String(req.query.page), 10) || 1) : 1;
      const limit = req.query.limit
        ? Math.min(100, Math.max(1, parseInt(String(req.query.limit), 10) || 10))
        : 10;
      const status = req.query.status as ComplaintStatus | undefined;

      const service = getComplaintService();
      const result = await service.listDepartmentComplaints(departmentId, { page, limit, status });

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

  /**
   * PATCH /api/v1/complaints/:id/status
   * Transitions complaint status
   */
  public static async updateComplaintStatus(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.user || !req.user.id) {
        throw new UnauthorizedError('Authentication required.');
      }

      const { id } = req.params;
      if (!mongoose.Types.ObjectId.isValid(id)) {
        throw new ValidationError('Invalid complaint ID format', 'INVALID_COMPLAINT_ID');
      }

      const { status, comment } = req.body;
      if (!status || !Object.values(ComplaintStatus).includes(status)) {
        throw new ValidationError('Invalid or missing complaint status', 'INVALID_STATUS');
      }

      const service = getComplaintService();

      // Authority department verification before modification
      if (req.user.role === Role.AUTHORITY) {
        const existing = await service.getComplaintById(id);
        if (!existing) {
          throw new NotFoundError(`Complaint with ID '${id}' not found`, 'COMPLAINT_NOT_FOUND');
        }
        if (!existing.departmentId) {
          throw new ForbiddenError(
            'Access denied. Departmental authorities cannot modify unrouted department-less complaints.',
            'FORBIDDEN'
          );
        }
        if (
          !req.user.departmentId ||
          existing.departmentId.toString() !== req.user.departmentId.toString()
        ) {
          throw new ForbiddenError(
            'Access denied. You cannot modify complaints belonging to another department.',
            'FORBIDDEN'
          );
        }
      }

      // Worker active assignment verification before modification
      if (req.user.role === Role.WORKER) {
        const existing = await service.getComplaintById(id);
        if (!existing) {
          throw new NotFoundError(`Complaint with ID '${id}' not found`, 'COMPLAINT_NOT_FOUND');
        }
        const isActivelyAssigned = existing.assignments?.some(
          (a) =>
            (a.workerId?.toString ? a.workerId.toString() : String(a.workerId)) === req.user?.id &&
            a.isActive === true
        );
        if (!isActivelyAssigned) {
          throw new ForbiddenError(
            'Access denied. You do not have an active assignment on this complaint.',
            'FORBIDDEN'
          );
        }
        if (
          existing.departmentId &&
          req.user.departmentId &&
          existing.departmentId.toString() !== req.user.departmentId.toString()
        ) {
          throw new ForbiddenError(
            'Access denied. You cannot modify complaints belonging to another department.',
            'FORBIDDEN'
          );
        }
      }

      const result = await service.updateComplaintStatus(id, status, {
        actorId: req.user.id,
        actorRole: req.user.role,
        actorDepartmentId: req.user.departmentId,
        comment,
      });

      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/v1/complaints/:id/assign
   * Assigns complaint to a worker
   */
  public static async assignComplaint(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.user || !req.user.id) {
        throw new UnauthorizedError('Authentication required.');
      }

      const { id } = req.params;
      if (!mongoose.Types.ObjectId.isValid(id)) {
        throw new ValidationError('Invalid complaint ID format', 'INVALID_COMPLAINT_ID');
      }

      const { workerId, departmentId, notes } = req.body;
      if (!workerId || !mongoose.Types.ObjectId.isValid(workerId)) {
        throw new ValidationError('Valid workerId is required', 'INVALID_WORKER_ID');
      }

      if (departmentId && !mongoose.Types.ObjectId.isValid(departmentId)) {
        throw new ValidationError('Invalid department ID format', 'INVALID_DEPARTMENT_ID');
      }

      const service = getComplaintService();

      // Authority department verification
      if (req.user.role === Role.AUTHORITY) {
        const existing = await service.getComplaintById(id);
        if (!existing) {
          throw new NotFoundError(`Complaint with ID '${id}' not found`, 'COMPLAINT_NOT_FOUND');
        }
        if (
          existing.departmentId &&
          req.user.departmentId &&
          existing.departmentId.toString() !== req.user.departmentId.toString()
        ) {
          throw new ForbiddenError(
            'Access denied. You cannot assign complaints belonging to another department.'
          );
        }
        if (
          departmentId &&
          req.user.departmentId &&
          departmentId.toString() !== req.user.departmentId.toString()
        ) {
          throw new ForbiddenError(
            'Access denied. You cannot assign complaints to another department.'
          );
        }
      }

      const result = await service.assignComplaint(id, {
        workerId,
        assignedById: req.user.id,
        notes,
        departmentId,
      });

      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/v1/complaints/:id/duplicate
   * Marks a complaint as duplicate of another
   */
  public static async markAsDuplicate(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.user || !req.user.id) {
        throw new UnauthorizedError('Authentication required.');
      }

      const { id } = req.params;
      if (!mongoose.Types.ObjectId.isValid(id)) {
        throw new ValidationError('Invalid complaint ID format', 'INVALID_COMPLAINT_ID');
      }

      const { primaryComplaintId } = req.body;
      if (!primaryComplaintId || !mongoose.Types.ObjectId.isValid(primaryComplaintId)) {
        throw new ValidationError('Valid primaryComplaintId is required', 'INVALID_PRIMARY_COMPLAINT_ID');
      }

      const service = getComplaintService();

      // Authority department verification for both duplicate and primary complaints
      if (req.user.role === Role.AUTHORITY) {
        const existing = await service.getComplaintById(id);
        if (!existing) {
          throw new NotFoundError(`Complaint with ID '${id}' not found`, 'COMPLAINT_NOT_FOUND');
        }
        const primary = await service.getComplaintById(primaryComplaintId);
        if (!primary) {
          throw new NotFoundError(
            `Primary complaint with ID '${primaryComplaintId}' not found`,
            'PRIMARY_COMPLAINT_NOT_FOUND'
          );
        }
        if (!existing.departmentId || !primary.departmentId) {
          throw new ForbiddenError(
            'Access denied. Departmental authorities cannot mark duplicates on department-less complaints.',
            'FORBIDDEN'
          );
        }
        if (
          !req.user.departmentId ||
          existing.departmentId.toString() !== req.user.departmentId.toString() ||
          primary.departmentId.toString() !== req.user.departmentId.toString()
        ) {
          throw new ForbiddenError(
            'Access denied. Both complaints must belong to your assigned department.',
            'FORBIDDEN'
          );
        }
      }

      const result = await service.markAsDuplicate(id, primaryComplaintId, {
        actorId: req.user.id,
        actorRole: req.user.role,
        actorDepartmentId: req.user.departmentId,
      });

      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  }
}

import mongoose from 'mongoose';
import { DepartmentModel, ISLAPolicy, UserModel } from '../models/index.js';
import { Role } from '../constants/roles.js';
import { NotFoundError } from '../utils/errors.js';

export interface DepartmentResponseDTO {
  id: string;
  name: string;
  code: string;
  description: string | null;
  isActive: boolean;
  slaPolicies: ISLAPolicy[];
  createdAt: Date;
  updatedAt: Date;
}

export interface WorkerResponseDTO {
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
  role: Role.WORKER;
  departmentId: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export class DepartmentService {
  /**
   * Maps a raw department document to a safe, public response DTO.
   * Strips database internal properties like __v.
   */
  public static mapDepartmentToDTO(dept: any): DepartmentResponseDTO {
    return {
      id: dept._id ? dept._id.toString() : (dept.id?.toString ? dept.id.toString() : String(dept.id)),
      name: dept.name,
      code: dept.code,
      description: dept.description ?? null,
      isActive: dept.isActive !== false,
      slaPolicies: Array.isArray(dept.slaPolicies)
        ? dept.slaPolicies.map((p: any) => ({
            category: p.category,
            severity: p.severity,
            targetHours: p.targetHours,
          }))
        : [],
      createdAt: dept.createdAt instanceof Date ? dept.createdAt : new Date(dept.createdAt),
      updatedAt: dept.updatedAt instanceof Date ? dept.updatedAt : new Date(dept.updatedAt),
    };
  }

  /**
   * Maps a raw user document to a safe worker response DTO.
   * Strictly omits passwordHash, refresh tokens, and internal security fields.
   */
  public static mapWorkerToDTO(user: any): WorkerResponseDTO {
    return {
      id: user._id ? user._id.toString() : (user.id?.toString ? user.id.toString() : String(user.id)),
      fullName: user.fullName,
      email: user.email,
      phone: user.phone ?? null,
      role: Role.WORKER,
      departmentId: user.departmentId?._id
        ? user.departmentId._id.toString()
        : (user.departmentId?.toString ? user.departmentId.toString() : String(user.departmentId)),
      isActive: user.isActive !== false,
      createdAt: user.createdAt instanceof Date ? user.createdAt : new Date(user.createdAt),
      updatedAt: user.updatedAt instanceof Date ? user.updatedAt : new Date(user.updatedAt),
    };
  }

  /**
   * Retrieves all active departments sorted by name ascending.
   * Inactive departments are excluded. Internal fields are stripped.
   */
  public async listDepartments(): Promise<DepartmentResponseDTO[]> {
    const departments = await DepartmentModel.find({ isActive: { $ne: false } })
      .sort({ name: 1 })
      .lean();

    return departments.map(DepartmentService.mapDepartmentToDTO);
  }

  /**
   * Retrieves a single department by its MongoDB ObjectId.
   * Throws NotFoundError if not found.
   */
  public async getDepartmentById(departmentId: string): Promise<DepartmentResponseDTO> {
    if (!departmentId || !mongoose.Types.ObjectId.isValid(departmentId)) {
      throw new NotFoundError('Department not found', 'DEPARTMENT_NOT_FOUND');
    }

    const dept = await DepartmentModel.findById(departmentId).lean();
    if (!dept) {
      throw new NotFoundError('Department not found', 'DEPARTMENT_NOT_FOUND');
    }

    return DepartmentService.mapDepartmentToDTO(dept);
  }

  /**
   * Retrieves active workers assigned to the specified department.
   * Excludes inactive accounts and non-WORKER roles (CITIZEN, AUTHORITY, ADMIN).
   */
  public async listDepartmentWorkers(
    departmentId: string,
    _options?: { page?: number; limit?: number }
  ): Promise<WorkerResponseDTO[]> {
    if (!departmentId || !mongoose.Types.ObjectId.isValid(departmentId)) {
      throw new NotFoundError('Department not found', 'DEPARTMENT_NOT_FOUND');
    }

    // Verify department exists before querying workers
    const dept = await DepartmentModel.findById(departmentId).lean();
    if (!dept) {
      throw new NotFoundError('Department not found', 'DEPARTMENT_NOT_FOUND');
    }

    const workers = await UserModel.find({
      departmentId: new mongoose.Types.ObjectId(departmentId),
      role: Role.WORKER,
      isActive: true,
    })
      .select('-passwordHash')
      .sort({ fullName: 1 })
      .lean();

    return workers.map(DepartmentService.mapWorkerToDTO);
  }
}

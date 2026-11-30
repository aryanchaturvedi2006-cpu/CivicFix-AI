import { describe, it, expect, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { AnalyticsService } from '../../src/services/analytics.service.js';
import { ComplaintModel, EscalationRecordModel } from '../../src/models/index.js';
import { ComplaintCategory, ComplaintStatus, EscalationLevel } from '../../src/constants/status.js';

vi.mock('../../src/models/index.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    ComplaintModel: {
      aggregate: vi.fn(),
    },
    EscalationRecordModel: {
      aggregate: vi.fn(),
    },
  };
});

describe('AnalyticsService Unit Tests — M5.5', () => {
  let service: AnalyticsService;
  const mockDeptId = new mongoose.Types.ObjectId().toString();

  beforeEach(() => {
    vi.clearAllMocks();
    service = new AnalyticsService();
  });

  describe('buildMatchQuery', () => {
    it('1. should construct empty match query when filter is empty', () => {
      const match = service.buildMatchQuery({});
      expect(match).toEqual({});
    });

    it('2. should build inclusive date boundary queries for date-only strings', () => {
      const match = service.buildMatchQuery({
        from: '2026-05-01',
        to: '2026-05-31',
      });

      expect(match.createdAt).toBeDefined();
      const dateQuery = match.createdAt as { $gte: Date; $lte: Date };
      expect(dateQuery.$gte.toISOString()).toBe('2026-05-01T00:00:00.000Z');
      expect(dateQuery.$lte.toISOString()).toBe('2026-05-31T23:59:59.999Z');
    });

    it('3. should cast departmentId string to mongoose.Types.ObjectId', () => {
      const match = service.buildMatchQuery({ departmentId: mockDeptId });
      expect(match.departmentId).toBeInstanceOf(mongoose.Types.ObjectId);
      expect((match.departmentId as mongoose.Types.ObjectId).toString()).toBe(mockDeptId);
    });

    it('4. should filter isDuplicate: false when includeDuplicates is false', () => {
      const match = service.buildMatchQuery({ includeDuplicates: false });
      expect(match.isDuplicate).toBe(false);
    });

    it('5. should retain category and status filters', () => {
      const match = service.buildMatchQuery({
        category: ComplaintCategory.GARBAGE,
        status: ComplaintStatus.IN_PROGRESS,
      });
      expect(match.category).toBe(ComplaintCategory.GARBAGE);
      expect(match.status).toBe(ComplaintStatus.IN_PROGRESS);
    });
  });

  describe('getOverview', () => {
    it('6. should return zero metrics without NaN or division by zero on empty dataset', async () => {
      vi.mocked(ComplaintModel.aggregate).mockReturnValue({
        exec: vi.fn().mockResolvedValue([]),
      } as any);

      const result = await service.getOverview({});
      expect(result).toEqual({
        totalComplaints: 0,
        uniqueComplaints: 0,
        duplicateComplaints: 0,
        pendingComplaints: 0,
        inProgressComplaints: 0,
        resolvedComplaints: 0,
        rejectedComplaints: 0,
        overdueComplaints: 0,
        resolutionRate: 0,
        uniqueResolutionRate: 0,
      });
    });

    it('7. should compute accurate resolutionRate and uniqueResolutionRate percentages', async () => {
      vi.mocked(ComplaintModel.aggregate).mockReturnValue({
        exec: vi.fn().mockResolvedValue([
          {
            totalComplaints: 100,
            uniqueComplaints: 80,
            duplicateComplaints: 20,
            pendingComplaints: 30,
            inProgressComplaints: 20,
            resolvedComplaints: 45,
            uniqueResolvedComplaints: 40,
            rejectedComplaints: 5,
            overdueComplaints: 10,
          },
        ]),
      } as any);

      const result = await service.getOverview({});
      expect(result.totalComplaints).toBe(100);
      expect(result.uniqueComplaints).toBe(80);
      expect(result.duplicateComplaints).toBe(20);
      expect(result.resolutionRate).toBe(45); // (45/100)*100
      expect(result.uniqueResolutionRate).toBe(50); // (40/80)*100
    });
  });

  describe('getCategoryAnalytics', () => {
    it('8. should return empty array on empty database', async () => {
      vi.mocked(ComplaintModel.aggregate).mockReturnValue({
        exec: vi.fn().mockResolvedValue([]),
      } as any);

      const result = await service.getCategoryAnalytics({});
      expect(result).toEqual([]);
    });

    it('9. should map category aggregation rows with accurate resolutionRate', async () => {
      vi.mocked(ComplaintModel.aggregate).mockReturnValue({
        exec: vi.fn().mockResolvedValue([
          {
            _id: ComplaintCategory.ROAD_DAMAGE,
            total: 50,
            unique: 40,
            pending: 10,
            inProgress: 10,
            resolved: 25,
            rejected: 5,
            overdue: 2,
          },
        ]),
      } as any);

      const result = await service.getCategoryAnalytics({});
      expect(result).toHaveLength(1);
      expect(result[0].category).toBe(ComplaintCategory.ROAD_DAMAGE);
      expect(result[0].total).toBe(50);
      expect(result[0].resolutionRate).toBe(50); // (25/50)*100
    });
  });

  describe('getDepartmentAnalytics', () => {
    it('10. should map department metrics including unassigned fallback and avg resolution hours', async () => {
      vi.mocked(ComplaintModel.aggregate).mockReturnValue({
        exec: vi.fn().mockResolvedValue([
          {
            _id: new mongoose.Types.ObjectId(mockDeptId),
            totalAssigned: 20,
            pending: 5,
            inProgress: 5,
            resolved: 10,
            rejected: 0,
            overdue: 1,
            resolvedDurationsMs: [
              7200000, // 2 hours
              14400000, // 4 hours
            ],
            dept: [{ name: 'Roads Dept', code: 'ROADS' }],
          },
          {
            _id: null,
            totalAssigned: 5,
            pending: 5,
            inProgress: 0,
            resolved: 0,
            rejected: 0,
            overdue: 0,
            resolvedDurationsMs: [],
            dept: [],
          },
        ]),
      } as any);

      const result = await service.getDepartmentAnalytics({});
      expect(result).toHaveLength(2);

      // Department 1
      expect(result[0].departmentId).toBe(mockDeptId);
      expect(result[0].departmentName).toBe('Roads Dept');
      expect(result[0].departmentCode).toBe('ROADS');
      expect(result[0].resolutionRate).toBe(50);
      expect(result[0].avgResolutionTimeHours).toBe(3); // (2+4)/2

      // Unassigned
      expect(result[1].departmentId).toBe('UNASSIGNED');
      expect(result[1].departmentName).toBe('Unassigned');
      expect(result[1].avgResolutionTimeHours).toBe(0);
    });
  });

  describe('getSlaAnalytics', () => {
    it('11. should return zero compliance metrics and zero escalations on empty dataset', async () => {
      vi.mocked(ComplaintModel.aggregate).mockReturnValue({
        exec: vi.fn().mockResolvedValue([]),
      } as any);
      vi.mocked(EscalationRecordModel.aggregate).mockReturnValue({
        exec: vi.fn().mockResolvedValue([]),
      } as any);

      const result = await service.getSlaAnalytics({});
      expect(result).toEqual({
        totalWithSla: 0,
        compliant: 0,
        breached: 0,
        complianceRate: 0,
        currentlyOverdue: 0,
        escalations: {
          level1: 0,
          level2: 0,
          level3: 0,
          total: 0,
        },
      });
    });

    it('12. should calculate complianceRate and group escalations by level', async () => {
      vi.mocked(ComplaintModel.aggregate).mockReturnValue({
        exec: vi.fn().mockResolvedValue([
          {
            totalWithSla: 50,
            breachedCount: 10,
            currentlyOverdue: 4,
          },
        ]),
      } as any);

      vi.mocked(EscalationRecordModel.aggregate).mockReturnValue({
        exec: vi.fn().mockResolvedValue([
          { _id: EscalationLevel.LEVEL_1, count: 5 },
          { _id: EscalationLevel.LEVEL_2, count: 3 },
          { _id: EscalationLevel.LEVEL_3, count: 1 },
        ]),
      } as any);

      const result = await service.getSlaAnalytics({});
      expect(result.totalWithSla).toBe(50);
      expect(result.breached).toBe(10);
      expect(result.compliant).toBe(40);
      expect(result.complianceRate).toBe(80); // (40/50)*100
      expect(result.currentlyOverdue).toBe(4);
      expect(result.escalations).toEqual({
        level1: 5,
        level2: 3,
        level3: 1,
        total: 9,
      });
    });
  });

  describe('getResolutionTimeAnalytics', () => {
    it('13. should return zero duration metrics and empty trends on empty database', async () => {
      vi.mocked(ComplaintModel.aggregate).mockReturnValue({
        exec: vi.fn().mockResolvedValue([
          {
            summary: [],
            dailyTrends: [],
          },
        ]),
      } as any);

      const result = await service.getResolutionTimeAnalytics({});
      expect(result).toEqual({
        avgResolutionTimeHours: 0,
        minResolutionTimeHours: 0,
        maxResolutionTimeHours: 0,
        totalResolved: 0,
        trends: [],
      });
    });

    it('14. should format summary and daily trends properly', async () => {
      vi.mocked(ComplaintModel.aggregate).mockReturnValue({
        exec: vi.fn().mockResolvedValue([
          {
            summary: [
              {
                totalResolved: 15,
                avgHours: 4.5678,
                minHours: 1.25,
                maxHours: 12.5,
              },
            ],
            dailyTrends: [
              {
                _id: '2026-05-10',
                resolvedCount: 5,
                avgHours: 3.2,
              },
              {
                _id: '2026-05-11',
                resolvedCount: 10,
                avgHours: 5.25,
              },
            ],
          },
        ]),
      } as any);

      const result = await service.getResolutionTimeAnalytics({});
      expect(result.totalResolved).toBe(15);
      expect(result.avgResolutionTimeHours).toBe(4.57);
      expect(result.minResolutionTimeHours).toBe(1.25);
      expect(result.maxResolutionTimeHours).toBe(12.5);
      expect(result.trends).toEqual([
        {
          date: '2026-05-10',
          resolvedCount: 5,
          avgResolutionTimeHours: 3.2,
        },
        {
          date: '2026-05-11',
          resolvedCount: 10,
          avgResolutionTimeHours: 5.25,
        },
      ]);
    });
  });
});

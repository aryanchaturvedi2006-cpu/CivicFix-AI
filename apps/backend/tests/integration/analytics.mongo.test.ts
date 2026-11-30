import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import {
  ComplaintModel,
  DepartmentModel,
  EscalationRecordModel,
  UserModel,
} from '../../src/models/index.js';
import { AnalyticsService } from '../../src/services/analytics.service.js';
import {
  ComplaintCategory,
  ComplaintStatus,
  SeverityLevel,
  EscalationLevel,
} from '../../src/constants/status.js';
import { Role } from '../../src/constants/roles.js';

describe('Real MongoDB Integration Tests (Replica Set rs0) — Analytics M5.5', () => {
  const testDbUri =
    process.env.MONGODB_URI ||
    'mongodb://localhost:27017/civicfix_test_analytics?replicaSet=rs0&directConnection=true';

  let analyticsService: AnalyticsService;
  let roadsDept: any;
  let sanitationDept: any;
  let testCitizen: any;

  beforeAll(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }

    await mongoose.connect(testDbUri);

    await ComplaintModel.syncIndexes();
    await DepartmentModel.syncIndexes();
    await EscalationRecordModel.syncIndexes();
    await UserModel.syncIndexes();

    analyticsService = new AnalyticsService();
  });

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.db?.dropDatabase();
      await mongoose.disconnect();
    }
  });

  beforeEach(async () => {
    await ComplaintModel.deleteMany({});
    await DepartmentModel.deleteMany({});
    await EscalationRecordModel.deleteMany({});
    await UserModel.deleteMany({});

    roadsDept = await DepartmentModel.create({
      name: 'Road Infrastructure Dept',
      code: 'ROADS',
      description: 'Department of Roads',
      isActive: true,
      slaPolicies: [],
    });

    sanitationDept = await DepartmentModel.create({
      name: 'Sanitation & Waste Dept',
      code: 'SANITATION',
      description: 'Department of Waste Management',
      isActive: true,
      slaPolicies: [],
    });

    testCitizen = await UserModel.create({
      email: 'citizen-analytics@example.com',
      passwordHash: 'hashed-pw',
      fullName: 'Analytics Citizen',
      role: Role.CITIZEN,
      isActive: true,
    });
  });

  describe('Database Aggregations & Analytics Calculations', () => {
    it('1. should compute accurate overall metrics, duplicate distinction, and resolution rate', async () => {
      const now = Date.now();
      const fourHoursAgo = new Date(now - 4 * 3600 * 1000);
      const oneHourAgo = new Date(now - 1 * 3600 * 1000);

      // C1: Roads, RESOLVED (duration 3h)
      await ComplaintModel.create({
        trackingNumber: 'TRK-AN-01',
        citizenId: testCitizen._id,
        departmentId: roadsDept._id,
        title: 'Road pothole repaired',
        description: 'Pothole on crossroad has been patched up',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.RESOLVED,
        latitude: 12.9716,
        longitude: 77.5946,
        location: { type: 'Point', coordinates: [77.5946, 12.9716] },
        createdAt: fourHoursAgo,
        statusHistory: [
          {
            fromStatus: ComplaintStatus.IN_PROGRESS,
            toStatus: ComplaintStatus.RESOLVED,
            createdAt: oneHourAgo,
          },
        ],
      });

      // C2: Roads, IN_PROGRESS
      const c2 = await ComplaintModel.create({
        trackingNumber: 'TRK-AN-02',
        citizenId: testCitizen._id,
        departmentId: roadsDept._id,
        title: 'Road pavement broken',
        description: 'Pavement broken along the sidewalk curb',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.IN_PROGRESS,
        latitude: 12.9717,
        longitude: 77.5947,
        location: { type: 'Point', coordinates: [77.5947, 12.9717] },
      });

      // C3: Roads, Duplicate of C2
      await ComplaintModel.create({
        trackingNumber: 'TRK-AN-03',
        citizenId: testCitizen._id,
        departmentId: roadsDept._id,
        title: 'Broken sidewalk',
        description: 'Same sidewalk issue reported by neighbor',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.LOW,
        status: ComplaintStatus.PENDING_REVIEW,
        latitude: 12.9717,
        longitude: 77.5947,
        location: { type: 'Point', coordinates: [77.5947, 12.9717] },
        isDuplicate: true,
        primaryComplaintId: c2._id,
      });

      // C4: Sanitation, RESOLVED (duration 2h)
      const sixHoursAgo = new Date(now - 6 * 3600 * 1000);
      await ComplaintModel.create({
        trackingNumber: 'TRK-AN-04',
        citizenId: testCitizen._id,
        departmentId: sanitationDept._id,
        title: 'Garbage dump cleared',
        description: 'Garbage pile completely cleared by morning truck',
        category: ComplaintCategory.GARBAGE,
        severity: SeverityLevel.HIGH,
        status: ComplaintStatus.RESOLVED,
        latitude: 12.972,
        longitude: 77.595,
        location: { type: 'Point', coordinates: [77.595, 12.972] },
        createdAt: sixHoursAgo,
        statusHistory: [
          {
            fromStatus: ComplaintStatus.IN_PROGRESS,
            toStatus: ComplaintStatus.RESOLVED,
            createdAt: fourHoursAgo,
          },
        ],
      });

      // C5: Sanitation, REJECTED
      await ComplaintModel.create({
        trackingNumber: 'TRK-AN-05',
        citizenId: testCitizen._id,
        departmentId: sanitationDept._id,
        title: 'Private property waste dispute',
        description: 'Commercial private dispute out of jurisdiction',
        category: ComplaintCategory.GARBAGE,
        severity: SeverityLevel.LOW,
        status: ComplaintStatus.REJECTED,
        latitude: 12.9725,
        longitude: 77.5955,
        location: { type: 'Point', coordinates: [77.5955, 12.9725] },
      });

      // C6: Unassigned, SUBMITTED, Overdue SLA
      const pastDeadline = new Date(now - 2 * 3600 * 1000);
      await ComplaintModel.create({
        trackingNumber: 'TRK-AN-06',
        citizenId: testCitizen._id,
        departmentId: null,
        title: 'Dark intersection streetlight',
        description: 'Streetlight pole dark causing hazard at night',
        category: ComplaintCategory.STREETLIGHT,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.SUBMITTED,
        latitude: 12.973,
        longitude: 77.596,
        location: { type: 'Point', coordinates: [77.596, 12.973] },
        slaDeadline: pastDeadline,
        slaBreached: true,
      });

      const overview = await analyticsService.getOverview({});

      expect(overview.totalComplaints).toBe(6);
      expect(overview.uniqueComplaints).toBe(5);
      expect(overview.duplicateComplaints).toBe(1);
      expect(overview.resolvedComplaints).toBe(2);
      expect(overview.inProgressComplaints).toBe(1);
      expect(overview.pendingComplaints).toBe(2); // C3 (PENDING_REVIEW) + C6 (SUBMITTED)
      expect(overview.rejectedComplaints).toBe(1);
      expect(overview.overdueComplaints).toBe(1); // C6
      expect(overview.resolutionRate).toBe(33.33); // (2/6)*100 = 33.33%
      expect(overview.uniqueResolutionRate).toBe(40); // (2/5)*100 = 40%
    });

    it('2. should aggregate category metrics sorted descending by volume', async () => {
      // 2 Road Damage, 1 Garbage
      await ComplaintModel.create([
        {
          trackingNumber: 'TRK-CAT-01',
          citizenId: testCitizen._id,
          departmentId: roadsDept._id,
          title: 'Road pothole 1',
          description: 'Deep road pothole on main avenue',
          category: ComplaintCategory.ROAD_DAMAGE,
          severity: SeverityLevel.MEDIUM,
          status: ComplaintStatus.RESOLVED,
          latitude: 12.971,
          longitude: 77.591,
          location: { type: 'Point', coordinates: [77.591, 12.971] },
        },
        {
          trackingNumber: 'TRK-CAT-02',
          citizenId: testCitizen._id,
          departmentId: roadsDept._id,
          title: 'Road pothole 2',
          description: 'Second pothole in lane 2',
          category: ComplaintCategory.ROAD_DAMAGE,
          severity: SeverityLevel.HIGH,
          status: ComplaintStatus.IN_PROGRESS,
          latitude: 12.972,
          longitude: 77.592,
          location: { type: 'Point', coordinates: [77.592, 12.972] },
        },
        {
          trackingNumber: 'TRK-CAT-03',
          citizenId: testCitizen._id,
          departmentId: sanitationDept._id,
          title: 'Garbage pile',
          description: 'Overfilled garbage bin near park',
          category: ComplaintCategory.GARBAGE,
          severity: SeverityLevel.MEDIUM,
          status: ComplaintStatus.SUBMITTED,
          latitude: 12.973,
          longitude: 77.593,
          location: { type: 'Point', coordinates: [77.593, 12.973] },
        },
      ]);

      const categories = await analyticsService.getCategoryAnalytics({});
      expect(categories).toHaveLength(2);

      // ROAD_DAMAGE must be first because total count is 2
      expect(categories[0].category).toBe(ComplaintCategory.ROAD_DAMAGE);
      expect(categories[0].total).toBe(2);
      expect(categories[0].resolved).toBe(1);
      expect(categories[0].resolutionRate).toBe(50);

      // GARBAGE must be second with total count 1
      expect(categories[1].category).toBe(ComplaintCategory.GARBAGE);
      expect(categories[1].total).toBe(1);
      expect(categories[1].resolved).toBe(0);
      expect(categories[1].resolutionRate).toBe(0);
    });

    it('3. should aggregate department metrics with joined metadata and avg resolution time', async () => {
      const now = Date.now();
      const threeHoursAgo = new Date(now - 3 * 3600 * 1000);
      const oneHourAgo = new Date(now - 1 * 3600 * 1000);

      // Roads Dept: Resolved with 2h duration
      await ComplaintModel.create({
        trackingNumber: 'TRK-DEPT-01',
        citizenId: testCitizen._id,
        departmentId: roadsDept._id,
        title: 'Road repair done',
        description: 'Road work completed with fresh tar patch',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.RESOLVED,
        latitude: 12.971,
        longitude: 77.591,
        location: { type: 'Point', coordinates: [77.591, 12.971] },
        createdAt: threeHoursAgo,
        statusHistory: [
          {
            fromStatus: ComplaintStatus.IN_PROGRESS,
            toStatus: ComplaintStatus.RESOLVED,
            createdAt: oneHourAgo,
          },
        ],
      });

      // Sanitation Dept: Active in progress
      await ComplaintModel.create({
        trackingNumber: 'TRK-DEPT-02',
        citizenId: testCitizen._id,
        departmentId: sanitationDept._id,
        title: 'Trash collection',
        description: 'Routine collection in progress',
        category: ComplaintCategory.GARBAGE,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.IN_PROGRESS,
        latitude: 12.972,
        longitude: 77.592,
        location: { type: 'Point', coordinates: [77.592, 12.972] },
      });

      const depts = await analyticsService.getDepartmentAnalytics({});
      expect(depts).toHaveLength(2);

      const roadsSummary = depts.find((d) => d.departmentCode === 'ROADS');
      expect(roadsSummary).toBeDefined();
      expect(roadsSummary?.departmentName).toBe('Road Infrastructure Dept');
      expect(roadsSummary?.totalAssigned).toBe(1);
      expect(roadsSummary?.resolved).toBe(1);
      expect(roadsSummary?.resolutionRate).toBe(100);
      expect(roadsSummary?.avgResolutionTimeHours).toBe(2);

      const sanitationSummary = depts.find((d) => d.departmentCode === 'SANITATION');
      expect(sanitationSummary).toBeDefined();
      expect(sanitationSummary?.departmentName).toBe('Sanitation & Waste Dept');
      expect(sanitationSummary?.inProgress).toBe(1);
      expect(sanitationSummary?.avgResolutionTimeHours).toBe(0);
    });

    it('4. should compute SLA compliance rate and aggregate escalations by level', async () => {
      const now = Date.now();
      const futureDeadline = new Date(now + 24 * 3600 * 1000);
      const pastDeadline = new Date(now - 12 * 3600 * 1000);

      // C1: Compliant (resolved within deadline)
      await ComplaintModel.create({
        trackingNumber: 'TRK-SLA-01',
        citizenId: testCitizen._id,
        departmentId: roadsDept._id,
        title: 'Compliant repair',
        description: 'Repaired well before SLA deadline',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.RESOLVED,
        latitude: 12.971,
        longitude: 77.591,
        location: { type: 'Point', coordinates: [77.591, 12.971] },
        slaDeadline: futureDeadline,
        statusHistory: [
          {
            fromStatus: ComplaintStatus.IN_PROGRESS,
            toStatus: ComplaintStatus.RESOLVED,
            createdAt: new Date(now - 2 * 3600 * 1000),
          },
        ],
      });

      // C2: Breached & Escalated
      const c2 = await ComplaintModel.create({
        trackingNumber: 'TRK-SLA-02',
        citizenId: testCitizen._id,
        departmentId: roadsDept._id,
        title: 'Overdue unaddressed complaint',
        description: 'Exceeded SLA deadline without resolution',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.HIGH,
        status: ComplaintStatus.IN_PROGRESS,
        latitude: 12.972,
        longitude: 77.592,
        location: { type: 'Point', coordinates: [77.592, 12.972] },
        slaDeadline: pastDeadline,
        slaBreached: true,
        isEscalated: true,
      });

      // Escalation records for C2
      await EscalationRecordModel.create([
        {
          complaintId: c2._id,
          level: EscalationLevel.LEVEL_1,
          overdueHours: 6,
          reason: 'L1 SLA breach notice',
          departmentId: roadsDept._id,
        },
        {
          complaintId: c2._id,
          level: EscalationLevel.LEVEL_2,
          overdueHours: 12,
          reason: 'L2 SLA escalation notice',
          departmentId: roadsDept._id,
        },
      ]);

      const slaMetrics = await analyticsService.getSlaAnalytics({});

      expect(slaMetrics.totalWithSla).toBe(2);
      expect(slaMetrics.compliant).toBe(1);
      expect(slaMetrics.breached).toBe(1);
      expect(slaMetrics.complianceRate).toBe(50); // (1/2)*100
      expect(slaMetrics.currentlyOverdue).toBe(1);
      expect(slaMetrics.escalations).toEqual({
        level1: 1,
        level2: 1,
        level3: 0,
        total: 2,
      });
    });

    it('5. should compute resolution time statistics and daily resolution trends', async () => {
      // 2 complaints resolved on distinct dates
      const date1 = new Date('2026-05-10T12:00:00.000Z');
      const resolvedDate1 = new Date('2026-05-10T14:00:00.000Z'); // 2 hours

      const date2 = new Date('2026-05-11T08:00:00.000Z');
      const resolvedDate2 = new Date('2026-05-11T12:00:00.000Z'); // 4 hours

      await ComplaintModel.create([
        {
          trackingNumber: 'TRK-RES-01',
          citizenId: testCitizen._id,
          departmentId: roadsDept._id,
          title: 'Resolved Day 1',
          description: 'Fixed within two hours',
          category: ComplaintCategory.ROAD_DAMAGE,
          severity: SeverityLevel.MEDIUM,
          status: ComplaintStatus.RESOLVED,
          latitude: 12.971,
          longitude: 77.591,
          location: { type: 'Point', coordinates: [77.591, 12.971] },
          createdAt: date1,
          statusHistory: [
            {
              fromStatus: ComplaintStatus.IN_PROGRESS,
              toStatus: ComplaintStatus.RESOLVED,
              createdAt: resolvedDate1,
            },
          ],
        },
        {
          trackingNumber: 'TRK-RES-02',
          citizenId: testCitizen._id,
          departmentId: sanitationDept._id,
          title: 'Resolved Day 2',
          description: 'Fixed within four hours',
          category: ComplaintCategory.GARBAGE,
          severity: SeverityLevel.HIGH,
          status: ComplaintStatus.VERIFIED,
          latitude: 12.972,
          longitude: 77.592,
          location: { type: 'Point', coordinates: [77.592, 12.972] },
          createdAt: date2,
          statusHistory: [
            {
              fromStatus: ComplaintStatus.IN_PROGRESS,
              toStatus: ComplaintStatus.VERIFIED,
              createdAt: resolvedDate2,
            },
          ],
        },
      ]);

      const resMetrics = await analyticsService.getResolutionTimeAnalytics({});

      expect(resMetrics.totalResolved).toBe(2);
      expect(resMetrics.minResolutionTimeHours).toBe(2);
      expect(resMetrics.maxResolutionTimeHours).toBe(4);
      expect(resMetrics.avgResolutionTimeHours).toBe(3); // (2+4)/2
      expect(resMetrics.trends).toHaveLength(2);
      expect(resMetrics.trends[0]).toEqual({
        date: '2026-05-10',
        resolvedCount: 1,
        avgResolutionTimeHours: 2,
      });
      expect(resMetrics.trends[1]).toEqual({
        date: '2026-05-11',
        resolvedCount: 1,
        avgResolutionTimeHours: 4,
      });
    });

    it('6. should filter metrics by inclusive date boundaries and handle late-night timestamps', async () => {
      // Complaint created late at night on 2026-05-15 at 23:45:00Z
      const lateTime = new Date('2026-05-15T23:45:00.000Z');

      await ComplaintModel.create({
        trackingNumber: 'TRK-DATE-01',
        citizenId: testCitizen._id,
        departmentId: roadsDept._id,
        title: 'Late night pothole report',
        description: 'Reported close to midnight',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.SUBMITTED,
        latitude: 12.971,
        longitude: 77.591,
        location: { type: 'Point', coordinates: [77.591, 12.971] },
        createdAt: lateTime,
      });

      // Filter with date-only to: '2026-05-15'
      const matchLate = await analyticsService.getOverview({
        from: '2026-05-15',
        to: '2026-05-15',
      });
      expect(matchLate.totalComplaints).toBe(1);

      // Filter for next day
      const matchNextDay = await analyticsService.getOverview({
        from: '2026-05-16',
        to: '2026-05-16',
      });
      expect(matchNextDay.totalComplaints).toBe(0);
    });

    it('7. should return safe default 0s and empty arrays on an empty database', async () => {
      const overview = await analyticsService.getOverview({});
      expect(overview.totalComplaints).toBe(0);
      expect(overview.resolutionRate).toBe(0);

      const categories = await analyticsService.getCategoryAnalytics({});
      expect(categories).toEqual([]);

      const depts = await analyticsService.getDepartmentAnalytics({});
      expect(depts).toEqual([]);

      const sla = await analyticsService.getSlaAnalytics({});
      expect(sla.totalWithSla).toBe(0);
      expect(sla.complianceRate).toBe(0);

      const resTimes = await analyticsService.getResolutionTimeAnalytics({});
      expect(resTimes.totalResolved).toBe(0);
      expect(resTimes.avgResolutionTimeHours).toBe(0);
    });

    it('8. should handle legacy records lacking statusHistory or SLA fields gracefully', async () => {
      // Legacy document without statusHistory or slaDeadline
      await ComplaintModel.create({
        trackingNumber: 'TRK-LEGACY-01',
        citizenId: testCitizen._id,
        departmentId: roadsDept._id,
        title: 'Legacy resolved complaint',
        description: 'Old record created before statusHistory subdocument existed',
        category: ComplaintCategory.ROAD_DAMAGE,
        severity: SeverityLevel.MEDIUM,
        status: ComplaintStatus.RESOLVED,
        latitude: 12.971,
        longitude: 77.591,
        location: { type: 'Point', coordinates: [77.591, 12.971] },
      });

      const overview = await analyticsService.getOverview({});
      expect(overview.totalComplaints).toBe(1);
      expect(overview.resolvedComplaints).toBe(1);

      const resTimes = await analyticsService.getResolutionTimeAnalytics({});
      expect(resTimes.totalResolved).toBe(1);
      expect(resTimes.avgResolutionTimeHours).toBeGreaterThanOrEqual(0);
    });

    it('9. should restrict analytics metrics when filtered by specific departmentId', async () => {
      await ComplaintModel.create([
        {
          trackingNumber: 'TRK-ROADS-01',
          citizenId: testCitizen._id,
          departmentId: roadsDept._id,
          title: 'Road issue',
          description: 'Road damage on corner',
          category: ComplaintCategory.ROAD_DAMAGE,
          severity: SeverityLevel.MEDIUM,
          status: ComplaintStatus.SUBMITTED,
          latitude: 12.971,
          longitude: 77.591,
          location: { type: 'Point', coordinates: [77.591, 12.971] },
        },
        {
          trackingNumber: 'TRK-SAN-01',
          citizenId: testCitizen._id,
          departmentId: sanitationDept._id,
          title: 'Waste issue',
          description: 'Garbage dump near park',
          category: ComplaintCategory.GARBAGE,
          severity: SeverityLevel.MEDIUM,
          status: ComplaintStatus.SUBMITTED,
          latitude: 12.972,
          longitude: 77.592,
          location: { type: 'Point', coordinates: [77.592, 12.972] },
        },
      ]);

      const roadsOnly = await analyticsService.getOverview({
        departmentId: roadsDept._id.toString(),
      });
      expect(roadsOnly.totalComplaints).toBe(1);

      const sanitationOnly = await analyticsService.getOverview({
        departmentId: sanitationDept._id.toString(),
      });
      expect(sanitationOnly.totalComplaints).toBe(1);
    });
  });
});

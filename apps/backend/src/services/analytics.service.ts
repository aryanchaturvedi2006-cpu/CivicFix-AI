import mongoose from 'mongoose';
import { ComplaintModel, EscalationRecordModel } from '../models/index.js';
import { ComplaintCategory, ComplaintStatus, EscalationLevel } from '../constants/status.js';
import { parseDateBoundary } from '../utils/date.util.js';
import { AnalyticsFilterQuery } from '../validators/analytics.validator.js';

export interface OverviewAnalyticsResult {
  totalComplaints: number;
  uniqueComplaints: number;
  duplicateComplaints: number;
  pendingComplaints: number;
  inProgressComplaints: number;
  resolvedComplaints: number;
  rejectedComplaints: number;
  overdueComplaints: number;
  resolutionRate: number;
  uniqueResolutionRate: number;
}

export interface CategoryAnalyticsItem {
  category: ComplaintCategory;
  total: number;
  unique: number;
  pending: number;
  inProgress: number;
  resolved: number;
  rejected: number;
  overdue: number;
  resolutionRate: number;
}

export interface DepartmentAnalyticsItem {
  departmentId: string;
  departmentName: string;
  departmentCode: string;
  totalAssigned: number;
  pending: number;
  inProgress: number;
  resolved: number;
  rejected: number;
  overdue: number;
  resolutionRate: number;
  avgResolutionTimeHours: number;
}

export interface SlaAnalyticsResult {
  totalWithSla: number;
  compliant: number;
  breached: number;
  complianceRate: number;
  currentlyOverdue: number;
  escalations: {
    level1: number;
    level2: number;
    level3: number;
    total: number;
  };
}

export interface ResolutionTrendItem {
  date: string;
  resolvedCount: number;
  avgResolutionTimeHours: number;
}

export interface ResolutionTimeAnalyticsResult {
  avgResolutionTimeHours: number;
  minResolutionTimeHours: number;
  maxResolutionTimeHours: number;
  totalResolved: number;
  trends: ResolutionTrendItem[];
}

export interface HeatmapAnalyticsItem {
  latitude: number;
  longitude: number;
  wardNumber: string | null;
  count: number;
  unresolvedCount: number;
  avgPriorityScore: number;
  categories: string[];
}

export class AnalyticsService {
  /**
   * Constructs the early $match stage for complaint aggregation pipelines.
   */
  public buildMatchQuery(filter: AnalyticsFilterQuery): Record<string, unknown> {
    const match: Record<string, unknown> = {};

    if (filter.from || filter.to) {
      const dateQuery: Record<string, Date> = {};
      if (filter.from) {
        dateQuery.$gte = parseDateBoundary(filter.from, 'start');
      }
      if (filter.to) {
        dateQuery.$lte = parseDateBoundary(filter.to, 'end');
      }
      match.createdAt = dateQuery;
    }

    if (filter.departmentId) {
      match.departmentId = new mongoose.Types.ObjectId(filter.departmentId);
    }

    if (filter.category) {
      match.category = filter.category;
    }

    if (filter.status) {
      match.status = filter.status;
    }

    if (filter.includeDuplicates === false) {
      match.isDuplicate = false;
    }

    return match;
  }

  /**
   * A. Overall Complaint Statistics
   * Computes totals across lifecycle categories, handling division-by-zero safely.
   */
  public async getOverview(filter: AnalyticsFilterQuery): Promise<OverviewAnalyticsResult> {
    const match = this.buildMatchQuery(filter);
    const now = new Date();

    const pipeline = [
      { $match: match },
      {
        $group: {
          _id: null,
          totalComplaints: { $sum: 1 },
          uniqueComplaints: {
            $sum: { $cond: [{ $eq: ['$isDuplicate', true] }, 0, 1] },
          },
          duplicateComplaints: {
            $sum: { $cond: [{ $eq: ['$isDuplicate', true] }, 1, 0] },
          },
          pendingComplaints: {
            $sum: {
              $cond: [
                {
                  $in: [
                    '$status',
                    [
                      ComplaintStatus.SUBMITTED,
                      ComplaintStatus.AI_PROCESSED,
                      ComplaintStatus.PENDING_REVIEW,
                    ],
                  ],
                },
                1,
                0,
              ],
            },
          },
          inProgressComplaints: {
            $sum: {
              $cond: [
                {
                  $in: [
                    '$status',
                    [ComplaintStatus.ASSIGNED, ComplaintStatus.IN_PROGRESS],
                  ],
                },
                1,
                0,
              ],
            },
          },
          resolvedComplaints: {
            $sum: {
              $cond: [
                {
                  $in: ['$status', [ComplaintStatus.RESOLVED, ComplaintStatus.VERIFIED]],
                },
                1,
                0,
              ],
            },
          },
          uniqueResolvedComplaints: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $in: ['$status', [ComplaintStatus.RESOLVED, ComplaintStatus.VERIFIED]] },
                    { $ne: ['$isDuplicate', true] },
                  ],
                },
                1,
                0,
              ],
            },
          },
          rejectedComplaints: {
            $sum: {
              $cond: [{ $eq: ['$status', ComplaintStatus.REJECTED] }, 1, 0],
            },
          },
          overdueComplaints: {
            $sum: {
              $cond: [
                {
                  $and: [
                    {
                      $not: [
                        {
                          $in: [
                            '$status',
                            [
                              ComplaintStatus.RESOLVED,
                              ComplaintStatus.VERIFIED,
                              ComplaintStatus.REJECTED,
                            ],
                          ],
                        },
                      ],
                    },
                    {
                      $or: [
                        { $eq: ['$slaBreached', true] },
                        { $eq: ['$isEscalated', true] },
                        {
                          $and: [
                            { $ne: ['$slaDeadline', null] },
                            { $lt: ['$slaDeadline', now] },
                          ],
                        },
                      ],
                    },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
    ];

    const results = await ComplaintModel.aggregate(pipeline).exec();
    const row = results[0];

    if (!row) {
      return {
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
      };
    }

    const total = row.totalComplaints || 0;
    const resolved = row.resolvedComplaints || 0;
    const unique = row.uniqueComplaints || 0;
    const uniqueResolved = row.uniqueResolvedComplaints || 0;

    const resolutionRate = total > 0 ? Math.round((resolved / total) * 10000) / 100 : 0;
    const uniqueResolutionRate = unique > 0 ? Math.round((uniqueResolved / unique) * 10000) / 100 : 0;

    return {
      totalComplaints: total,
      uniqueComplaints: unique,
      duplicateComplaints: row.duplicateComplaints || 0,
      pendingComplaints: row.pendingComplaints || 0,
      inProgressComplaints: row.inProgressComplaints || 0,
      resolvedComplaints: resolved,
      rejectedComplaints: row.rejectedComplaints || 0,
      overdueComplaints: row.overdueComplaints || 0,
      resolutionRate,
      uniqueResolutionRate,
    };
  }

  /**
   * B. Category-wise Analytics
   * Returns complaint metrics grouped by category, sorted descending by total volume.
   */
  public async getCategoryAnalytics(filter: AnalyticsFilterQuery): Promise<CategoryAnalyticsItem[]> {
    const match = this.buildMatchQuery(filter);
    const now = new Date();

    const pipeline = [
      { $match: match },
      {
        $group: {
          _id: '$category',
          total: { $sum: 1 },
          unique: {
            $sum: { $cond: [{ $eq: ['$isDuplicate', true] }, 0, 1] },
          },
          pending: {
            $sum: {
              $cond: [
                {
                  $in: [
                    '$status',
                    [
                      ComplaintStatus.SUBMITTED,
                      ComplaintStatus.AI_PROCESSED,
                      ComplaintStatus.PENDING_REVIEW,
                    ],
                  ],
                },
                1,
                0,
              ],
            },
          },
          inProgress: {
            $sum: {
              $cond: [
                {
                  $in: [
                    '$status',
                    [ComplaintStatus.ASSIGNED, ComplaintStatus.IN_PROGRESS],
                  ],
                },
                1,
                0,
              ],
            },
          },
          resolved: {
            $sum: {
              $cond: [
                {
                  $in: ['$status', [ComplaintStatus.RESOLVED, ComplaintStatus.VERIFIED]],
                },
                1,
                0,
              ],
            },
          },
          rejected: {
            $sum: {
              $cond: [{ $eq: ['$status', ComplaintStatus.REJECTED] }, 1, 0],
            },
          },
          overdue: {
            $sum: {
              $cond: [
                {
                  $and: [
                    {
                      $not: [
                        {
                          $in: [
                            '$status',
                            [
                              ComplaintStatus.RESOLVED,
                              ComplaintStatus.VERIFIED,
                              ComplaintStatus.REJECTED,
                            ],
                          ],
                        },
                      ],
                    },
                    {
                      $or: [
                        { $eq: ['$slaBreached', true] },
                        { $eq: ['$isEscalated', true] },
                        {
                          $and: [
                            { $ne: ['$slaDeadline', null] },
                            { $lt: ['$slaDeadline', now] },
                          ],
                        },
                      ],
                    },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
      { $sort: { total: -1 as const } },
    ];

    const results = await ComplaintModel.aggregate(pipeline).exec();

    return results.map((row) => {
      const total = row.total || 0;
      const resolved = row.resolved || 0;
      const resolutionRate = total > 0 ? Math.round((resolved / total) * 10000) / 100 : 0;

      return {
        category: row._id as ComplaintCategory,
        total,
        unique: row.unique || 0,
        pending: row.pending || 0,
        inProgress: row.inProgress || 0,
        resolved,
        rejected: row.rejected || 0,
        overdue: row.overdue || 0,
        resolutionRate,
      };
    });
  }

  /**
   * C. Department-wise Analytics
   * Returns complaint metrics and average resolution duration grouped by department.
   */
  public async getDepartmentAnalytics(filter: AnalyticsFilterQuery): Promise<DepartmentAnalyticsItem[]> {
    const match = this.buildMatchQuery(filter);
    const now = new Date();

    const pipeline = [
      { $match: match },
      {
        $group: {
          _id: '$departmentId',
          totalAssigned: { $sum: 1 },
          pending: {
            $sum: {
              $cond: [
                {
                  $in: [
                    '$status',
                    [
                      ComplaintStatus.SUBMITTED,
                      ComplaintStatus.AI_PROCESSED,
                      ComplaintStatus.PENDING_REVIEW,
                    ],
                  ],
                },
                1,
                0,
              ],
            },
          },
          inProgress: {
            $sum: {
              $cond: [
                {
                  $in: [
                    '$status',
                    [ComplaintStatus.ASSIGNED, ComplaintStatus.IN_PROGRESS],
                  ],
                },
                1,
                0,
              ],
            },
          },
          resolved: {
            $sum: {
              $cond: [
                {
                  $in: ['$status', [ComplaintStatus.RESOLVED, ComplaintStatus.VERIFIED]],
                },
                1,
                0,
              ],
            },
          },
          rejected: {
            $sum: {
              $cond: [{ $eq: ['$status', ComplaintStatus.REJECTED] }, 1, 0],
            },
          },
          overdue: {
            $sum: {
              $cond: [
                {
                  $and: [
                    {
                      $not: [
                        {
                          $in: [
                            '$status',
                            [
                              ComplaintStatus.RESOLVED,
                              ComplaintStatus.VERIFIED,
                              ComplaintStatus.REJECTED,
                            ],
                          ],
                        },
                      ],
                    },
                    {
                      $or: [
                        { $eq: ['$slaBreached', true] },
                        { $eq: ['$isEscalated', true] },
                        {
                          $and: [
                            { $ne: ['$slaDeadline', null] },
                            { $lt: ['$slaDeadline', now] },
                          ],
                        },
                      ],
                    },
                  ],
                },
                1,
                0,
              ],
            },
          },
          resolvedDurationsMs: {
            $push: {
              $cond: [
                { $in: ['$status', [ComplaintStatus.RESOLVED, ComplaintStatus.VERIFIED]] },
                {
                  $max: [
                    0,
                    {
                      $subtract: [
                        {
                          $let: {
                            vars: {
                              resEntry: {
                                $last: {
                                  $filter: {
                                    input: { $ifNull: ['$statusHistory', []] },
                                    as: 'sh',
                                    cond: {
                                      $in: [
                                        '$$sh.toStatus',
                                        [ComplaintStatus.RESOLVED, ComplaintStatus.VERIFIED],
                                      ],
                                    },
                                  },
                                },
                              },
                            },
                            in: { $ifNull: ['$$resEntry.createdAt', '$updatedAt'] },
                          },
                        },
                        '$createdAt',
                      ],
                    },
                  ],
                },
                '$$REMOVE',
              ],
            },
          },
        },
      },
      {
        $lookup: {
          from: 'departments',
          localField: '_id',
          foreignField: '_id',
          as: 'dept',
        },
      },
      { $sort: { totalAssigned: -1 as const } },
    ];

    const results = await ComplaintModel.aggregate(pipeline).exec();

    return results.map((row) => {
      const dept = row.dept && row.dept[0] ? row.dept[0] : null;
      const deptId = row._id ? String(row._id) : 'UNASSIGNED';
      const deptName = dept ? dept.name : (deptId === 'UNASSIGNED' ? 'Unassigned' : 'Unknown Department');
      const deptCode = dept ? dept.code : (deptId === 'UNASSIGNED' ? 'UNASSIGNED' : 'UNKNOWN');

      const total = row.totalAssigned || 0;
      const resolved = row.resolved || 0;
      const resolutionRate = total > 0 ? Math.round((resolved / total) * 10000) / 100 : 0;

      const durations: number[] = Array.isArray(row.resolvedDurationsMs)
        ? row.resolvedDurationsMs.filter((d: unknown) => typeof d === 'number' && !isNaN(d))
        : [];

      let avgResolutionTimeHours = 0;
      if (durations.length > 0) {
        const totalDurationMs = durations.reduce((sum, d) => sum + d, 0);
        avgResolutionTimeHours = Math.round((totalDurationMs / durations.length / 3600000) * 100) / 100;
      }

      return {
        departmentId: deptId,
        departmentName: deptName,
        departmentCode: deptCode,
        totalAssigned: total,
        pending: row.pending || 0,
        inProgress: row.inProgress || 0,
        resolved,
        rejected: row.rejected || 0,
        overdue: row.overdue || 0,
        resolutionRate,
        avgResolutionTimeHours,
      };
    });
  }

  /**
   * D. SLA Analytics
   * Computes compliance rates, overdue counts, and escalations grouped by level.
   */
  public async getSlaAnalytics(filter: AnalyticsFilterQuery): Promise<SlaAnalyticsResult> {
    const match = this.buildMatchQuery(filter);
    const now = new Date();

    const slaPipeline = [
      {
        $match: {
          ...match,
          slaDeadline: { $ne: null },
        },
      },
      {
        $project: {
          status: 1,
          slaDeadline: 1,
          slaBreached: 1,
          breachedAt: 1,
          isEscalated: 1,
          createdAt: 1,
          updatedAt: 1,
          resolvedAt: {
            $let: {
              vars: {
                resEntry: {
                  $last: {
                    $filter: {
                      input: { $ifNull: ['$statusHistory', []] },
                      as: 'sh',
                      cond: {
                        $in: [
                          '$$sh.toStatus',
                          [ComplaintStatus.RESOLVED, ComplaintStatus.VERIFIED],
                        ],
                      },
                    },
                  },
                },
              },
              in: { $ifNull: ['$$resEntry.createdAt', '$updatedAt'] },
            },
          },
        },
      },
      {
        $group: {
          _id: null,
          totalWithSla: { $sum: 1 },
          breachedCount: {
            $sum: {
              $cond: [
                {
                  $or: [
                    { $eq: ['$slaBreached', true] },
                    { $ne: ['$breachedAt', null] },
                    {
                      $and: [
                        { $in: ['$status', [ComplaintStatus.RESOLVED, ComplaintStatus.VERIFIED]] },
                        { $gt: ['$resolvedAt', '$slaDeadline'] },
                      ],
                    },
                    {
                      $and: [
                        {
                          $not: [
                            {
                              $in: [
                                '$status',
                                [
                                  ComplaintStatus.RESOLVED,
                                  ComplaintStatus.VERIFIED,
                                  ComplaintStatus.REJECTED,
                                ],
                              ],
                            },
                          ],
                        },
                        { $lt: ['$slaDeadline', now] },
                      ],
                    },
                  ],
                },
                1,
                0,
              ],
            },
          },
          currentlyOverdue: {
            $sum: {
              $cond: [
                {
                  $and: [
                    {
                      $not: [
                        {
                          $in: [
                            '$status',
                            [
                              ComplaintStatus.RESOLVED,
                              ComplaintStatus.VERIFIED,
                              ComplaintStatus.REJECTED,
                            ],
                          ],
                        },
                      ],
                    },
                    {
                      $or: [
                        { $eq: ['$slaBreached', true] },
                        { $eq: ['$isEscalated', true] },
                        { $lt: ['$slaDeadline', now] },
                      ],
                    },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
    ];

    const [slaRow] = await ComplaintModel.aggregate(slaPipeline).exec();

    // Escalations Query
    const escalationMatch: Record<string, unknown> = {};
    if (filter.departmentId) {
      escalationMatch.departmentId = new mongoose.Types.ObjectId(filter.departmentId);
    }
    if (filter.from || filter.to) {
      const escDateQuery: Record<string, Date> = {};
      if (filter.from) {
        escDateQuery.$gte = parseDateBoundary(filter.from, 'start');
      }
      if (filter.to) {
        escDateQuery.$lte = parseDateBoundary(filter.to, 'end');
      }
      escalationMatch.createdAt = escDateQuery;
    }

    const escalationPipeline = [
      { $match: escalationMatch },
      {
        $group: {
          _id: '$level',
          count: { $sum: 1 },
        },
      },
    ];

    const escalationRows = await EscalationRecordModel.aggregate(escalationPipeline).exec();
    const escalations = {
      level1: 0,
      level2: 0,
      level3: 0,
      total: 0,
    };

    for (const er of escalationRows) {
      if (er._id === EscalationLevel.LEVEL_1) escalations.level1 = er.count;
      else if (er._id === EscalationLevel.LEVEL_2) escalations.level2 = er.count;
      else if (er._id === EscalationLevel.LEVEL_3) escalations.level3 = er.count;
      escalations.total += er.count;
    }

    if (!slaRow) {
      return {
        totalWithSla: 0,
        compliant: 0,
        breached: 0,
        complianceRate: 0,
        currentlyOverdue: 0,
        escalations,
      };
    }

    const totalWithSla = slaRow.totalWithSla || 0;
    const breached = slaRow.breachedCount || 0;
    const compliant = Math.max(0, totalWithSla - breached);
    const complianceRate = totalWithSla > 0 ? Math.round((compliant / totalWithSla) * 10000) / 100 : 0;

    return {
      totalWithSla,
      compliant,
      breached,
      complianceRate,
      currentlyOverdue: slaRow.currentlyOverdue || 0,
      escalations,
    };
  }

  /**
   * E. Resolution Time & Trend Analytics
   * Computes overall summary statistics and date-wise trends for resolved complaints.
   */
  public async getResolutionTimeAnalytics(
    filter: AnalyticsFilterQuery
  ): Promise<ResolutionTimeAnalyticsResult> {
    const match = this.buildMatchQuery(filter);

    const pipeline = [
      {
        $match: {
          ...match,
          status: { $in: [ComplaintStatus.RESOLVED, ComplaintStatus.VERIFIED] },
        },
      },
      {
        $project: {
          createdAt: 1,
          resolvedAt: {
            $let: {
              vars: {
                resEntry: {
                  $last: {
                    $filter: {
                      input: { $ifNull: ['$statusHistory', []] },
                      as: 'sh',
                      cond: {
                        $in: [
                          '$$sh.toStatus',
                          [ComplaintStatus.RESOLVED, ComplaintStatus.VERIFIED],
                        ],
                      },
                    },
                  },
                },
              },
              in: { $ifNull: ['$$resEntry.createdAt', '$updatedAt'] },
            },
          },
        },
      },
      {
        $project: {
          resolvedDate: {
            $dateToString: {
              format: '%Y-%m-%d',
              date: '$resolvedAt',
            },
          },
          durationHours: {
            $max: [
              0,
              {
                $divide: [{ $subtract: ['$resolvedAt', '$createdAt'] }, 3600000],
              },
            ],
          },
        },
      },
      {
        $facet: {
          summary: [
            {
              $group: {
                _id: null,
                totalResolved: { $sum: 1 },
                avgHours: { $avg: '$durationHours' },
                minHours: { $min: '$durationHours' },
                maxHours: { $max: '$durationHours' },
              },
            },
          ],
          dailyTrends: [
            {
              $group: {
                _id: '$resolvedDate',
                resolvedCount: { $sum: 1 },
                avgHours: { $avg: '$durationHours' },
              },
            },
            { $sort: { _id: 1 as const } },
          ],
        },
      },
    ];

    const results = await ComplaintModel.aggregate(pipeline).exec();
    const facetResult = results[0] || { summary: [], dailyTrends: [] };

    const summary = facetResult.summary[0] || {
      totalResolved: 0,
      avgHours: 0,
      minHours: 0,
      maxHours: 0,
    };

    const trends: ResolutionTrendItem[] = (facetResult.dailyTrends || []).map((dt: any) => ({
      date: dt._id,
      resolvedCount: dt.resolvedCount,
      avgResolutionTimeHours: Math.round((dt.avgHours || 0) * 100) / 100,
    }));

    return {
      avgResolutionTimeHours: Math.round((summary.avgHours || 0) * 100) / 100,
      minResolutionTimeHours: Math.round((summary.minHours || 0) * 100) / 100,
      maxResolutionTimeHours: Math.round((summary.maxHours || 0) * 100) / 100,
      totalResolved: summary.totalResolved || 0,
      trends,
    };
  }

  /**
   * Ward and geospatial heatmap analytics.
   * Coordinates are rounded to ~100m grid cells for useful density and privacy.
   */
  public async getHeatmap(filter: AnalyticsFilterQuery): Promise<HeatmapAnalyticsItem[]> {
    const match = this.buildMatchQuery(filter);
    const pipeline = [
      { $match: match },
      {
        $group: {
          _id: {
            latitude: { $round: ['$latitude', 3] },
            longitude: { $round: ['$longitude', 3] },
            wardNumber: { $ifNull: ['$wardNumber', null] },
          },
          count: { $sum: 1 },
          unresolvedCount: {
            $sum: {
              $cond: [
                { $in: ['$status', [ComplaintStatus.RESOLVED, ComplaintStatus.VERIFIED, ComplaintStatus.REJECTED]] },
                0,
                1,
              ],
            },
          },
          avgPriorityScore: { $avg: { $ifNull: ['$priorityScore', 0] } },
          categories: { $addToSet: '$category' },
        },
      },
      { $sort: { count: -1 as const } },
      { $limit: 500 },
    ];

    const rows = await ComplaintModel.aggregate(pipeline).exec();
    return rows.map((row) => ({
      latitude: row._id.latitude,
      longitude: row._id.longitude,
      wardNumber: row._id.wardNumber ?? null,
      count: row.count,
      unresolvedCount: row.unresolvedCount,
      avgPriorityScore: Math.round((row.avgPriorityScore || 0) * 100) / 100,
      categories: row.categories || [],
    }));
  }
}

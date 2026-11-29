import cron, { ScheduledTask } from 'node-cron';
import { EscalationService, EscalationProcessingResult } from './escalation.service.js';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.util.js';

export interface SchedulerStatus {
  isRunning: boolean;
  isProcessing: boolean;
  cronExpression: string;
  lastRunAt: Date | null;
  lastResult: EscalationProcessingResult | null;
  totalRuns: number;
}

/**
 * Hourly In-Process Scheduler for Automatic SLA Breach Escalation.
 *
 * Architecture & Concurrency Rules:
 * - Singleton lifecycle: Only one scheduled task instance is permitted per process.
 * - In-process concurrency guard (`isProcessing` mutex): Prevents overlapping job executions
 *   if an evaluation cycle exceeds the scheduled interval.
 * - Idempotent database operations: Backed by EscalationRecordModel compound unique index
 *   ({ complaintId: 1, level: 1 }) to safely handle parallel scheduler executions.
 * - Fault tolerance: All errors are caught and logged; failures never crash the Express runtime.
 * - Test Isolation: Disabled by default in 'test' environment; can be triggered programmatically via runNow().
 *
 * Cluster/Distributed Limitation Note:
 * This scheduler runs within the Node.js application process memory. When multiple backend
 * container replicas run concurrently (e.g. in Kubernetes or ECS behind a load balancer), each replica
 * will trigger an execution at the scheduled cron interval. The database operations are fully idempotent
 * and safe against race conditions via unique index enforcement, but this in-process scheduler does NOT
 * guarantee distributed exactly-once scheduling across multiple independent host processes.
 */
export class SlaSchedulerService {
  private static instance: SlaSchedulerService | null = null;
  private task: ScheduledTask | null = null;
  private cronExpression: string = '0 * * * *'; // Top of every hour
  private isProcessing = false;
  private isRunning = false;
  private lastRunAt: Date | null = null;
  private lastResult: EscalationProcessingResult | null = null;
  private totalRuns = 0;

  private constructor() {}

  public static getInstance(): SlaSchedulerService {
    if (!this.instance) {
      this.instance = new SlaSchedulerService();
    }
    return this.instance;
  }

  /**
   * Starts the hourly SLA evaluation cron job.
   */
  public start(cronExpression = '0 * * * *', forceEnable = false): boolean {
    if (this.isRunning) {
      logger.warn('SLA Scheduler is already running. Duplicate registration ignored.');
      return false;
    }

    // By default, disable scheduler in test mode unless explicitly forced
    if (env.NODE_ENV === 'test' && !forceEnable) {
      logger.info('SLA Scheduler is disabled in test environment.');
      return false;
    }

    if (!cron.validate(cronExpression)) {
      logger.error(`Invalid cron expression for SLA Scheduler: '${cronExpression}'`);
      return false;
    }

    this.cronExpression = cronExpression;

    this.task = cron.schedule(this.cronExpression, async () => {
      await this.executeJob();
    });

    this.isRunning = true;
    logger.info(`SLA Scheduler initialized successfully with schedule [${this.cronExpression}]`);
    return true;
  }

  /**
   * Stops the scheduled cron job.
   */
  public stop(): boolean {
    if (!this.isRunning || !this.task) {
      return false;
    }

    this.task.stop();
    this.task = null;
    this.isRunning = false;
    logger.info('SLA Scheduler stopped successfully.');
    return true;
  }

  /**
   * Executes the SLA escalation evaluation cycle.
   * Protects against overlapping executions within the process.
   */
  public async executeJob(): Promise<EscalationProcessingResult | null> {
    if (this.isProcessing) {
      logger.warn(
        'SLA Scheduler cycle skipped: previous execution is still in progress.'
      );
      return null;
    }

    this.isProcessing = true;
    const startTime = Date.now();
    this.lastRunAt = new Date();
    this.totalRuns++;

    logger.info('SLA Scheduler job execution started.');

    try {
      const result = await EscalationService.processOverdueComplaints(this.lastRunAt);
      this.lastResult = result;
      const durationMs = Date.now() - startTime;

      logger.info(
        `SLA Scheduler job finished in ${durationMs}ms: evaluated ${result.candidatesEvaluated}, escalated ${result.escalatedCount}, skipped ${result.skippedCount}.`
      );

      return result;
    } catch (err) {
      logger.error('Unhandled error during SLA Scheduler job execution', err as Error);
      return null;
    } finally {
      this.isProcessing = false;
    }
  }

  /**
   * Programmatic on-demand trigger (useful for testing and administrative maintenance).
   */
  public async runNow(): Promise<EscalationProcessingResult | null> {
    return this.executeJob();
  }

  /**
   * Inspect current scheduler runtime status.
   */
  public getStatus(): SchedulerStatus {
    return {
      isRunning: this.isRunning,
      isProcessing: this.isProcessing,
      cronExpression: this.cronExpression,
      lastRunAt: this.lastRunAt,
      lastResult: this.lastResult,
      totalRuns: this.totalRuns,
    };
  }

  /**
   * Reset scheduler state (strictly for test tearDown).
   */
  public resetForTest(): void {
    if (this.task) {
      this.task.stop();
      this.task = null;
    }
    this.isRunning = false;
    this.isProcessing = false;
    this.lastRunAt = null;
    this.lastResult = null;
    this.totalRuns = 0;
  }
}

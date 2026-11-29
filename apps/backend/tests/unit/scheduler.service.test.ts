import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SlaSchedulerService } from '../../src/services/scheduler.service.js';
import { EscalationService } from '../../src/services/escalation.service.js';

vi.mock('../../src/services/escalation.service.js', () => ({
  EscalationService: {
    processOverdueComplaints: vi.fn(),
  },
}));

describe('SlaSchedulerService Unit Tests — M5.3', () => {
  let scheduler: SlaSchedulerService;

  beforeEach(() => {
    vi.clearAllMocks();
    scheduler = SlaSchedulerService.getInstance();
    scheduler.resetForTest();
  });

  afterEach(() => {
    scheduler.resetForTest();
  });

  it('1. should implement a singleton pattern', () => {
    const s1 = SlaSchedulerService.getInstance();
    const s2 = SlaSchedulerService.getInstance();
    expect(s1).toBe(s2);
  });

  it('2. should be disabled in test environment by default', () => {
    const started = scheduler.start('0 * * * *', false);
    expect(started).toBe(false);
    expect(scheduler.getStatus().isRunning).toBe(false);
  });

  it('3. should start and stop cleanly when forced', () => {
    const started = scheduler.start('0 * * * *', true);
    expect(started).toBe(true);
    expect(scheduler.getStatus().isRunning).toBe(true);

    const startedAgain = scheduler.start('0 * * * *', true);
    expect(startedAgain).toBe(false); // Duplicate start ignored

    const stopped = scheduler.stop();
    expect(stopped).toBe(true);
    expect(scheduler.getStatus().isRunning).toBe(false);
  });

  it('4. should reject invalid cron expression', () => {
    const started = scheduler.start('invalid-cron-expr', true);
    expect(started).toBe(false);
    expect(scheduler.getStatus().isRunning).toBe(false);
  });

  it('5. should execute evaluation cycle and update status via runNow()', async () => {
    const mockResult = {
      asOfDate: new Date(),
      candidatesEvaluated: 10,
      escalatedCount: 3,
      skippedCount: 7,
      details: [],
    };
    vi.mocked(EscalationService.processOverdueComplaints).mockResolvedValue(mockResult);

    const result = await scheduler.runNow();

    expect(result).toEqual(mockResult);
    expect(EscalationService.processOverdueComplaints).toHaveBeenCalledTimes(1);

    const status = scheduler.getStatus();
    expect(status.totalRuns).toBe(1);
    expect(status.lastRunAt).not.toBeNull();
    expect(status.lastResult).toEqual(mockResult);
    expect(status.isProcessing).toBe(false);
  });

  it('6. should prevent overlapping executions using in-process mutex guard', async () => {
    let resolveFirstRun: (value: any) => void;
    const firstRunPromise = new Promise((resolve) => {
      resolveFirstRun = resolve;
    });

    vi.mocked(EscalationService.processOverdueComplaints).mockImplementationOnce(
      () => firstRunPromise as any
    );

    // Start first run (will hang until resolved)
    const run1 = scheduler.runNow();

    // Trigger second run while first is still processing
    const run2 = await scheduler.runNow();

    // Second run should skip immediately
    expect(run2).toBeNull();

    // Resolve first run
    resolveFirstRun!({
      asOfDate: new Date(),
      candidatesEvaluated: 1,
      escalatedCount: 1,
      skippedCount: 0,
      details: [],
    });
    await run1;

    expect(scheduler.getStatus().isProcessing).toBe(false);
  });

  it('7. should catch and log errors without crashing or leaving isProcessing locked', async () => {
    vi.mocked(EscalationService.processOverdueComplaints).mockRejectedValue(
      new Error('Database disconnected')
    );

    const result = await scheduler.runNow();

    expect(result).toBeNull();
    expect(scheduler.getStatus().isProcessing).toBe(false);
  });
});

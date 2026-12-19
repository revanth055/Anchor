import { randomUUID } from "node:crypto";
import type { Clock } from "../clock.js";
import { SystemClock } from "../clock.js";
import type { AnchorRepository } from "../db/repository.js";
import { serializeError } from "../errors.js";
import { ConsoleStructuredLogger } from "../logger.js";
import type { RunRecord, StructuredLogger } from "../types.js";
import type { WorkflowRegistry } from "../workflow.js";
import {
  executeRun,
  type CrashHooks,
  type ExecuteRunOutcome
} from "./replay.js";

export interface WorkerOptions {
  workerId?: string;
  registry: WorkflowRegistry;
  repository: AnchorRepository;
  clock?: Clock;
  logger?: StructuredLogger;
  /** How long each lease lasts before expiring (default: 10_000ms). */
  leaseDurationMs?: number;
  /** Heartbeat renewal interval (default: leaseDurationMs / 3). */
  heartbeatIntervalMs?: number;
  /** Poll interval when idle (default: 100ms). */
  pollIntervalMs?: number;
  /** Max concurrent runs executed by this worker (default: 1). */
  concurrency?: number;
  /** Optional crash injection hooks for testing. */
  crashHooks?: CrashHooks;
  /** Disable automatic heartbeating (for testing lease expiration). */
  disableHeartbeat?: boolean;
}

export class AnchorWorker {
  readonly workerId: string;
  private readonly registry: WorkflowRegistry;
  private readonly repository: AnchorRepository;
  private readonly clock: Clock;
  private readonly logger: StructuredLogger;
  private readonly leaseDurationMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly pollIntervalMs: number;
  private readonly concurrency: number;
  private readonly crashHooks?: CrashHooks;
  private readonly disableHeartbeat: boolean;

  private running = false;
  private stopSignal: AbortController | null = null;
  private loopPromises: Promise<void>[] = [];
  private activeLeases = new Set<AbortController>();

  constructor(options: WorkerOptions) {
    this.workerId = options.workerId ?? `worker-${randomUUID().slice(0, 8)}`;
    this.registry = options.registry;
    this.repository = options.repository;
    this.clock = options.clock ?? new SystemClock();
    this.logger = (options.logger ?? new ConsoleStructuredLogger()).child({
      workerId: this.workerId
    });
    this.leaseDurationMs = options.leaseDurationMs ?? 10_000;
    this.heartbeatIntervalMs =
      options.heartbeatIntervalMs ?? Math.max(50, Math.floor(this.leaseDurationMs / 3));
    this.pollIntervalMs = options.pollIntervalMs ?? 100;
    this.concurrency = Math.max(1, options.concurrency ?? 1);
    this.crashHooks = options.crashHooks;
    this.disableHeartbeat = options.disableHeartbeat ?? false;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopSignal = new AbortController();
    this.logger.info("Worker started", {
      concurrency: this.concurrency,
      leaseDurationMs: this.leaseDurationMs
    });
    this.loopPromises = [];
    for (let i = 0; i < this.concurrency; i++) {
      this.loopPromises.push(this.pollLoop(i));
    }
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.stopSignal?.abort();
    await Promise.allSettled(this.loopPromises);
    this.loopPromises = [];
    this.logger.info("Worker stopped");
  }

  /**
   * Simulates an abrupt worker kill (SIGKILL) without graceful lease release.
   */
  kill(): void {
    this.running = false;
    this.stopSignal?.abort();
    for (const ac of this.activeLeases) {
      ac.abort(new Error("Worker killed"));
    }
    this.activeLeases.clear();
  }

  /**
   * Claims and executes at most one runnable run. Useful for deterministic tests.
   */
  async runOnce(): Promise<{ claimed: false } | { claimed: true; runId: string; outcome: ExecuteRunOutcome }> {
    const run = await this.repository.claimNextRun(
      this.workerId,
      this.clock.now(),
      this.leaseDurationMs
    );
    if (!run) {
      return { claimed: false };
    }
    const outcome = await this.executeClaimedRun(run);
    return { claimed: true, runId: run.id, outcome };
  }

  /**
   * Claims and executes a specific run if runnable.
   */
  async runSpecificOnce(
    runId: string
  ): Promise<{ claimed: false } | { claimed: true; outcome: ExecuteRunOutcome }> {
    const run = await this.repository.claimRunById(
      runId,
      this.workerId,
      this.clock.now(),
      this.leaseDurationMs
    );
    if (!run) {
      return { claimed: false };
    }
    const outcome = await this.executeClaimedRun(run);
    return { claimed: true, outcome };
  }

  private async pollLoop(slot: number): Promise<void> {
    while (this.running) {
      try {
        const res = await this.runOnce();
        if (!res.claimed) {
          await this.clock.sleep(this.pollIntervalMs, this.stopSignal?.signal);
        } else if (res.outcome.status === "crashed") {
          // Simulated hard kill stops the worker loop immediately
          this.kill();
          return;
        }
      } catch (err) {
        if (!this.running) return;
        this.logger.error("Worker poll loop error", {
          slot,
          error: err instanceof Error ? err.message : String(err)
        });
        await this.clock.sleep(this.pollIntervalMs, this.stopSignal?.signal);
      }
    }
  }

  private async executeClaimedRun(run: RunRecord): Promise<ExecuteRunOutcome> {
    const workflow = this.registry.get(run.workflow);
    if (!workflow) {
      const err = new Error(`Workflow "${run.workflow}" is not registered on worker "${this.workerId}"`);
      await this.repository.failRun({
        runId: run.id,
        workerId: this.workerId,
        error: serializeError(err),
        now: this.clock.now()
      });
      return { status: "failed", error: err };
    }

    const leaseController = new AbortController();
    this.activeLeases.add(leaseController);

    let heartbeatStop = new AbortController();
    let heartbeatTask: Promise<void> | undefined;

    if (!this.disableHeartbeat) {
      heartbeatTask = this.runHeartbeat(
        run.id,
        leaseController,
        heartbeatStop.signal
      );
    }

    try {
      return await executeRun({
        run,
        workflow,
        workerId: this.workerId,
        repository: this.repository,
        clock: this.clock,
        logger: this.logger,
        leaseAbortSignal: leaseController.signal,
        crashHooks: this.crashHooks
      });
    } finally {
      this.activeLeases.delete(leaseController);
      heartbeatStop.abort();
      await heartbeatTask?.catch(() => {});
    }
  }

  private async runHeartbeat(
    runId: string,
    leaseController: AbortController,
    stopSignal: AbortSignal
  ): Promise<void> {
    while (!stopSignal.aborted && !leaseController.signal.aborted) {
      await this.clock.sleep(this.heartbeatIntervalMs, stopSignal);
      if (stopSignal.aborted || leaseController.signal.aborted) return;

      try {
        const renewed = await this.repository.renewLease(
          runId,
          this.workerId,
          this.clock.now(),
          this.leaseDurationMs
        );
        if (!renewed) {
          leaseController.abort(new Error("Lease renewal returned false"));
          return;
        }
      } catch {
        // Transient error; next heartbeat or DB fencing check will catch lost lease
      }
    }
  }
}

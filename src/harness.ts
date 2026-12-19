import { AnchorClient } from "./client.js";
import { FakeClock } from "./clock.js";
import type { DbAdapter } from "./db/adapter.js";
import { runMigrations } from "./db/migrate.js";
import { PGliteAdapter } from "./db/pglite.js";
import { AnchorRepository } from "./db/repository.js";
import type { CrashHooks } from "./engine/replay.js";
import { AnchorWorker } from "./engine/worker.js";
import { ConsoleStructuredLogger } from "./logger.js";
import type { RunRecord, RunTimeline, WorkflowDefinition } from "./types.js";
import { WorkflowRegistry } from "./workflow.js";

export interface HarnessOptions {
  db?: DbAdapter;
  clock?: FakeClock;
  leaseDurationMs?: number;
  logLevel?: "debug" | "info" | "warn" | "error" | "silent";
}

/**
 * Deterministic test harness for running workflows to completion with a FakeClock and injected crashes.
 */
export class TestHarness {
  readonly db: DbAdapter;
  readonly clock: FakeClock;
  readonly repository: AnchorRepository;
  readonly registry: WorkflowRegistry;
  readonly client: AnchorClient;
  readonly logger: ConsoleStructuredLogger;
  readonly leaseDurationMs: number;
  private readonly ownsDb: boolean;

  private constructor(
    db: DbAdapter,
    ownsDb: boolean,
    clock: FakeClock,
    leaseDurationMs: number,
    logLevel: "debug" | "info" | "warn" | "error" | "silent"
  ) {
    this.db = db;
    this.ownsDb = ownsDb;
    this.clock = clock;
    this.repository = new AnchorRepository(db);
    this.registry = new WorkflowRegistry();
    this.client = new AnchorClient(this.repository, clock);
    this.logger = new ConsoleStructuredLogger({ level: logLevel });
    this.leaseDurationMs = leaseDurationMs;
  }

  static async create(options: HarnessOptions = {}): Promise<TestHarness> {
    const db = options.db ?? new PGliteAdapter();
    await runMigrations(db);
    return new TestHarness(
      db,
      !options.db,
      options.clock ?? new FakeClock(),
      options.leaseDurationMs ?? 10_000,
      options.logLevel ?? "silent"
    );
  }

  register<TInput, TOutput>(
    workflow: WorkflowDefinition<TInput, TOutput>
  ): this {
    this.registry.register(workflow);
    return this;
  }

  createWorker(
    workerId?: string,
    extra: {
      crashHooks?: CrashHooks;
      disableHeartbeat?: boolean;
      leaseDurationMs?: number;
      concurrency?: number;
    } = {}
  ): AnchorWorker {
    return new AnchorWorker({
      workerId,
      registry: this.registry,
      repository: this.repository,
      clock: this.clock,
      logger: this.logger,
      leaseDurationMs: extra.leaseDurationMs ?? this.leaseDurationMs,
      crashHooks: extra.crashHooks,
      disableHeartbeat: extra.disableHeartbeat ?? true,
      concurrency: extra.concurrency ?? 1
    });
  }

  async startRun<TInput, TOutput>(
    workflow: WorkflowDefinition<TInput, TOutput> | string,
    input: TInput,
    runId?: string
  ): Promise<RunRecord<TInput>> {
    return this.client.startRun(workflow, input, runId);
  }

  async sendEvent<TPayload = unknown>(
    runId: string,
    key: string,
    payload: TPayload
  ) {
    return this.client.sendEvent(runId, key, payload);
  }

  /**
   * Advances fake clock through all timers (sleeps & retry backoffs) and runs a worker
   * until the run reaches a terminal status, waits for an external event, or crashes.
   */
  async driveRun(
    runId: string,
    options: {
      worker?: AnchorWorker;
      maxIterations?: number;
      advanceTimers?: boolean;
      advanceEventTimeouts?: boolean;
    } = {}
  ): Promise<{
    run: RunRecord;
    timeline: RunTimeline;
    crashed: boolean;
  }> {
    const worker = options.worker ?? this.createWorker("harness-worker");
    const maxIterations = options.maxIterations ?? 200;
    const advanceTimers = options.advanceTimers ?? true;
    const advanceEventTimeouts = options.advanceEventTimeouts ?? false;

    for (let i = 0; i < maxIterations; i++) {
      const res = await worker.runSpecificOnce(runId);
      if (res.claimed) {
        if (res.outcome.status === "crashed") {
          const timeline = (await this.repository.getRunTimeline(runId))!;
          return { run: timeline.run, timeline, crashed: true };
        }
        if (
          res.outcome.status === "completed" ||
          res.outcome.status === "failed" ||
          res.outcome.status === "cancelled"
        ) {
          const timeline = (await this.repository.getRunTimeline(runId))!;
          return { run: timeline.run, timeline, crashed: false };
        }
      }

      const timeline = (await this.repository.getRunTimeline(runId))!;
      if (
        timeline.run.status === "completed" ||
        timeline.run.status === "failed" ||
        timeline.run.status === "cancelled"
      ) {
        return { run: timeline.run, timeline, crashed: false };
      }

      if (timeline.run.status === "waiting" && (!timeline.timer || !advanceEventTimeouts)) {
        // Waiting for an external event (unless test explicitly advances event_timeout timers)
        return { run: timeline.run, timeline, crashed: false };
      }

      if (advanceTimers && timeline.timer) {
        if (timeline.timer.kind === "event_timeout" && !advanceEventTimeouts) {
          return { run: timeline.run, timeline, crashed: false };
        }
        const delta = timeline.timer.wake_at.getTime() - this.clock.nowMs();
        if (delta > 0) {
          await this.clock.advance(delta);
        }
        continue;
      }

      return { run: timeline.run, timeline, crashed: false };
    }

    throw new Error(
      `driveRun exceeded maxIterations (${maxIterations}) for run "${runId}"`
    );
  }

  async close(): Promise<void> {
    if (this.ownsDb) {
      await this.db.close();
    }
  }
}

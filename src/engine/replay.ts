import { createHash } from "node:crypto";
import type { Clock } from "../clock.js";
import type { AnchorRepository } from "../db/repository.js";
import { parseDuration } from "../duration.js";
import {
  AnchorError,
  DivergenceError,
  EventTimeoutError,
  InjectedCrashError,
  LeaseLostError,
  NonRetryableError,
  RunCancelledError,
  StepTimeoutError,
  SuspendRunSignal,
  serializeError
} from "../errors.js";
import type {
  BackoffOptions,
  Duration,
  RunRecord,
  SerializedError,
  StepContext,
  StepKind,
  StepOptions,
  StepRecord,
  StructuredLogger,
  WaitForEventOptions,
  WorkflowContext,
  WorkflowDefinition
} from "../types.js";

export interface CrashHooks {
  /** Called right before executing a step (or during step execution). Return true to simulate hard worker crash. */
  shouldCrashBeforeStep?(info: {
    runId: string;
    stepName: string;
    seq: number;
    attempt: number;
  }): boolean;
  /** Called after step fn finishes, right before committing completion to DB. Return true to simulate crash before checkpoint. */
  shouldCrashBeforeCommit?(info: {
    runId: string;
    stepName: string;
    seq: number;
    attempt: number;
  }): boolean;
}

export interface ExecuteRunOptions {
  run: RunRecord;
  workflow: WorkflowDefinition<any, any>;
  workerId: string;
  repository: AnchorRepository;
  clock: Clock;
  logger: StructuredLogger;
  leaseAbortSignal: AbortSignal;
  crashHooks?: CrashHooks;
}

export type ExecuteRunOutcome =
  | { status: "completed"; output: unknown }
  | { status: "suspended"; targetStatus: "sleeping" | "waiting" | "retrying" }
  | { status: "failed"; error: unknown }
  | { status: "cancelled" }
  | { status: "crashed"; error: InjectedCrashError }
  | { status: "lease_lost" };

/**
 * Derives a deterministic idempotency key from run ID, step name, and sequence index.
 */
export function deriveIdempotencyKey(
  runId: string,
  stepName: string,
  seq: number
): string {
  const digest = createHash("sha256")
    .update(`${runId}:${seq}:${stepName}`)
    .digest("hex")
    .slice(0, 16);
  return `anchor:${runId}:${seq}:${stepName}:${digest}`;
}

export function computeBackoffMs(
  attempt: number,
  backoff?: BackoffOptions,
  randomFn: () => number = Math.random
): number {
  const initialMs = backoff?.initialMs ?? 500;
  const multiplier = backoff?.multiplier ?? 2;
  const maxMs = backoff?.maxMs ?? 60_000;
  const jitter = backoff?.jitter ?? 0;

  const raw = Math.min(maxMs, initialMs * Math.pow(multiplier, Math.max(0, attempt - 1)));
  if (jitter <= 0) {
    return Math.round(raw);
  }
  const clampedJitter = Math.min(1, Math.max(0, jitter));
  const delta = raw * clampedJitter * (randomFn() * 2 - 1);
  return Math.max(0, Math.round(raw + delta));
}

function reconstructError(err: SerializedError | null): Error {
  if (!err) return new Error("Step failed");
  if (err.code === "EVENT_TIMEOUT") {
    return new AnchorError(err.message, err.code);
  }
  const reconstructed = new AnchorError(err.message, err.code ?? "STEP_FAILED");
  reconstructed.name = err.name;
  return reconstructed;
}

async function runWithTimeoutAndAbort<T>(
  fn: (signal: AbortSignal) => Promise<T> | T,
  clock: Clock,
  leaseSignal: AbortSignal,
  stepName: string,
  timeoutMs?: number
): Promise<T> {
  if (leaseSignal.aborted) {
    throw new AnchorError("Lease lost before step execution", "LEASE_LOST");
  }

  const controller = new AbortController();
  const onLeaseAbort = () => controller.abort(leaseSignal.reason);
  leaseSignal.addEventListener("abort", onLeaseAbort, { once: true });

  let timedOut = false;
  let timeoutCleanup: (() => void) | undefined;

  try {
    const execPromise = Promise.resolve().then(() => fn(controller.signal));

    if (timeoutMs === undefined) {
      const leasePromise = new Promise<never>((_, reject) => {
        if (leaseSignal.aborted) {
          reject(new AnchorError("Lease lost", "LEASE_LOST"));
          return;
        }
        leaseSignal.addEventListener(
          "abort",
          () => reject(new AnchorError("Lease lost", "LEASE_LOST")),
          { once: true }
        );
      });
      return await Promise.race([execPromise, leasePromise]);
    }

    const timeoutController = new AbortController();
    const timeoutPromise = clock.sleep(timeoutMs, timeoutController.signal).then(() => {
      if (!timeoutController.signal.aborted) {
        timedOut = true;
        controller.abort(new StepTimeoutError(stepName, timeoutMs));
        throw new StepTimeoutError(stepName, timeoutMs);
      }
      return undefined as never;
    });
    timeoutCleanup = () => timeoutController.abort();

    const leasePromise = new Promise<never>((_, reject) => {
      if (leaseSignal.aborted) {
        reject(new AnchorError("Lease lost", "LEASE_LOST"));
        return;
      }
      leaseSignal.addEventListener(
        "abort",
        () => reject(new AnchorError("Lease lost", "LEASE_LOST")),
        { once: true }
      );
    });

    return await Promise.race([execPromise, timeoutPromise, leasePromise]);
  } catch (err) {
    if (timedOut && !(err instanceof StepTimeoutError)) {
      throw new StepTimeoutError(stepName, timeoutMs!);
    }
    throw err;
  } finally {
    timeoutCleanup?.();
    leaseSignal.removeEventListener("abort", onLeaseAbort);
  }
}

export async function executeRun(
  options: ExecuteRunOptions
): Promise<ExecuteRunOutcome> {
  const {
    run,
    workflow,
    workerId,
    repository,
    clock,
    logger,
    leaseAbortSignal,
    crashHooks
  } = options;

  const runLog = logger.child({ runId: run.id, workflow: run.workflow, stepName: null });

  try {
    if (run.cancel_requested || (await repository.isCancelRequested(run.id))) {
      throw new RunCancelledError(run.id);
    }

    const existingSteps = await repository.getSteps(run.id);
    const historyBySeq = new Map<number, StepRecord>();
    let highestCompletedSeq = -1;
    for (const s of existingSteps) {
      historyBySeq.set(s.seq, s);
      if (s.status === "completed" && s.seq > highestCompletedSeq) {
        highestCompletedSeq = s.seq;
      }
    }

    let nextSeq = 0;
    let insideStep = false;

    const assertNotNested = (op: string) => {
      if (insideStep) {
        throw new NonRetryableError(
          `Cannot call ctx.${op}() inside another ctx.step()`
        );
      }
    };

    const assertHistoryMatch = (seq: number, name: string, kind: StepKind) => {
      const existing = historyBySeq.get(seq);
      if (existing) {
        if (existing.name !== name || existing.kind !== kind) {
          throw new DivergenceError(
            run.id,
            seq,
            { name: existing.name, kind: existing.kind },
            { name, kind }
          );
        }
      } else if (seq <= highestCompletedSeq) {
        throw new DivergenceError(
          run.id,
          seq,
          `missing step history at seq ${seq} while later step ${highestCompletedSeq} is completed`
        );
      }
      return existing;
    };

    const ctx: WorkflowContext = {
      runId: run.id,
      workflow: run.workflow,
      log: runLog,

      idempotencyKey(stepName: string, seq = nextSeq): string {
        return deriveIdempotencyKey(run.id, stepName, seq);
      },

      async step<T>(
        name: string,
        fn: (stepCtx: StepContext) => Promise<T> | T,
        stepOptions?: StepOptions
      ): Promise<T> {
        assertNotNested("step");
        if (!name || !name.trim()) {
          throw new NonRetryableError("Step name must be non-empty");
        }
        const seq = nextSeq++;
        const existing = assertHistoryMatch(seq, name, "step");

        if (existing?.status === "completed") {
          return existing.result as T;
        }
        if (existing?.status === "failed") {
          throw reconstructError(existing.error);
        }

        if (leaseAbortSignal.aborted) {
          throw new LeaseLostError(run.id, workerId);
        }
        if (await repository.isCancelRequested(run.id)) {
          throw new RunCancelledError(run.id);
        }

        const attempt =
          existing && existing.status === "retrying"
            ? existing.attempt + 1
            : existing
              ? existing.attempt
              : 1;
        const maxAttempts = 1 + (stepOptions?.retries ?? 0);
        const idempotencyKey = deriveIdempotencyKey(run.id, name, seq);
        const stepLog = runLog.child({ stepName: name, seq, attempt });

        if (
          crashHooks?.shouldCrashBeforeStep?.({
            runId: run.id,
            stepName: name,
            seq,
            attempt
          })
        ) {
          throw new InjectedCrashError(name);
        }

        await repository.startOrResumeStep({
          runId: run.id,
          workerId,
          seq,
          name,
          kind: "step",
          attempt,
          maxAttempts,
          idempotencyKey,
          now: clock.now()
        });

        stepLog.info("Step started", { idempotencyKey, maxAttempts });

        const timeoutMs =
          stepOptions?.timeout !== undefined
            ? parseDuration(stepOptions.timeout)
            : undefined;

        insideStep = true;
        let result: T;
        try {
          result = await runWithTimeoutAndAbort<T>(
            (signal) =>
              fn({
                runId: run.id,
                stepName: name,
                seq,
                attempt,
                idempotencyKey,
                signal
              }),
            clock,
            leaseAbortSignal,
            name,
            timeoutMs
          );
        } catch (err) {
          insideStep = false;
          if (
            err instanceof InjectedCrashError ||
            err instanceof LeaseLostError ||
            err instanceof RunCancelledError
          ) {
            throw err;
          }
          if (leaseAbortSignal.aborted) {
            throw new LeaseLostError(run.id, workerId);
          }

          const retryable =
            !(err instanceof NonRetryableError) &&
            !(err instanceof DivergenceError) &&
            attempt < maxAttempts;

          if (retryable) {
            const delayMs = computeBackoffMs(attempt, stepOptions?.backoff);
            const wakeAt = new Date(clock.nowMs() + delayMs);
            stepLog.warn("Step failed; scheduling retry", {
              delayMs,
              wakeAt: wakeAt.toISOString(),
              error: err instanceof Error ? err.message : String(err)
            });
            await repository.scheduleStepRetry({
              runId: run.id,
              workerId,
              seq,
              error: serializeError(err),
              wakeAt,
              now: clock.now()
            });
            throw new SuspendRunSignal("retrying");
          }

          stepLog.error("Step failed permanently", {
            error: err instanceof Error ? err.message : String(err)
          });
          await repository.failStepPermanently({
            runId: run.id,
            workerId,
            seq,
            error: serializeError(err),
            now: clock.now()
          });
          throw err;
        }
        insideStep = false;

        if (
          crashHooks?.shouldCrashBeforeCommit?.({
            runId: run.id,
            stepName: name,
            seq,
            attempt
          })
        ) {
          throw new InjectedCrashError(name);
        }

        if (leaseAbortSignal.aborted) {
          throw new LeaseLostError(run.id, workerId);
        }

        await repository.completeStep({
          runId: run.id,
          workerId,
          seq,
          result,
          now: clock.now()
        });
        stepLog.info("Step completed");
        return result;
      },

      async sleep(duration: Duration, name?: string): Promise<void> {
        assertNotNested("sleep");
        const seq = nextSeq++;
        const stepName = name ?? `sleep:${String(duration)}`;
        const existing = assertHistoryMatch(seq, stepName, "sleep");

        if (existing?.status === "completed") {
          return;
        }
        if (leaseAbortSignal.aborted) {
          throw new LeaseLostError(run.id, workerId);
        }
        if (await repository.isCancelRequested(run.id)) {
          throw new RunCancelledError(run.id);
        }

        const durationMs = parseDuration(duration);
        const sleepLog = runLog.child({ stepName, seq });
        const res = await repository.handleSleep({
          runId: run.id,
          workerId,
          seq,
          name: stepName,
          idempotencyKey: deriveIdempotencyKey(run.id, stepName, seq),
          durationMs,
          now: clock.now()
        });

        if (!res.completed) {
          sleepLog.info("Run sleeping", { durationMs });
          throw new SuspendRunSignal("sleeping");
        }
        sleepLog.info("Sleep completed", { durationMs });
      },

      async waitForEvent<T = unknown>(
        key: string,
        waitOptions?: WaitForEventOptions
      ): Promise<T> {
        assertNotNested("waitForEvent");
        if (!key || !key.trim()) {
          throw new NonRetryableError("Event key must be non-empty");
        }
        const seq = nextSeq++;
        const existing = assertHistoryMatch(seq, key, "wait_event");

        if (existing?.status === "completed") {
          return existing.result as T;
        }
        if (existing?.status === "failed") {
          throw reconstructError(existing.error);
        }
        if (leaseAbortSignal.aborted) {
          throw new LeaseLostError(run.id, workerId);
        }
        if (await repository.isCancelRequested(run.id)) {
          throw new RunCancelledError(run.id);
        }

        const timeoutMs =
          waitOptions?.timeout !== undefined
            ? parseDuration(waitOptions.timeout)
            : undefined;
        const waitLog = runLog.child({ stepName: key, seq });
        const res = await repository.handleWaitForEvent<T>({
          runId: run.id,
          workerId,
          seq,
          key,
          idempotencyKey: deriveIdempotencyKey(run.id, key, seq),
          timeoutMs,
          now: clock.now()
        });

        if (res.status === "consumed") {
          waitLog.info("Event consumed");
          return res.payload;
        }
        if (res.status === "timed_out") {
          waitLog.warn("Event wait timed out", { timeoutMs });
          throw new EventTimeoutError(key);
        }
        waitLog.info("Run waiting for event", { timeoutMs });
        throw new SuspendRunSignal("waiting");
      }
    };

    const output = await workflow.handler(ctx, run.input);

    if (nextSeq <= highestCompletedSeq) {
      throw new DivergenceError(
        run.id,
        nextSeq,
        `workflow returned after ${nextSeq} step(s), but history contains completed step at seq ${highestCompletedSeq}`
      );
    }

    if (await repository.isCancelRequested(run.id)) {
      throw new RunCancelledError(run.id);
    }

    if (leaseAbortSignal.aborted) {
      throw new LeaseLostError(run.id, workerId);
    }

    await repository.completeRun({
      runId: run.id,
      workerId,
      output,
      now: clock.now()
    });
    runLog.info("Workflow run completed");
    return { status: "completed", output };
  } catch (err) {
    if (err instanceof SuspendRunSignal) {
      return { status: "suspended", targetStatus: err.targetStatus };
    }
    if (err instanceof InjectedCrashError) {
      runLog.error("Simulated worker crash (lease intentionally not released)", {
        stepName: err.stepName
      });
      return { status: "crashed", error: err };
    }
    if (err instanceof LeaseLostError) {
      runLog.warn("Worker lost lease during run");
      return { status: "lease_lost" };
    }
    if (err instanceof RunCancelledError) {
      try {
        await repository.markRunCancelledByWorker({
          runId: run.id,
          workerId,
          now: clock.now(),
          reason: err.message
        });
        runLog.info("Workflow run cancelled");
        return { status: "cancelled" };
      } catch (cancelErr) {
        if (cancelErr instanceof LeaseLostError) {
          return { status: "lease_lost" };
        }
        throw cancelErr;
      }
    }

    runLog.error("Workflow run failed", {
      error: err instanceof Error ? err.message : String(err)
    });
    try {
      await repository.failRun({
        runId: run.id,
        workerId,
        error: serializeError(err),
        now: clock.now()
      });
    } catch (failErr) {
      if (failErr instanceof LeaseLostError) {
        return { status: "lease_lost" };
      }
      throw failErr;
    }
    return { status: "failed", error: err };
  }
}

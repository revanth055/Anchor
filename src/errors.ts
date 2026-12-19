import type { SerializedError, StepKind } from "./types.js";

export class AnchorError extends Error {
  readonly code: string;

  constructor(message: string, code = "ANCHOR_ERROR") {
    super(message);
    this.name = new.target.name;
    this.code = code;
  }
}

/**
 * Thrown when a workflow's deterministic replay order diverges from persisted step history.
 */
export class DivergenceError extends AnchorError {
  readonly runId: string;
  readonly seq: number;

  constructor(
    runId: string,
    seq: number,
    expected: { name: string; kind: StepKind } | string,
    actual?: { name: string; kind: StepKind }
  ) {
    const detail =
      typeof expected === "string"
        ? expected
        : actual
          ? `expected ${expected.kind}("${expected.name}") at seq ${seq}, got ${actual.kind}("${actual.name}")`
          : `unexpected step at seq ${seq}`;
    super(
      `Replay divergence for run "${runId}" at seq ${seq}: ${detail}`,
      "REPLAY_DIVERGENCE"
    );
    this.runId = runId;
    this.seq = seq;
  }
}

export class RunCancelledError extends AnchorError {
  readonly runId: string;

  constructor(runId: string, reason?: string) {
    super(
      reason ? `Run "${runId}" cancelled: ${reason}` : `Run "${runId}" cancelled`,
      "RUN_CANCELLED"
    );
    this.runId = runId;
  }
}

export class EventTimeoutError extends AnchorError {
  readonly key: string;

  constructor(key: string) {
    super(`Timed out waiting for event "${key}"`, "EVENT_TIMEOUT");
    this.key = key;
  }
}

export class StepTimeoutError extends AnchorError {
  readonly stepName: string;
  readonly timeoutMs: number;

  constructor(stepName: string, timeoutMs: number) {
    super(
      `Step "${stepName}" timed out after ${timeoutMs}ms`,
      "STEP_TIMEOUT"
    );
    this.stepName = stepName;
    this.timeoutMs = timeoutMs;
  }
}

export class LeaseLostError extends AnchorError {
  readonly runId: string;
  readonly workerId: string;

  constructor(runId: string, workerId: string) {
    super(
      `Worker "${workerId}" lost lease on run "${runId}"`,
      "LEASE_LOST"
    );
    this.runId = runId;
    this.workerId = workerId;
  }
}

export class NonRetryableError extends AnchorError {
  constructor(message: string) {
    super(message, "NON_RETRYABLE");
  }
}

/**
 * Internal control-flow error used to cleanly unwind the workflow JS stack
 * when a run suspends for sleep, event wait, or retry backoff.
 */
export class SuspendRunSignal extends Error {
  readonly targetStatus: "sleeping" | "waiting" | "retrying";

  constructor(targetStatus: "sleeping" | "waiting" | "retrying") {
    super(`Run suspended (${targetStatus})`);
    this.name = "SuspendRunSignal";
    this.targetStatus = targetStatus;
  }
}

/**
 * Internal control-flow error used by test crash injection to simulate abrupt worker death (SIGKILL).
 */
export class InjectedCrashError extends Error {
  readonly stepName: string;

  constructor(stepName: string) {
    super(`Simulated worker crash at step "${stepName}"`);
    this.name = "InjectedCrashError";
    this.stepName = stepName;
  }
}

export function serializeError(err: unknown): SerializedError {
  if (err instanceof Error) {
    const code =
      "code" in err && typeof (err as { code?: unknown }).code === "string"
        ? (err as { code: string }).code
        : undefined;
    return {
      name: err.name,
      message: err.message,
      stack: err.stack,
      ...(code ? { code } : {})
    };
  }
  return {
    name: "Error",
    message: typeof err === "string" ? err : JSON.stringify(err)
  };
}

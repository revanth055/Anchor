export type Duration =
  | number
  | `${number}ms`
  | `${number}s`
  | `${number}m`
  | `${number}h`
  | `${number}d`;

export type RunStatus =
  | "pending"
  | "running"
  | "sleeping"
  | "waiting"
  | "retrying"
  | "completed"
  | "failed"
  | "cancelled";

export type StepKind = "step" | "sleep" | "wait_event";

export type StepStatus =
  | "running"
  | "retrying"
  | "sleeping"
  | "waiting_event"
  | "completed"
  | "failed"
  | "cancelled";

export type TimerKind = "sleep" | "retry" | "event_timeout";

export interface BackoffOptions {
  /** Base delay before retry #1 (default: 500ms). */
  initialMs?: number;
  /** Multiplier applied per attempt (default: 2). */
  multiplier?: number;
  /** Maximum backoff cap in milliseconds (default: 60000ms). */
  maxMs?: number;
  /** Random jitter ratio in [0, 1] (default: 0). */
  jitter?: number;
}

export interface StepOptions {
  /** Number of retries after the initial attempt (default: 0). */
  retries?: number;
  /** Exponential backoff configuration. */
  backoff?: BackoffOptions;
  /** Per-attempt execution timeout. */
  timeout?: Duration;
}

export interface WaitForEventOptions {
  /** Optional timeout waiting for the event. */
  timeout?: Duration;
}

export interface StepContext {
  readonly runId: string;
  readonly stepName: string;
  readonly seq: number;
  readonly attempt: number;
  readonly idempotencyKey: string;
  readonly signal: AbortSignal;
}

export interface StructuredLogger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): StructuredLogger;
}

export interface WorkflowContext {
  readonly runId: string;
  readonly workflow: string;
  readonly log: StructuredLogger;
  step<T>(
    name: string,
    fn: (stepCtx: StepContext) => Promise<T> | T,
    options?: StepOptions
  ): Promise<T>;
  sleep(duration: Duration, name?: string): Promise<void>;
  waitForEvent<T = unknown>(
    key: string,
    options?: WaitForEventOptions
  ): Promise<T>;
  idempotencyKey(stepName: string, seq?: number): string;
}

export type WorkflowHandler<TInput = unknown, TOutput = unknown> = (
  ctx: WorkflowContext,
  input: TInput
) => Promise<TOutput>;

export interface WorkflowDefinition<TInput = unknown, TOutput = unknown> {
  readonly name: string;
  readonly handler: WorkflowHandler<TInput, TOutput>;
}

export interface SerializedError {
  name: string;
  message: string;
  stack?: string;
  code?: string;
}

export interface RunRecord<TInput = unknown, TOutput = unknown> {
  id: string;
  workflow: string;
  status: RunStatus;
  input: TInput;
  output: TOutput | null;
  error: SerializedError | null;
  cancel_requested: boolean;
  lease_owner: string | null;
  lease_until: Date | null;
  created_at: Date;
  updated_at: Date;
  completed_at: Date | null;
}

export interface StepRecord<TResult = unknown> {
  run_id: string;
  seq: number;
  name: string;
  kind: StepKind;
  status: StepStatus;
  attempt: number;
  max_attempts: number;
  idempotency_key: string;
  result: TResult | null;
  error: SerializedError | null;
  started_at: Date;
  finished_at: Date | null;
}

export interface EventRecord<TPayload = unknown> {
  id: string;
  run_id: string;
  key: string;
  payload: TPayload | null;
  received_at: Date;
  consumed_at: Date | null;
}

export interface TimerRecord {
  run_id: string;
  wake_at: Date;
  kind: TimerKind;
  step_seq: number;
}

export interface RunTimeline {
  run: RunRecord;
  steps: StepRecord[];
  events: EventRecord[];
  timer: TimerRecord | null;
}

import { randomUUID } from "node:crypto";
import {
  EventTimeoutError,
  LeaseLostError,
  RunCancelledError,
  serializeError
} from "../errors.js";
import type {
  EventRecord,
  RunRecord,
  RunStatus,
  RunTimeline,
  SerializedError,
  StepKind,
  StepRecord,
  StepStatus,
  TimerKind,
  TimerRecord
} from "../types.js";
import type { DbAdapter, DbClient } from "./adapter.js";

function toDate(value: unknown): Date {
  if (value instanceof Date) return value;
  return new Date(value as string | number);
}

function toNullableDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  return toDate(value);
}

function parseJsonValue<T>(value: unknown): T {
  return value as T;
}

function toJsonParam(value: unknown): string {
  return JSON.stringify(value === undefined ? null : value);
}

function mapRunRow(row: Record<string, unknown>): RunRecord {
  return {
    id: row.id as string,
    workflow: row.workflow as string,
    status: row.status as RunStatus,
    input: parseJsonValue(row.input),
    output: row.output === null ? null : parseJsonValue(row.output),
    error:
      row.error === null ? null : parseJsonValue<SerializedError>(row.error),
    cancel_requested: Boolean(row.cancel_requested),
    lease_owner: (row.lease_owner as string | null) ?? null,
    lease_until: toNullableDate(row.lease_until),
    created_at: toDate(row.created_at),
    updated_at: toDate(row.updated_at),
    completed_at: toNullableDate(row.completed_at)
  };
}

function mapStepRow(row: Record<string, unknown>): StepRecord {
  return {
    run_id: row.run_id as string,
    seq: Number(row.seq),
    name: row.name as string,
    kind: row.kind as StepKind,
    status: row.status as StepStatus,
    attempt: Number(row.attempt),
    max_attempts: Number(row.max_attempts),
    idempotency_key: row.idempotency_key as string,
    result: row.result === null ? null : parseJsonValue(row.result),
    error:
      row.error === null ? null : parseJsonValue<SerializedError>(row.error),
    started_at: toDate(row.started_at),
    finished_at: toNullableDate(row.finished_at)
  };
}

function mapEventRow(row: Record<string, unknown>): EventRecord {
  return {
    id: row.id as string,
    run_id: row.run_id as string,
    key: row.key as string,
    payload: row.payload === null ? null : parseJsonValue(row.payload),
    received_at: toDate(row.received_at),
    consumed_at: toNullableDate(row.consumed_at)
  };
}

function mapTimerRow(row: Record<string, unknown>): TimerRecord {
  return {
    run_id: row.run_id as string,
    wake_at: toDate(row.wake_at),
    kind: row.kind as TimerKind,
    step_seq: Number(row.step_seq)
  };
}

export interface ListRunsFilter {
  status?: RunStatus;
  workflow?: string;
  limit?: number;
  offset?: number;
}

export class AnchorRepository {
  constructor(private readonly db: DbAdapter) {}

  async createRun<TInput>(
    workflow: string,
    input: TInput,
    now: Date,
    id: string = randomUUID()
  ): Promise<RunRecord<TInput>> {
    const res = await this.db.query(
      `INSERT INTO runs (id, workflow, status, input, created_at, updated_at)
       VALUES ($1, $2, 'pending', $3::jsonb, $4, $4)
       RETURNING *`,
      [id, workflow, toJsonParam(input), now]
    );
    return mapRunRow(res.rows[0]) as RunRecord<TInput>;
  }

  async getRun(runId: string): Promise<RunRecord | null> {
    const res = await this.db.query(`SELECT * FROM runs WHERE id = $1`, [
      runId
    ]);
    return res.rows[0] ? mapRunRow(res.rows[0]) : null;
  }

  async listRuns(filter: ListRunsFilter = {}): Promise<RunRecord[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter.status) {
      params.push(filter.status);
      conditions.push(`status = $${params.length}`);
    }
    if (filter.workflow) {
      params.push(filter.workflow);
      conditions.push(`workflow = $${params.length}`);
    }

    const whereClause =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filter.limit ?? 100, 1), 1000);
    const offset = Math.max(filter.offset ?? 0, 0);
    params.push(limit, offset);

    const res = await this.db.query(
      `SELECT * FROM runs
       ${whereClause}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    return res.rows.map(mapRunRow);
  }

  async getRunTimeline(runId: string): Promise<RunTimeline | null> {
    const run = await this.getRun(runId);
    if (!run) return null;

    const [stepsRes, eventsRes, timerRes] = await Promise.all([
      this.db.query(
        `SELECT * FROM steps WHERE run_id = $1 ORDER BY seq ASC`,
        [runId]
      ),
      this.db.query(
        `SELECT * FROM events WHERE run_id = $1 ORDER BY received_at ASC, id ASC`,
        [runId]
      ),
      this.db.query(`SELECT * FROM timers WHERE run_id = $1`, [runId])
    ]);

    return {
      run,
      steps: stepsRes.rows.map(mapStepRow),
      events: eventsRes.rows.map(mapEventRow),
      timer: timerRes.rows[0] ? mapTimerRow(timerRes.rows[0]) : null
    };
  }

  async getSteps(runId: string): Promise<StepRecord[]> {
    const res = await this.db.query(
      `SELECT * FROM steps WHERE run_id = $1 ORDER BY seq ASC`,
      [runId]
    );
    return res.rows.map(mapStepRow);
  }

  /**
   * Atomically claims the next runnable run using `SELECT ... FOR UPDATE SKIP LOCKED`.
   */
  async claimNextRun(
    workerId: string,
    now: Date,
    leaseDurationMs: number
  ): Promise<RunRecord | null> {
    const leaseUntil = new Date(now.getTime() + leaseDurationMs);
    const res = await this.db.query(
      `WITH candidate AS (
         SELECT id
         FROM runs
         WHERE
           (status = 'pending' AND (lease_until IS NULL OR lease_until <= $1))
           OR (status = 'running' AND lease_until IS NOT NULL AND lease_until <= $1)
           OR (
             status IN ('sleeping', 'retrying', 'waiting')
             AND (lease_until IS NULL OR lease_until <= $1)
             AND EXISTS (
               SELECT 1 FROM timers t WHERE t.run_id = runs.id AND t.wake_at <= $1
             )
           )
         ORDER BY created_at ASC, id ASC
         LIMIT 1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE runs
       SET
         status = 'running',
         lease_owner = $2,
         lease_until = $3,
         updated_at = $1
       FROM candidate
       WHERE runs.id = candidate.id
       RETURNING runs.*`,
      [now, workerId, leaseUntil]
    );
    return res.rows[0] ? mapRunRow(res.rows[0]) : null;
  }

  /**
   * Claims a specific run by ID if runnable (used by TestHarness / single-run drivers).
   */
  async claimRunById(
    runId: string,
    workerId: string,
    now: Date,
    leaseDurationMs: number
  ): Promise<RunRecord | null> {
    const leaseUntil = new Date(now.getTime() + leaseDurationMs);
    const res = await this.db.query(
      `WITH candidate AS (
         SELECT id
         FROM runs
         WHERE id = $4
           AND (
             (status = 'pending' AND (lease_until IS NULL OR lease_until <= $1))
             OR (status = 'running' AND lease_until IS NOT NULL AND lease_until <= $1)
             OR (
               status IN ('sleeping', 'retrying', 'waiting')
               AND (lease_until IS NULL OR lease_until <= $1)
               AND EXISTS (
                 SELECT 1 FROM timers t WHERE t.run_id = runs.id AND t.wake_at <= $1
               )
             )
           )
         FOR UPDATE SKIP LOCKED
       )
       UPDATE runs
       SET
         status = 'running',
         lease_owner = $2,
         lease_until = $3,
         updated_at = $1
       FROM candidate
       WHERE runs.id = candidate.id
       RETURNING runs.*`,
      [now, workerId, leaseUntil, runId]
    );
    return res.rows[0] ? mapRunRow(res.rows[0]) : null;
  }

  async renewLease(
    runId: string,
    workerId: string,
    now: Date,
    leaseDurationMs: number
  ): Promise<boolean> {
    const leaseUntil = new Date(now.getTime() + leaseDurationMs);
    const res = await this.db.query(
      `UPDATE runs
       SET lease_until = $3, updated_at = $4
       WHERE id = $1 AND lease_owner = $2 AND status = 'running'`,
      [runId, workerId, leaseUntil, now]
    );
    return res.rowCount > 0;
  }

  async isCancelRequested(runId: string): Promise<boolean> {
    const res = await this.db.query<{ cancel_requested: boolean; status: string }>(
      `SELECT cancel_requested, status FROM runs WHERE id = $1`,
      [runId]
    );
    if (!res.rows[0]) return false;
    return Boolean(res.rows[0].cancel_requested) || res.rows[0].status === "cancelled";
  }

  async startOrResumeStep(params: {
    runId: string;
    workerId: string;
    seq: number;
    name: string;
    kind: StepKind;
    attempt: number;
    maxAttempts: number;
    idempotencyKey: string;
    now: Date;
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.assertLeaseAndNotCancelled(tx, params.runId, params.workerId);
      await tx.query(`DELETE FROM timers WHERE run_id = $1`, [params.runId]);
      await tx.query(
        `INSERT INTO steps (
           run_id, seq, name, kind, status, attempt, max_attempts,
           idempotency_key, result, error, started_at, finished_at
         )
         VALUES ($1, $2, $3, $4, 'running', $5, $6, $7, NULL, NULL, $8, NULL)
         ON CONFLICT (run_id, seq) DO UPDATE
         SET
           status = 'running',
           attempt = EXCLUDED.attempt,
           max_attempts = EXCLUDED.max_attempts,
           error = NULL,
           finished_at = NULL`,
        [
          params.runId,
          params.seq,
          params.name,
          params.kind,
          params.attempt,
          params.maxAttempts,
          params.idempotencyKey,
          params.now
        ]
      );
    });
  }

  async completeStep(params: {
    runId: string;
    workerId: string;
    seq: number;
    result: unknown;
    now: Date;
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.assertLease(tx, params.runId, params.workerId);
      await tx.query(`DELETE FROM timers WHERE run_id = $1`, [params.runId]);
      await tx.query(
        `UPDATE steps
         SET status = 'completed', result = $3::jsonb, error = NULL, finished_at = $4
         WHERE run_id = $1 AND seq = $2`,
        [params.runId, params.seq, toJsonParam(params.result), params.now]
      );
    });
  }

  async scheduleStepRetry(params: {
    runId: string;
    workerId: string;
    seq: number;
    error: SerializedError;
    wakeAt: Date;
    now: Date;
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.assertLease(tx, params.runId, params.workerId);
      await tx.query(
        `UPDATE steps
         SET status = 'retrying', error = $3::jsonb
         WHERE run_id = $1 AND seq = $2`,
        [params.runId, params.seq, toJsonParam(params.error)]
      );
      await tx.query(
        `INSERT INTO timers (run_id, wake_at, kind, step_seq)
         VALUES ($1, $2, 'retry', $3)
         ON CONFLICT (run_id) DO UPDATE
         SET wake_at = EXCLUDED.wake_at, kind = EXCLUDED.kind, step_seq = EXCLUDED.step_seq`,
        [params.runId, params.wakeAt, params.seq]
      );
      await tx.query(
        `UPDATE runs
         SET status = 'retrying', lease_owner = NULL, lease_until = NULL, updated_at = $3
         WHERE id = $1 AND lease_owner = $2`,
        [params.runId, params.workerId, params.now]
      );
    });
  }

  async failStepPermanently(params: {
    runId: string;
    workerId: string;
    seq: number;
    error: SerializedError;
    now: Date;
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.assertLease(tx, params.runId, params.workerId);
      await tx.query(`DELETE FROM timers WHERE run_id = $1`, [params.runId]);
      await tx.query(
        `UPDATE steps
         SET status = 'failed', error = $3::jsonb, finished_at = $4
         WHERE run_id = $1 AND seq = $2`,
        [params.runId, params.seq, toJsonParam(params.error), params.now]
      );
    });
  }

  /**
   * Handles durable sleep: either completes immediately if wakeAt <= now,
   * or suspends the run with a timer until wakeAt.
   */
  async handleSleep(params: {
    runId: string;
    workerId: string;
    seq: number;
    name: string;
    idempotencyKey: string;
    durationMs: number;
    now: Date;
  }): Promise<{ completed: boolean }> {
    return this.db.transaction(async (tx) => {
      await this.assertLeaseAndNotCancelled(tx, params.runId, params.workerId);

      const existingRes = await tx.query(
        `SELECT * FROM steps WHERE run_id = $1 AND seq = $2`,
        [params.runId, params.seq]
      );
      const existing = existingRes.rows[0] ? mapStepRow(existingRes.rows[0]) : null;
      const startedAt = existing ? existing.started_at : params.now;
      const wakeAt = new Date(startedAt.getTime() + params.durationMs);

      if (params.now.getTime() >= wakeAt.getTime()) {
        await tx.query(`DELETE FROM timers WHERE run_id = $1`, [params.runId]);
        await tx.query(
          `INSERT INTO steps (
             run_id, seq, name, kind, status, attempt, max_attempts,
             idempotency_key, result, error, started_at, finished_at
           )
           VALUES ($1, $2, $3, 'sleep', 'completed', 1, 1, $4, $5::jsonb, NULL, $6, $7)
           ON CONFLICT (run_id, seq) DO UPDATE
           SET status = 'completed', result = EXCLUDED.result, finished_at = EXCLUDED.finished_at`,
          [
            params.runId,
            params.seq,
            params.name,
            params.idempotencyKey,
            toJsonParam({ sleptMs: params.durationMs }),
            startedAt,
            params.now
          ]
        );
        return { completed: true };
      }

      await tx.query(
        `INSERT INTO steps (
           run_id, seq, name, kind, status, attempt, max_attempts,
           idempotency_key, result, error, started_at, finished_at
         )
         VALUES ($1, $2, $3, 'sleep', 'sleeping', 1, 1, $4, NULL, NULL, $5, NULL)
         ON CONFLICT (run_id, seq) DO UPDATE
         SET status = 'sleeping'`,
        [params.runId, params.seq, params.name, params.idempotencyKey, startedAt]
      );
      await tx.query(
        `INSERT INTO timers (run_id, wake_at, kind, step_seq)
         VALUES ($1, $2, 'sleep', $3)
         ON CONFLICT (run_id) DO UPDATE
         SET wake_at = EXCLUDED.wake_at, kind = EXCLUDED.kind, step_seq = EXCLUDED.step_seq`,
        [params.runId, wakeAt, params.seq]
      );
      await tx.query(
        `UPDATE runs
         SET status = 'sleeping', lease_owner = NULL, lease_until = NULL, updated_at = $3
         WHERE id = $1 AND lease_owner = $2`,
        [params.runId, params.workerId, params.now]
      );
      return { completed: false };
    });
  }

  /**
   * Atomically checks for an unconsumed event or suspends waiting for it.
   * Row-locks `runs` to eliminate any race with `sendEvent`.
   */
  async handleWaitForEvent<T>(params: {
    runId: string;
    workerId: string;
    seq: number;
    key: string;
    idempotencyKey: string;
    timeoutMs?: number;
    now: Date;
  }): Promise<
    | { status: "consumed"; payload: T }
    | { status: "waiting" }
    | { status: "timed_out" }
  > {
    return this.db.transaction(async (tx) => {
      await this.assertLeaseAndNotCancelled(tx, params.runId, params.workerId);

      const existingStepRes = await tx.query(
        `SELECT * FROM steps WHERE run_id = $1 AND seq = $2`,
        [params.runId, params.seq]
      );
      const existingStep = existingStepRes.rows[0]
        ? mapStepRow(existingStepRes.rows[0])
        : null;
      const startedAt = existingStep ? existingStep.started_at : params.now;

      // 1. Check for pre-arrived or newly arrived unconsumed event
      const eventRes = await tx.query(
        `SELECT * FROM events
         WHERE run_id = $1 AND key = $2 AND consumed_at IS NULL
         ORDER BY received_at ASC, id ASC
         LIMIT 1
         FOR UPDATE`,
        [params.runId, params.key]
      );

      if (eventRes.rows[0]) {
        const event = mapEventRow(eventRes.rows[0]);
        await tx.query(
          `UPDATE events SET consumed_at = $2 WHERE id = $1`,
          [event.id, params.now]
        );
        await tx.query(`DELETE FROM timers WHERE run_id = $1`, [params.runId]);
        await tx.query(
          `INSERT INTO steps (
             run_id, seq, name, kind, status, attempt, max_attempts,
             idempotency_key, result, error, started_at, finished_at
           )
           VALUES ($1, $2, $3, 'wait_event', 'completed', 1, 1, $4, $5::jsonb, NULL, $6, $7)
           ON CONFLICT (run_id, seq) DO UPDATE
           SET status = 'completed', result = EXCLUDED.result, error = NULL, finished_at = EXCLUDED.finished_at`,
          [
            params.runId,
            params.seq,
            params.key,
            params.idempotencyKey,
            toJsonParam(event.payload),
            startedAt,
            params.now
          ]
        );
        return { status: "consumed", payload: event.payload as T };
      }

      // 2. Check timeout if configured
      if (params.timeoutMs !== undefined) {
        const deadline = new Date(startedAt.getTime() + params.timeoutMs);
        if (params.now.getTime() >= deadline.getTime()) {
          const timeoutErr = serializeError(new EventTimeoutError(params.key));
          await tx.query(`DELETE FROM timers WHERE run_id = $1`, [params.runId]);
          await tx.query(
            `INSERT INTO steps (
               run_id, seq, name, kind, status, attempt, max_attempts,
               idempotency_key, result, error, started_at, finished_at
             )
             VALUES ($1, $2, $3, 'wait_event', 'failed', 1, 1, $4, NULL, $5::jsonb, $6, $7)
             ON CONFLICT (run_id, seq) DO UPDATE
             SET status = 'failed', error = EXCLUDED.error, finished_at = EXCLUDED.finished_at`,
            [
              params.runId,
              params.seq,
              params.key,
              params.idempotencyKey,
              toJsonParam(timeoutErr),
              startedAt,
              params.now
            ]
          );
          return { status: "timed_out" };
        }

        // Suspend with timeout timer
        await tx.query(
          `INSERT INTO timers (run_id, wake_at, kind, step_seq)
           VALUES ($1, $2, 'event_timeout', $3)
           ON CONFLICT (run_id) DO UPDATE
           SET wake_at = EXCLUDED.wake_at, kind = EXCLUDED.kind, step_seq = EXCLUDED.step_seq`,
          [params.runId, deadline, params.seq]
        );
      }

      await tx.query(
        `INSERT INTO steps (
           run_id, seq, name, kind, status, attempt, max_attempts,
           idempotency_key, result, error, started_at, finished_at
         )
         VALUES ($1, $2, $3, 'wait_event', 'waiting_event', 1, 1, $4, NULL, NULL, $5, NULL)
         ON CONFLICT (run_id, seq) DO UPDATE
         SET status = 'waiting_event'`,
        [params.runId, params.seq, params.key, params.idempotencyKey, startedAt]
      );

      await tx.query(
        `UPDATE runs
         SET status = 'waiting', lease_owner = NULL, lease_until = NULL, updated_at = $3
         WHERE id = $1 AND lease_owner = $2`,
        [params.runId, params.workerId, params.now]
      );

      return { status: "waiting" };
    });
  }

  /**
   * Sends an external event to a run. If the run is currently waiting, wakes it up immediately.
   */
  async sendEvent<TPayload>(
    runId: string,
    key: string,
    payload: TPayload,
    now: Date,
    eventId: string = randomUUID()
  ): Promise<EventRecord<TPayload>> {
    return this.db.transaction(async (tx) => {
      const runRes = await tx.query(
        `SELECT * FROM runs WHERE id = $1 FOR UPDATE`,
        [runId]
      );
      if (!runRes.rows[0]) {
        throw new Error(`Run "${runId}" not found`);
      }

      const eventRes = await tx.query(
        `INSERT INTO events (id, run_id, key, payload, received_at)
         VALUES ($1, $2, $3, $4::jsonb, $5)
         RETURNING *`,
        [eventId, runId, key, toJsonParam(payload), now]
      );

      const run = mapRunRow(runRes.rows[0]);
      if (run.status === "waiting") {
        // Check if the waiting step matches this event key
        const stepRes = await tx.query(
          `SELECT name FROM steps WHERE run_id = $1 AND status = 'waiting_event' LIMIT 1`,
          [runId]
        );
        const waitingKey = stepRes.rows[0]?.name as string | undefined;
        if (!waitingKey || waitingKey === key) {
          await tx.query(`DELETE FROM timers WHERE run_id = $1`, [runId]);
          await tx.query(
            `UPDATE runs
             SET status = 'pending', lease_owner = NULL, lease_until = NULL, updated_at = $2
             WHERE id = $1`,
            [runId, now]
          );
        }
      }

      return mapEventRow(eventRes.rows[0]) as EventRecord<TPayload>;
    });
  }

  async completeRun(params: {
    runId: string;
    workerId: string;
    output: unknown;
    now: Date;
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.assertLeaseAndNotCancelled(tx, params.runId, params.workerId);
      await tx.query(`DELETE FROM timers WHERE run_id = $1`, [params.runId]);
      const res = await tx.query(
        `UPDATE runs
         SET status = 'completed',
             output = $3::jsonb,
             error = NULL,
             lease_owner = NULL,
             lease_until = NULL,
             updated_at = $4,
             completed_at = $4
         WHERE id = $1 AND lease_owner = $2 AND status = 'running'`,
        [params.runId, params.workerId, toJsonParam(params.output), params.now]
      );
      if (res.rowCount === 0) {
        throw new LeaseLostError(params.runId, params.workerId);
      }
    });
  }

  async failRun(params: {
    runId: string;
    workerId: string;
    error: SerializedError;
    now: Date;
  }): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.assertLease(tx, params.runId, params.workerId);
      await tx.query(`DELETE FROM timers WHERE run_id = $1`, [params.runId]);
      const res = await tx.query(
        `UPDATE runs
         SET status = 'failed',
             error = $3::jsonb,
             lease_owner = NULL,
             lease_until = NULL,
             updated_at = $4,
             completed_at = $4
         WHERE id = $1 AND lease_owner = $2 AND status = 'running'`,
        [params.runId, params.workerId, toJsonParam(params.error), params.now]
      );
      if (res.rowCount === 0) {
        throw new LeaseLostError(params.runId, params.workerId);
      }
    });
  }

  async markRunCancelledByWorker(params: {
    runId: string;
    workerId: string;
    now: Date;
    reason?: string;
  }): Promise<void> {
    const err = serializeError(new RunCancelledError(params.runId, params.reason));
    await this.db.transaction(async (tx) => {
      await this.assertLease(tx, params.runId, params.workerId);
      await tx.query(`DELETE FROM timers WHERE run_id = $1`, [params.runId]);
      await tx.query(
        `UPDATE steps
         SET status = 'cancelled', error = $2::jsonb, finished_at = $3
         WHERE run_id = $1 AND status IN ('running', 'retrying', 'sleeping', 'waiting_event')`,
        [params.runId, toJsonParam(err), params.now]
      );
      await tx.query(
        `UPDATE runs
         SET status = 'cancelled',
             cancel_requested = TRUE,
             error = $3::jsonb,
             lease_owner = NULL,
             lease_until = NULL,
             updated_at = $4,
             completed_at = $4
         WHERE id = $1 AND lease_owner = $2`,
        [params.runId, params.workerId, toJsonParam(err), params.now]
      );
    });
  }

  /**
   * Operator/client cancellation.
   * - If pending/sleeping/waiting/retrying: cancels immediately.
   * - If running: sets `cancel_requested = true` so the worker stops at the next step boundary.
   */
  async cancelRun(
    runId: string,
    now: Date,
    reason?: string
  ): Promise<RunRecord> {
    return this.db.transaction(async (tx) => {
      const res = await tx.query(
        `SELECT * FROM runs WHERE id = $1 FOR UPDATE`,
        [runId]
      );
      if (!res.rows[0]) {
        throw new Error(`Run "${runId}" not found`);
      }
      const run = mapRunRow(res.rows[0]);
      if (run.status === "completed" || run.status === "cancelled") {
        return run;
      }

      const err = serializeError(new RunCancelledError(runId, reason));

      if (run.status === "running") {
        const updated = await tx.query(
          `UPDATE runs
           SET cancel_requested = TRUE, updated_at = $2
           WHERE id = $1
           RETURNING *`,
          [runId, now]
        );
        return mapRunRow(updated.rows[0]);
      }

      await tx.query(`DELETE FROM timers WHERE run_id = $1`, [runId]);
      await tx.query(
        `UPDATE steps
         SET status = 'cancelled', error = $2::jsonb, finished_at = $3
         WHERE run_id = $1 AND status IN ('running', 'retrying', 'sleeping', 'waiting_event')`,
        [runId, toJsonParam(err), now]
      );
      const updated = await tx.query(
        `UPDATE runs
         SET status = 'cancelled',
             cancel_requested = TRUE,
             error = $2::jsonb,
             lease_owner = NULL,
             lease_until = NULL,
             updated_at = $3,
             completed_at = $3
         WHERE id = $1
         RETURNING *`,
        [runId, toJsonParam(err), now]
      );
      return mapRunRow(updated.rows[0]);
    });
  }

  /**
   * Operator retry for a failed or cancelled run:
   * Preserves all completed steps and deletes incomplete/failed steps so replay resumes from the failure point.
   */
  async retryRun(runId: string, now: Date): Promise<RunRecord> {
    return this.db.transaction(async (tx) => {
      const res = await tx.query(
        `SELECT * FROM runs WHERE id = $1 FOR UPDATE`,
        [runId]
      );
      if (!res.rows[0]) {
        throw new Error(`Run "${runId}" not found`);
      }
      const run = mapRunRow(res.rows[0]);
      if (run.status !== "failed" && run.status !== "cancelled") {
        throw new Error(
          `Only 'failed' or 'cancelled' runs can be retried (current status: ${run.status})`
        );
      }

      await tx.query(`DELETE FROM timers WHERE run_id = $1`, [runId]);
      await tx.query(
        `DELETE FROM steps WHERE run_id = $1 AND status != 'completed'`,
        [runId]
      );
      const updated = await tx.query(
        `UPDATE runs
         SET status = 'pending',
             cancel_requested = FALSE,
             error = NULL,
             output = NULL,
             lease_owner = NULL,
             lease_until = NULL,
             completed_at = NULL,
             updated_at = $2
         WHERE id = $1
         RETURNING *`,
        [runId, now]
      );
      return mapRunRow(updated.rows[0]);
    });
  }

  /**
   * Returns the earliest upcoming timer across all suspended runs (useful for TestHarness / smart polling).
   */
  async getNextTimerWakeAt(): Promise<Date | null> {
    const res = await this.db.query<{ wake_at: unknown }>(
      `SELECT MIN(wake_at) AS wake_at FROM timers`
    );
    return res.rows[0]?.wake_at ? toDate(res.rows[0].wake_at) : null;
  }

  private async assertLease(
    tx: DbClient,
    runId: string,
    workerId: string
  ): Promise<RunRecord> {
    const res = await tx.query(
      `SELECT * FROM runs WHERE id = $1 FOR UPDATE`,
      [runId]
    );
    if (!res.rows[0]) {
      throw new LeaseLostError(runId, workerId);
    }
    const run = mapRunRow(res.rows[0]);
    if (run.status !== "running" || run.lease_owner !== workerId) {
      throw new LeaseLostError(runId, workerId);
    }
    return run;
  }

  private async assertLeaseAndNotCancelled(
    tx: DbClient,
    runId: string,
    workerId: string
  ): Promise<RunRecord> {
    const run = await this.assertLease(tx, runId, workerId);
    if (run.cancel_requested) {
      throw new RunCancelledError(runId);
    }
    return run;
  }
}

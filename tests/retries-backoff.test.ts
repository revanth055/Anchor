import { describe, expect, it } from "vitest";
import { NonRetryableError } from "../src/errors.js";
import { TestHarness } from "../src/harness.js";
import { defineWorkflow } from "../src/workflow.js";

describe("Retries, exponential backoff, and step timeouts (FR5)", () => {
  it("records attempts/errors and follows configured exponential backoff schedule", async () => {
    const harness = await TestHarness.create();
    const attemptTimesMs: number[] = [];

    const wf = defineWorkflow("retry-backoff", async (ctx) => {
      return ctx.step(
        "flaky-api",
        (step) => {
          attemptTimesMs.push(harness.clock.nowMs());
          if (step.attempt < 4) {
            throw new Error(`boom-${step.attempt}`);
          }
          return { succeededOn: step.attempt };
        },
        {
          retries: 3,
          backoff: { initialMs: 100, multiplier: 2, maxMs: 1000, jitter: 0 }
        }
      );
    });

    harness.register(wf);
    const startMs = harness.clock.nowMs();
    const run = await harness.startRun(wf, {});
    const res = await harness.driveRun(run.id);

    expect(res.run.status).toBe("completed");
    expect(res.run.output).toEqual({ succeededOn: 4 });
    expect(res.timeline.steps[0].attempt).toBe(4);
    expect(res.timeline.steps[0].max_attempts).toBe(4);

    // Delays between attempts: +100ms, +200ms, +400ms
    const offsets = attemptTimesMs.map((t) => t - startMs);
    expect(offsets).toEqual([0, 100, 300, 700]);

    await harness.close();
  });

  it("stops retrying immediately on NonRetryableError and fails after exhausting retries", async () => {
    const harness = await TestHarness.create();
    let nonRetryCalls = 0;

    const nonRetryWf = defineWorkflow("non-retryable", async (ctx) => {
      return ctx.step(
        "bad-input",
        () => {
          nonRetryCalls++;
          throw new NonRetryableError("validation failed");
        },
        { retries: 5, backoff: { initialMs: 100 } }
      );
    });

    harness.register(nonRetryWf);
    const run1 = await harness.startRun(nonRetryWf, {});
    const res1 = await harness.driveRun(run1.id);
    expect(res1.run.status).toBe("failed");
    expect(nonRetryCalls).toBe(1);
    expect(res1.timeline.steps[0].error?.code).toBe("NON_RETRYABLE");

    // Exhausting retries records final attempt and error
    const exhaustWf = defineWorkflow("exhaust", async (ctx) => {
      return ctx.step(
        "always-fail",
        (s) => {
          throw new Error(`fail-${s.attempt}`);
        },
        { retries: 2, backoff: { initialMs: 50, multiplier: 2 } }
      );
    });

    harness.register(exhaustWf);
    const run2 = await harness.startRun(exhaustWf, {});
    const res2 = await harness.driveRun(run2.id);
    expect(res2.run.status).toBe("failed");
    expect(res2.timeline.steps[0].attempt).toBe(3);
    expect(res2.timeline.steps[0].error?.message).toBe("fail-3");

    await harness.close();
  });

  it("enforces per-step timeout and retries timed-out attempts", async () => {
    const harness = await TestHarness.create();
    let markAttempt1Started!: () => void;
    const attempt1Started = new Promise<void>((r) => {
      markAttempt1Started = r;
    });

    const timeoutWf = defineWorkflow("step-timeout", async (ctx) => {
      return ctx.step(
        "hung-call",
        async (step) => {
          if (step.attempt === 1) {
            markAttempt1Started();
            await harness.clock.sleep(5_000, step.signal);
            return "too-late";
          }
          return "recovered";
        },
        {
          timeout: "500ms",
          retries: 1,
          backoff: { initialMs: 100 }
        }
      );
    });

    harness.register(timeoutWf);
    const run = await harness.startRun(timeoutWf, {});
    const worker = harness.createWorker("w-timeout");

    // Run attempt 1 until it enters fn and blocks on 5s sleep, then advance clock 500ms to trigger step timeout
    const p1 = worker.runSpecificOnce(run.id);
    await attempt1Started;
    await harness.clock.advance(500);
    const r1 = await p1;
    expect(r1.claimed).toBe(true);
    if (r1.claimed) {
      expect(r1.outcome).toEqual({ status: "suspended", targetStatus: "retrying" });
    }

    // Advance 100ms backoff and finish attempt 2
    const res = await harness.driveRun(run.id, { worker });
    expect(res.run.status).toBe("completed");
    expect(res.run.output).toBe("recovered");

    await harness.close();
  });
});

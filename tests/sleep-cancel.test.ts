import { describe, expect, it } from "vitest";
import { TestHarness } from "../src/harness.js";
import { defineWorkflow } from "../src/workflow.js";

describe("Durable sleep, cancellation (FR7), and operator retry", () => {
  it("sleeps durably for 48 hours and wakes at the exact timestamp", async () => {
    const harness = await TestHarness.create();
    let beforeCount = 0;

    const wf = defineWorkflow("sleep-48h", async (ctx) => {
      await ctx.step("before", () => {
        beforeCount++;
        return "ok";
      });
      await ctx.sleep("48h");
      return ctx.step("after", () => "woke-up");
    });

    harness.register(wf);
    const run = await harness.startRun(wf, {});

    const suspended = await harness.driveRun(run.id, { advanceTimers: false });
    expect(suspended.run.status).toBe("sleeping");
    expect(suspended.timeline.timer?.kind).toBe("sleep");

    // 47h is not enough
    await harness.clock.advance(47 * 60 * 60 * 1000);
    const stillSleeping = await harness.driveRun(run.id, { advanceTimers: false });
    expect(stillSleeping.run.status).toBe("sleeping");

    // Remaining 1h wakes it
    await harness.clock.advance(1 * 60 * 60 * 1000);
    const done = await harness.driveRun(run.id, { advanceTimers: false });
    expect(done.run.status).toBe("completed");
    expect(done.run.output).toBe("woke-up");
    expect(beforeCount).toBe(1);

    await harness.close();
  });

  it("cancels a running workflow at the next step boundary (FR7)", async () => {
    const harness = await TestHarness.create();
    let step2Executed = false;
    let markStep1Entered!: () => void;
    const step1Entered = new Promise<void>((r) => {
      markStep1Entered = r;
    });
    let releaseStep1!: () => void;
    const step1Gate = new Promise<void>((r) => {
      releaseStep1 = r;
    });

    const wf = defineWorkflow("cancellable", async (ctx) => {
      await ctx.step("step-1", async () => {
        markStep1Entered();
        await step1Gate;
        return "s1-done";
      });
      await ctx.step("step-2", () => {
        step2Executed = true;
        return "s2-done";
      });
      return "finished";
    });

    harness.register(wf);
    const run = await harness.startRun(wf, {});
    const worker = harness.createWorker("w-cancel");

    const runningPromise = worker.runSpecificOnce(run.id);
    await step1Entered;

    // Operator cancels while step-1 is in flight
    const cancelPending = await harness.client.cancelRun(run.id, "operator stop");
    expect(cancelPending.cancel_requested).toBe(true);

    releaseStep1();
    const res = await runningPromise;
    expect(res.claimed).toBe(true);
    if (res.claimed) {
      expect(res.outcome.status).toBe("cancelled");
    }
    expect(step2Executed).toBe(false);

    const timeline = (await harness.client.getRunTimeline(run.id))!;
    expect(timeline.run.status).toBe("cancelled");
    expect(timeline.steps).toHaveLength(1);
    expect(timeline.steps[0].status).toBe("completed");

    await harness.close();
  });

  it("retries a failed run from the failed step without re-running completed steps", async () => {
    const harness = await TestHarness.create();
    let shouldFail = true;
    let s1Count = 0;

    const wf = defineWorkflow("operator-retry", async (ctx) => {
      const a = await ctx.step("step-1", () => {
        s1Count++;
        return 42;
      });
      const b = await ctx.step("step-2", () => {
        if (shouldFail) {
          throw new Error("downstream outage");
        }
        return a + 8;
      });
      return b;
    });

    harness.register(wf);
    const run = await harness.startRun(wf, {});
    const failed = await harness.driveRun(run.id);
    expect(failed.run.status).toBe("failed");
    expect(s1Count).toBe(1);

    // Fix downstream and operator-retry the run
    shouldFail = false;
    await harness.client.retryRun(run.id);
    const recovered = await harness.driveRun(run.id);

    expect(recovered.run.status).toBe("completed");
    expect(recovered.run.output).toBe(50);
    expect(s1Count).toBe(1); // step-1 was never re-executed!

    await harness.close();
  });
});

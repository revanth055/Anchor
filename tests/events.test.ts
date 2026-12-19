import { describe, expect, it } from "vitest";
import { EventTimeoutError } from "../src/errors.js";
import { TestHarness } from "../src/harness.js";
import { defineWorkflow } from "../src/workflow.js";

describe("Event waits (FR6)", () => {
  it("consumes an event that arrived before waitForEvent is reached", async () => {
    const harness = await TestHarness.create();

    const wf = defineWorkflow("early-event", async (ctx) => {
      await ctx.step("init", () => "ready");
      const approval = await ctx.waitForEvent<{ approved: boolean }>("approval", {
        timeout: "1d"
      });
      return { approval };
    });

    harness.register(wf);
    const run = await harness.startRun(wf, {});

    // Send event BEFORE the worker has even started running the workflow
    await harness.sendEvent(run.id, "approval", { approved: true });

    const res = await harness.driveRun(run.id, { advanceEventTimeouts: true });
    expect(res.run.status).toBe("completed");
    expect(res.run.output).toEqual({ approval: { approved: true } });
    expect(res.timeline.events[0].consumed_at).not.toBeNull();

    await harness.close();
  });

  it("suspends until an event arrives later and then resumes", async () => {
    const harness = await TestHarness.create();
    let initCount = 0;

    const wf = defineWorkflow("late-event", async (ctx) => {
      await ctx.step("init", () => {
        initCount++;
        return "ready";
      });
      const payload = await ctx.waitForEvent<{ code: string }>("otp", {
        timeout: "2h"
      });
      return payload;
    });

    harness.register(wf);
    const run = await harness.startRun(wf, {});

    const first = await harness.driveRun(run.id, { advanceTimers: false });
    expect(first.run.status).toBe("waiting");
    expect(initCount).toBe(1);

    await harness.clock.advance(30 * 60 * 1000);
    await harness.sendEvent(run.id, "otp", { code: "948201" });

    const second = await harness.driveRun(run.id);
    expect(second.run.status).toBe("completed");
    expect(second.run.output).toEqual({ code: "948201" });
    expect(initCount).toBe(1);

    await harness.close();
  });

  it("fails with EventTimeoutError when timeout elapses before event arrives", async () => {
    const harness = await TestHarness.create();

    const wf = defineWorkflow("timeout-event", async (ctx) => {
      return ctx.waitForEvent("never-arrives", { timeout: "1h" });
    });

    harness.register(wf);
    const run = await harness.startRun(wf, {});

    const res = await harness.driveRun(run.id, { advanceEventTimeouts: true });
    expect(res.run.status).toBe("failed");
    expect(res.run.error?.code).toBe("EVENT_TIMEOUT");
    expect(res.timeline.steps[0].status).toBe("failed");
    expect(res.timeline.steps[0].error?.message).toBe(
      new EventTimeoutError("never-arrives").message
    );

    await harness.close();
  });
});

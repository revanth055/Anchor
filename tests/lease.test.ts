import { describe, expect, it } from "vitest";
import { TestHarness } from "../src/harness.js";
import { defineWorkflow } from "../src/workflow.js";

describe("Worker leases and heartbeats (FR3)", () => {
  it("transfers lease to another worker when the original worker stops heartbeating", async () => {
    const harness = await TestHarness.create({ leaseDurationMs: 5_000 });

    let releaseStep!: () => void;
    const stepStarted = new Promise<void>((resolve) => {
      // resolved inside step
      void resolve;
    });
    let markStarted!: () => void;
    const startedPromise = new Promise<void>((r) => {
      markStarted = r;
    });
    const gate = new Promise<void>((r) => {
      releaseStep = r;
    });
    void stepStarted;

    let invocations = 0;
    const slowWf = defineWorkflow("slow-step", async (ctx) => {
      const val = await ctx.step("long-work", async (step) => {
        invocations++;
        if (invocations === 1) {
          markStarted();
          await gate;
          // By the time worker 1 finishes, its lease was stolen
          return `stale:${step.attempt}`;
        }
        return `fresh:${step.attempt}`;
      });
      return val;
    });

    harness.register(slowWf);
    const run = await harness.startRun(slowWf, {});

    // Worker 1 has heartbeat disabled (simulates frozen/dead heartbeat)
    const worker1 = harness.createWorker("worker-stale", {
      disableHeartbeat: true,
      leaseDurationMs: 5_000
    });
    const worker2 = harness.createWorker("worker-takeover", {
      disableHeartbeat: true,
      leaseDurationMs: 5_000
    });

    const p1 = worker1.runSpecificOnce(run.id);
    await startedPromise;

    // While worker 1 is stuck, worker 2 cannot steal an active lease
    const premature = await worker2.runSpecificOnce(run.id);
    expect(premature.claimed).toBe(false);

    // Advance fake clock past worker 1's lease_until
    await harness.clock.advance(6_000);

    // Now worker 2 steals the expired lease and completes the workflow
    const takeover = await worker2.runSpecificOnce(run.id);
    expect(takeover.claimed).toBe(true);
    if (takeover.claimed) {
      expect(takeover.outcome).toEqual({ status: "completed", output: "fresh:1" });
    }

    // Unblock worker 1; its stale commit must fail fencing and NOT overwrite worker 2's completed result
    releaseStep();
    const res1 = await p1;
    expect(res1.claimed).toBe(true);
    if (res1.claimed) {
      expect(res1.outcome.status).toBe("lease_lost");
    }

    const finalRun = await harness.client.getRun(run.id);
    expect(finalRun?.status).toBe("completed");
    expect(finalRun?.output).toBe("fresh:1");

    await harness.close();
  });

  it("keeps lease alive when heartbeating regularly", async () => {
    const harness = await TestHarness.create({ leaseDurationMs: 2_000 });

    const wf = defineWorkflow("heartbeat-wf", async (ctx) => {
      return ctx.step("work", async () => {
        // Advance clock past original 2s lease in steps while heartbeating
        await harness.clock.advance(1_000);
        await harness.clock.advance(1_000);
        await harness.clock.advance(1_000);
        return "heartbeat-ok";
      });
    });

    harness.register(wf);
    const run = await harness.startRun(wf, {});

    // Enable real heartbeating driven by FakeClock
    const worker1 = harness.createWorker("worker-hb", {
      disableHeartbeat: false,
      leaseDurationMs: 2_000
    });
    const res = await worker1.runSpecificOnce(run.id);
    expect(res.claimed).toBe(true);
    if (res.claimed) {
      expect(res.outcome).toEqual({ status: "completed", output: "heartbeat-ok" });
    }

    await harness.close();
  });
});

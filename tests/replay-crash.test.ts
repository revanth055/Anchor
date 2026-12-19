import { describe, expect, it } from "vitest";
import { AnchorClient } from "../src/client.js";
import { FakeClock } from "../src/clock.js";
import { runMigrations } from "../src/db/migrate.js";
import { PGliteAdapter } from "../src/db/pglite.js";
import { AnchorRepository } from "../src/db/repository.js";
import { AnchorWorker } from "../src/engine/worker.js";
import { TestHarness } from "../src/harness.js";
import { ConsoleStructuredLogger } from "../src/logger.js";
import { defineWorkflow, WorkflowRegistry } from "../src/workflow.js";

describe("Crash recovery and step memoization (FR1)", () => {
  it("resumes after worker kill during step 3 of 5 without re-executing steps 1 and 2", async () => {
    const harness = await TestHarness.create({ leaseDurationMs: 5_000 });
    const counts: Record<string, number> = { s1: 0, s2: 0, s3: 0, s4: 0, s5: 0 };
    const seenKeys: Record<string, string[]> = { s3: [] };

    const fiveStepWf = defineWorkflow<{ val: number }, unknown>(
      "five-steps",
      async (ctx, input) => {
        const a = await ctx.step("step-1", () => {
          counts.s1++;
          return input.val + 1;
        });
        const b = await ctx.step("step-2", () => {
          counts.s2++;
          return a * 2;
        });
        const c = await ctx.step("step-3", (step) => {
          counts.s3++;
          seenKeys.s3.push(step.idempotencyKey);
          return b + 10;
        });
        const d = await ctx.step("step-4", () => {
          counts.s4++;
          return c * 3;
        });
        const e = await ctx.step("step-5", () => {
          counts.s5++;
          return d - 1;
        });
        return { a, b, c, d, e };
      }
    );

    harness.register(fiveStepWf);
    const run = await harness.startRun(fiveStepWf, { val: 5 });

    // Worker 1 crashes right before step 3 commits (after step 3 fn executed, simulating SIGKILL mid-step 3)
    const worker1 = harness.createWorker("worker-1", {
      crashHooks: {
        shouldCrashBeforeCommit: ({ stepName }) => stepName === "step-3"
      }
    });

    const firstPass = await harness.driveRun(run.id, { worker: worker1 });
    expect(firstPass.crashed).toBe(true);
    expect(counts).toEqual({ s1: 1, s2: 1, s3: 1, s4: 0, s5: 0 });
    expect(firstPass.run.status).toBe("running");
    expect(firstPass.run.lease_owner).toBe("worker-1");

    // Advance fake clock past worker-1's 5s lease
    await harness.clock.advance(6_000);

    // Worker 2 takes over and finishes the run
    const worker2 = harness.createWorker("worker-2");
    const secondPass = await harness.driveRun(run.id, { worker: worker2 });

    expect(secondPass.crashed).toBe(false);
    expect(secondPass.run.status).toBe("completed");
    expect(secondPass.run.output).toEqual({
      a: 6,
      b: 12,
      c: 22,
      d: 66,
      e: 65
    });

    // Steps 1 & 2 never executed again; step 3 re-executed with the exact same idempotency key
    expect(counts).toEqual({ s1: 1, s2: 1, s3: 2, s4: 1, s5: 1 });
    expect(seenKeys.s3).toHaveLength(2);
    expect(seenKeys.s3[0]).toBe(seenKeys.s3[1]);

    await harness.close();
  });

  it("emits structured logs containing runId and stepName on every line", async () => {
    const db = new PGliteAdapter();
    await runMigrations(db);
    const logs: Array<Record<string, unknown>> = [];
    const logger = new ConsoleStructuredLogger({
      level: "info",
      sink: (entry) => logs.push(entry)
    });
    const clock = new FakeClock();
    const repository = new AnchorRepository(db);
    const wf = defineWorkflow("log-check", async (ctx) => {
      return ctx.step("only-step", () => "ok");
    });
    const registry = new WorkflowRegistry().register(wf);
    const client = new AnchorClient(repository, clock);
    const worker = new AnchorWorker({
      workerId: "w-log",
      registry,
      repository,
      clock,
      logger,
      disableHeartbeat: true
    });

    const run = await client.startRun(wf, {});
    await worker.runSpecificOnce(run.id);

    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) {
      expect(line).toHaveProperty("runId", run.id);
      expect(line).toHaveProperty("stepName");
    }
    expect(logs.some((l) => l.stepName === "only-step")).toBe(true);
    await db.close();
  });
});

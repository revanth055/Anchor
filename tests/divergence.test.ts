import { describe, expect, it } from "vitest";
import { AnchorClient } from "../src/client.js";
import { FakeClock } from "../src/clock.js";
import { runMigrations } from "../src/db/migrate.js";
import { PGliteAdapter } from "../src/db/pglite.js";
import { AnchorRepository } from "../src/db/repository.js";
import { AnchorWorker } from "../src/engine/worker.js";
import { DivergenceError } from "../src/errors.js";
import { ConsoleStructuredLogger } from "../src/logger.js";
import { defineWorkflow, WorkflowRegistry } from "../src/workflow.js";

describe("Replay divergence detection (FR4)", () => {
  it("fails with a clear DivergenceError when step sequence changes mid-run", async () => {
    const db = new PGliteAdapter();
    await runMigrations(db);
    const clock = new FakeClock();
    const repository = new AnchorRepository(db);
    const client = new AnchorClient(repository, clock);
    const logger = new ConsoleStructuredLogger({ level: "silent" });

    // Version 1 of workflow runs step-1 then sleeps
    const wfV1 = defineWorkflow("deploy", async (ctx) => {
      await ctx.step("build", () => "built");
      await ctx.sleep("1h", "wait-window");
      await ctx.step("ship", () => "shipped");
      return "v1";
    });

    const registryV1 = new WorkflowRegistry().register(wfV1);
    const workerV1 = new AnchorWorker({
      workerId: "w-v1",
      registry: registryV1,
      repository,
      clock,
      logger,
      disableHeartbeat: true
    });

    const run = await client.startRun("deploy", {});
    const first = await workerV1.runSpecificOnce(run.id);
    expect(first.claimed).toBe(true);
    if (first.claimed) {
      expect(first.outcome).toEqual({ status: "suspended", targetStatus: "sleeping" });
    }

    // Advance past sleep
    await clock.advance(60 * 60 * 1000);

    // Version 2 changes the first step name ("compile" instead of "build")
    const wfV2 = defineWorkflow("deploy", async (ctx) => {
      await ctx.step("compile", () => "compiled");
      await ctx.sleep("1h", "wait-window");
      await ctx.step("ship", () => "shipped");
      return "v2";
    });

    const registryV2 = new WorkflowRegistry().register(wfV2);
    const workerV2 = new AnchorWorker({
      workerId: "w-v2",
      registry: registryV2,
      repository,
      clock,
      logger,
      disableHeartbeat: true
    });

    const second = await workerV2.runSpecificOnce(run.id);
    expect(second.claimed).toBe(true);
    if (second.claimed) {
      expect(second.outcome.status).toBe("failed");
      if (second.outcome.status === "failed") {
        expect(second.outcome.error).toBeInstanceOf(DivergenceError);
        expect((second.outcome.error as Error).message).toContain("build");
        expect((second.outcome.error as Error).message).toContain("compile");
      }
    }

    const savedRun = await client.getRun(run.id);
    expect(savedRun?.status).toBe("failed");
    expect(savedRun?.error?.code).toBe("REPLAY_DIVERGENCE");

    await db.close();
  });

  it("fails with DivergenceError if workflow returns early before consuming completed history", async () => {
    const db = new PGliteAdapter();
    await runMigrations(db);
    const clock = new FakeClock();
    const repository = new AnchorRepository(db);
    const client = new AnchorClient(repository, clock);
    const logger = new ConsoleStructuredLogger({ level: "silent" });

    const wfV1 = defineWorkflow("early-return", async (ctx) => {
      await ctx.step("s0", () => "zero");
      await ctx.step("s1", () => "one");
      await ctx.sleep("10m");
      return "done";
    });

    const worker1 = new AnchorWorker({
      registry: new WorkflowRegistry().register(wfV1),
      repository,
      clock,
      logger,
      disableHeartbeat: true
    });

    const run = await client.startRun("early-return", {});
    await worker1.runSpecificOnce(run.id);
    await clock.advance(10 * 60 * 1000);

    // V2 drops s1 and sleep and returns immediately after s0
    const wfV2 = defineWorkflow("early-return", async (ctx) => {
      await ctx.step("s0", () => "zero");
      return "done-early";
    });

    const worker2 = new AnchorWorker({
      registry: new WorkflowRegistry().register(wfV2),
      repository,
      clock,
      logger,
      disableHeartbeat: true
    });

    const res = await worker2.runSpecificOnce(run.id);
    expect(res.claimed).toBe(true);
    if (res.claimed) {
      expect(res.outcome.status).toBe("failed");
      if (res.outcome.status === "failed") {
        expect(res.outcome.error).toBeInstanceOf(DivergenceError);
      }
    }

    await db.close();
  });
});

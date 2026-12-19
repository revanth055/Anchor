import { describe, expect, it } from "vitest";
import { AnchorClient } from "../src/client.js";
import { SystemClock } from "../src/clock.js";
import { runMigrations } from "../src/db/migrate.js";
import { PGliteAdapter } from "../src/db/pglite.js";
import { AnchorRepository } from "../src/db/repository.js";
import { AnchorWorker } from "../src/engine/worker.js";
import { ConsoleStructuredLogger } from "../src/logger.js";
import { defineWorkflow, WorkflowRegistry } from "../src/workflow.js";

describe("Concurrency and SKIP LOCKED claims (FR2)", () => {
  it("runs 1,000 workflows across 10 concurrent workers with each step executing exactly once", async () => {
    const db = new PGliteAdapter();
    await runMigrations(db);
    const clock = new SystemClock();
    const repository = new AnchorRepository(db);
    const client = new AnchorClient(repository, clock);
    const logger = new ConsoleStructuredLogger({ level: "silent" });

    const stepCounts = new Map<string, number>();

    const wf = defineWorkflow<{ idx: number }, { idx: number; done: boolean }>(
      "concurrent-wf",
      async (ctx, input) => {
        const s1 = await ctx.step("step-a", () => {
          const key = `${ctx.runId}:step-a`;
          stepCounts.set(key, (stepCounts.get(key) ?? 0) + 1);
          return input.idx * 2;
        });
        await ctx.step("step-b", () => {
          const key = `${ctx.runId}:step-b`;
          stepCounts.set(key, (stepCounts.get(key) ?? 0) + 1);
          return s1 + 1;
        });
        return { idx: input.idx, done: true };
      }
    );

    const registry = new WorkflowRegistry().register(wf);

    const totalRuns = 1000;
    const batchSize = 100;
    for (let start = 0; start < totalRuns; start += batchSize) {
      await Promise.all(
        Array.from({ length: batchSize }, (_, offset) =>
          client.startRun(wf, { idx: start + offset })
        )
      );
    }

    // 10 workers pulling concurrently via SELECT ... FOR UPDATE SKIP LOCKED
    const workers = Array.from({ length: 10 }, (_, i) =>
      new AnchorWorker({
        workerId: `worker-${i}`,
        registry,
        repository,
        clock,
        logger,
        leaseDurationMs: 30_000,
        pollIntervalMs: 5,
        disableHeartbeat: true
      })
    );

    await Promise.all(
      workers.map(async (w) => {
        while (true) {
          const res = await w.runOnce();
          if (!res.claimed) break;
        }
      })
    );

    const runs = await client.listRuns({ limit: 1000 });
    expect(runs).toHaveLength(totalRuns);
    expect(runs.every((r) => r.status === "completed")).toBe(true);

    // Every step across all 1,000 runs ran exactly once
    expect(stepCounts.size).toBe(totalRuns * 2);
    for (const count of stepCounts.values()) {
      expect(count).toBe(1);
    }

    // Verify DB step rows count = 2000 and all completed with attempt=1
    const dbCount = await db.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM steps WHERE status = 'completed' AND attempt = 1`
    );
    expect(Number(dbCount.rows[0].cnt)).toBe(totalRuns * 2);

    await db.close();
  }, 60_000);
});

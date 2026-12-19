import { AnchorClient } from "./client.js";
import { FakeClock, SystemClock } from "./clock.js";
import type { DbAdapter } from "./db/adapter.js";
import { runMigrations } from "./db/migrate.js";
import { PgAdapter } from "./db/pg.js";
import { PGliteAdapter } from "./db/pglite.js";
import { AnchorRepository } from "./db/repository.js";
import { AnchorWorker } from "./engine/worker.js";
import { ConsoleStructuredLogger } from "./logger.js";
import { startDashboardServer } from "./server/api.js";
import { defineWorkflow, WorkflowRegistry } from "./workflow.js";
import { createBuiltinRegistry } from "./workflows/index.js";

function createDb(): { db: DbAdapter; kind: string } {
  const databaseUrl = process.env.DATABASE_URL;
  if (databaseUrl) {
    return { db: new PgAdapter(databaseUrl), kind: "postgres" };
  }
  const dataDir = process.env.ANCHOR_DATA_DIR || ".anchor-data";
  return { db: new PGliteAdapter(dataDir), kind: `pglite (${dataDir})` };
}

async function cmdMigrate() {
  const { db, kind } = createDb();
  try {
    await runMigrations(db);
    console.log(`Migrations applied successfully on ${kind}.`);
  } finally {
    await db.close();
  }
}

async function cmdWorker() {
  const { db, kind } = createDb();
  await runMigrations(db);
  const repository = new AnchorRepository(db);
  const registry = createBuiltinRegistry();
  const logger = new ConsoleStructuredLogger({ level: "info" });
  const worker = new AnchorWorker({
    registry,
    repository,
    logger,
    concurrency: Number(process.env.ANCHOR_CONCURRENCY ?? 4),
    leaseDurationMs: 10_000,
    pollIntervalMs: 100
  });

  console.log(`Anchor worker started on ${kind}. Workflows: ${registry.listNames().join(", ")}`);
  worker.start();

  const shutdown = async () => {
    await worker.stop();
    await db.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function cmdDashboard() {
  const { db, kind } = createDb();
  await runMigrations(db);
  const repository = new AnchorRepository(db);
  const registry = createBuiltinRegistry();
  const client = new AnchorClient(repository);
  const logger = new ConsoleStructuredLogger({ level: "info" });

  const worker = new AnchorWorker({
    workerId: "dashboard-worker",
    registry,
    repository,
    logger,
    concurrency: 4,
    leaseDurationMs: 10_000,
    pollIntervalMs: 100
  });
  worker.start();

  const port = Number(process.env.PORT ?? 3100);
  const { url, close } = await startDashboardServer({ client, registry, port });
  console.log(`Anchor Operator Dashboard listening at ${url} (db: ${kind})`);
  console.log(`Registered workflows: ${registry.listNames().join(", ")}`);

  const shutdown = async () => {
    await worker.stop();
    await close();
    await db.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function cmdStart(args: string[]) {
  const [workflowName, rawInput] = args;
  if (!workflowName) {
    throw new Error("Usage: anchor start <workflow> [jsonInput]");
  }
  const input = rawInput ? JSON.parse(rawInput) : {};
  const { db } = createDb();
  try {
    await runMigrations(db);
    const client = new AnchorClient(new AnchorRepository(db));
    const run = await client.startRun(workflowName, input);
    console.log(JSON.stringify(run, null, 2));
  } finally {
    await db.close();
  }
}

async function cmdEvent(args: string[]) {
  const [runId, key, rawPayload] = args;
  if (!runId || !key) {
    throw new Error("Usage: anchor event <runId> <key> [jsonPayload]");
  }
  const payload = rawPayload ? JSON.parse(rawPayload) : null;
  const { db } = createDb();
  try {
    await runMigrations(db);
    const client = new AnchorClient(new AnchorRepository(db));
    const event = await client.sendEvent(runId, key, payload);
    console.log(JSON.stringify(event, null, 2));
  } finally {
    await db.close();
  }
}

/**
 * Live end-to-end crash-recovery + durable sleep + human-approval demo.
 */
async function cmdDemo() {
  const db = new PGliteAdapter();
  await runMigrations(db);
  const clock = new FakeClock();
  const repository = new AnchorRepository(db);
  const client = new AnchorClient(repository, clock);
  const logger = new ConsoleStructuredLogger({ level: "info" });

  const executionCounts = new Map<string, number>();
  const bump = (step: string) =>
    executionCounts.set(step, (executionCounts.get(step) ?? 0) + 1);

  const demoOrderWorkflow = defineWorkflow<{ orderId: string; amount: number }, unknown>(
    "order-demo",
    async (ctx, input) => {
      const validated = await ctx.step("validate-order", async () => {
        bump("validate-order");
        return { ok: true, orderId: input.orderId };
      });

      const charged = await ctx.step(
        "charge-card",
        async (step) => {
          bump("charge-card");
          return {
            txId: `tx_${input.orderId}`,
            idempotencyKey: step.idempotencyKey,
            amount: input.amount
          };
        },
        { retries: 3 }
      );

      const fraud = await ctx.step("fraud-check", async () => {
        bump("fraud-check");
        return { risk: "low" };
      });

      await ctx.sleep("48h", "cooling-off-48h");

      const approval = await ctx.waitForEvent<{ approvedBy: string }>(
        "approval",
        { timeout: "7d" }
      );

      const fulfilled = await ctx.step("fulfill-order", async (step) => {
        bump("fulfill-order");
        return {
          status: "fulfilled",
          txId: charged.txId,
          approvedBy: approval.approvedBy,
          idempotencyKey: step.idempotencyKey
        };
      });

      return { validated, charged, fraud, approval, fulfilled };
    }
  );

  const registry = new WorkflowRegistry().register(demoOrderWorkflow);

  console.log("\n=== Anchor Live Demo: Crash Recovery + 48h Sleep + Human Approval ===\n");
  const run = await client.startRun(demoOrderWorkflow, {
    orderId: "ord-demo-1",
    amount: 12900
  });
  console.log(`1. Started run: ${run.id}\n`);

  // Worker 1 crashes mid-step 3 ("fraud-check")
  const worker1 = new AnchorWorker({
    workerId: "worker-alpha",
    registry,
    repository,
    clock,
    logger,
    leaseDurationMs: 5_000,
    disableHeartbeat: true,
    crashHooks: {
      shouldCrashBeforeStep: ({ stepName }) => stepName === "fraud-check"
    }
  });

  console.log("2. Worker alpha executing (will crash during step 3: fraud-check)...");
  const crashRes = await worker1.runSpecificOnce(run.id);
  console.log(`   -> Worker alpha outcome: ${crashRes.claimed ? crashRes.outcome.status : "not claimed"}`);
  console.log(`   -> Execution counts so far:`, Object.fromEntries(executionCounts));

  // Advance clock past worker-alpha's 5s lease expiry
  console.log("\n3. Advancing clock 6s past worker-alpha's lease expiry...");
  await clock.advance(6_000);

  // Worker 2 takes over
  const worker2 = new AnchorWorker({
    workerId: "worker-beta",
    registry,
    repository,
    clock,
    logger,
    leaseDurationMs: 5_000,
    disableHeartbeat: true
  });

  console.log("4. Worker beta resuming run...");
  const res2 = await worker2.runSpecificOnce(run.id);
  console.log(`   -> Worker beta outcome: ${res2.claimed ? JSON.stringify(res2.outcome) : "none"}`);
  console.log(`   -> Execution counts (validate-order & charge-card stayed at 1!):`, Object.fromEntries(executionCounts));

  console.log("\n5. Advancing clock 48 hours to wake durable sleep...");
  await clock.advance(48 * 60 * 60 * 1000);
  const res3 = await worker2.runSpecificOnce(run.id);
  console.log(`   -> Worker beta outcome (now waiting for approval): ${res3.claimed ? JSON.stringify(res3.outcome) : "none"}`);

  console.log("\n6. Sending human approval event...");
  await client.sendEvent(run.id, "approval", { approvedBy: "alice@anchor.dev" });
  const res4 = await worker2.runSpecificOnce(run.id);
  console.log(`   -> Worker beta final outcome: ${res4.claimed ? res4.outcome.status : "none"}`);

  const timeline = (await client.getRunTimeline(run.id))!;
  console.log("\n7. Final Run Status:", timeline.run.status);
  console.log("   Final Output:", JSON.stringify(timeline.run.output, null, 2));
  console.log("   Step Execution Counts:", Object.fromEntries(executionCounts));
  console.log("\n   Timeline:");
  for (const s of timeline.steps) {
    console.log(
      `   - #${s.seq} [${s.kind}] ${s.name}: ${s.status} (attempt ${s.attempt}/${s.max_attempts}, key=${s.idempotency_key})`
    );
  }

  await db.close();
}

async function main() {
  const [, , cmd, ...args] = process.argv;
  switch (cmd) {
    case "migrate":
      await cmdMigrate();
      break;
    case "worker":
      await cmdWorker();
      break;
    case "dashboard":
      await cmdDashboard();
      break;
    case "start":
      await cmdStart(args);
      break;
    case "event":
      await cmdEvent(args);
      break;
    case "demo":
      await cmdDemo();
      break;
    default:
      console.log(
        [
          "Anchor CLI",
          "Commands:",
          "  migrate                    Apply database migrations",
          "  worker                     Start a background worker",
          "  dashboard                  Start Operator Dashboard + worker",
          "  start <wf> [json]          Start a workflow run",
          "  event <runId> <key> [json] Send an event to a run",
          "  demo                       Run live crash-recovery + sleep + event demo"
        ].join("\n")
      );
      break;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

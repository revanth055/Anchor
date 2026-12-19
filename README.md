# Anchor

**[Dashboard preview](https://revanth055.github.io/Anchor/)**: a read-only build of the Operator Dashboard running on runs recorded from a real Anchor runtime. Clone the repo and run `npm run dashboard` to start, retry and cancel runs yourself.

A durable runtime for multi-step TypeScript workflows that checkpoints each step in PostgreSQL, resumes after worker crashes, retries with exponential backoff, and pauses for durable sleeps and human/external events.

## Features

- **TypeScript Workflow API (`defineWorkflow`)**: Write linear `async/await` workflows with `ctx.step`, `ctx.sleep`, and `ctx.waitForEvent`.
- **PostgreSQL Checkpointing**: Run state, step results, external events, and timers are persisted in `runs`, `steps`, `events`, and `timers`.
- **Zero-Duplicate Concurrency**: Workers claim runnable runs atomically with `SELECT ... FOR UPDATE SKIP LOCKED`, bounded leases, heartbeats, and lease-fenced commits.
- **Crash Recovery & Replay Divergence Detection**: Completed steps are memoized; crashed runs resume on another worker without re-running completed steps; history mismatches fail cleanly with `DivergenceError`.
- **Retries, Backoff & Timeouts**: Configurable per-step retry limits, exponential backoff with jitter, `NonRetryableError`, and per-step execution timeouts.
- **Human-in-the-Loop Events & Cancellation**: `waitForEvent` supports both events arriving before the wait and events arriving later (with timeouts). Operators can cancel running workflows at the next step boundary or retry failed runs.
- **Operator Dashboard & Test Harness**: Built-in HTTP UI (`src/server/api.ts` serves the React app in `web/`) for inspecting step timelines, sending events, retrying/cancelling runs, plus a deterministic `TestHarness` with `FakeClock` and crash injection.

## Core Guarantee

Anchor guarantees **at-least-once step execution**, with **exactly-once side effects when downstream services honor `step.idempotencyKey`**. See [docs/GUARANTEES.md](docs/GUARANTEES.md) for the full execution and determinism contract.

## Quick Start

```bash
npm install
npm --prefix web install
npm run build
npm test
```

`npm run build` compiles the runtime and builds the Operator Dashboard, a React app in `web/` (Vite, Tailwind, shadcn), into `dist/dashboard`. While working on the UI, `npm run dev:web` serves it with hot reload and proxies `/api` to a running dashboard on port 3100.

### Run the Live Crash-Recovery Demo

```bash
npm run demo
```

This runs an end-to-end `order-demo` workflow where Worker 1 crashes mid-step 3, its lease expires, Worker 2 resumes without re-executing steps 1 and 2, advances through a 48h durable sleep, receives a human approval event, and completes.

### Run the Operator Dashboard + Worker

Without `DATABASE_URL`, Anchor uses embedded PGlite persisted under `.anchor-data`:

```bash
npm run dashboard
# Open http://127.0.0.1:3100
```

With PostgreSQL (local Docker or Neon):

```bash
docker compose up -d
# PowerShell:
$env:DATABASE_URL="postgres://anchor:anchor@localhost:5432/anchor"
npm run migrate
npm run dashboard
```

## Included Workflows

All example workflows live in `src/workflows/` and are registered automatically by the CLI and dashboard:

1. `order` (`src/workflows/order.ts`): Validate order -> charge payment with `idempotencyKey` & retries -> durable cooling-off sleep -> `waitForEvent("approval")` -> fulfill order.
2. `onboarding` (`src/workflows/onboarding.ts`): Create account -> send welcome email -> sleep -> `waitForEvent("email_verified")` -> provision workspace.
3. `data-sync` (`src/workflows/data-sync.ts`): Plan sync -> loop over batches with per-batch checkpoints & retries -> finalize sync.
4. `approval-payout` (`src/workflows/approval-payout.ts`): Risk score check -> conditional `waitForEvent("manager_approval")` above threshold -> execute payout -> notify.

## Example Usage

```ts
import {
  AnchorClient,
  AnchorWorker,
  PGliteAdapter,
  AnchorRepository,
  WorkflowRegistry,
  defineWorkflow,
  runMigrations
} from "anchor-workflow";

const order = defineWorkflow("order", async (ctx, input: { id: string; amount: number }) => {
  const charge = await ctx.step(
    "charge",
    (step) => chargeCard(input.id, input.amount, step.idempotencyKey),
    { retries: 3, backoff: { initialMs: 500, multiplier: 2 } }
  );
  await ctx.sleep("48h");
  const approved = await ctx.waitForEvent("approval", { timeout: "7d" });
  return { charge, approved };
});
```

## CLI Commands

- `npm run migrate`: Apply SQL migrations (`migrations/001_init.sql`)
- `npm run worker`: Start a standalone polling worker
- `npm run dashboard`: Start the Operator Dashboard (`http://127.0.0.1:3100`) with an embedded worker
- `npm run demo`: Run the live crash-recovery + sleep + approval demo
- `node dist/cli.js start <workflow> [jsonInput]`: Trigger a run
- `node dist/cli.js event <runId> <key> [jsonPayload]`: Send an event to a run

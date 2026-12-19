# Anchor

A durable workflow runtime for TypeScript. Anchor checkpoints every step of a multi-step workflow in PostgreSQL, so a run that crashes halfway picks up where it stopped instead of starting over or running a step twice.

**[Open the dashboard preview](https://revanth055.github.io/Anchor/)**: a read-only build of the Operator Dashboard, running on 16 runs recorded from a real Anchor runtime.

![Anchor Operator Dashboard, overview page](docs/screenshots/overview-light.webp)

## Why it exists

Workflows like taking a payment, onboarding a user or syncing data have several steps, and the process running them can die between any two. If it dies after charging a card but before recording the order, a naive retry charges the customer again. Workflows that wait for a person, such as a manager approving a payout, are harder still: they can sit for days, across deploys and restarts.

Anchor lets you write these as ordinary `async` functions. Each `ctx.step(...)` result is saved to the database the moment it finishes. When a worker crashes, another worker claims the run, replays the function, skips every step that already completed, and carries on from the one that was interrupted. `ctx.sleep("48h")` and `ctx.waitForEvent("approval")` park the run in the database instead of holding a process open, so a run can wait a week and still resume exactly where it left off.

How it holds up:

- **No double work across workers.** Workers claim runs with `SELECT ... FOR UPDATE SKIP LOCKED` and hold a lease they renew by heartbeat. Every write is fenced on that lease, so a stalled worker can't overwrite the one that took over.
- **Safe side effects.** Each step gets a stable `idempotencyKey` to pass to payment, email or webhook APIs, so a step that re-runs after a crash doesn't repeat its effect downstream.
- **Clear failures.** Retries use exponential backoff with jitter and per-step timeouts. If someone edits a workflow while runs are in flight and the step order no longer matches, the run fails with a `DivergenceError` instead of doing something unexpected.
- **Tested under load.** The suite runs 1,000 workflows across 10 concurrent workers and checks that every step ran exactly once. It also kills a worker mid-step, sleeps 48 hours on a fake clock, and checks retries and cancellation.

## Operator Dashboard

A React dashboard ships with the runtime. Operators can watch runs live, step through each run's timeline, send the events a run is waiting for, and retry or cancel runs.

| | |
|---|---|
| ![Overview in dark mode, with status tiles, health gauge and activity chart](docs/screenshots/overview-dark.webp) | ![A completed order run, showing its five checkpointed steps and the approval event](docs/screenshots/run-detail-dark.webp) |
| **Overview** in dark mode: run counts, success rate, activity and the runs that need someone | **Run timeline**: every checkpointed step with its result, timing and the events it consumed |
| ![A failed data-sync run with its error and stack trace](docs/screenshots/failed-run-light.webp) | ![Workflows page with run counts and success rate per workflow](docs/screenshots/workflows-dark.webp) |
| **Failed run**: the error, the step that failed and a one-click retry | **Workflows**: each workflow's runs, active count, failures and success rate |

## Tech stack

- **Runtime:** TypeScript on Node.js, PostgreSQL via `pg`, or embedded [PGlite](https://pglite.dev) when no database is configured
- **Dashboard:** React 19, Vite, Tailwind CSS 4, Motion, lucide icons, with a WebGL 2 glass effect on buttons
- **Tests:** Vitest, with a deterministic `TestHarness`, `FakeClock` and crash injection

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

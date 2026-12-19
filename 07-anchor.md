# PRD: Anchor

**Repo:** `Anchor`
**One line:** A durable runtime for multi-step workflows that checkpoints each step, resumes after crashes, and pauses for humans.
**Status:** Draft v1.0, 2026-12-18
**Target:** MVP in about 5 weeks, two people.

## 1. Problem

Multi-step workflows (payments, onboarding, agent tasks, data syncs) fail in the middle. A crash after a charge but before a record is written can charge a customer twice or leave data half-updated. Teams either build fragile retry loops or adopt heavy platforms. Workflows that wait for a human approval are harder still.

## 2. Users

- **Backend developer** who writes workflows as TypeScript functions and wants them to survive crashes.
- **Operator** who watches runs, retries failed ones, and cancels stuck ones.

## 3. Goals and non-goals

**Goals**
- Completed steps never run again after a restart.
- Each side effect runs at most once, with idempotency keys.
- Workflows can sleep for days and wait for external events.
- Several workers can run in parallel without duplicating a step.

**Non-goals**
- A multi-region, globally distributed control plane.
- A visual workflow designer.
- LLM-specific features. Anchor is a general workflow runtime.

## 4. MVP scope

1. **Workflow API** (TypeScript):
   ```ts
   const run = defineWorkflow("order", async (ctx, input) => {
     const charge = await ctx.step("charge", () => charge(input), { retries: 3 });
     await ctx.sleep("48h");
     const approved = await ctx.waitForEvent("approval", { timeout: "7d" });
     return { charge, approved };
   });
   ```
2. **Durable steps:** results are saved to Postgres. On replay, a completed step returns the saved result.
3. **Retries** with exponential backoff, a per-step timeout, and a retry limit.
4. **Durable sleep** and **event waits**, with timeouts.
5. **Idempotency keys:** each step gets a key derived from run ID and step name, passed to side-effecting calls.
6. **Workers:** poll for runnable runs, claim with a lease, and heartbeat while running.
7. **Operator dashboard:** list runs, view the step timeline, retry, cancel.
8. **Test harness:** run a workflow to completion with a fake clock and injected crashes.

## 5. Functional requirements

- FR1: A completed step is never re-executed for the same run, including after worker crashes.
- FR2: Two workers never execute the same step at the same time. Claims use `SELECT ... FOR UPDATE SKIP LOCKED` with a lease.
- FR3: If a worker dies, its lease expires and another worker resumes the run.
- FR4: Replay detects divergence: if the step sequence differs from the saved history, the run fails with a clear error.
- FR5: Retries follow the configured backoff. The attempt number and error are recorded.
- FR6: `waitForEvent` resumes the run when an event with the matching key arrives. Events that arrive before the wait are stored and consumed.
- FR7: Cancelling a run stops it at the next step boundary and records the cancellation.

## 6. Non-functional requirements

- **Correctness:** the core guarantee is at-least-once execution of a step with exactly-once effects when the downstream honors the idempotency key. The docs must state this.
- **Performance:** a run that completes 100 trivial steps finishes in under 5 seconds on a local Postgres.
- **Operability:** structured logs with run ID and step name on every line.

## 7. Data model (sketch)

- `runs(id, workflow, status, input, lease_owner, lease_until, created_at, updated_at)`
- `steps(run_id, seq, name, status, attempt, result, error, started_at, finished_at)`
- `events(id, run_id, key, payload, received_at, consumed_at)`
- `timers(run_id, wake_at)`

## 8. Stack

TypeScript, Node 24, Postgres (free tier, for example Neon), a small query layer (for example Kysely or raw SQL), Vitest. No external queue. Keep the runtime's dependencies minimal.

## 9. Acceptance criteria

- Crash test: a worker is killed during step 3 of 5. Another worker resumes, and steps 1 and 2 are not executed again.
- Concurrency test: 10 workers, 1,000 runs, and each step runs exactly once in the database history.
- Lease test: a worker that stops heartbeating loses its lease, and another worker takes over.
- Divergence test: changing workflow code mid-run produces a clear divergence error.
- Event test: an event that arrives before the wait is still consumed.
- Backoff test: retry timings match the configured schedule within tolerance.

## 10. Milestones

- **Week 1:** run and step tables, replay engine, step memoization.
- **Week 2:** retries, timeouts, durable sleep.
- **Week 3:** workers, leases, `SKIP LOCKED` claims, crash recovery tests.
- **Week 4:** event waits, cancellation, divergence detection.
- **Week 5:** dashboard, docs with the exact guarantee, example workflows.

## 11. Risks and open questions

- Replay correctness is subtle. Build the crash-injection harness in week 1, not at the end.
- Workflow code must be deterministic. Document what is and isn't allowed inside a step.
- Scope creep into a full scheduler. Keep to the MVP list.

## 12. Success signals

Passing crash and concurrency suites, a published guarantee statement, and a demo workflow that survives a killed worker live. No invented benchmark numbers.

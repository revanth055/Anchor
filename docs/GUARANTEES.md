# Anchor Execution & Determinism Guarantees

## 1. Core Execution Guarantee

Anchor provides **at-least-once execution of each step**, achieving **effectively-once side effects** when downstream systems honor the step's deterministic `idempotencyKey`.

Specifically:
- **Completed steps never re-execute** for the same run (`FR1`). Once a step's result is persisted in PostgreSQL (`steps.status = 'completed'`), subsequent replays return the stored result directly without invoking the step callback again.
- **Crash window:** If a worker dies (`SIGKILL`, OOM, network partition) *after* performing a side effect inside `ctx.step(...)` but *before* Anchor commits the `completed` checkpoint to PostgreSQL, another worker will claim the run after the lease expires and re-execute that interrupted step with the **exact same** `step.idempotencyKey` (`anchor:<runId>:<seq>:<stepName>:<hash>`).
- **Single active lease:** Workers claim runs via `SELECT ... FOR UPDATE SKIP LOCKED` with a bounded lease (`lease_owner`, `lease_until`) and renew via heartbeats. All step and run state transitions fence on `(id, lease_owner, status = 'running')` so a stalled worker whose lease expired cannot overwrite a takeover worker's state.

## 2. Determinism Rules for Workflow Code

Because Anchor reconstructs execution state by replaying the workflow function from the start on every wake-up (after sleep, event, retry, or crash):

### Allowed
- Deterministic control flow driven by `input`, return values from `ctx.step(...)`, and payloads from `ctx.waitForEvent(...)`.
- Calling `ctx.step(...)`, `ctx.sleep(...)`, and `ctx.waitForEvent(...)` in a consistent sequence for a given set of prior results.
- Passing `step.idempotencyKey` to external payment, email, webhook, or database mutation APIs.

### Not Allowed Outside `ctx.step(...)`
- **Non-deterministic branching:** Do not branch on `Math.random()`, `Date.now()`, `new Date()`, or reading mutable external state outside a step. Wrap any non-deterministic read in `ctx.step(...)` so its value is memoized across replays.
- **Direct side effects outside steps:** Network calls, database writes, and emails outside `ctx.step(...)` will re-run on every replay.
- **Mutating workflow definitions mid-flight:** Renaming, reordering, inserting, or deleting steps before already-completed steps in an active run triggers a `DivergenceError` (`REPLAY_DIVERGENCE`) and fails the run clearly.
- **Nested Anchor primitives:** Calling `ctx.step()`, `ctx.sleep()`, or `ctx.waitForEvent()` inside another `ctx.step()` callback is rejected.

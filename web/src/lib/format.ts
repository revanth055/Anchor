import type { Run, RunStatus, StepStatus } from "./api";

export type AnyStatus = RunStatus | StepStatus;

export const ACTIVE: ReadonlySet<AnyStatus> = new Set<AnyStatus>(["pending", "running", "sleeping", "waiting", "waiting_event", "retrying"]);
export const FINISHED: ReadonlySet<AnyStatus> = new Set<AnyStatus>(["completed", "failed", "cancelled"]);

export const STATUS_LABEL: Record<AnyStatus, string> = {
  pending: "Pending",
  running: "Running",
  sleeping: "Sleeping",
  waiting: "Waiting",
  waiting_event: "Waiting",
  retrying: "Retrying",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** Run statuses in the order the status filters show them. */
export const RUN_STATUSES: RunStatus[] = ["running", "waiting", "sleeping", "retrying", "pending", "completed", "failed", "cancelled"];

export const id8 = (id: string) => id.slice(0, 8);
export const num = (n: number) => Math.round(n).toLocaleString("en-US");

export function formatDuration(ms: number): string {
  if (ms < 0) ms = 0;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h ${Math.floor((ms % 3_600_000) / 60_000)}m`;
  return `${Math.floor(ms / 86_400_000)}d ${Math.floor((ms % 86_400_000) / 3_600_000)}h`;
}

export function relativeTime(date: string, now = Date.now()): string {
  const s = Math.max(0, Math.floor((now - new Date(date).getTime()) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function formatWhen(date: string): string {
  const d = new Date(date);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })
    : d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function timeUntil(date: string, now = Date.now()): string {
  const s = Math.round((new Date(date).getTime() - now) / 1000);
  if (s <= 0) return "due now";
  if (s < 60) return `in ${s}s`;
  if (s < 3600) return `in ${Math.floor(s / 60)}m`;
  if (s < 86400) return `in ${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `in ${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

export function runDurationMs(r: Run, now = Date.now()): number {
  return (r.completed_at ? new Date(r.completed_at).getTime() : now) - new Date(r.created_at).getTime();
}

export const pretty = (value: unknown) => JSON.stringify(value, null, 2) ?? "null";

const rand4 = () => Math.floor(1000 + Math.random() * 9000);

/** A sample input per demo workflow, so a new run can start without typing. */
export const SAMPLE_INPUTS: Record<string, () => unknown> = {
  order: () => ({ orderId: `ord-${rand4()}`, customerId: "cust-42", amountCents: 4999, currency: "USD", coolingOffDuration: "1s", approvalTimeout: "7d" }),
  onboarding: () => ({ userId: `usr-${rand4()}`, email: "alex@example.com", plan: "pro", reminderDelay: "500ms", verificationTimeout: "48h" }),
  "data-sync": () => ({
    source: "crm-prod",
    destination: "analytics-warehouse",
    batches: [
      { batchId: "batch-01", recordCount: 150 },
      { batchId: "batch-02", recordCount: 240 },
      { batchId: "batch-03", recordCount: 95 },
    ],
  }),
  "approval-payout": () => ({ payoutId: `pay-${rand4()}`, recipientId: "vendor-9", amountUsd: 2500, manualThresholdUsd: 1000, approvalTimeout: "7d" }),
};

export const sampleInput = (workflow: string) => pretty(SAMPLE_INPUTS[workflow]?.() ?? {});

/** The event each demo workflow waits for, with ready payloads. */
export const SAMPLE_EVENTS: Record<string, { key: string; presets: { label: string; payload: unknown }[] }> = {
  order: {
    key: "approval",
    presets: [
      { label: "Approve order", payload: { approved: true, approvedBy: "operator@anchor.dev" } },
      { label: "Reject order", payload: { approved: false, approvedBy: "operator@anchor.dev" } },
    ],
  },
  onboarding: {
    key: "email_verified",
    presets: [{ label: "Verify email", payload: { verifiedAt: new Date().toISOString() } }],
  },
  "approval-payout": {
    key: "manager_approval",
    presets: [
      { label: "Approve payout", payload: { approved: true, reviewer: "finance-lead" } },
      { label: "Reject payout", payload: { approved: false, reviewer: "finance-lead" } },
    ],
  },
};

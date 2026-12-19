import { useCallback, useEffect, useRef, useState } from "react";

export type RunStatus = "pending" | "running" | "sleeping" | "waiting" | "retrying" | "completed" | "failed" | "cancelled";
export type StepStatus = "running" | "retrying" | "sleeping" | "waiting_event" | "completed" | "failed" | "cancelled";
export type StepKind = "step" | "sleep" | "wait_event";

export interface SerializedError {
  name: string;
  message: string;
  stack?: string;
  code?: string;
}

export interface Run {
  id: string;
  workflow: string;
  status: RunStatus;
  input: unknown;
  output: unknown;
  error: SerializedError | null;
  cancel_requested: boolean;
  lease_owner: string | null;
  lease_until: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

export interface Step {
  run_id: string;
  seq: number;
  name: string;
  kind: StepKind;
  status: StepStatus;
  attempt: number;
  max_attempts: number;
  idempotency_key: string;
  result: unknown;
  error: SerializedError | null;
  started_at: string;
  finished_at: string | null;
}

export interface RunEvent {
  id: string;
  run_id: string;
  key: string;
  payload: unknown;
  received_at: string;
  consumed_at: string | null;
}

export interface Timer {
  run_id: string;
  wake_at: string;
  kind: "sleep" | "retry" | "event_timeout";
  step_seq: number;
}

export interface Timeline {
  run: Run;
  steps: Step[];
  events: RunEvent[];
  timer: Timer | null;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  return body as T;
}

const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
const runPath = (id: string) => `/api/runs/${encodeURIComponent(id)}`;

/** The GitHub Pages build: no server, so it reads runs recorded from a real Anchor runtime. */
export const DEMO = import.meta.env.VITE_DEMO === "1";

interface Fixture {
  workflows: string[];
  runs: Run[];
  timelines: Record<string, Timeline>;
}

let fixture: Promise<Fixture> | null = null;

/** Loads the recorded runs once, moving every timestamp so the newest one reads as a minute ago. */
function demoData(): Promise<Fixture> {
  fixture ??= import("@/demo/fixture.json").then((m) => {
    const data = structuredClone(m.default) as unknown as Fixture;
    const newest = Math.max(...data.runs.map((r) => Date.parse(r.updated_at)));
    const shift = Date.now() - 60_000 - newest;
    const move = (o: Record<string, unknown> | null) => {
      if (!o) return;
      for (const [k, v] of Object.entries(o)) {
        if (typeof v === "string" && (k.endsWith("_at") || k === "lease_until")) o[k] = new Date(Date.parse(v) + shift).toISOString();
      }
    };
    for (const r of data.runs) move(r as unknown as Record<string, unknown>);
    for (const t of Object.values(data.timelines)) {
      move(t.run as unknown as Record<string, unknown>);
      t.steps.forEach((x) => move(x as unknown as Record<string, unknown>));
      t.events.forEach((x) => move(x as unknown as Record<string, unknown>));
      move(t.timer as unknown as Record<string, unknown> | null);
    }
    return data;
  });
  return fixture;
}

const previewOnly = (): Promise<never> =>
  Promise.reject(new Error("This is a read-only preview. Clone the repo and run npm run dashboard to start, retry or cancel runs."));

const demoApi = {
  workflows: () => demoData().then((d) => d.workflows),
  runs: () => demoData().then((d) => d.runs),
  timeline: (id: string) =>
    demoData().then((d) => {
      const t = d.timelines[id];
      if (!t) throw new Error("Run not found");
      return t;
    }),
  start: (_workflow: string, _input: unknown): Promise<Run> => previewOnly(),
  retry: (_id: string): Promise<Run> => previewOnly(),
  cancel: (_id: string): Promise<Run> => previewOnly(),
  sendEvent: (_id: string, _key: string, _payload: unknown): Promise<RunEvent> => previewOnly(),
};

const serverApi = {
  workflows: () => request<{ workflows: string[] }>("/api/workflows").then((r) => r.workflows),
  runs: () => request<{ runs: Run[] }>("/api/runs?limit=200").then((r) => r.runs),
  timeline: (id: string) => request<Timeline>(runPath(id)),
  start: (workflow: string, input: unknown) => request<{ run: Run }>("/api/runs", post({ workflow, input })).then((r) => r.run),
  retry: (id: string) => request<{ run: Run }>(`${runPath(id)}/retry`, post({})).then((r) => r.run),
  cancel: (id: string) => request<{ run: Run }>(`${runPath(id)}/cancel`, post({ reason: "Cancelled from the dashboard" })).then((r) => r.run),
  sendEvent: (id: string, key: string, payload: unknown) => request<{ event: RunEvent }>(`${runPath(id)}/events`, post({ key, payload })).then((r) => r.event),
};

export const api = DEMO ? demoApi : serverApi;

export type Connection = "connecting" | "live" | "paused" | "offline";

/** Runs and workflows, polled every `refreshMs` (0 pauses polling). */
export function useAnchor(refreshMs: number) {
  const [runs, setRuns] = useState<Run[]>([]);
  const [workflows, setWorkflows] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [conn, setConn] = useState<Connection>("connecting");
  const [updatedAt, setUpdatedAt] = useState(0);
  const refreshRef = useRef(refreshMs);
  refreshRef.current = refreshMs;
  const haveWorkflows = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const [nextRuns, nextWorkflows] = await Promise.all([api.runs(), haveWorkflows.current ? null : api.workflows()]);
      if (nextWorkflows) {
        haveWorkflows.current = true;
        setWorkflows(nextWorkflows);
      }
      setRuns(nextRuns);
      setLoaded(true);
      setConn(refreshRef.current ? "live" : "paused");
      setUpdatedAt(Date.now());
    } catch {
      setConn("offline");
    }
  }, []);

  useEffect(() => {
    void refresh();
    if (!refreshMs) {
      setConn((c) => (c === "offline" ? c : "paused"));
      return;
    }
    const t = window.setInterval(() => void refresh(), refreshMs);
    return () => window.clearInterval(t);
  }, [refreshMs, refresh]);

  return { runs, workflows, loaded, conn, updatedAt, refresh };
}

/** One run's steps, events and timer, fetched again each time `tick` changes. */
export function useTimeline(runId: string | null, tick: number) {
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = useRef(runId);
  current.current = runId;

  const load = useCallback(async () => {
    if (!runId) return;
    try {
      const t = await api.timeline(runId);
      if (current.current === runId) {
        setTimeline(t);
        setError(null);
      }
    } catch (e) {
      if (current.current === runId) setError(e instanceof Error ? e.message : String(e));
    }
  }, [runId]);

  useEffect(() => {
    setTimeline((t) => (t && t.run.id === runId ? t : null));
    void load();
  }, [load, runId, tick]);

  return { timeline, error, reload: load };
}

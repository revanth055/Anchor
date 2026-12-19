import { useEffect, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { Ban, Bell, Braces, Clock, Copy, Link, MoreHorizontal, RotateCcw, Send, Zap } from "lucide-react";
import { GlassButton } from "@/components/ui/glass-button";
import { api, useTimeline, type Run, type Step } from "@/lib/api";
import { ACTIVE, FINISHED, SAMPLE_EVENTS, STATUS_LABEL, formatDuration, formatWhen, id8, pretty, relativeTime, runDurationMs, timeUntil } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Fold, Menu, SectionTitle, Sheet, StatusBadge, StatusGlyph, statusTone, useToast } from "./primitives";

export const runLink = (id: string) => `${location.origin}${location.pathname}#/runs/${encodeURIComponent(id)}`;

export function RunSheet({ runId, listRun, tick, now, onClose, onChanged }: {
  runId: string | null;
  listRun: Run | undefined;
  tick: number;
  now: number;
  onClose: () => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const { timeline, error, reload } = useTimeline(runId, tick);
  const run = timeline?.run.id === runId ? timeline.run : listRun;
  const steps = timeline?.run.id === runId ? timeline.steps : [];
  const events = timeline?.run.id === runId ? timeline.events : [];
  const timer = timeline?.run.id === runId ? timeline.timer : null;
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setArmed(false);
  }, [runId]);
  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), 3000);
    return () => window.clearTimeout(t);
  }, [armed]);

  const act = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      toast(label);
      onChanged();
      void reload();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setBusy(false);
    }
  };

  const copy = async (text: string, label: string) => {
    await navigator.clipboard?.writeText(text).catch(() => {});
    toast(`Copied ${label}`);
  };

  const active = run ? ACTIVE.has(run.status) : false;
  const canSend = run ? ["waiting", "sleeping", "pending"].includes(run.status) : false;
  const done = steps.filter((s) => s.status === "completed").length;

  return (
    <Sheet
      open={!!runId}
      onClose={onClose}
      label={run ? `${run.workflow} run ${id8(run.id)}` : "Run"}
      title={
        <div className="grid min-w-0">
          <span className="truncate text-[19px] font-semibold tracking-[-0.02em]">{run?.workflow ?? "Run"}</span>
          {run && (
            <button type="button" onClick={() => void copy(run.id, "run ID")} className="ag-mono -ml-1 inline-flex w-fit items-center gap-1.5 rounded-[6px] px-1 text-[12px] text-[var(--cb-faint)] hover:bg-[var(--cb-well)] hover:text-[var(--cb-text)]" title="Copy run ID">
              {id8(run.id)}
              <Copy size={11} aria-hidden="true" />
            </button>
          )}
        </div>
      }
      actions={
        run && (
          <Menu
            label="Run actions"
            align="end"
            items={[
              { id: "id", label: "Copy run ID", icon: <Copy size={14} />, onSelect: () => void copy(run.id, "run ID") },
              { id: "link", label: "Copy link", icon: <Link size={14} />, onSelect: () => void copy(runLink(run.id), "link") },
              { id: "input", label: "Copy input", icon: <Braces size={14} />, onSelect: () => void copy(pretty(run.input), "input") },
            ]}
          >
            {(t) => (
              <button ref={t.ref} {...t.props} type="button" onClick={t.toggle} aria-label="More actions" className="grid h-9 w-9 place-items-center rounded-[11px] text-[var(--cb-muted)] transition-colors hover:bg-[var(--cb-well)] hover:text-[var(--cb-text)] aria-expanded:bg-[var(--cb-well)]">
                <MoreHorizontal size={18} aria-hidden="true" />
              </button>
            )}
          </Menu>
        )
      }
      footer={
        run && (
          <>
            {active &&
              (run.cancel_requested ? (
                <GlassButton disabled>Cancelling</GlassButton>
              ) : (
                <GlassButton
                  variant="danger"
                  disabled={busy}
                  onClick={() => {
                    if (!armed) return setArmed(true);
                    setArmed(false);
                    void act("Cancel requested", () => api.cancel(run.id));
                  }}
                >
                  <Ban size={15} aria-hidden="true" />
                  <span>{armed ? "Confirm cancel" : "Cancel run"}</span>
                </GlassButton>
              ))}
            {(run.status === "failed" || run.status === "cancelled") && (
              <GlassButton variant="primary" disabled={busy} onClick={() => void act("Retry started", () => api.retry(run.id))}>
                <RotateCcw size={15} aria-hidden="true" />
                Retry run
              </GlassButton>
            )}
            {!active && run.status === "completed" && <GlassButton onClick={onClose}>Done</GlassButton>}
          </>
        )
      }
    >
      {!run ? (
        <p className="text-[13px] text-[var(--cb-faint)]">{error ?? "Loading run"}</p>
      ) : (
        <>
          <dl className="m-0 grid grid-cols-2 gap-2">
            <Stat label="Status"><StatusBadge status={run.status} className="-ml-0.5" /></Stat>
            <Stat label="Duration" title={`Started ${formatWhen(run.created_at)}${run.completed_at ? `, finished ${formatWhen(run.completed_at)}` : ""}`}>
              {formatDuration(runDurationMs(run, now))}
              {!run.completed_at && <span className="ml-1 text-[12px] font-normal text-[var(--cb-faint)]">so far</span>}
            </Stat>
            <Stat label="Steps">
              <span className="tabular-nums">{steps.length ? `${done} of ${steps.length}` : "–"}</span>
              {steps.length > 0 && (
                <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-[var(--cb-line)]">
                  <motion.span className="block h-full rounded-full bg-[var(--cb-text)]" initial={false} animate={{ width: `${(done / steps.length) * 100}%` }} transition={{ duration: 0.6 }} />
                </span>
              )}
            </Stat>
            <Stat label="Next timer" title={timer ? formatWhen(timer.wake_at) : undefined}>
              {timer ? `${timer.kind.replace("_", " ")} ${timeUntil(timer.wake_at, now)}` : "None"}
            </Stat>
          </dl>

          {run.error && <Fold id={`${run.id}:error`} title="Error" value={run.error} defaultOpen tone="red" />}

          {canSend && <SendEvent run={run} onSent={() => { onChanged(); void reload(); }} />}

          <section aria-label="Steps">
            <SectionTitle>Steps</SectionTitle>
            {steps.length ? (
              <ol className="m-0 grid list-none p-0">
                {steps.map((s, i) => <StepRow key={s.seq} step={s} last={i === steps.length - 1} runStart={run.created_at} now={now} runId={run.id} onCopy={copy} />)}
              </ol>
            ) : (
              <p className="text-[12.5px] text-[var(--cb-faint)]">{timeline ? "No steps yet" : "Loading steps"}</p>
            )}
          </section>

          {events.length > 0 && (
            <section aria-label="Events">
              <SectionTitle>Events</SectionTitle>
              <ul className="m-0 grid list-none gap-2 p-0">
                {events.map((ev) => (
                  <li key={ev.id} className="grid gap-2">
                    <div className="flex items-center gap-2 text-[12.5px]">
                      <Bell size={14} aria-hidden="true" className="text-[var(--cb-muted)]" />
                      <span className="ag-mono font-medium">{ev.key}</span>
                      <span className="text-[var(--cb-faint)]" title={formatWhen(ev.received_at)}>{relativeTime(ev.received_at, now)}</span>
                      <span className={cn("ml-auto rounded-[6px] px-1.5 text-[11px] font-semibold leading-[18px]", ev.consumed_at ? "bg-[color-mix(in_srgb,var(--st-green)_14%,transparent)] text-[var(--st-green)]" : "bg-[var(--cb-well)] text-[var(--cb-muted)]")}>
                        {ev.consumed_at ? "Consumed" : "Queued"}
                      </span>
                    </div>
                    {ev.payload !== null && <Fold id={`${run.id}:ev:${ev.id}`} title="Payload" value={ev.payload} />}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section aria-label="Data" className="grid gap-2">
            <SectionTitle>Data</SectionTitle>
            <Fold id={`${run.id}:input`} title="Input" value={run.input} />
            {FINISHED.has(run.status) && run.output !== null && <Fold id={`${run.id}:output`} title="Output" value={run.output} defaultOpen />}
          </section>
        </>
      )}
    </Sheet>
  );
}

function Stat({ label, title, children }: { label: string; title?: string; children: ReactNode }) {
  return (
    <div className="rounded-[14px] bg-[var(--cb-well)] px-3.5 py-3" title={title}>
      <dt className="mb-1 text-[11.5px] font-semibold text-[var(--cb-faint)]">{label}</dt>
      <dd className="m-0 text-[14px] font-semibold">{children}</dd>
    </div>
  );
}

const KIND_ICON = { step: Zap, sleep: Clock, wait_event: Bell } as const;

function StepRow({ step, last, runStart, now, runId, onCopy }: { step: Step; last: boolean; runStart: string; now: number; runId: string; onCopy: (text: string, label: string) => void }) {
  const Icon = KIND_ICON[step.kind];
  const live = !step.finished_at;
  const ms = (step.finished_at ? new Date(step.finished_at).getTime() : now) - new Date(step.started_at).getTime();
  const offset = new Date(step.started_at).getTime() - new Date(runStart).getTime();
  const when = live ? (step.status === "waiting_event" || step.status === "sleeping" ? `${STATUS_LABEL[step.status].toLowerCase()} since ${formatWhen(step.started_at)}` : `${formatDuration(ms)} so far`) : formatDuration(ms);
  return (
    <li className="group relative grid grid-cols-[20px_minmax(0,1fr)] gap-x-3 pb-4 last:pb-0">
      {!last && <span className="absolute bottom-0 left-[9.5px] top-6 w-px bg-[var(--cb-line-2)]" aria-hidden="true" />}
      <span className="relative mt-0.5 grid h-5 w-5 place-items-center rounded-full bg-[var(--cb-surface)] shadow-[0_0_0_3px_var(--ag-glass-strong)]">
        <StatusGlyph status={step.status} size={15} />
      </span>
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13px] font-semibold">{step.name}</span>
          <Icon size={13} aria-label={step.kind.replace("_", " ")} className="flex-none text-[var(--cb-faint)]" />
          {step.max_attempts > 1 && step.attempt > 1 && (
            <span className="flex-none rounded-[5px] px-1 text-[11px] font-semibold" style={{ color: statusTone(step.status === "failed" ? "failed" : "retrying"), background: "var(--cb-well)" }}>
              try {step.attempt} of {step.max_attempts}
            </span>
          )}
          <button type="button" onClick={() => onCopy(step.idempotency_key, "idempotency key")} title="Copy idempotency key" className="ml-auto grid h-6 w-6 flex-none place-items-center rounded-[7px] text-[var(--cb-faint)] opacity-0 transition-opacity hover:bg-[var(--cb-well)] hover:text-[var(--cb-text)] focus-visible:opacity-100 group-hover:opacity-100">
            <Copy size={12} aria-hidden="true" />
            <span className="sr-only">Copy idempotency key for {step.name}</span>
          </button>
        </div>
        <p className="mt-0.5 text-[12px] text-[var(--cb-faint)]">
          {when} <span aria-hidden="true">·</span> +{formatDuration(offset)}
        </p>
        {(step.result !== null || step.error) && (
          <div className="mt-2 grid gap-2">
            {step.error && <Fold id={`${runId}:s${step.seq}:err`} title="Error" value={step.error} tone="red" />}
            {step.result !== null && step.result !== undefined && <Fold id={`${runId}:s${step.seq}:res`} title="Result" value={step.result} />}
          </div>
        )}
      </div>
    </li>
  );
}

function SendEvent({ run, onSent }: { run: Run; onSent: () => void }) {
  const toast = useToast();
  const sample = SAMPLE_EVENTS[run.workflow];
  const [key, setKey] = useState(sample?.key ?? "");
  const [payload, setPayload] = useState(pretty(sample?.presets[0]?.payload ?? {}));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setKey(sample?.key ?? "");
    setPayload(pretty(sample?.presets[0]?.payload ?? {}));
  }, [run.id, sample]);

  const send = async () => {
    let body: unknown;
    try {
      body = payload.trim() ? JSON.parse(payload) : null;
    } catch {
      toast("Payload is not valid JSON", "err");
      return;
    }
    if (!key.trim()) {
      toast("Add an event key", "err");
      return;
    }
    setBusy(true);
    try {
      await api.sendEvent(run.id, key.trim(), body);
      toast(`Sent ${key.trim()}`);
      onSent();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Send event" className="grid gap-2.5 rounded-[16px] bg-[var(--cb-well)] p-3.5">
      <div className="flex items-center gap-2">
        <h3 className="text-[13px] font-semibold">Send event</h3>
        {sample && sample.presets.length > 0 && (
          <Menu
            label="Event presets"
            align="end"
            items={sample.presets.map((p) => ({
              id: p.label,
              label: p.label,
              onSelect: () => {
                setKey(sample.key);
                setPayload(pretty(p.payload));
              },
            }))}
          >
            {(t) => (
              <GlassButton ref={t.ref} {...t.props} onClick={t.toggle} size="sm" className="ml-auto">
                <Braces size={13} aria-hidden="true" />
                Presets
              </GlassButton>
            )}
          </Menu>
        )}
      </div>
      <div className="flex gap-2">
        <label className="min-w-0 flex-1">
          <span className="sr-only">Event key</span>
          <input className="ag-input ag-mono" value={key} onChange={(e) => setKey(e.target.value)} placeholder="event key" />
        </label>
        <GlassButton variant="primary" disabled={busy} onClick={() => void send()}>
          <Send size={14} aria-hidden="true" />
          Send
        </GlassButton>
      </div>
      <label>
        <span className="sr-only">Payload</span>
        <textarea className="ag-input" rows={4} spellCheck={false} value={payload} onChange={(e) => setPayload(e.target.value)} />
      </label>
    </section>
  );
}

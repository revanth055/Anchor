import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { animate, motion, useMotionValue, useMotionValueEvent, useReducedMotion, useTransform } from "motion/react";
import { Activity, ArrowRight, CircleCheck, CircleX, Layers, RotateCcw, Send } from "lucide-react";
import { Count, Equaliser, IN_OUT, Land, MiniRing } from "@/components/ui/corbel-sales-dashboard";
import { GlassButton } from "@/components/ui/glass-button";
import type { Run, RunStatus } from "@/lib/api";
import { ACTIVE, SAMPLE_EVENTS, STATUS_LABEL, id8, num, relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Empty, Segmented, StatusGlyph, statusTone } from "./primitives";

export type Range = "1h" | "24h" | "7d" | "all";
const RANGES: { id: Range; label: string }[] = [
  { id: "1h", label: "1h" },
  { id: "24h", label: "24h" },
  { id: "7d", label: "7d" },
  { id: "all", label: "All" },
];
const RANGE_MS: Record<Exclude<Range, "all">, number> = { "1h": 3_600_000, "24h": 86_400_000, "7d": 604_800_000 };
const RANGE_WORDS: Record<Range, string> = { "1h": "in the last hour", "24h": "in the last 24 hours", "7d": "in the last 7 days", all: "so far" };

interface Bucket {
  start: number;
  label: string;
  started: number;
  completed: number;
  failed: number;
}

function bucketLabel(t: number, range: Range, size: number): string {
  const d = new Date(t);
  if (range === "7d" || size >= 86_400_000) return d.toLocaleDateString([], { weekday: "short" });
  if (range === "24h" || size >= 3_600_000) return d.toLocaleTimeString([], { hour: "numeric" });
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function bucketize(runs: Run[], range: Range, now: number): Bucket[] {
  let start: number;
  let n: number;
  if (range === "all") {
    const first = runs.reduce((m, r) => Math.min(m, new Date(r.created_at).getTime()), now - 3_600_000);
    start = first;
    n = 12;
  } else {
    start = now - RANGE_MS[range];
    n = range === "1h" ? 12 : range === "24h" ? 24 : 7;
  }
  const size = Math.max(60_000, (now - start) / n);
  const buckets: Bucket[] = Array.from({ length: n }, (_, i) => ({ start: start + i * size, label: bucketLabel(start + i * size, range, size), started: 0, completed: 0, failed: 0 }));
  for (const r of runs) {
    const t = new Date(r.created_at).getTime();
    if (t < start) continue;
    const b = buckets[Math.min(n - 1, Math.floor((t - start) / size))];
    if (!b) continue;
    b.started++;
    if (r.status === "completed") b.completed++;
    if (r.status === "failed") b.failed++;
  }
  return buckets;
}

/** An axis top that halves to a whole number. */
function niceMax(v: number): number {
  if (v <= 2) return 2;
  const base = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 4, 6, 8, 10]) {
    const c = m * base;
    if (c >= v && c % 2 === 0) return c;
  }
  return 20 * base;
}

const normalise = (values: number[]) => {
  const max = Math.max(0, ...values);
  return values.map((v) => (max ? v / max : 0));
};

export function Overview({ runs, now, onOpenRun, onShowRuns, onRetry, onSendEvent }: {
  runs: Run[];
  now: number;
  onOpenRun: (id: string) => void;
  onShowRuns: (status?: RunStatus) => void;
  onRetry: (id: string) => void;
  onSendEvent: (id: string) => void;
}) {
  const [range, setRange] = useState<Range>("24h");
  const data = useMemo(() => {
    const since = range === "all" ? 0 : now - RANGE_MS[range];
    const inRange = runs.filter((r) => new Date(r.created_at).getTime() >= since);
    const count = (s: RunStatus) => inRange.filter((r) => r.status === s).length;
    const completed = count("completed");
    const failed = count("failed");
    const cancelled = count("cancelled");
    const finished = completed + failed + cancelled;
    const active = runs.filter((r) => ACTIVE.has(r.status));
    const byStatus = (["running", "waiting", "sleeping", "retrying", "pending"] as RunStatus[])
      .map((s) => ({ s, n: active.filter((r) => r.status === s).length }))
      .filter((x) => x.n > 0);
    const byWorkflow = Object.entries(
      inRange.reduce<Record<string, number>>((m, r) => {
        m[r.workflow] = (m[r.workflow] ?? 0) + 1;
        return m;
      }, {}),
    )
      .map(([label, value]) => ({ label, value }))
      .sort((a, b) => b.value - a.value);
    const attention = [
      ...runs.filter((r) => r.status === "waiting").sort((a, b) => a.updated_at.localeCompare(b.updated_at)),
      ...inRange.filter((r) => r.status === "failed").sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
    ];
    return {
      inRange,
      completed,
      failed,
      cancelled,
      finished,
      rate: finished ? completed / finished : null,
      active,
      byStatus,
      byWorkflow,
      attention,
      buckets: bucketize(inRange, range, now),
    };
  }, [runs, range, now]);

  const last10 = data.buckets.slice(-10);
  const words = RANGE_WORDS[range];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented label="Time range" items={RANGES} value={range} onChange={setRange} />
        <GlassButton size="sm" onClick={() => onShowRuns()}>
          All runs <ArrowRight size={14} aria-hidden="true" />
        </GlassButton>
      </div>

      <section aria-label="Key figures" className="grid grid-cols-2 gap-4 max-sm:gap-2.5 xl:grid-cols-4">
        <Tile i={0} icon={<Layers size={15} />} label="Runs" value={data.inRange.length} sub={words} viz={<Equaliser values={normalise(last10.map((b) => b.started))} delay={0.3} />} />
        <Tile
          i={1}
          icon={<Activity size={15} />}
          label="Active"
          value={data.active.length}
          sub={data.byStatus.length ? data.byStatus.slice(0, 2).map((x) => `${x.n} ${STATUS_LABEL[x.s].toLowerCase()}`).join(" · ") : "Nothing in flight"}
          viz={<StatusBar parts={data.byStatus} />}
        />
        <Tile
          i={2}
          icon={<CircleCheck size={15} />}
          label="Completed"
          value={data.completed}
          sub={data.finished ? `of ${num(data.finished)} finished` : "None finished yet"}
          viz={data.rate !== null ? <MiniRing share={data.rate} delay={0.3} /> : null}
        />
        <Tile
          i={3}
          icon={<CircleX size={15} />}
          label="Failed"
          value={data.failed}
          tone={data.failed > 0 ? "red" : undefined}
          sub={data.cancelled ? `${num(data.cancelled)} cancelled` : words}
          viz={<Equaliser values={normalise(last10.map((b) => b.failed))} delay={0.3} />}
        />
      </section>

      <div className="grid grid-cols-12 gap-4 max-sm:gap-3">
        <Land i={1} className="glass-tint col-span-12 flex flex-col p-5 lg:col-span-4" label="Health">
          <h2 className="text-[15px] font-semibold">Health</h2>
          <Gauge rate={data.rate} />
          <div className="mt-3 grid gap-1">
            <p className="text-[14px] font-semibold">{data.rate === null ? "No finished runs yet" : data.rate >= 0.95 ? "Healthy" : data.rate >= 0.8 ? "Mostly healthy" : "Needs a look"}</p>
            <p className="text-[12.5px] text-[var(--ag-on-tint-2)]">
              {data.failed || data.cancelled
                ? `${[data.failed && `${data.failed} failed`, data.cancelled && `${data.cancelled} cancelled`].filter(Boolean).join(", ")} ${words}`
                : data.finished
                  ? `Every finished run completed ${words}`
                  : `Runs that finish ${words} show up here`}
            </p>
          </div>
          {data.failed > 0 && (
            <button type="button" onClick={() => onShowRuns("failed")} className="mt-auto inline-flex items-center gap-1.5 self-start pt-4 text-[12.5px] font-semibold underline decoration-white/30 underline-offset-[3px] hover:decoration-current">
              Review failures <ArrowRight size={14} aria-hidden="true" />
            </button>
          )}
        </Land>

        <Land i={2} className="glass col-span-12 p-5 lg:col-span-8" label="Activity">
          <header className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="text-[15px] font-semibold">Activity</h2>
            <span className="text-[12.5px] text-[var(--cb-faint)]">{num(data.inRange.length)} started {words}</span>
            <span className="ml-auto flex items-center gap-3 text-[11.5px] text-[var(--cb-faint)]" aria-hidden="true">
              <span className="inline-flex items-center gap-1.5"><i className="cb-hatch h-2.5 w-2.5 rounded-[3px]" />Started</span>
              <span className="inline-flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-[3px] bg-[var(--st-red)]" />Failed</span>
            </span>
          </header>
          <ActivityChart buckets={data.buckets} />
        </Land>

        <Land i={3} className="glass col-span-12 p-5 lg:col-span-5" label="By workflow">
          <h2 className="mb-4 text-[15px] font-semibold">By workflow</h2>
          {data.byWorkflow.length ? <Donut parts={data.byWorkflow} total={data.inRange.length} /> : <Empty icon={<Layers size={18} />} title="No runs in this range" />}
        </Land>

        <Land i={4} className="glass col-span-12 p-5 lg:col-span-7" label="Needs attention">
          <header className="mb-3 flex items-center gap-2">
            <h2 className="text-[15px] font-semibold">Needs attention</h2>
            {data.attention.length > 0 && <span className="rounded-[6px] bg-[var(--cb-well)] px-1.5 text-[11px] font-semibold leading-[18px]">{data.attention.length}</span>}
          </header>
          {data.attention.length ? (
            <ul className="m-0 grid list-none p-0">
              {data.attention.slice(0, 5).map((r) => (
                <li key={r.id} className="flex items-center gap-3 border-t border-[var(--cb-line)] py-2.5 first:border-t-0">
                  <StatusGlyph status={r.status} size={16} />
                  <button type="button" onClick={() => onOpenRun(r.id)} className="grid min-w-0 flex-1 text-left">
                    <span className="truncate text-[13px] font-semibold">
                      {r.workflow} <span className="ag-mono text-[11.5px] font-normal text-[var(--cb-faint)]">{id8(r.id)}</span>
                    </span>
                    <span className="truncate text-[12px] text-[var(--cb-faint)]">
                      {r.status === "waiting" ? `Waiting for ${SAMPLE_EVENTS[r.workflow]?.key ?? "an event"} · ${relativeTime(r.updated_at, now)}` : r.error?.message ?? "Failed"}
                    </span>
                  </button>
                  {r.status === "waiting" ? (
                    <GlassButton size="sm" onClick={() => onSendEvent(r.id)}><Send size={13} aria-hidden="true" />Send event</GlassButton>
                  ) : (
                    <GlassButton size="sm" onClick={() => onRetry(r.id)}><RotateCcw size={13} aria-hidden="true" />Retry</GlassButton>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <Empty icon={<CircleCheck size={18} />} title="Nothing needs you" />
          )}
        </Land>
      </div>
    </div>
  );
}

function Tile({ i, icon, label, value, sub, viz, tone }: { i: number; icon: ReactNode; label: string; value: number; sub: string; viz: ReactNode; tone?: "red" }) {
  return (
    <motion.article
      className="glass grid min-w-0 gap-3 px-5 pb-4 pt-[18px] max-sm:gap-2 max-sm:p-3.5"
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1], delay: 0.12 + i * 0.06 }}
    >
      <h2 className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--cb-muted)]">
        <span className="grid h-6 w-6 place-items-center rounded-[8px] bg-[var(--cb-well)] text-[var(--cb-text)]" aria-hidden="true">{icon}</span>
        {label}
      </h2>
      <div className="flex items-end justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <p className={cn("text-[28px] font-semibold leading-none tracking-[-0.03em] max-sm:text-[23px]", tone === "red" && "text-[var(--st-red)]")}>
            <Count value={value} format={num} duration={0.9} delay={0.2} />
          </p>
          <p className="truncate text-[12px] text-[var(--cb-faint)]">{sub}</p>
        </div>
        <div className="flex h-11 w-[84px] flex-none items-end justify-end max-sm:hidden" aria-hidden="true">{viz}</div>
      </div>
    </motion.article>
  );
}

/** Active runs as one stacked bar, a segment per status. */
function StatusBar({ parts }: { parts: { s: RunStatus; n: number }[] }) {
  const total = parts.reduce((a, p) => a + p.n, 0);
  return (
    <span className="flex h-2 w-[84px] overflow-hidden rounded-full bg-[var(--cb-well)]">
      {parts.map((p) => (
        <motion.span key={p.s} className="h-full" style={{ background: p.s === "waiting" ? "var(--st-yellow-dot)" : statusTone(p.s) }} initial={{ width: 0 }} animate={{ width: `${(p.n / total) * 100}%` }} transition={{ duration: 0.8, ease: IN_OUT }} />
      ))}
    </span>
  );
}

/* Corbel's gauge, reading the success rate. */
const TICKS = 31;
const GAUGE_ARC = "M30 125 A90 90 0 0 1 210 125";
const TICK_LINES = Array.from({ length: TICKS }, (_, i) => {
  const a = Math.PI - (i / (TICKS - 1)) * Math.PI;
  const r1 = 104;
  const r2 = i % 5 === 0 ? 113 : 109;
  return { x1: 120 + r1 * Math.cos(a), y1: 125 - r1 * Math.sin(a), x2: 120 + r2 * Math.cos(a), y2: 125 - r2 * Math.sin(a) };
});

function Gauge({ rate }: { rate: number | null }) {
  const id = useId().replace(/:/g, "");
  const reduce = useReducedMotion();
  const score = rate === null ? 0 : Math.round(rate * 100);
  const v = useMotionValue(0);
  const first = useRef(true);
  useEffect(() => {
    if (reduce) {
      v.set(score);
      return;
    }
    const c = animate(v, score, { duration: 1.4, delay: first.current ? 0.35 : 0, ease: IN_OUT });
    first.current = false;
    return () => c.stop();
  }, [score, reduce, v]);
  const len = useTransform(v, (x) => x / 100);
  const kx = useTransform(v, (x) => 120 + 90 * Math.cos(Math.PI - (x / 100) * Math.PI));
  const ky = useTransform(v, (x) => 125 - 90 * Math.sin(Math.PI - (x / 100) * Math.PI));
  const txt = useTransform(v, (x) => `${Math.round(x)}%`);
  const [lit, setLit] = useState(-1);
  useMotionValueEvent(v, "change", (x) => {
    const n = x > 0.5 ? Math.round((x / 100) * (TICKS - 1)) : -1;
    setLit((p) => (p === n ? p : n));
  });
  return (
    <div className="relative mx-auto mt-2 w-full max-w-[280px]">
      <svg viewBox="0 0 240 136" className="block h-auto w-full overflow-visible" role="img" aria-label={rate === null ? "No finished runs" : `${score}% of finished runs completed`}>
        <defs>
          <linearGradient id={`${id}g`} x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" stopColor="currentColor" stopOpacity="0.35" />
            <stop offset="1" stopColor="currentColor" stopOpacity="1" />
          </linearGradient>
        </defs>
        {TICK_LINES.map((t, i) => (
          <line key={i} {...t} stroke="currentColor" strokeWidth={2} strokeLinecap="round" style={{ opacity: i <= lit ? 0.85 : 0.16, transition: "opacity .25s" }} />
        ))}
        <path d={GAUGE_ARC} fill="none" stroke="currentColor" strokeOpacity="0.12" strokeWidth={16} strokeLinecap="round" />
        <motion.path d={GAUGE_ARC} fill="none" stroke={`url(#${id}g)`} strokeWidth={16} strokeLinecap="round" style={{ pathLength: len }} />
        {rate !== null && (
          <>
            <motion.circle r={10} cx={kx} cy={ky} fill="#1d1b19" stroke="currentColor" strokeWidth={3} />
            <motion.circle r={4} cx={kx} cy={ky} fill="currentColor" />
          </>
        )}
      </svg>
      <div className="absolute inset-x-0 bottom-0 grid justify-items-center gap-0.5">
        {rate === null ? <b className="text-[34px] font-semibold leading-none tracking-[-0.035em]">–</b> : <motion.b className="text-[34px] font-semibold leading-none tracking-[-0.035em]">{txt}</motion.b>}
        <small className="text-[12px] text-[var(--ag-on-tint-2)]">completed</small>
      </div>
    </div>
  );
}

/* After Corbel's revenue chart: hatched bars, the hovered one solid, a tooltip that follows. */
function ActivityChart({ buckets }: { buckets: Bucket[] }) {
  const lastBusy = buckets.reduce((m, b, i) => (b.started ? i : m), buckets.length - 1);
  const [pinned, setPinned] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const shown = hover ?? pinned ?? lastBusy;
  const max = niceMax(Math.max(0, ...buckets.map((b) => b.started)));
  const btns = useRef<(HTMLButtonElement | null)[]>([]);
  const b = buckets[shown];
  const every = buckets.length > 12 ? 3 : 1;
  const H = 200;
  const TIP = 86;
  const frac = shown / Math.max(1, buckets.length - 1);
  const barTop = b ? H * (1 - b.started / max) : H;
  const above = barTop - TIP - 10 >= -6;

  useEffect(() => {
    setPinned(null);
  }, [buckets.length]);

  const onKey = (i: number) => (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    const n = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? buckets.length - 1 : -1;
    if (n < 0 || n >= buckets.length) return;
    e.preventDefault();
    setPinned(n);
    btns.current[n]?.focus();
  };

  return (
    <div className="relative pb-6">
      <div className="relative h-[200px]">
        <div className="absolute inset-0 flex flex-col justify-between" aria-hidden="true">
          {[max, max / 2, 0].map((v) => (
            <div key={v} className="relative h-0 pl-8">
              <i className="block border-t border-dashed border-[var(--cb-line-2)]" />
              <span className="absolute -top-2 left-0 w-6 text-right text-[11px] text-[var(--cb-faint)]">{v}</span>
            </div>
          ))}
        </div>
        <div className="absolute inset-y-0 left-8 right-0 grid" style={{ gridTemplateColumns: `repeat(${buckets.length}, minmax(0, 1fr))` }} onPointerLeave={() => setHover(null)} role="group" aria-label="Runs started per period. Use the arrow keys to read each one.">
          {buckets.map((bk, i) => {
            const on = i === shown;
            const h = (bk.started / max) * 100;
            return (
              <button
                key={i} // Slots stay put while the window slides, so bars ease to new heights instead of regrowing.
                ref={(el) => {
                  btns.current[i] = el;
                }}
                type="button"
                tabIndex={i === shown ? 0 : -1}
                aria-label={`${bk.label}: ${bk.started} started, ${bk.completed} completed, ${bk.failed} failed`}
                onPointerEnter={(e) => e.pointerType === "mouse" && setHover(i)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                onClick={() => setPinned(i)}
                onKeyDown={onKey(i)}
                className="relative flex h-full justify-center rounded-[8px] focus-visible:outline-offset-[-2px]"
              >
                <span className="relative h-full w-[min(26px,62%)]">
                  <motion.span
                    className={cn("absolute inset-x-0 bottom-0 overflow-hidden rounded-[7px]", on ? "bg-[var(--cb-text)]" : "cb-hatch")}
                    initial={{ height: 0 }}
                    animate={{ height: `${bk.started ? Math.max(h, 3) : 0}%` }}
                    transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1], delay: 0.2 + i * 0.02 }}
                  >
                    {bk.failed > 0 && <span className="absolute inset-x-0 bottom-0 bg-[var(--st-red)]" style={{ height: `${(bk.failed / bk.started) * 100}%` }} />}
                  </motion.span>
                </span>
                {i % every === 0 && <span className={cn("absolute -bottom-6 whitespace-nowrap text-[11px]", on ? "font-semibold" : "text-[var(--cb-faint)]")}>{bk.label}</span>}
              </button>
            );
          })}
          {b && (
            <motion.div
              className="pointer-events-none absolute inset-y-0 z-[3]"
              style={{ width: `${100 / buckets.length}%` }}
              initial={false}
              animate={{ left: `${(shown * 100) / buckets.length}%` }}
              transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
              aria-hidden="true"
            >
              <div
                className="glass-strong absolute min-w-[136px] rounded-[12px] px-3 py-2 text-[12px] transition-[top] duration-300"
                style={
                  above
                    ? { top: barTop - TIP - 10, left: "50%", transform: `translateX(-${10 + frac * 80}%)` }
                    : { top: 0, ...(frac > 0.5 ? { right: "calc(50% + 20px)" } : { left: "calc(50% + 20px)" }) }
                }
              >
                <p className="mb-1 font-semibold">{b.label}</p>
                <dl className="m-0 grid gap-0.5">
                  {[["Started", b.started], ["Completed", b.completed], ["Failed", b.failed]].map(([k, v]) => (
                    <div key={k} className="flex justify-between gap-4">
                      <dt className="text-[var(--cb-faint)]">{k}</dt>
                      <dd className="m-0 font-semibold tabular-nums">{v}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </motion.div>
          )}
        </div>
      </div>
    </div>
  );
}

/* Corbel's donut, split by workflow. */
const GAP = 1.4;
function Donut({ parts, total }: { parts: { label: string; value: number }[]; total: number }) {
  const [focus, setFocus] = useState(-1);
  let acc = 0;
  const segs = parts.map((p) => {
    const s = { start: acc, len: (p.value / total) * 100 };
    acc += s.len;
    return s;
  });
  const k = focus < 0 ? 0 : focus;
  const p = parts[k];
  const colour = (i: number) => `var(--cb-c${(i % 4) + 1})`;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_150px] items-center gap-5 max-sm:grid-cols-1">
      <ul className="m-0 grid list-none gap-0.5 p-0">
        {parts.map((part, i) => (
          <li key={part.label}>
            <button
              type="button"
              aria-pressed={focus === i}
              onPointerEnter={() => setFocus(i)}
              onPointerLeave={() => setFocus(-1)}
              onFocus={() => setFocus(i)}
              onBlur={() => setFocus(-1)}
              className={cn("-ml-2 flex w-full items-center gap-2.5 rounded-[9px] px-2 py-1.5 transition-[background-color,opacity] hover:bg-[var(--cb-well)]", focus >= 0 && focus !== i && "opacity-40")}
            >
              <i className="h-2.5 w-2.5 flex-none rounded-[3px]" style={{ background: colour(i) }} />
              <span className="flex-1 truncate text-left text-[12.5px] text-[var(--cb-muted)]">{part.label}</span>
              <b className="text-[12.5px] font-semibold tabular-nums">{part.value}</b>
            </button>
          </li>
        ))}
      </ul>
      <div className="relative aspect-square w-[150px] max-sm:row-start-1 max-sm:justify-self-center">
        <svg viewBox="0 0 160 160" className="block h-full w-full overflow-visible" role="img" aria-label="Runs by workflow">
          <circle cx="80" cy="80" r="62" fill="none" stroke="var(--cb-well)" strokeWidth={20} />
          {segs.map((s, i) => (
            <motion.circle
              key={parts[i]?.label}
              cx="80"
              cy="80"
              r="62"
              fill="none"
              strokeWidth={20}
              stroke={colour(i)}
              onPointerEnter={() => setFocus(i)}
              onPointerLeave={() => setFocus(-1)}
              initial={{ pathLength: 0, rotate: -90 }}
              animate={{
                pathLength: Math.max(0, s.len - (segs.length > 1 ? GAP : 0)) / 100,
                rotate: -90 + (s.start + (segs.length > 1 ? GAP / 2 : 0)) * 3.6,
                opacity: focus < 0 || focus === i ? 1 : 0.3,
              }}
              transition={{ pathLength: { duration: 1, ease: IN_OUT, delay: 0.3 + i * 0.12 }, rotate: { duration: 1, ease: IN_OUT, delay: 0.3 + i * 0.12 }, opacity: { duration: 0.3 } }}
              style={{ originX: "50%", originY: "50%" }}
            />
          ))}
        </svg>
        <div className="pointer-events-none absolute inset-0 grid place-content-center text-center">
          <b className="text-[24px] font-semibold leading-tight tracking-[-0.03em]">{p ? Math.round((p.value / total) * 100) : 0}%</b>
          <small className="max-w-[90px] truncate text-[11.5px] text-[var(--cb-faint)]">{p?.label}</small>
        </div>
      </div>
    </div>
  );
}

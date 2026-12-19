import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { flushSync } from "react-dom";
import { MotionConfig, motion, useReducedMotion } from "motion/react";
import { Anchor, Bell, ExternalLink, LayoutGrid, ListChecks, Monitor, Moon, Plus, RefreshCw, Sun, Workflow } from "lucide-react";
import { EXPO, Odometer, RiseTitle, STYLE } from "@/components/ui/corbel-sales-dashboard";
import { GlassButton } from "@/components/ui/glass-button";
import { DEMO, api, useAnchor, type Connection, type RunStatus } from "@/lib/api";
import { ACTIVE, id8, relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { NewRunSheet } from "./new-run";
import { Overview } from "./overview";
import { Menu, NavTabs, StatusGlyph, ToastProvider, useToast, type MenuTrigger } from "./primitives";
import { RunSheet } from "./run-sheet";
import { Runs, type RunsQuery } from "./runs";
import { Wallpaper } from "./wallpaper";
import { Workflows } from "./workflows";

type View = "overview" | "runs" | "workflows";
type ThemePref = "light" | "dark" | "system";

const VIEWS: { id: View; label: string; icon: ReactNode }[] = [
  { id: "overview", label: "Overview", icon: <LayoutGrid size={18} aria-hidden="true" /> },
  { id: "runs", label: "Runs", icon: <ListChecks size={18} aria-hidden="true" /> },
  { id: "workflows", label: "Workflows", icon: <Workflow size={18} aria-hidden="true" /> },
];
const INTERVALS = [
  { ms: 2000, label: "Every 2 seconds" },
  { ms: 5000, label: "Every 5 seconds" },
  { ms: 30000, label: "Every 30 seconds" },
  { ms: 0, label: "Paused" },
];
const CONN: Record<Connection, { label: string; colour: string }> = {
  connecting: { label: "Connecting", colour: "var(--st-gray)" },
  live: { label: "Live", colour: "var(--st-green)" },
  paused: { label: "Auto-refresh paused", colour: "var(--st-gray)" },
  offline: { label: "Server unreachable", colour: "var(--st-red)" },
};

/** `#/runs/<id>`, `#/workflows`, and the old `#run=<id>`. */
function parseHash(): { view: View; run: string | null } {
  const h = decodeURIComponent(location.hash.slice(1));
  const legacy = /^run=(.+)$/.exec(h);
  if (legacy?.[1]) return { view: "runs", run: legacy[1] };
  const m = /^\/?(overview|runs|workflows)?(?:\/(.+))?$/.exec(h);
  return { view: (m?.[1] as View | undefined) ?? "overview", run: m?.[2] ?? null };
}

const readPref = (): ThemePref => {
  const v = localStorage.getItem("anchor-theme");
  return v === "light" || v === "dark" ? v : "system";
};

function useSystemDark() {
  const [dark, setDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => setDark(mq.matches);
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return dark;
}

function useNow(ms: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}

export default function AnchorDashboard() {
  return (
    <MotionConfig reducedMotion="user">
      <ToastProvider>
        <Shell />
      </ToastProvider>
    </MotionConfig>
  );
}

function Shell() {
  const toast = useToast();
  const reduce = useReducedMotion();
  const initial = useMemo(parseHash, []);
  const [view, setView] = useState<View>(initial.view);
  const [runId, setRunId] = useState<string | null>(initial.run);
  const [query, setQuery] = useState<RunsQuery>({ status: "all", workflow: "", search: "", sort: "updated" });
  const [newRun, setNewRun] = useState<{ open: boolean; workflow: string | null }>({ open: false, workflow: null });
  const [refreshMs, setRefreshMs] = useState(2000);
  const { runs, workflows, loaded, conn, updatedAt, refresh } = useAnchor(refreshMs);
  const now = useNow(runId ? 1000 : 5000);
  const clock = Math.max(now, updatedAt);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusSearch = useRef(false);
  const themeBtn = useRef<HTMLButtonElement | null>(null);

  /* Theme: light, dark or the system's; the choice is kept in localStorage. */
  const systemDark = useSystemDark();
  const [pref, setPref] = useState<ThemePref>(readPref);
  const theme = pref === "system" ? (systemDark ? "dark" : "light") : pref;
  useLayoutEffect(() => {
    const html = document.documentElement;
    html.classList.add("cb", "anchor");
    html.dataset.palette = "mono";
    html.dataset.theme = theme;
  }, [theme]);

  const chooseTheme = (next: ThemePref) => {
    if (next === "system") localStorage.removeItem("anchor-theme");
    else localStorage.setItem("anchor-theme", next);
    const target = next === "system" ? (systemDark ? "dark" : "light") : next;
    const doc = document as Document & { startViewTransition?: (cb: () => void) => { ready: Promise<void> } };
    const from = themeBtn.current;
    if (target === theme || !doc.startViewTransition || reduce || !from) {
      setPref(next);
      return;
    }
    const r = from.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const end = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    doc
      .startViewTransition(() => {
        flushSync(() => setPref(next));
        document.documentElement.dataset.theme = target;
      })
      .ready.then(() => {
        document.documentElement.animate(
          { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${end}px at ${x}px ${y}px)`] },
          { duration: 620, easing: "cubic-bezier(.65,0,.35,1)", pseudoElement: "::view-transition-new(root)" },
        );
      })
      .catch(() => {});
  };

  /* The address follows the page and the open run, so a link opens the same thing. */
  useEffect(() => {
    const hash = runId ? `#/runs/${encodeURIComponent(runId)}` : view === "overview" ? "" : `#/${view}`;
    if (location.hash !== hash) history.replaceState(null, "", hash || location.pathname);
  }, [view, runId]);
  useEffect(() => {
    const onHash = () => {
      const h = parseHash();
      setView(h.view);
      setRunId(h.run);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (view === "runs" && focusSearch.current) {
      focusSearch.current = false;
      searchRef.current?.focus();
    }
  }, [view]);

  const go = useCallback((v: View) => setView(v), []);
  const openNew = useCallback((workflow: string | null = null) => setNewRun({ open: true, workflow }), []);
  const showRuns = useCallback((patch: Partial<RunsQuery>) => {
    setQuery((q) => ({ ...q, status: "all", workflow: "", ...patch }));
    setView("runs");
  }, []);

  const retry = useCallback(
    async (id: string) => {
      try {
        await api.retry(id);
        toast("Retry started");
        void refresh();
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), "err");
      }
    },
    [refresh, toast],
  );

  /* Keyboard: N new run, R refresh, / search, 1 2 3 pages. Sheets and menus handle their own keys. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable='true']")) {
        if (e.key === "Escape") t.blur();
        return;
      }
      if (document.querySelector("[role='dialog'], [role='menu']")) return;
      const k = e.key.toLowerCase();
      if (k === "n") openNew();
      else if (k === "r") void refresh();
      else if (k === "/") {
        focusSearch.current = true;
        if (view === "runs") searchRef.current?.focus();
        else setView("runs");
      } else if (k === "1" || k === "2" || k === "3") setView(VIEWS[Number(k) - 1]?.id ?? "overview");
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openNew, refresh, view]);

  const active = runs.filter((r) => ACTIVE.has(r.status)).length;
  const attention = useMemo(
    () => [
      ...runs.filter((r) => r.status === "waiting"),
      ...runs.filter((r) => r.status === "failed" && clock - new Date(r.updated_at).getTime() < 86_400_000),
    ],
    [runs, clock],
  );
  const c = CONN[conn];

  return (
    <div className="relative isolate w-full min-w-0 overflow-x-clip lg:h-[100dvh] lg:overflow-hidden">
      <style>{STYLE}</style>
      <Wallpaper theme={theme} />

      <div className="relative mx-auto flex w-full max-w-[100rem] flex-col lg:h-full">
        {/* The dock: a glass column on the left (lg+), a bar along the bottom below that. */}
        <div className="fixed inset-x-0 bottom-[max(12px,env(safe-area-inset-bottom))] z-40 flex justify-center lg:absolute lg:inset-x-auto lg:bottom-0 lg:left-5 lg:top-0 lg:items-center">
          <motion.nav
            aria-label="Tools"
            className="glass flex gap-1 rounded-[22px] p-1.5 lg:flex-col lg:p-2"
            initial={{ opacity: 0, scale: 0.92 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.7, ease: EXPO, delay: 0.1 }}
          >
            {VIEWS.map((v) => (
              <button key={v.id} type="button" onClick={() => go(v.id)} aria-current={view === v.id ? "page" : undefined} aria-label={v.label} className="cb-dock-btn lg:hidden">
                {v.icon}
              </button>
            ))}
            <span className="mx-1 my-2.5 w-px bg-[var(--cb-line-2)] lg:hidden" aria-hidden="true" />

            <DockButton label="New run" hint="N" onClick={() => openNew()}>
              <Plus size={19} aria-hidden="true" />
            </DockButton>

            <Menu
              label="Needs attention"
              heading="Needs attention"
              items={
                attention.length
                  ? attention.slice(0, 8).map((r) => ({
                      id: r.id,
                      icon: <StatusGlyph status={r.status} size={15} />,
                      label: (
                        <>
                          {r.workflow} <span className="ag-mono text-[11.5px] text-[var(--cb-faint)]">{id8(r.id)}</span>
                        </>
                      ),
                      hint: relativeTime(r.updated_at, clock),
                      onSelect: () => setRunId(r.id),
                    }))
                  : [{ id: "none", label: "Nothing needs you", icon: <StatusGlyph status="completed" size={15} />, disabled: true }]
              }
            >
              {(t) => (
                <DockButton trigger={t} label={attention.length ? `Needs attention, ${attention.length}` : "Needs attention"} tip="Needs attention">
                  <Bell size={18} aria-hidden="true" />
                  {attention.length > 0 && (
                    <span className="absolute right-1 top-1 grid h-4 min-w-4 place-items-center rounded-[6px] bg-[var(--st-red)] px-1 text-[10px] font-bold leading-none text-white" aria-hidden="true">
                      {attention.length}
                    </span>
                  )}
                </DockButton>
              )}
            </Menu>

            <span className="mx-1 my-2.5 w-px bg-[var(--cb-line-2)] lg:mx-2.5 lg:my-1 lg:h-px lg:w-auto" aria-hidden="true" />

            <Menu
              label="Refresh"
              items={[
                { id: "now", label: "Refresh now", icon: <RefreshCw size={14} />, hint: "R", onSelect: () => void refresh() },
                ...INTERVALS.map((iv, i) => ({ id: String(iv.ms), label: iv.label, checked: refreshMs === iv.ms, separatorBefore: i === 0, onSelect: () => setRefreshMs(iv.ms) })),
              ]}
            >
              {(t) => (
                <DockButton trigger={t} label="Refresh" className="max-lg:hidden">
                  <RefreshCw size={18} aria-hidden="true" className={cn(conn === "live" && refreshMs > 0 && "opacity-100")} />
                </DockButton>
              )}
            </Menu>

            <Menu
              label="Appearance"
              items={(["light", "dark", "system"] as ThemePref[]).map((p) => ({
                id: p,
                label: p === "system" ? "System" : p === "dark" ? "Dark" : "Light",
                icon: p === "system" ? <Monitor size={14} /> : p === "dark" ? <Moon size={14} /> : <Sun size={14} />,
                checked: pref === p,
                onSelect: () => chooseTheme(p),
              }))}
            >
              {(t) => (
                <DockButton
                  trigger={{
                    ...t,
                    ref: (el) => {
                      themeBtn.current = el;
                      if (typeof t.ref === "function") t.ref(el);
                    },
                  }}
                  label="Appearance"
                >
                  {pref === "system" ? <Monitor size={18} aria-hidden="true" /> : theme === "dark" ? <Moon size={18} aria-hidden="true" /> : <Sun size={18} aria-hidden="true" />}
                </DockButton>
              )}
            </Menu>
          </motion.nav>
        </div>

        {/* Top bar */}
        <motion.header
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 pb-3 pt-4 sm:px-6 lg:grid-cols-[1fr_auto_1fr] lg:gap-5 lg:pb-5 lg:pl-[104px] lg:pr-7 lg:pt-[22px]"
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, ease: EXPO }}
        >
          <button type="button" onClick={() => go("overview")} className="inline-flex min-w-0 items-center gap-2.5 justify-self-start rounded-[14px] text-left" aria-label="Anchor overview">
            <span className="grid h-10 w-10 flex-none place-items-center rounded-[13px] bg-[var(--cb-pill)] text-[var(--cb-on-pill)]">
              <Anchor size={20} strokeWidth={2.1} aria-hidden="true" />
            </span>
            <span className="grid min-w-0 leading-[1.2]">
              <b className="truncate text-[17px] font-bold tracking-[-0.02em]">Anchor</b>
              <small className="text-[12px] text-[var(--cb-muted)] max-sm:hidden">Operator</small>
            </span>
          </button>

          <div className="hidden lg:block">
            <NavTabs label="Pages" items={VIEWS.map((v) => ({ id: v.id, label: v.label, count: v.id === "runs" ? active : undefined }))} value={view} onChange={go} />
          </div>

          <div className="flex items-center gap-2 justify-self-end">
            <div className="glass inline-flex h-9 items-center gap-2 rounded-[12px] pl-3 pr-3.5 text-[13px] font-semibold" title={c.label}>
              <span className={cn("relative h-[7px] w-[7px] rounded-full bg-current", !DEMO && conn === "live" && refreshMs > 0 && "cb-ping")} style={{ color: c.colour }} aria-hidden="true" />
              <Odometer value={active} />
              <span className="font-medium text-[var(--cb-muted)] max-md:hidden">active</span>
              <span className="sr-only">
                {active} active runs. {c.label}.
              </span>
            </div>
            <GlassButton variant="primary" onClick={() => openNew()} className="max-sm:hidden">
              <Plus size={15} aria-hidden="true" />
              New run
            </GlassButton>
          </div>
        </motion.header>

        <main className="cb-scroll min-w-0 flex-1 px-4 pb-[120px] sm:px-6 lg:overflow-y-auto lg:pb-10 lg:pl-[104px] lg:pr-7">
          <div className="mb-5 flex min-h-12 items-center gap-4 max-md:mb-4">
            <RiseTitle key={view} text={VIEWS.find((v) => v.id === view)?.label ?? ""} />
            {DEMO && (
              <a
                href="https://github.com/revanth055/Anchor"
                className="glass inline-flex h-7 items-center gap-1.5 rounded-[9px] px-2.5 text-[12.5px] font-semibold text-[var(--cb-muted)] hover:text-[var(--cb-text)]"
                title="Runs recorded from a real Anchor runtime. Clone the repo to run it yourself."
              >
                <ExternalLink size={13} aria-hidden="true" />
                Preview with recorded runs
              </a>
            )}
            {conn === "offline" && (
              <span className="inline-flex h-7 items-center gap-1.5 rounded-[9px] bg-[color-mix(in_srgb,var(--st-red)_12%,transparent)] px-2.5 text-[12.5px] font-semibold text-[var(--st-red)]">
                <StatusGlyph status="failed" size={14} />
                Server unreachable
              </span>
            )}
          </div>

          <motion.div key={view} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: EXPO }}>
            {view === "overview" && (
              <Overview
                runs={runs}
                now={clock}
                onOpenRun={setRunId}
                onShowRuns={(status?: RunStatus) => showRuns(status ? { status } : {})}
                onRetry={(id) => void retry(id)}
                onSendEvent={setRunId}
              />
            )}
            {view === "runs" && (
              <Runs
                runs={runs}
                loaded={loaded}
                workflows={workflows}
                query={query}
                onQuery={(q) => setQuery((cur) => ({ ...cur, ...q }))}
                now={clock}
                onOpenRun={setRunId}
                selectedId={runId}
                searchRef={searchRef as Ref<HTMLInputElement>}
              />
            )}
            {view === "workflows" && <Workflows workflows={workflows} runs={runs} now={clock} onStart={(w) => openNew(w)} onShowRuns={(workflow) => showRuns({ workflow })} />}
          </motion.div>
        </main>
      </div>

      <RunSheet runId={runId} listRun={runs.find((r) => r.id === runId)} tick={updatedAt} now={now} onClose={() => setRunId(null)} onChanged={() => void refresh()} />
      <NewRunSheet
        open={newRun.open}
        onClose={() => setNewRun((s) => ({ ...s, open: false }))}
        workflows={workflows}
        initial={newRun.workflow}
        onStarted={(run) => {
          setNewRun({ open: false, workflow: null });
          void refresh();
          setRunId(run.id);
        }}
      />
    </div>
  );
}

function DockButton({ label, tip, hint, onClick, trigger, className, children }: {
  label: string;
  tip?: string;
  hint?: string;
  onClick?: () => void;
  trigger?: MenuTrigger;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      ref={trigger?.ref}
      {...trigger?.props}
      type="button"
      onClick={trigger ? trigger.toggle : onClick}
      aria-label={label}
      className={cn("cb-dock-btn", className)}
    >
      {children}
      <span className="cb-tipr text-[12.5px]">
        {tip ?? label}
        {hint && <span className="ag-kbd ml-2">{hint}</span>}
      </span>
    </button>
  );
}

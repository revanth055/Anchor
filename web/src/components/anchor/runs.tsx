import { useMemo, type Ref } from "react";
import { motion } from "motion/react";
import { ArrowUpDown, ChevronDown, Inbox, Search, Workflow } from "lucide-react";
import { Land } from "@/components/ui/corbel-sales-dashboard";
import { GlassButton } from "@/components/ui/glass-button";
import type { Run, RunStatus } from "@/lib/api";
import { RUN_STATUSES, STATUS_LABEL, formatDuration, id8, relativeTime, runDurationMs, ACTIVE } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Empty, Menu, Segmented, StatusGlyph } from "./primitives";

export type StatusFilter = "all" | RunStatus;
export type Sort = "updated" | "newest" | "oldest" | "longest";
const SORTS: { id: Sort; label: string }[] = [
  { id: "updated", label: "Last updated" },
  { id: "newest", label: "Newest first" },
  { id: "oldest", label: "Oldest first" },
  { id: "longest", label: "Longest running" },
];

export interface RunsQuery {
  status: StatusFilter;
  workflow: string;
  search: string;
  sort: Sort;
}

export function Runs({ runs, loaded, workflows, query, onQuery, now, onOpenRun, selectedId, searchRef }: {
  runs: Run[];
  loaded: boolean;
  workflows: string[];
  query: RunsQuery;
  onQuery: (q: Partial<RunsQuery>) => void;
  now: number;
  onOpenRun: (id: string) => void;
  selectedId: string | null;
  searchRef: Ref<HTMLInputElement>;
}) {
  const scoped = useMemo(() => runs.filter((r) => !query.workflow || r.workflow === query.workflow), [runs, query.workflow]);

  const counts = useMemo(() => {
    const c: Partial<Record<StatusFilter, number>> = { all: scoped.length };
    for (const s of RUN_STATUSES) c[s] = scoped.filter((r) => r.status === s).length;
    return c;
  }, [scoped]);

  const tabs = useMemo(
    () => [{ id: "all" as StatusFilter, label: "All" }, ...RUN_STATUSES.filter((s) => s !== "pending" || counts.pending).map((s) => ({ id: s as StatusFilter, label: STATUS_LABEL[s] }))],
    [counts.pending],
  );

  const shown = useMemo(() => {
    const q = query.search.trim().toLowerCase();
    const list = scoped.filter((r) => (query.status === "all" || r.status === query.status) && (!q || r.id.toLowerCase().includes(q) || r.workflow.toLowerCase().includes(q)));
    const t = (d: string) => new Date(d).getTime();
    const by: Record<Sort, (a: Run, b: Run) => number> = {
      updated: (a, b) => t(b.updated_at) - t(a.updated_at),
      newest: (a, b) => t(b.created_at) - t(a.created_at),
      oldest: (a, b) => t(a.created_at) - t(b.created_at),
      longest: (a, b) => runDurationMs(b, now) - runDurationMs(a, now),
    };
    return list.sort(by[query.sort]);
  }, [scoped, query, now]);

  return (
    <div className="flex flex-col gap-4">
      <div className="cb-noscroll -m-[3px] overflow-x-auto p-[3px]">
        <div className="min-w-max">
          <Segmented label="Status" items={tabs} value={query.status} onChange={(status) => onQuery({ status })} counts={counts} />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-0 flex-[1_1_240px] sm:max-w-[340px]">
          <span className="sr-only">Search runs</span>
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--cb-faint)]" aria-hidden="true" />
          <input ref={searchRef} className="ag-input glass pl-9 pr-9" placeholder="Run ID or workflow" value={query.search} onChange={(e) => onQuery({ search: e.target.value })} />
          <span className="ag-kbd pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2">/</span>
        </label>
        <Menu
          label="Workflow"
          items={[
            { id: "", label: "All workflows", checked: !query.workflow, onSelect: () => onQuery({ workflow: "" }) },
            ...workflows.map((w, i) => ({ id: w, label: w, separatorBefore: i === 0, checked: query.workflow === w, onSelect: () => onQuery({ workflow: w }) })),
          ]}
        >
          {(t) => (
            <GlassButton ref={t.ref} {...t.props} onClick={t.toggle}>
              <Workflow size={15} aria-hidden="true" />
              {query.workflow || "All workflows"}
              <ChevronDown size={14} aria-hidden="true" className={cn("transition-transform", t.open && "rotate-180")} />
            </GlassButton>
          )}
        </Menu>
        <Menu label="Sort" align="end" items={SORTS.map((s) => ({ id: s.id, label: s.label, checked: query.sort === s.id, onSelect: () => onQuery({ sort: s.id }) }))}>
          {(t) => (
            <GlassButton ref={t.ref} {...t.props} onClick={t.toggle} className="ml-auto">
              <ArrowUpDown size={15} aria-hidden="true" />
              {SORTS.find((s) => s.id === query.sort)?.label}
            </GlassButton>
          )}
        </Menu>
      </div>

      <Land i={1} className="glass overflow-hidden" label="Runs">
        <div className="cb-scroll overflow-x-auto">
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="text-left text-[11.5px] text-[var(--cb-faint)]">
                <th scope="col" className="border-b border-[var(--cb-line)] py-2.5 pl-5 pr-3 font-semibold">Run</th>
                <th scope="col" className="border-b border-[var(--cb-line)] px-3 py-2.5 font-semibold">Workflow</th>
                <th scope="col" className="border-b border-[var(--cb-line)] px-3 py-2.5 font-semibold max-md:hidden">Started</th>
                <th scope="col" className="border-b border-[var(--cb-line)] px-3 py-2.5 text-right font-semibold">Duration</th>
                <th scope="col" className="border-b border-[var(--cb-line)] py-2.5 pl-3 pr-5 font-semibold">Status</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r, i) => {
                const live = ACTIVE.has(r.status);
                return (
                  <motion.tr
                    key={r.id}
                    tabIndex={0}
                    aria-label={`${r.workflow} run ${id8(r.id)}, ${STATUS_LABEL[r.status]}`}
                    aria-selected={selectedId === r.id}
                    onClick={() => onOpenRun(r.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onOpenRun(r.id);
                      }
                    }}
                    className={cn(
                      "cursor-pointer border-b border-[var(--cb-line)] transition-colors last:border-b-0 hover:bg-[var(--cb-surface-2)] focus-visible:outline-offset-[-2px]",
                      selectedId === r.id && "bg-[var(--cb-surface-2)]",
                    )}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.4, ease: [0.22, 1, 0.36, 1], delay: Math.min(i, 12) * 0.025 }}
                  >
                    <td className="h-12 py-1.5 pl-5 pr-3">
                      <span className="ag-mono text-[12.5px] font-medium">{id8(r.id)}</span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-1.5 font-semibold">{r.workflow}</td>
                    <td className="whitespace-nowrap px-3 py-1.5 text-[var(--cb-muted)] max-md:hidden">{relativeTime(r.created_at, now)}</td>
                    <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-[var(--cb-muted)]">
                      {formatDuration(runDurationMs(r, now))}
                      {live && <span className="sr-only"> so far</span>}
                    </td>
                    <td className="whitespace-nowrap py-1.5 pl-3 pr-5">
                      <span className="inline-flex items-center gap-2 font-medium">
                        <StatusGlyph status={r.status} size={15} />
                        {STATUS_LABEL[r.status]}
                      </span>
                    </td>
                  </motion.tr>
                );
              })}
            </tbody>
          </table>
          {!shown.length &&
            (loaded ? (
              <Empty icon={<Inbox size={18} />} title={runs.length ? "No matching runs" : "No runs yet"}>
                {runs.length ? "Try another status or clear the search." : "Start one with New run."}
              </Empty>
            ) : (
              <Empty icon={<StatusGlyph status="running" size={18} />} title="Loading runs" />
            ))}
        </div>
      </Land>
    </div>
  );
}

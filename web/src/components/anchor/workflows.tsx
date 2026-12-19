import { useMemo } from "react";
import { motion } from "motion/react";
import { ArrowRight, Play, Workflow as WorkflowIcon } from "lucide-react";
import { MiniRing } from "@/components/ui/corbel-sales-dashboard";
import { GlassButton } from "@/components/ui/glass-button";
import type { Run } from "@/lib/api";
import { ACTIVE, num, relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Empty } from "./primitives";

export function Workflows({ workflows, runs, now, onStart, onShowRuns }: {
  workflows: string[];
  runs: Run[];
  now: number;
  onStart: (workflow: string) => void;
  onShowRuns: (workflow: string) => void;
}) {
  const cards = useMemo(
    () =>
      workflows.map((name) => {
        const mine = runs.filter((r) => r.workflow === name);
        const completed = mine.filter((r) => r.status === "completed").length;
        const failed = mine.filter((r) => r.status === "failed").length;
        const finished = completed + failed + mine.filter((r) => r.status === "cancelled").length;
        const last = mine.reduce<Run | null>((a, r) => (!a || r.created_at > a.created_at ? r : a), null);
        return { name, total: mine.length, active: mine.filter((r) => ACTIVE.has(r.status)).length, failed, rate: finished ? completed / finished : null, last };
      }),
    [workflows, runs],
  );

  if (!workflows.length) return <Empty icon={<WorkflowIcon size={18} />} title="No workflows registered" />;

  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {cards.map((c, i) => (
        <motion.article
          key={c.name}
          className="glass flex flex-col p-5"
          initial={{ opacity: 0, y: 18, scale: 0.985 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1], delay: 0.05 + i * 0.06 }}
        >
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 flex-none place-items-center rounded-[12px] bg-[var(--cb-pill)] text-[var(--cb-on-pill)]" aria-hidden="true">
              <WorkflowIcon size={18} />
            </span>
            <div className="grid min-w-0 flex-1">
              <h2 className="truncate text-[15px] font-semibold">{c.name}</h2>
              <p className="text-[12px] text-[var(--cb-faint)]">{c.last ? `Last run ${relativeTime(c.last.created_at, now)}` : "Never run"}</p>
            </div>
            {c.rate !== null && (
              <span className="flex flex-none" title={`${Math.round(c.rate * 100)}% of finished runs completed`}>
                <MiniRing share={c.rate} delay={0.2 + i * 0.06} />
              </span>
            )}
          </div>

          <dl className="m-0 mt-5 grid grid-cols-3 gap-2 border-t border-dashed border-[var(--cb-line-2)] pt-4">
            {[
              ["Runs", c.total, false],
              ["Active", c.active, false],
              ["Failed", c.failed, c.failed > 0],
            ].map(([label, value, red]) => (
              <div key={String(label)} className="grid gap-0.5">
                <dt className="text-[11.5px] font-semibold text-[var(--cb-faint)]">{label}</dt>
                <dd className={cn("m-0 text-[20px] font-semibold tracking-[-0.02em] tabular-nums", red && "text-[var(--st-red)]")}>{num(Number(value))}</dd>
              </div>
            ))}
          </dl>

          <div className="mt-5 flex gap-2">
            <GlassButton variant="primary" size="sm" onClick={() => onStart(c.name)}>
              <Play size={13} aria-hidden="true" />
              Start run
            </GlassButton>
            <GlassButton size="sm" onClick={() => onShowRuns(c.name)} disabled={!c.total}>
              View runs <ArrowRight size={13} aria-hidden="true" />
            </GlassButton>
          </div>
        </motion.article>
      ))}
    </div>
  );
}

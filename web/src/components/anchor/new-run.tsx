import { useEffect, useRef, useState } from "react";
import { ChevronDown, MoreHorizontal, Play, RotateCcw, Wand2, Workflow } from "lucide-react";
import { GlassButton } from "@/components/ui/glass-button";
import { api, type Run } from "@/lib/api";
import { pretty, sampleInput } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Menu, Sheet, useToast } from "./primitives";

/** Input drafts per workflow, kept while the page is open. */
const drafts = new Map<string, string>();

export function NewRunSheet({ open, onClose, workflows, initial, onStarted }: {
  open: boolean;
  onClose: () => void;
  workflows: string[];
  initial: string | null;
  onStarted: (run: Run) => void;
}) {
  const toast = useToast();
  const [workflow, setWorkflow] = useState("");
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);

  const pick = (w: string) => {
    setWorkflow(w);
    setInput(drafts.get(w) ?? sampleInput(w));
  };

  useEffect(() => {
    if (!open) return;
    const w = initial && workflows.includes(initial) ? initial : workflow || workflows[0] || "";
    if (w) pick(w);
    const t = window.setTimeout(() => area.current?.focus(), 120);
    return () => window.clearTimeout(t);
    // Runs only when the sheet opens, so a refresh never resets what was typed.
  }, [open]);

  const edit = (text: string) => {
    setInput(text);
    if (workflow) drafts.set(workflow, text);
  };

  const start = async () => {
    if (!workflow) return;
    let parsed: unknown;
    try {
      parsed = input.trim() ? JSON.parse(input) : {};
    } catch {
      toast("Input is not valid JSON", "err");
      return;
    }
    setBusy(true);
    try {
      const run = await api.start(workflow, parsed);
      drafts.delete(workflow);
      toast(`Started ${workflow}`);
      onStarted(run);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "err");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      label="New run"
      title={<span className="text-[19px] font-semibold tracking-[-0.02em]">New run</span>}
      footer={
        <>
          <span className="mr-auto flex items-center gap-1 text-[12px] text-[var(--cb-faint)]">
            <span className="ag-kbd">Ctrl</span>
            <span className="ag-kbd">Enter</span>
          </span>
          <GlassButton onClick={onClose}>Cancel</GlassButton>
          <GlassButton variant="primary" disabled={busy || !workflow} onClick={() => void start()}>
            <Play size={14} aria-hidden="true" />
            Start run
          </GlassButton>
        </>
      }
    >
      <div className="grid gap-1.5">
        <span className="text-[12px] font-semibold text-[var(--cb-faint)]">Workflow</span>
        <Menu label="Workflow" items={workflows.map((w) => ({ id: w, label: w, checked: w === workflow, onSelect: () => pick(w) }))}>
          {(t) => (
            <GlassButton ref={t.ref} {...t.props} onClick={t.toggle} className="w-full justify-start">
              <Workflow size={15} aria-hidden="true" />
              <span className="flex-1 text-left">{workflow || "Choose a workflow"}</span>
              <ChevronDown size={14} aria-hidden="true" className={cn("transition-transform", t.open && "rotate-180")} />
            </GlassButton>
          )}
        </Menu>
      </div>

      <div className="grid gap-1.5">
        <div className="flex items-center">
          <label htmlFor="new-run-input" className="text-[12px] font-semibold text-[var(--cb-faint)]">Input</label>
          <Menu
            label="Input actions"
            align="end"
            items={[
              {
                id: "format",
                label: "Format JSON",
                icon: <Wand2 size={14} />,
                onSelect: () => {
                  try {
                    edit(pretty(JSON.parse(input)));
                  } catch {
                    toast("Input is not valid JSON", "err");
                  }
                },
              },
              { id: "reset", label: "Reset to sample", icon: <RotateCcw size={14} />, disabled: !workflow, onSelect: () => edit(sampleInput(workflow)) },
            ]}
          >
            {(t) => (
              <button ref={t.ref} {...t.props} type="button" onClick={t.toggle} aria-label="Input actions" className="ml-auto grid h-7 w-7 place-items-center rounded-[9px] text-[var(--cb-muted)] hover:bg-[var(--cb-well)] hover:text-[var(--cb-text)] aria-expanded:bg-[var(--cb-well)]">
                <MoreHorizontal size={16} aria-hidden="true" />
              </button>
            )}
          </Menu>
        </div>
        <textarea
          id="new-run-input"
          ref={area}
          className="ag-input min-h-[280px]"
          spellCheck={false}
          value={input}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void start();
            }
          }}
        />
      </div>
    </Sheet>
  );
}

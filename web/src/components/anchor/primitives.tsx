import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronRight, X } from "lucide-react";
import { BACK, EXPO } from "@/components/ui/corbel-sales-dashboard";
import { STATUS_LABEL, pretty, type AnyStatus } from "@/lib/format";
import { cn } from "@/lib/utils";

/* ── Status ─────────────────────────────────────────────────────────────
   Glyphs after chatcn's Run Status; colours are Apple's system colours. */
const TONE: Record<AnyStatus, string> = {
  completed: "var(--st-green)",
  failed: "var(--st-red)",
  waiting: "var(--st-yellow)",
  waiting_event: "var(--st-yellow)",
  retrying: "var(--st-orange)",
  running: "var(--cb-text)",
  sleeping: "var(--st-gray)",
  pending: "var(--st-gray)",
  cancelled: "var(--st-gray)",
};
export const statusTone = (s: AnyStatus) => TONE[s];

const HAND = (
  <>
    <path d="M6.25 14.5V8.25a1.75 1.75 0 0 1 3.5 0v3.25" />
    <path d="M9.75 11V6a1.75 1.75 0 0 1 3.5 0v5" />
    <path d="M13.25 11V7a1.75 1.75 0 0 1 3.5 0v4.5" />
    <path d="M16.75 12v-2a1.75 1.75 0 0 1 3.5 0v6.75a4.5 4.5 0 0 1-4.5 4.5H10.1a3 3 0 0 1-2.25-1.01l-4.32-4.89a1.25 1.25 0 0 1-.2-1.33l.02-.06a1.25 1.25 0 0 1 1.91-.48l.99.77" />
  </>
);
const PATHS: Partial<Record<AnyStatus, ReactNode>> = {
  completed: <path d="m4.5 12.75 3.23 3.23a2.5 2.5 0 0 0 3.54 0l8.48-8.48" />,
  failed: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m9 9 6 6" />
      <path d="m15 9-6 6" />
    </>
  ),
  waiting: HAND,
  waiting_event: HAND,
  sleeping: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  retrying: (
    <>
      <path d="M3.5 12a8.5 8.5 0 1 0 2.5-6" />
      <path d="M3.5 4v4.5H8" />
    </>
  ),
  cancelled: (
    <>
      <circle cx="12" cy="12" r="9" />
      <rect x="9" y="9" width="6" height="6" rx="1.5" />
    </>
  ),
  pending: <circle cx="12" cy="12" r="9" strokeDasharray="3.2 3.2" />,
};

export function StatusGlyph({ status, size = 16, className }: { status: AnyStatus; size?: number; className?: string }) {
  return (
    <span className={cn("inline-grid flex-none place-items-center", className)} style={{ color: TONE[status], width: size, height: size }} aria-hidden="true">
      {status === "running" ? (
        <svg viewBox="0 0 16 16" fill="none" className="ag-spin h-full w-full">
          <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeOpacity="0.2" strokeWidth="1.6" />
          <path d="M8 1.75A6.25 6.25 0 0 1 14.25 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className="h-full w-full">
          {PATHS[status] ?? PATHS.pending}
        </svg>
      )}
    </span>
  );
}

export function StatusBadge({ status, className }: { status: AnyStatus; className?: string }) {
  return (
    <span className={cn("inline-flex h-6 items-center gap-1.5 rounded-[8px] bg-[var(--cb-well)] pl-1.5 pr-2 text-[12px] font-semibold", className)}>
      <StatusGlyph status={status} size={14} />
      {STATUS_LABEL[status]}
    </span>
  );
}

/* ── Segmented control (Corbel's, as a rounded rectangle) ───────────────── */
export function Segmented<T extends string>({
  items,
  value,
  onChange,
  label,
  counts,
  small = false,
}: {
  items: { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  counts?: Partial<Record<T, number>>;
  small?: boolean;
}) {
  const i = Math.max(0, items.findIndex((x) => x.id === value));
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const n = (i + (e.key === "ArrowRight" ? 1 : items.length - 1)) % items.length;
    const next = items[n];
    if (!next) return;
    onChange(next.id);
    e.currentTarget.querySelectorAll("button")[n]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={onKey} className="relative inline-grid auto-cols-fr grid-flow-col rounded-[12px] bg-[var(--cb-well)] p-[3px]">
      <span className="pointer-events-none absolute inset-y-[3px] left-[3px]" style={{ width: `calc((100% - 6px) / ${items.length})` }} aria-hidden="true">
        <motion.span
          className="block h-full rounded-[9px] bg-[var(--ag-thumb)] shadow-[0_1px_2px_rgba(0,0,0,.06),0_3px_10px_-2px_rgba(60,40,20,.14)]"
          initial={false}
          animate={{ x: `${i * 100}%` }}
          transition={{ duration: 0.5, ease: EXPO }}
        />
      </span>
      {items.map((it) => {
        const on = it.id === value;
        const n = counts?.[it.id];
        return (
          <button
            key={it.id}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(it.id)}
            className={cn(
              "relative z-[1] inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[9px] font-semibold transition-colors",
              small ? "h-7 px-2.5 text-[12px]" : "h-8 px-3 text-[12.5px]",
              on ? "text-[var(--cb-text)]" : "text-[var(--cb-muted)] hover:text-[var(--cb-text)]",
            )}
          >
            {it.label}
            {n !== undefined && <span className={cn("min-w-4 text-[11px] tabular-nums", on ? "text-[var(--cb-muted)]" : "text-[var(--cb-faint)]")}>{n}</span>}
          </button>
        );
      })}
    </div>
  );
}

/* ── Top navigation: one glass bar, a pill that travels between pages ───── */
export function NavTabs<T extends string>({ items, value, onChange, label }: { items: { id: T; label: string; count?: number }[]; value: T; onChange: (v: T) => void; label: string }) {
  const layout = useId();
  return (
    <nav aria-label={label} className="glass flex gap-0.5 rounded-[16px] p-1">
      {items.map((it) => {
        const on = it.id === value;
        return (
          <button
            key={it.id}
            type="button"
            aria-current={on ? "page" : undefined}
            onClick={() => onChange(it.id)}
            className={cn("relative h-9 rounded-[12px] px-4 text-[13px] font-semibold transition-colors", !on && "text-[var(--cb-muted)] hover:text-[var(--cb-text)]")}
          >
            {on && <motion.span layoutId={`nav-${layout}`} className="absolute inset-0 rounded-[12px] bg-[var(--cb-pill)]" transition={{ type: "spring", bounce: 0.16, duration: 0.5 }} />}
            <span className={cn("relative z-[1] inline-flex items-center gap-1.5", on && "text-[var(--cb-on-pill)]")}>
              {it.label}
              {it.count ? <span className={cn("rounded-[6px] px-1.5 text-[11px] leading-[18px] tabular-nums", on ? "bg-white/15 dark:bg-black/10" : "bg-[var(--cb-well)]")}>{it.count}</span> : null}
            </span>
          </button>
        );
      })}
    </nav>
  );
}

/* ── Dropdown menu: a glass layer in a portal, with keyboard support ───── */
export interface MenuItem {
  id: string;
  label: ReactNode;
  icon?: ReactNode;
  hint?: ReactNode;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  /** Return "keep" to leave the menu open. */
  onSelect?: () => void | "keep";
}

export interface MenuTrigger {
  ref: Ref<HTMLButtonElement>;
  open: boolean;
  toggle: () => void;
  props: { "aria-haspopup": "menu"; "aria-expanded": boolean; "aria-controls"?: string };
}

export function Menu({ items, label, align = "start", heading, children }: { items: MenuItem[]; label: string; align?: "start" | "end"; heading?: string; children: (t: MenuTrigger) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left?: number; right?: number } | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  const place = useCallback(() => {
    const r = trigger.current?.getBoundingClientRect();
    if (!r) return;
    const below = window.innerHeight - r.bottom;
    const up = below < 280 && r.top > below;
    const x = align === "end" ? { right: Math.max(8, window.innerWidth - r.right) } : { left: Math.max(8, r.left) };
    setPos(up ? { bottom: window.innerHeight - r.top + 6, ...x } : { top: r.bottom + 6, ...x });
  }, [align]);

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  }, []);

  const toggle = useCallback(() => {
    setOpen((o) => {
      if (!o) place();
      return !o;
    });
  }, [place]);

  useLayoutEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (menu.current?.contains(t) || trigger.current?.contains(t)) return;
      setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close(true);
      }
    };
    const away = (e: Event) => {
      if (menu.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("resize", away);
    window.addEventListener("scroll", away, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", away);
      window.removeEventListener("scroll", away, true);
    };
  }, [open, close]);

  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const els = [...(menu.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
    const at = els.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => els[(n + els.length) % els.length]?.focus();
    if (e.key === "ArrowDown") { e.preventDefault(); go(at + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); go(at - 1); }
    else if (e.key === "Home") { e.preventDefault(); go(0); }
    else if (e.key === "End") { e.preventDefault(); go(els.length - 1); }
    else if (e.key === "Tab") close(false);
  };

  return (
    <>
      {children({
        ref: (el) => {
          trigger.current = el;
        },
        open,
        toggle,
        props: { "aria-haspopup": "menu", "aria-expanded": open, "aria-controls": open ? id : undefined },
      })}
      {createPortal(
        <AnimatePresence>
          {open && pos && (
            <motion.div
              ref={menu}
              id={id}
              role="menu"
              aria-label={label}
              onKeyDown={onKey}
              className="glass-strong ag-menu fixed z-[90]"
              style={pos}
              initial={{ opacity: 0, scale: 0.97, y: pos.top !== undefined ? -4 : 4 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.12 } }}
              transition={{ duration: 0.22, ease: BACK }}
            >
              {heading && <p className="px-2.5 pb-1 pt-1.5 text-[11px] font-semibold text-[var(--cb-faint)]">{heading}</p>}
              {items.map((it) => (
                <div key={it.id}>
                  {it.separatorBefore && <div className="mx-2 my-1 h-px bg-[var(--cb-line)]" role="separator" />}
                  <button
                    type="button"
                    role={it.checked === undefined ? "menuitem" : "menuitemradio"}
                    aria-checked={it.checked}
                    disabled={it.disabled}
                    className={cn("ag-item", it.danger && "danger")}
                    onClick={() => {
                      if (it.onSelect?.() !== "keep") close(true);
                    }}
                  >
                    {it.icon && <span className="grid w-4 flex-none place-items-center text-[var(--cb-muted)] [.danger_&]:text-current">{it.icon}</span>}
                    <span className="min-w-0 flex-1 truncate">{it.label}</span>
                    {it.hint && <span className="flex-none text-[11.5px] text-[var(--cb-faint)]">{it.hint}</span>}
                    {it.checked && <Check size={14} strokeWidth={2.4} className="flex-none" aria-hidden="true" />}
                  </button>
                </div>
              ))}
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}

/* ── Side sheet: Corbel's floating drawer card, in strong glass ─────────── */
export function Sheet({ open, onClose, title, label, actions, footer, children }: { open: boolean; onClose: () => void; title: ReactNode; label: string; actions?: ReactNode; footer?: ReactNode; children: ReactNode }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const t = window.setTimeout(() => closeRef.current?.focus(), 60);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("keydown", onKey);
      back?.focus();
    };
  }, [open, onClose]);

  return createPortal(
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[70]">
          <motion.div className="absolute inset-0 bg-[var(--ag-dim)]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }} onClick={onClose} />
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={label}
            className="glass-strong absolute bottom-3 right-3 top-3 flex w-[min(500px,calc(100vw-24px))] flex-col overflow-hidden rounded-[26px] max-sm:inset-0 max-sm:w-full max-sm:rounded-none"
            initial={{ x: "106%" }}
            animate={{ x: 0 }}
            exit={{ x: "106%" }}
            transition={{ duration: 0.55, ease: EXPO }}
          >
            <div className="flex items-center gap-2 border-b border-[var(--cb-line)] py-4 pl-5 pr-3">
              <div className="min-w-0 flex-1">{title}</div>
              {actions}
              <button ref={closeRef} type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-[11px] text-[var(--cb-muted)] transition-colors hover:bg-[var(--cb-well)] hover:text-[var(--cb-text)]">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="cb-scroll grid flex-1 content-start gap-5 overflow-y-auto p-5">{children}</div>
            {footer && <div className="flex items-center justify-end gap-2 border-t border-[var(--cb-line)] px-5 py-3.5 max-sm:pb-[max(14px,env(safe-area-inset-bottom))]">{footer}</div>}
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/* ── Toasts ─────────────────────────────────────────────────────────────── */
interface Toast {
  id: number;
  text: string;
  kind: "ok" | "err";
}
const ToastContext = createContext<(text: string, kind?: Toast["kind"]) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toast = useCallback((text: string, kind: Toast["kind"] = "ok") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, kind }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3000);
  }, []);
  return (
    <ToastContext.Provider value={toast}>
      {children}
      {createPortal(
        <div className="pointer-events-none fixed inset-x-3 bottom-[96px] z-[95] grid justify-items-center gap-2 lg:bottom-5" role="status" aria-live="polite">
          <AnimatePresence>
            {toasts.map((t) => (
              <motion.div
                key={t.id}
                layout
                className="glass-strong pointer-events-auto flex max-w-[min(420px,calc(100vw-36px))] items-center gap-2.5 rounded-[14px] py-2.5 pl-3 pr-4 text-[13px] font-semibold"
                initial={{ opacity: 0, y: 16, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.98, transition: { duration: 0.2 } }}
                transition={{ duration: 0.45, ease: BACK }}
              >
                <StatusGlyph status={t.kind === "err" ? "failed" : "completed"} size={16} />
                {t.text}
              </motion.div>
            ))}
          </AnimatePresence>
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

/* ── JSON, highlighted without innerHTML ────────────────────────────────── */
const TOKEN = /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g;

export function JsonView({ value, className }: { value: unknown; className?: string }) {
  const raw = pretty(value);
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of raw.matchAll(TOKEN)) {
    const tok = m[0];
    const at = m.index ?? 0;
    if (at > last) parts.push(raw.slice(last, at));
    const cls = tok.startsWith('"') ? (/:$/.test(tok) ? "json-key" : "json-str") : tok === "null" ? "json-null" : tok === "true" || tok === "false" ? "json-bool" : "json-num";
    parts.push(<span key={at} className={cls}>{tok}</span>);
    last = at + tok.length;
  }
  if (last < raw.length) parts.push(raw.slice(last));
  return <pre className={cn("ag-mono m-0 overflow-x-auto whitespace-pre text-[12px] leading-[1.6]", className)}>{parts}</pre>;
}

/** A labelled block of JSON that opens and closes; its state survives refreshes by key. */
const openFolds = new Set<string>();
export function Fold({ id, title, value, defaultOpen = false, tone }: { id: string; title: string; value: unknown; defaultOpen?: boolean; tone?: "red" }) {
  const [open, setOpen] = useState(() => (openFolds.has(id) ? true : defaultOpen));
  const preview = JSON.stringify(value) ?? "null";
  return (
    <div className={cn("overflow-hidden rounded-[14px] bg-[var(--cb-well)]", tone === "red" && "bg-[color-mix(in_srgb,var(--st-red)_9%,transparent)]")}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen((o) => {
            if (o) openFolds.delete(id);
            else openFolds.add(id);
            return !o;
          });
        }}
        className="flex h-9 w-full items-center gap-2 px-3 text-left text-[12.5px] font-semibold"
      >
        <ChevronRight size={14} aria-hidden="true" className={cn("flex-none transition-transform", open && "rotate-90")} />
        <span className={cn("flex-none", tone === "red" && "text-[var(--st-red)]")}>{title}</span>
        {!open && <span className="ag-mono min-w-0 flex-1 truncate text-[11.5px] font-normal text-[var(--cb-faint)]">{preview}</span>}
      </button>
      {open && (
        <div className="border-t border-[var(--cb-line)] px-3 py-2.5">
          {tone === "red" && typeof value === "object" && value && "message" in value ? (
            <ErrorText error={value as { message: string; stack?: string }} />
          ) : (
            <JsonView value={value} />
          )}
        </div>
      )}
    </div>
  );
}

function ErrorText({ error }: { error: { name?: string; message: string; stack?: string } }) {
  return (
    <div className="grid gap-2">
      <p className="text-[13px] font-semibold text-[var(--st-red)]">{error.name ? `${error.name}: ` : ""}{error.message}</p>
      {error.stack && <pre className="ag-mono m-0 whitespace-pre-wrap break-words text-[11.5px] leading-[1.55] text-[var(--cb-muted)] [overflow-wrap:anywhere]">{error.stack}</pre>}
    </div>
  );
}

export function SectionTitle({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-2.5 flex items-center gap-2">
      <h3 className="text-[13px] font-semibold">{children}</h3>
      {aside && <div className="ml-auto">{aside}</div>}
    </div>
  );
}

export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="grid place-items-center gap-2 px-6 py-14 text-center">
      <span className="grid h-11 w-11 place-items-center rounded-[14px] bg-[var(--cb-well)] text-[var(--cb-muted)]">{icon}</span>
      <p className="text-[14px] font-semibold">{title}</p>
      {children && <div className="text-[12.5px] text-[var(--cb-faint)]">{children}</div>}
    </div>
  );
}

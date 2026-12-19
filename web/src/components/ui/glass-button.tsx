import { useEffect, useRef, type ButtonHTMLAttributes, type Ref } from "react";
import { attachGlass } from "@/lib/liquid-glass";
import { cn } from "@/lib/utils";

export interface GlassButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "danger" | "ghost";
  size?: "sm" | "md";
  /** Square, for a button that holds only an icon. */
  icon?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

/**
 * A rounded-rectangle button of liquid glass. The WebGL 2 shader in lib/liquid-glass draws its glass
 * into the canvas behind the label; without WebGL 2 the CSS glass in index.css stays.
 */
export function GlassButton({ variant = "secondary", size = "md", icon = false, className, children, ref, type = "button", ...rest }: GlassButtonProps) {
  const host = useRef<HTMLButtonElement | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (variant === "ghost" || !host.current || !canvas.current) return;
    return attachGlass(host.current, canvas.current, variant);
  }, [variant]);

  return (
    <button
      {...rest}
      type={type}
      ref={(el) => {
        host.current = el;
        if (typeof ref === "function") ref(el);
        else if (ref) ref.current = el;
      }}
      className={cn("lg-btn", variant !== "secondary" && variant, size === "sm" && "sm", icon && "icon", className)}
    >
      {variant !== "ghost" && <canvas ref={canvas} className="glass-gl" aria-hidden="true" />}
      {children}
    </button>
  );
}

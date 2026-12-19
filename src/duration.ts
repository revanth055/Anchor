import type { Duration } from "./types.js";

const UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000
};

const DURATION_RE = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/;

/**
 * Parses a numeric millisecond value or duration string ("50ms", "5s", "10m", "48h", "7d")
 * into non-negative integer milliseconds.
 */
export function parseDuration(duration: Duration | string): number {
  if (typeof duration === "number") {
    if (!Number.isFinite(duration) || duration < 0) {
      throw new Error(`Invalid numeric duration: ${duration}`);
    }
    return Math.round(duration);
  }

  const trimmed = duration.trim();
  const match = DURATION_RE.exec(trimmed);
  if (!match) {
    throw new Error(
      `Invalid duration "${duration}". Expected number (ms) or "<n>(ms|s|m|h|d)".`
    );
  }

  const value = Number(match[1]);
  const unit = match[2];
  return Math.round(value * UNIT_MS[unit]);
}

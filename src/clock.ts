export interface Clock {
  now(): Date;
  nowMs(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }

  nowMs(): number {
    return Date.now();
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) {
      return Promise.resolve();
    }
    if (signal?.aborted) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
}

interface PendingWaiter {
  wakeAtMs: number;
  resolve: () => void;
}

/**
 * Deterministic controllable clock for testing sleeps, retries, timeouts, and lease expiry.
 */
export class FakeClock implements Clock {
  private currentMs: number;
  private waiters: PendingWaiter[] = [];

  constructor(initialTime: Date | number = Date.UTC(2026, 0, 1, 0, 0, 0)) {
    this.currentMs =
      typeof initialTime === "number" ? initialTime : initialTime.getTime();
  }

  now(): Date {
    return new Date(this.currentMs);
  }

  nowMs(): number {
    return this.currentMs;
  }

  setNow(time: Date | number): void {
    const target = typeof time === "number" ? time : time.getTime();
    if (target < this.currentMs) {
      throw new Error("FakeClock cannot move backwards");
    }
    this.currentMs = target;
    this.flushWaiters();
  }

  async advance(ms: number): Promise<void> {
    if (ms < 0) {
      throw new Error("FakeClock.advance requires non-negative ms");
    }
    this.currentMs += ms;
    this.flushWaiters();
    // Allow microtasks triggered by resolved sleepers to run
    await Promise.resolve();
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0 || signal?.aborted) {
      return Promise.resolve();
    }
    const wakeAtMs = this.currentMs + ms;
    return new Promise((resolve) => {
      const waiter: PendingWaiter = { wakeAtMs, resolve };
      const onAbort = () => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        resolve();
      };
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
        const origResolve = waiter.resolve;
        waiter.resolve = () => {
          signal.removeEventListener("abort", onAbort);
          origResolve();
        };
      }
      this.waiters.push(waiter);
    });
  }

  private flushWaiters(): void {
    const ready: PendingWaiter[] = [];
    const remaining: PendingWaiter[] = [];
    for (const w of this.waiters) {
      if (w.wakeAtMs <= this.currentMs) {
        ready.push(w);
      } else {
        remaining.push(w);
      }
    }
    this.waiters = remaining;
    for (const w of ready) {
      w.resolve();
    }
  }
}

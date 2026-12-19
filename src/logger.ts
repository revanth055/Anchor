import type { StructuredLogger } from "./types.js";

export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100
};

export interface LoggerOptions {
  level?: LogLevel;
  sink?: (entry: Record<string, unknown>) => void;
  baseFields?: Record<string, unknown>;
}

/**
 * Structured logger enforcing `runId` and `stepName` fields on every log line (NFR: Operability).
 */
export class ConsoleStructuredLogger implements StructuredLogger {
  private readonly level: LogLevel;
  private readonly sink: (entry: Record<string, unknown>) => void;
  private readonly baseFields: Record<string, unknown>;

  constructor(options: LoggerOptions = {}) {
    this.level = options.level ?? "info";
    this.sink =
      options.sink ??
      ((entry) => {
        const line = JSON.stringify(entry);
        if (entry.level === "error") {
          console.error(line);
        } else {
          console.log(line);
        }
      });
    this.baseFields = {
      runId: null,
      stepName: null,
      ...(options.baseFields ?? {})
    };
  }

  child(fields: Record<string, unknown>): StructuredLogger {
    return new ConsoleStructuredLogger({
      level: this.level,
      sink: this.sink,
      baseFields: {
        ...this.baseFields,
        ...fields
      }
    });
  }

  debug(message: string, fields?: Record<string, unknown>): void {
    this.emit("debug", message, fields);
  }

  info(message: string, fields?: Record<string, unknown>): void {
    this.emit("info", message, fields);
  }

  warn(message: string, fields?: Record<string, unknown>): void {
    this.emit("warn", message, fields);
  }

  error(message: string, fields?: Record<string, unknown>): void {
    this.emit("error", message, fields);
  }

  private emit(
    level: Exclude<LogLevel, "silent">,
    message: string,
    fields?: Record<string, unknown>
  ): void {
    if (LEVEL_RANK[level] < LEVEL_RANK[this.level]) {
      return;
    }
    const entry: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level,
      msg: message,
      ...this.baseFields,
      ...(fields ?? {})
    };
    this.sink(entry);
  }
}

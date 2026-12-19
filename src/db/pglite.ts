import { PGlite } from "@electric-sql/pglite";
import type { DbAdapter, DbClient, QueryResult } from "./adapter.js";

class AsyncMutex {
  private queue: Array<() => void> = [];
  private locked = false;

  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.locked) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.locked = true;
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) {
        next();
      } else {
        this.locked = false;
      }
    }
  }
}

/**
 * Embedded PostgreSQL adapter backed by PGlite (WASM Postgres).
 * Serializes queries and transactions over PGlite's single connection so concurrent
 * in-process workers execute the exact same Postgres SQL safely.
 */
export class PGliteAdapter implements DbAdapter {
  private readonly db: PGlite;
  private readonly mutex = new AsyncMutex();

  constructor(dataDir?: string) {
    this.db = dataDir ? new PGlite(dataDir) : new PGlite();
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<QueryResult<T>> {
    return this.mutex.runExclusive(async () => {
      const res = await this.db.query<T>(sql, params);
      return {
        rows: res.rows,
        rowCount: res.affectedRows ?? res.rows.length
      };
    });
  }

  async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    return this.mutex.runExclusive(async () => {
      await this.db.query("BEGIN");
      const txClient: DbClient = {
        query: async <R = Record<string, unknown>>(
          sql: string,
          params?: unknown[]
        ): Promise<QueryResult<R>> => {
          const res = await this.db.query<R>(sql, params);
          return {
            rows: res.rows,
            rowCount: res.affectedRows ?? res.rows.length
          };
        }
      };
      try {
        const result = await fn(txClient);
        await this.db.query("COMMIT");
        return result;
      } catch (err) {
        try {
          await this.db.query("ROLLBACK");
        } catch {
          // ignore rollback error after primary failure
        }
        throw err;
      }
    });
  }

  async close(): Promise<void> {
    await this.db.close();
  }
}

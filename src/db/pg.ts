import { Pool, type PoolClient, type PoolConfig } from "pg";
import type { DbAdapter, DbClient, QueryResult } from "./adapter.js";

export class PgAdapter implements DbAdapter {
  readonly pool: Pool;

  constructor(connectionStringOrConfig: string | PoolConfig) {
    this.pool =
      typeof connectionStringOrConfig === "string"
        ? new Pool({ connectionString: connectionStringOrConfig })
        : new Pool(connectionStringOrConfig);
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<QueryResult<T>> {
    const res = await this.pool.query(sql, params);
    return {
      rows: res.rows as T[],
      rowCount: res.rowCount ?? res.rows.length
    };
  }

  async transaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const txClient: DbClient = {
        async query<R = Record<string, unknown>>(
          sql: string,
          params?: unknown[]
        ): Promise<QueryResult<R>> {
          const res = await client.query(sql, params);
          return {
            rows: res.rows as R[],
            rowCount: res.rowCount ?? res.rows.length
          };
        }
      };
      const result = await fn(txClient);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // ignore rollback error after primary failure
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

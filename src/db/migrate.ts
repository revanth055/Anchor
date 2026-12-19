import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { DbAdapter } from "./adapter.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Applies Anchor's SQL migrations idempotently.
 */
export async function runMigrations(db: DbAdapter): Promise<void> {
  const migrationPath = resolve(__dirname, "../../migrations/001_init.sql");
  const sql = await readFile(migrationPath, "utf8");

  const withoutComments = sql
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");

  const statements = withoutComments
    .split(/;\s*(?:\r?\n|$)/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  await db.transaction(async (tx) => {
    for (const stmt of statements) {
      await tx.query(stmt);
    }
  });
}

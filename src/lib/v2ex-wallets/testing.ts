import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { D1DatabaseLike, D1PreparedStatementLike, D1RunResultLike } from "./d1";

/**
 * Test-only helper: wraps Node's built-in SQLite in the small D1 surface the
 * crawler uses, loaded with the real D1 migration SQL.
 */
export interface TestD1 extends D1DatabaseLike {
  close(): void;
}

function makeStatement(
  raw: DatabaseSync,
  query: string,
  params: unknown[] = [],
): D1PreparedStatementLike {
  const statement = raw.prepare(query);
  const values = params as never[];
  return {
    bind: (...next: unknown[]) => makeStatement(raw, query, next),
    async first<T = unknown>(colName?: string): Promise<T | null> {
      const row = statement.get(...values) as Record<string, unknown> | undefined;
      if (!row) return null;
      if (colName) return (row[colName] ?? null) as T | null;
      return { ...row } as T;
    },
    async all<T = unknown>(): Promise<{ results: T[] }> {
      const rows = statement.all(...values) as Record<string, unknown>[];
      return { results: rows.map((row) => ({ ...row })) as T[] };
    },
    async run(): Promise<D1RunResultLike> {
      const result = statement.run(...values);
      return { meta: { changes: Number(result.changes) } };
    },
  };
}

export function createTestD1(): TestD1 {
  const raw = new DatabaseSync(":memory:");
  const migration = readFileSync(
    resolve(process.cwd(), "migrations/0001_v2ex_bound_wallets.sql"),
    "utf8",
  );
  raw.exec(migration);
  return {
    prepare(query: string) {
      return makeStatement(raw, query);
    },
    close() {
      raw.close();
    },
  };
}

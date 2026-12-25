/**
 * Minimal structural D1 typings so the wallet crawler stays testable without
 * pulling Cloudflare Workers type packages into the app's type graph.
 */
export interface D1RunResultLike {
  meta?: {
    changes?: number;
  };
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = unknown>(colName?: string): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[] }>;
  run(): Promise<D1RunResultLike>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
}

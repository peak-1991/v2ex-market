interface CacheEntry<T> {
  value: T;
  freshUntil: number;
  staleUntil: number;
}

export interface CacheOptions {
  /** How long the entry is considered fresh. */
  ttlMs: number;
  /** Extra window during which an expired entry may be served if the loader fails. */
  staleMs: number;
}

export interface CacheResult<T> {
  value: T;
  /** True when the loader failed and an older value was served. */
  stale: boolean;
  /** True when the loader was not invoked (fresh hit or shared in-flight request). */
  cached: boolean;
  error?: unknown;
}

const MAX_ENTRIES = 200;
const store = new Map<string, CacheEntry<unknown>>();
const inflight = new Map<string, Promise<unknown>>();

function prune(now: number): void {
  for (const [key, entry] of store) {
    if (entry.staleUntil <= now) store.delete(key);
  }
  while (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
}

function getStale<T>(key: string, now: number): CacheEntry<T> | undefined {
  const entry = store.get(key) as CacheEntry<T> | undefined;
  if (entry && entry.staleUntil > now) return entry;
  return undefined;
}

/**
 * Small per-isolate TTL cache with stale-on-error fallback and in-flight
 * de-duplication. On Cloudflare Workers each isolate keeps its own copy, which
 * is enough to shield the free upstream APIs from bursts of page refreshes.
 */
export async function cached<T>(
  key: string,
  options: CacheOptions,
  loader: () => Promise<T>,
): Promise<CacheResult<T>> {
  const now = Date.now();
  const hit = store.get(key) as CacheEntry<T> | undefined;
  if (hit && hit.freshUntil > now) {
    return { value: hit.value, stale: false, cached: true };
  }

  const pending = inflight.get(key) as Promise<T> | undefined;
  if (pending) {
    try {
      const value = await pending;
      return { value, stale: false, cached: true };
    } catch (error) {
      const stale = getStale<T>(key, Date.now());
      if (stale) return { value: stale.value, stale: true, cached: true, error };
      throw error;
    }
  }

  const promise = (async () => {
    const value = await loader();
    const finishedAt = Date.now();
    store.set(key, {
      value,
      freshUntil: finishedAt + options.ttlMs,
      staleUntil: finishedAt + options.ttlMs + options.staleMs,
    });
    prune(finishedAt);
    return value;
  })();

  inflight.set(key, promise);
  try {
    const value = await promise;
    return { value, stale: false, cached: false };
  } catch (error) {
    const stale = getStale<T>(key, Date.now());
    if (stale) return { value: stale.value, stale: true, cached: true, error };
    throw error;
  } finally {
    if (inflight.get(key) === promise) inflight.delete(key);
  }
}

/** Test helper: clears all cached entries and in-flight markers. */
export function clearMarketCache(): void {
  store.clear();
  inflight.clear();
}

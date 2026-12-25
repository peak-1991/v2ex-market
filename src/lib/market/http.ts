import { REQUEST_TIMEOUT_MS } from "./config";
import type { ProviderId } from "./types";

export class ProviderError extends Error {
  readonly provider: ProviderId;
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(
    provider: ProviderId,
    message: string,
    options?: { status?: number; retryAfterMs?: number; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "ProviderError";
    this.provider = provider;
    this.status = options?.status;
    this.retryAfterMs = options?.retryAfterMs;
  }
}

export function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return undefined;
}

/**
 * Per-isolate provider cool-down (a tiny circuit breaker).
 *
 * The free public APIs all rate-limit shared Worker egress IPs. Without a
 * cool-down, every 30s poll retries a 429'd upstream (the TTL cache has
 * nothing fresh to return once expired), so one throttled provider turns
 * into a retry storm that keeps the 429 alive. After a 429 we skip the
 * provider until `Retry-After` (or a short default) elapses and let the
 * caller serve its stale cache / fallback source instead.
 */
export const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 30_000;
/** Short cool-down for 5xx/timeout responses so failover sources are used promptly. */
export const DEFAULT_SERVER_ERROR_COOLDOWN_MS = 10_000;
export const MAX_PROVIDER_COOLDOWN_MS = 15 * 60_000;

const providerCooldowns = new Map<ProviderId, number>();

/** Test/ops helper: forget every provider cool-down. */
export function clearProviderCooldowns(): void {
  providerCooldowns.clear();
}

/** Remaining cool-down for a provider in milliseconds (0 when available). */
export function providerCooldownRemainingMs(
  provider: ProviderId,
  nowMs: number = Date.now(),
): number {
  const until = providerCooldowns.get(provider);
  if (until === undefined) return 0;
  if (until <= nowMs) {
    providerCooldowns.delete(provider);
    return 0;
  }
  return until - nowMs;
}

function coolDownProvider(provider: ProviderId, ms: number, nowMs: number = Date.now()): void {
  const duration = Math.min(MAX_PROVIDER_COOLDOWN_MS, Math.max(1_000, ms));
  const until = nowMs + duration;
  const current = providerCooldowns.get(provider) ?? 0;
  if (until > current) providerCooldowns.set(provider, until);
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function shortError(error: unknown, maxLength = 96): string {
  return errorMessage(error).replace(/\s+/g, " ").trim().slice(0, maxLength);
}

function causeDetail(error: unknown): string {
  if (!(error instanceof Error)) return "";
  const cause = (error as Error & { cause?: unknown }).cause;
  if (cause instanceof Error && cause.message && cause.message !== error.message) {
    return `：${cause.message}`;
  }
  if (typeof cause === "string" && cause && cause !== error.message) return `：${cause}`;
  return "";
}

export interface FetchJsonOptions {
  provider: ProviderId;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export const UPSTREAM_USER_AGENT =
  "v2ex-market-dashboard/1.0 (+https://github.com/peak-1991/v2ex-market)";

/**
 * Server-side JSON fetch with a hard timeout and normalized provider errors.
 * `cache: "no-store"` keeps Next.js out of the caching decision; the service
 * layer owns TTL + stale-on-error caching instead.
 */
export async function fetchJson<T>(url: string, options: FetchJsonOptions): Promise<T> {
  const coolingMs = providerCooldownRemainingMs(options.provider);
  if (coolingMs > 0) {
    throw new ProviderError(
      options.provider,
      `${options.provider} 处于限流冷却中（约 ${Math.ceil(coolingMs / 1000)} 秒后重试）`,
      { retryAfterMs: coolingMs },
    );
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        accept: "application/json",
        "user-agent": UPSTREAM_USER_AGENT,
        ...options.headers,
      },
      signal: controller.signal,
      cache: "no-store",
    });

    if (!response.ok) {
      let detail = "";
      try {
        detail = (await response.text()).replace(/\s+/g, " ").trim().slice(0, 160);
      } catch {
        // Ignore body-read failures; the status code is enough to classify.
      }
      const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
      if (response.status === 429) {
        coolDownProvider(
          options.provider,
          retryAfterMs ?? DEFAULT_RATE_LIMIT_COOLDOWN_MS,
        );
      } else if (response.status >= 500) {
        coolDownProvider(
          options.provider,
          retryAfterMs ?? DEFAULT_SERVER_ERROR_COOLDOWN_MS,
        );
      }
      throw new ProviderError(
        options.provider,
        `${options.provider} 返回 HTTP ${response.status}${detail ? `：${detail}` : ""}`,
        {
          status: response.status,
          retryAfterMs,
        },
      );
    }

    try {
      return (await response.json()) as T;
    } catch (cause) {
      throw new ProviderError(options.provider, `${options.provider} 返回了无法解析的 JSON`, {
        status: response.status,
        cause,
      });
    }
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    const aborted = controller.signal.aborted;
    throw new ProviderError(
      options.provider,
      aborted
        ? `${options.provider} 请求超时`
        : `${options.provider} 网络请求失败${causeDetail(error)}`,
      { cause: error },
    );
  } finally {
    clearTimeout(timeout);
  }
}

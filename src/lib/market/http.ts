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
      throw new ProviderError(
        options.provider,
        `${options.provider} 返回 HTTP ${response.status}${detail ? `：${detail}` : ""}`,
        {
          status: response.status,
          retryAfterMs: parseRetryAfter(response.headers.get("retry-after")),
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

import type { ApiErrorBody, MarketSnapshot } from "./types";

export class ApiRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
  }
}

export async function fetchSnapshot(url: string): Promise<MarketSnapshot> {
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    cache: "no-store",
  });

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const errorBody = body as Partial<ApiErrorBody> | null;
    throw new ApiRequestError(
      errorBody?.error?.message ?? `请求失败（HTTP ${response.status}）`,
      response.status,
    );
  }

  if (!body || typeof body !== "object" || !("token" in body) || !("meta" in body)) {
    throw new ApiRequestError("行情接口返回格式异常", response.status);
  }

  return body as MarketSnapshot;
}

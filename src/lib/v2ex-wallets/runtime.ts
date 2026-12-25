import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { D1DatabaseLike } from "./d1";

export interface V2exRuntime {
  /** D1 binding `DB`, or null when unavailable (e.g. tests / plain node). */
  db: D1DatabaseLike | null;
  /** Run background work without blocking the response where supported. */
  waitUntil: (task: Promise<unknown>) => void;
}

function isD1Like(value: unknown): value is D1DatabaseLike {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    typeof (value as { prepare?: unknown }).prepare === "function"
  );
}

function ignoreFailure(task: Promise<unknown>): void {
  task.catch((error) => console.error("[v2ex-wallets] background task failed", error));
}

export async function getV2exRuntime(): Promise<V2exRuntime> {
  try {
    const context = await getCloudflareContext({ async: true });
    const env = context.env as unknown as { DB?: unknown };
    const db = isD1Like(env.DB) ? env.DB : null;
    return {
      db,
      waitUntil: (task) => {
        const guarded = task.catch((error) => {
          console.error("[v2ex-wallets] background task failed", error);
        });
        try {
          context.ctx.waitUntil(guarded);
        } catch {
          void guarded;
        }
      },
    };
  } catch {
    return {
      db: null,
      waitUntil: (task) => ignoreFailure(task),
    };
  }
}

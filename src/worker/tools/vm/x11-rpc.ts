import type { VMX11ResponsePayload } from "../../../subsystems/worker/types.js";
import { ulid } from "../../../utils/ulid.js";
import { post } from "../../utils/post.js";

export const DEFAULT_X11_RPC_TIMEOUT_MS = 10_000;

interface PendingX11Resolver {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
  cleanup?: () => void;
}

function getResolverMap(): Record<string, PendingX11Resolver> {
  const g = globalThis as any;
  g.pendingX11RequestResolvers = g.pendingX11RequestResolvers || {};
  return g.pendingX11RequestResolvers as Record<string, PendingX11Resolver>;
}

/**
 * Send a request from the agent worker to the main-thread X11 window host and
 * await its response with timeout and abort safety.
 */
export async function requestX11Action<T = unknown>(
  action: string,
  params: Record<string, unknown> = {},
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  if (options.signal?.aborted) {
    throw new Error(`X11 action "${action}" aborted.`);
  }

  const id = ulid();
  const timeoutMs =
    typeof options.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_X11_RPC_TIMEOUT_MS;

  const resolvers = getResolverMap();

  return await new Promise<T>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      if (entry.timer !== undefined) {
        clearTimeout(entry.timer);
      }
      if (options.signal) {
        options.signal.removeEventListener("abort", onAbort);
      }
      delete resolvers[id];
    };

    const onAbort = () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(new Error(`X11 action "${action}" aborted.`));
    };

    const entry: PendingX11Resolver = {
      resolve: (value: any) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        resolve(value as T);
      },
      reject: (err: Error) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        reject(err);
      },
      cleanup,
    };

    entry.timer = setTimeout(() => {
      entry.reject(
        new Error(`X11 action "${action}" timed out after ${timeoutMs}ms.`),
      );
    }, timeoutMs);

    if (options.signal) {
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    resolvers[id] = entry;

    post({
      type: "vm-x11-request",
      payload: {
        id,
        action,
        params,
      },
    });
  });
}

/**
 * Resolve or reject an in-flight worker -> main-thread X11 request.
 */
export function resolveX11Request(
  payload: Partial<VMX11ResponsePayload> | null | undefined,
): void {
  const id = typeof payload?.id === "string" ? payload.id : "";
  if (!id) {
    return;
  }

  const resolvers = getResolverMap();
  const entry = resolvers[id];
  if (!entry) {
    return;
  }

  // Delete immediately so re-entrant calls cannot double-settle, and also clean
  // up any timer/abort listener registered by requestX11Action.
  delete resolvers[id];
  entry.cleanup?.();

  if (typeof payload?.error === "string" && payload.error.length > 0) {
    entry.reject(new Error(payload.error));
    return;
  }

  entry.resolve(payload?.result);
}

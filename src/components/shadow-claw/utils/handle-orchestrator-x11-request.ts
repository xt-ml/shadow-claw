import { respondX11Request } from "../../../core/orchestrator/utils/operations/vm.js";
import type {
  VMX11RequestPayload,
  X11InteractAction,
  X11InteractResult,
  X11WindowScreenshotData,
  X11WindowSnapshot,
} from "../../../subsystems/worker/types.js";

interface X11WindowHostLike {
  listWindows?: () => X11WindowSnapshot[];
  captureWindowScreenshot?: (options?: {
    windowId?: number;
    format?: "png" | "jpeg";
    maxWidth?: number;
    maxHeight?: number;
  }) => X11WindowScreenshotData;
  interactWithWindow?: (params: {
    action: X11InteractAction;
    windowId?: number;
    x?: number;
    y?: number;
    button?: "left" | "middle" | "right";
    deltaY?: number;
    text?: string;
    keys?: string;
  }) => X11InteractResult;
}

const DEFAULT_WAIT_FOR_WINDOW_TIMEOUT_MS = 5_000;
const MIN_WAIT_FOR_WINDOW_TIMEOUT_MS = 100;
const MAX_WAIT_FOR_WINDOW_TIMEOUT_MS = 30_000;
const WAIT_FOR_WINDOW_POLL_MS = 50;

function findMatchingWindow(
  windows: X11WindowSnapshot[],
  params: Record<string, unknown>,
): X11WindowSnapshot | null {
  const windowId =
    typeof params.windowId === "number" && Number.isFinite(params.windowId)
      ? params.windowId
      : undefined;
  const titleContains =
    typeof params.titleContains === "string"
      ? params.titleContains.trim().toLowerCase()
      : "";

  if (windowId !== undefined) {
    return windows.find((w) => w.windowId === windowId) ?? null;
  }

  if (titleContains) {
    return (
      windows.find((w) => w.title.toLowerCase().includes(titleContains)) ?? null
    );
  }

  return windows[0] ?? null;
}

/**
 * Dispatch an X11 inspection/capture/interaction RPC from the agent worker to an
 * already mounted `<shadow-claw-x11-window>` element without forcing component
 * load when no X11 windows exist.
 */
export function handleOrchestratorX11Request(
  shadowRoot: ShadowRoot | null,
  orchestrator: {
    agentWorker?: { postMessage: (msg: any) => void } | null;
  } | null,
  payload: Partial<VMX11RequestPayload> | null | undefined,
): void {
  const id = typeof payload?.id === "string" ? payload.id : "";
  if (!id || !orchestrator) {
    return;
  }

  const action = typeof payload?.action === "string" ? payload.action : "";
  const params =
    payload?.params && typeof payload.params === "object" ? payload.params : {};

  const getX11Host = (): X11WindowHostLike | null =>
    (shadowRoot?.querySelector(
      "shadow-claw-x11-window",
    ) as X11WindowHostLike | null) ?? null;

  const getWindows = (): X11WindowSnapshot[] => {
    const host = getX11Host();
    return typeof host?.listWindows === "function" ? host.listWindows() : [];
  };

  try {
    if (action === "list_windows") {
      respondX11Request(orchestrator, id, { windows: getWindows() });
      return;
    }

    if (action === "screenshot") {
      const x11Host = getX11Host();
      if (!x11Host || typeof x11Host.captureWindowScreenshot !== "function") {
        respondX11Request(
          orchestrator,
          id,
          undefined,
          "No X11 windows are currently open.",
        );
        return;
      }

      const shot = x11Host.captureWindowScreenshot({
        ...(typeof params.windowId === "number"
          ? { windowId: params.windowId }
          : {}),
        ...(params.format === "png" || params.format === "jpeg"
          ? { format: params.format }
          : {}),
        ...(typeof params.maxWidth === "number"
          ? { maxWidth: params.maxWidth }
          : {}),
        ...(typeof params.maxHeight === "number"
          ? { maxHeight: params.maxHeight }
          : {}),
      });
      respondX11Request(orchestrator, id, shot);
      return;
    }

    if (action === "interact") {
      const x11Host = getX11Host();
      if (!x11Host || typeof x11Host.interactWithWindow !== "function") {
        respondX11Request(
          orchestrator,
          id,
          undefined,
          "No X11 windows are currently open.",
        );
        return;
      }

      const result = x11Host.interactWithWindow(params as any);
      respondX11Request(orchestrator, id, result);
      return;
    }

    if (action === "wait_for_window") {
      const initialWindows = getWindows();
      const initialMatch = findMatchingWindow(initialWindows, params);
      if (initialMatch) {
        respondX11Request(orchestrator, id, {
          matched: true,
          window: initialMatch,
          windows: initialWindows,
        });
        return;
      }

      const rawTimeout = Number(params.timeoutMs);
      const timeoutMs = Number.isFinite(rawTimeout)
        ? Math.min(
            MAX_WAIT_FOR_WINDOW_TIMEOUT_MS,
            Math.max(MIN_WAIT_FOR_WINDOW_TIMEOUT_MS, Math.floor(rawTimeout)),
          )
        : DEFAULT_WAIT_FOR_WINDOW_TIMEOUT_MS;

      let settled = false;
      let timeoutId: ReturnType<typeof setTimeout> | null = null;
      let intervalId: ReturnType<typeof setInterval> | null = null;

      const onWindowsChange = () => {
        checkMatch();
      };

      const cleanup = () => {
        if (timeoutId !== null) {
          clearTimeout(timeoutId);
          timeoutId = null;
        }
        if (intervalId !== null) {
          clearInterval(intervalId);
          intervalId = null;
        }
        shadowRoot?.removeEventListener(
          "shadow-claw-x11-windows-change",
          onWindowsChange,
        );
      };

      const finish = (
        matched: boolean,
        win: X11WindowSnapshot | null,
        windows: X11WindowSnapshot[],
      ) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        respondX11Request(orchestrator, id, {
          matched,
          window: win,
          windows,
        });
      };

      const checkMatch = () => {
        if (settled) {
          return;
        }
        const current = getWindows();
        const match = findMatchingWindow(current, params);
        if (match) {
          finish(true, match, current);
        }
      };

      shadowRoot?.addEventListener(
        "shadow-claw-x11-windows-change",
        onWindowsChange,
      );
      intervalId = setInterval(checkMatch, WAIT_FOR_WINDOW_POLL_MS);
      timeoutId = setTimeout(() => {
        const current = getWindows();
        const match = findMatchingWindow(current, params);
        finish(Boolean(match), match, current);
      }, timeoutMs);
      return;
    }

    respondX11Request(
      orchestrator,
      id,
      undefined,
      `Unsupported X11 action: ${action || "(empty)"}`,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    respondX11Request(orchestrator, id, undefined, msg);
  }
}

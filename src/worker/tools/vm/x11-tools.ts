import { isHeadlessMode } from "../../../config/headless.js";
import type { ToolResultContentBlock } from "../../../content/types.js";
import type { ShadowClawDatabase } from "../../../db/types.js";
import {
  getVMBootModePreference,
  getVMEnginePreference,
  getVMX11EnabledPreference,
  isVMReady,
} from "../../../shell/vm.js";
import { writeGroupFileBytes } from "../../../storage/write-group-file-bytes.js";
import type {
  X11InteractAction,
  X11InteractResult,
  X11WindowScreenshotData,
  X11WindowSnapshot,
  X11WaitForWindowResult,
} from "../../../subsystems/worker/types.js";
import { base64ToBytes } from "../../../utils/base64.js";
import { requestX11Action } from "./x11-rpc.js";

function isUnkernelX11Available(): { ok: boolean; reason?: string } {
  if (isHeadlessMode()) {
    return {
      ok: false,
      reason:
        "X11 tools require a browser UI and are unavailable in headless mode.",
    };
  }
  if (getVMBootModePreference() === "disabled") {
    return {
      ok: false,
      reason: "WebVM is disabled (running in just-bash mode).",
    };
  }
  if (getVMEnginePreference() !== "unkernel") {
    return {
      ok: false,
      reason: "X11 forwarding is only supported on the Unkernel WebVM backend.",
    };
  }
  if (!getVMX11EnabledPreference()) {
    return {
      ok: false,
      reason:
        "X11 display forwarding is disabled in Settings -> Environment -> WebVM.",
    };
  }
  if (!isVMReady()) {
    return {
      ok: false,
      reason: "Unkernel WebVM is not booted yet.",
    };
  }
  return { ok: true };
}

/**
 * List open X11 windows rendered by ShadowClaw's rootless X11 window host.
 */
export async function executeX11ListWindows(): Promise<string> {
  if (!isUnkernelX11Available().ok) {
    return JSON.stringify({ windows: [] }, null, 2);
  }

  try {
    const res = await requestX11Action<{ windows?: X11WindowSnapshot[] }>(
      "list_windows",
      {},
    );
    const windows = Array.isArray(res?.windows) ? res.windows : [];
    return JSON.stringify({ windows }, null, 2);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return `Error: ${msg}`;
  }
}

/**
 * Capture a screenshot of an open X11 window as a multimodal image block,
 * optionally persisting it to the OPFS workspace.
 */
export async function executeX11Screenshot(
  db: ShadowClawDatabase,
  input: Record<string, any>,
  groupId: string,
): Promise<string | ToolResultContentBlock[]> {
  const availability = isUnkernelX11Available();
  if (!availability.ok) {
    return `Error: ${availability.reason}`;
  }

  let windowId: number | undefined;
  if (input?.window_id !== undefined && input?.window_id !== null) {
    const parsed = Number(input.window_id);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      return "Error: window_id must be a positive integer.";
    }
    windowId = parsed;
  }

  let format: "png" | "jpeg" | undefined;
  if (input?.format !== undefined && input?.format !== null) {
    if (input.format !== "png" && input.format !== "jpeg") {
      return "Error: format must be 'png' or 'jpeg'.";
    }
    format = input.format;
  }

  let maxWidth: number | undefined;
  if (input?.max_width !== undefined && input?.max_width !== null) {
    const parsed = Number(input.max_width);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return "Error: max_width must be a positive number.";
    }
    maxWidth = Math.floor(parsed);
  }

  let maxHeight: number | undefined;
  if (input?.max_height !== undefined && input?.max_height !== null) {
    const parsed = Number(input.max_height);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return "Error: max_height must be a positive number.";
    }
    maxHeight = Math.floor(parsed);
  }

  const savePath =
    typeof input?.save_path === "string" && input.save_path.trim().length > 0
      ? input.save_path.trim()
      : undefined;

  let shot: X11WindowScreenshotData;
  try {
    shot = await requestX11Action<X11WindowScreenshotData>("screenshot", {
      ...(windowId !== undefined ? { windowId } : {}),
      ...(format !== undefined ? { format } : {}),
      ...(maxWidth !== undefined ? { maxWidth } : {}),
      ...(maxHeight !== undefined ? { maxHeight } : {}),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return `Error: ${msg}`;
  }

  if (!shot || typeof shot.data !== "string" || !shot.mediaType) {
    return "Error: Failed to capture X11 window screenshot.";
  }

  let savedSuffix = "";
  if (savePath) {
    try {
      const bytes = base64ToBytes(shot.data);
      await writeGroupFileBytes(db, groupId, savePath, bytes);
      savedSuffix = ` Saved to workspace path: ${savePath}.`;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return `Error saving X11 screenshot to ${savePath}: ${msg}`;
    }
  }

  const sizeInfo =
    shot.capturedWidth !== shot.width || shot.capturedHeight !== shot.height
      ? `${shot.capturedWidth}x${shot.capturedHeight} (scaled from ${shot.width}x${shot.height})`
      : `${shot.width}x${shot.height}`;

  return [
    {
      type: "text",
      text: `Captured X11 window ${shot.windowId} ("${shot.title}", ${sizeInfo}, ${shot.mediaType}).${savedSuffix}`,
    },
    {
      type: "image",
      media_type: shot.mediaType,
      data: shot.data,
    },
  ];
}

const VALID_X11_INTERACT_ACTIONS = new Set<X11InteractAction>([
  "click",
  "double_click",
  "move",
  "scroll",
  "type_text",
  "key_combo",
  "close",
]);

const MAX_X11_TYPE_TEXT_LENGTH = 2000;
const DEFAULT_X11_WAIT_TIMEOUT_MS = 5000;
const MIN_X11_WAIT_TIMEOUT_MS = 100;
const MAX_X11_WAIT_TIMEOUT_MS = 30_000;

/**
 * Send window-local mouse or keyboard events (or close) to an open X11 window.
 */
export async function executeX11Interact(
  input: Record<string, any>,
): Promise<string> {
  const availability = isUnkernelX11Available();
  if (!availability.ok) {
    return `Error: ${availability.reason}`;
  }

  const action = input?.action as X11InteractAction;
  if (!VALID_X11_INTERACT_ACTIONS.has(action)) {
    return "Error: action must be one of click, double_click, move, scroll, type_text, key_combo, or close.";
  }

  let windowId: number | undefined;
  if (input?.window_id !== undefined && input?.window_id !== null) {
    const parsed = Number(input.window_id);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      return "Error: window_id must be a positive integer.";
    }
    windowId = parsed;
  }

  const params: Record<string, unknown> = {
    action,
    ...(windowId !== undefined ? { windowId } : {}),
  };

  if (
    action === "click" ||
    action === "double_click" ||
    action === "move" ||
    action === "scroll"
  ) {
    const x = Number(input?.x);
    const y = Number(input?.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return `Error: action '${action}' requires numeric x and y coordinates.`;
    }
    params.x = Math.round(x);
    params.y = Math.round(y);
  }

  if (action === "click" || action === "double_click") {
    if (input?.button !== undefined && input?.button !== null) {
      if (
        input.button !== "left" &&
        input.button !== "middle" &&
        input.button !== "right"
      ) {
        return "Error: button must be 'left', 'middle', or 'right'.";
      }
      params.button = input.button;
    }
  }

  if (action === "scroll") {
    const deltaY = Number(input?.delta_y);
    if (!Number.isFinite(deltaY) || deltaY === 0) {
      return "Error: action 'scroll' requires a non-zero numeric delta_y.";
    }
    params.deltaY = deltaY;
  }

  if (action === "type_text") {
    if (typeof input?.text !== "string" || input.text.length === 0) {
      return "Error: action 'type_text' requires a non-empty text string.";
    }
    if (input.text.length > MAX_X11_TYPE_TEXT_LENGTH) {
      return `Error: text length (${input.text.length}) exceeds maximum (${MAX_X11_TYPE_TEXT_LENGTH}).`;
    }
    params.text = input.text;
  }

  if (action === "key_combo") {
    if (typeof input?.keys !== "string" || input.keys.trim().length === 0) {
      return "Error: action 'key_combo' requires a non-empty keys string.";
    }
    params.keys = input.keys.trim();
  }

  try {
    const res = await requestX11Action<X11InteractResult>("interact", params);
    return JSON.stringify(res, null, 2);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return `Error: ${msg}`;
  }
}

/**
 * Wait for an X11 window to map, matching by optional window_id or title_contains.
 */
export async function executeX11WaitForWindow(
  input: Record<string, any>,
): Promise<string> {
  if (!isUnkernelX11Available().ok) {
    return JSON.stringify(
      { matched: false, window: null, windows: [] },
      null,
      2,
    );
  }

  let windowId: number | undefined;
  if (input?.window_id !== undefined && input?.window_id !== null) {
    const parsed = Number(input.window_id);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      return "Error: window_id must be a positive integer.";
    }
    windowId = parsed;
  }

  const titleContains =
    typeof input?.title_contains === "string" &&
    input.title_contains.trim().length > 0
      ? input.title_contains.trim()
      : undefined;

  const rawTimeout = Number(input?.timeout_ms);
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.min(
        MAX_X11_WAIT_TIMEOUT_MS,
        Math.max(MIN_X11_WAIT_TIMEOUT_MS, Math.floor(rawTimeout)),
      )
    : DEFAULT_X11_WAIT_TIMEOUT_MS;

  try {
    const res = await requestX11Action<X11WaitForWindowResult>(
      "wait_for_window",
      {
        ...(windowId !== undefined ? { windowId } : {}),
        ...(titleContains !== undefined ? { titleContains } : {}),
        timeoutMs,
      },
      { timeoutMs: timeoutMs + 2000 },
    );

    const windows = Array.isArray(res?.windows) ? res.windows : [];
    const result: X11WaitForWindowResult = {
      matched: Boolean(res?.matched && res?.window),
      window: res?.window ?? null,
      windows,
    };
    return JSON.stringify(result, null, 2);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return `Error: ${msg}`;
  }
}

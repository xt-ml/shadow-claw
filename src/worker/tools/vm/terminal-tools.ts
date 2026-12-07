import { isHeadlessMode } from "../../../config/headless.js";
import {
  isTerminalSessionActive,
  readTerminalSessionOutput,
  sendToActiveTerminalSession,
} from "../../../shell/vm.js";

const MAX_TERMINAL_SEND_BYTES = 4096;
const DEFAULT_WAIT_MS = 150;
const MAX_WAIT_MS = 5000;

const NAMED_TERMINAL_KEYS: Readonly<Record<string, string>> = {
  enter: "\r",
  return: "\r",
  esc: "\x1b",
  escape: "\x1b",
  tab: "\t",
  backspace: "\x7f",
  bs: "\x7f",
  space: " ",
  up: "\x1b[A",
  arrowup: "\x1b[A",
  down: "\x1b[B",
  arrowdown: "\x1b[B",
  right: "\x1b[C",
  arrowright: "\x1b[C",
  left: "\x1b[D",
  arrowleft: "\x1b[D",
  home: "\x1b[H",
  end: "\x1b[F",
  pageup: "\x1b[5~",
  pgup: "\x1b[5~",
  pagedown: "\x1b[6~",
  pgdn: "\x1b[6~",
  delete: "\x1b[3~",
  del: "\x1b[3~",
  insert: "\x1b[2~",
  ins: "\x1b[2~",
};

/**
 * Encode a named terminal key or Ctrl combination (e.g. `enter`, `ctrl+c`, `up`)
 * into its raw PTY escape/control byte sequence.
 */
export function encodeTerminalKey(key: string): string | null {
  if (typeof key !== "string") {
    return null;
  }
  const normalized = key.trim().toLowerCase();
  if (!normalized) {
    return null;
  }

  if (NAMED_TERMINAL_KEYS[normalized] !== undefined) {
    return NAMED_TERMINAL_KEYS[normalized];
  }

  const ctrlMatch = /^(?:ctrl|control)[+-]([a-z@\[\]\\^_?])$/.exec(normalized);
  if (ctrlMatch) {
    const target = ctrlMatch[1];
    if (target === "?") {
      return "\x7f";
    }
    const code = target.toUpperCase().charCodeAt(0);
    return String.fromCharCode(code & 0x1f);
  }

  return null;
}

/**
 * Read buffered output from the active interactive WebVM terminal PTY.
 */
export async function executeTerminalRead(
  input: Record<string, any>,
): Promise<string> {
  if (isHeadlessMode()) {
    return JSON.stringify(
      {
        active: false,
        output: "",
        lines: 0,
        totalLines: 0,
        truncated: false,
      },
      null,
      2,
    );
  }

  const rawLines = Number(input?.lines);
  const maxLines = Number.isFinite(rawLines)
    ? Math.min(500, Math.max(1, Math.floor(rawLines)))
    : 100;
  const stripAnsi = input?.strip_ansi !== false;

  const snapshot = readTerminalSessionOutput({ maxLines, stripAnsi });
  return JSON.stringify(snapshot, null, 2);
}

/**
 * Send raw text and/or named keys to the active interactive WebVM terminal PTY.
 */
export async function executeTerminalSend(
  input: Record<string, any>,
): Promise<string> {
  if (isHeadlessMode()) {
    return "Error: terminal_send requires a browser UI and is unavailable in headless mode.";
  }

  const data = typeof input?.data === "string" ? input.data : "";
  if (data.length > MAX_TERMINAL_SEND_BYTES) {
    return `Error: data length (${data.length}) exceeds maximum (${MAX_TERMINAL_SEND_BYTES}).`;
  }

  let keysPayload = "";
  if (input?.keys !== undefined && input?.keys !== null) {
    if (!Array.isArray(input.keys)) {
      return "Error: keys must be an array of key names.";
    }
    for (const rawKey of input.keys) {
      const encoded = encodeTerminalKey(String(rawKey));
      if (encoded === null) {
        return `Error: unsupported terminal key "${String(rawKey)}".`;
      }
      keysPayload += encoded;
    }
  }

  const enterSuffix = input?.press_enter === true ? "\r" : "";
  const payload = `${data}${enterSuffix}${keysPayload}`;
  if (payload.length === 0) {
    return "Error: terminal_send requires data, press_enter, or keys.";
  }

  if (!isTerminalSessionActive()) {
    return "Error: No interactive WebVM terminal session is currently open.";
  }

  const sent = sendToActiveTerminalSession(payload);
  if (!sent) {
    return "Error: Failed to write to the active WebVM terminal session.";
  }

  const rawWait = Number(input?.wait_ms);
  const waitMs = Number.isFinite(rawWait)
    ? Math.min(MAX_WAIT_MS, Math.max(0, Math.floor(rawWait)))
    : DEFAULT_WAIT_MS;
  if (waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }

  const rawLines = Number(input?.lines);
  const maxLines = Number.isFinite(rawLines)
    ? Math.min(500, Math.max(1, Math.floor(rawLines)))
    : 100;
  const stripAnsi = input?.strip_ansi !== false;

  const snapshot = readTerminalSessionOutput({ maxLines, stripAnsi });
  return JSON.stringify(
    {
      sent: true,
      bytesSent: payload.length,
      active: snapshot.active,
      output: snapshot.output,
    },
    null,
    2,
  );
}

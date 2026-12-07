import { isHeadlessMode } from "../../../config/headless.js";
import type { ShadowClawDatabase } from "../../../db/types.js";
import {
  executeInVM,
  getVMBootModePreference,
  isVMReady,
} from "../../../shell/vm.js";
import { writeGroupFileBytes } from "../../../storage/write-group-file-bytes.js";
import { base64ToBytes } from "../../../utils/base64.js";
import { isBinary } from "../../../utils/is-binary.js";
import { post } from "../../utils/post.js";

const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_PREVIEW_CHARS = 4000;
const HEADER_MARKER = "__SC_HTTP_HEADERS__";
const BODY_MARKER = "__SC_HTTP_BODY_B64__";
const SAFE_HTTP_PATH_RE = /^\/[A-Za-z0-9\-._~:@/%?&=#+]*$/;

function extensionForContentType(contentType: string | null): string {
  switch (contentType) {
    case "text/html":
    case "application/xhtml+xml":
      return "html";
    case "application/json":
      return "json";
    case "image/svg+xml":
      return "svg";
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "image/webp":
      return "webp";
    case "text/css":
      return "css";
    case "text/javascript":
    case "application/javascript":
      return "js";
    case "text/plain":
    case "text/markdown":
    case "text/csv":
      return "txt";
    default:
      return contentType?.startsWith("text/") ? "txt" : "bin";
  }
}

/**
 * Build a validated shell command that fetches a guest loopback HTTP resource
 * (`127.0.0.1:<port><path>`) using `curl` or BusyBox `wget` and emits base64
 * markers for headers and body.
 */
export function buildGuestHttpPreviewCommand(options: {
  port: number;
  path?: string;
  method?: "GET" | "HEAD";
  timeoutSec?: number;
}): string {
  const port = Number(options.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("port must be an integer between 1 and 65535.");
  }

  const reqPath =
    typeof options.path === "string" && options.path.length > 0
      ? options.path
      : "/";
  if (!SAFE_HTTP_PATH_RE.test(reqPath)) {
    throw new Error(
      "path must start with '/' and contain only valid URL path/query characters.",
    );
  }

  const method = options.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    throw new Error("method must be 'GET' or 'HEAD'.");
  }

  const rawTimeout = Number(options.timeoutSec);
  const timeoutSec = Number.isFinite(rawTimeout)
    ? Math.min(30, Math.max(1, Math.floor(rawTimeout)))
    : 10;

  const url = `http://127.0.0.1:${port}${reqPath}`;
  const curlHeadFlag = method === "HEAD" ? "-I " : "";
  const wgetArgs =
    method === "HEAD"
      ? `-S --spider -T ${timeoutSec} '${url}' 2>&1`
      : `-S -O "$_sc_b" -T ${timeoutSec} '${url}' 2>"$_sc_h"`;

  return [
    `_sc_h="/tmp/.sc_hdr.$$"; _sc_b="/tmp/.sc_body.$$"; rm -f "$_sc_h" "$_sc_b"`,
    `if command -v curl >/dev/null 2>&1; then`,
    `  curl -sS -D "$_sc_h" -o "$_sc_b" --max-time ${timeoutSec} ${curlHeadFlag}'${url}'`,
    `  echo '${HEADER_MARKER}'; cat "$_sc_h" 2>/dev/null || true`,
    `  echo '${BODY_MARKER}'; head -c ${MAX_PREVIEW_BYTES} "$_sc_b" 2>/dev/null | base64 || true`,
    `else`,
    method === "HEAD"
      ? `  _sc_out=$(wget ${wgetArgs} || true); echo '${HEADER_MARKER}'; printf '%s\\n' "$_sc_out"; echo '${BODY_MARKER}'`
      : `  wget ${wgetArgs} || true; echo '${HEADER_MARKER}'; cat "$_sc_h" 2>/dev/null || true; echo '${BODY_MARKER}'; head -c ${MAX_PREVIEW_BYTES} "$_sc_b" 2>/dev/null | base64 || true`,
    `fi`,
    `rm -f "$_sc_h" "$_sc_b"`,
  ].join("; ");
}

/**
 * Parse header and base64 body markers emitted by `buildGuestHttpPreviewCommand`.
 */
export function parseGuestHttpPreviewOutput(raw: string): {
  status: number | null;
  contentType: string | null;
  bodyBytes: Uint8Array;
} {
  const hdrIdx = raw.indexOf(HEADER_MARKER);
  const bodyIdx = raw.indexOf(BODY_MARKER);
  if (hdrIdx === -1 || bodyIdx === -1 || bodyIdx < hdrIdx) {
    return { status: null, contentType: null, bodyBytes: new Uint8Array(0) };
  }

  const headerSection = raw
    .slice(hdrIdx + HEADER_MARKER.length, bodyIdx)
    .trim();
  const bodyB64Raw = raw
    .slice(bodyIdx + BODY_MARKER.length)
    .replace(/\[exit code:[^\]]*\]/g, "")
    .replace(/\s+/g, "");

  let status: number | null = null;
  const statusMatches = headerSection.matchAll(
    /HTTP\/\d+(?:\.\d+)?\s+(\d{3})/gi,
  );
  for (const m of statusMatches) {
    const code = Number(m[1]);
    if (Number.isInteger(code)) {
      status = code;
    }
  }

  let contentType: string | null = null;
  const ctMatch = /(?:^|\r?\n)\s*content-type:\s*([^\r\n;]+)/i.exec(
    headerSection,
  );
  if (ctMatch) {
    contentType = ctMatch[1].trim().toLowerCase() || null;
  }

  let bodyBytes: Uint8Array = new Uint8Array(0);
  if (bodyB64Raw.length > 0) {
    try {
      bodyBytes = base64ToBytes(bodyB64Raw);
    } catch {
      bodyBytes = new Uint8Array(0);
    }
  }

  return { status, contentType, bodyBytes };
}

/**
 * Fetch an HTTP resource from a loopback server inside WebVM, persist it to the
 * OPFS workspace, and optionally open it in ShadowClaw's viewer.
 */
export async function executeVmPreviewPort(
  db: ShadowClawDatabase,
  input: Record<string, any>,
  groupId: string,
): Promise<string> {
  if (isHeadlessMode()) {
    return "Error: vm_preview_port requires a browser WebVM UI and is unavailable in headless mode.";
  }

  if (getVMBootModePreference() === "disabled") {
    return "Error: WebVM is disabled (running in just-bash mode).";
  }

  if (!isVMReady()) {
    return "Error: WebVM is not booted yet. Start a server via bash first.";
  }

  const port = Number(input?.port);
  const reqPath =
    typeof input?.path === "string" && input.path.length > 0 ? input.path : "/";
  const method = input?.method === "HEAD" ? "HEAD" : "GET";
  if (
    input?.method !== undefined &&
    input?.method !== "GET" &&
    input?.method !== "HEAD"
  ) {
    return "Error: method must be 'GET' or 'HEAD'.";
  }

  const rawTimeout = Number(input?.timeout);
  const timeoutSec = Number.isFinite(rawTimeout)
    ? Math.min(30, Math.max(1, Math.floor(rawTimeout)))
    : 10;

  let cmd: string;
  try {
    cmd = buildGuestHttpPreviewCommand({
      port,
      path: reqPath,
      method,
      timeoutSec,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return `Error: ${msg}`;
  }

  const rawOutput = await executeInVM(cmd, timeoutSec + 5, { db, groupId });
  const { status, contentType, bodyBytes } =
    parseGuestHttpPreviewOutput(rawOutput);

  if (status === null) {
    return `Error: No HTTP response received from guest 127.0.0.1:${port}${reqPath}. Ensure the server is listening on 127.0.0.1:${port}.`;
  }

  const customSavePath =
    typeof input?.save_path === "string" && input.save_path.trim().length > 0
      ? input.save_path.trim()
      : null;
  const ext = extensionForContentType(contentType);
  const savedPath = customSavePath ?? `.previews/port-${port}.${ext}`;

  await writeGroupFileBytes(db, groupId, savedPath, bodyBytes);

  const openInViewer = input?.open_in_viewer !== false;
  if (openInViewer) {
    post({
      type: "open-file",
      payload: { groupId, path: savedPath },
    });
  }

  let textPreview: string | null = null;
  if (
    bodyBytes.length > 0 &&
    !isBinary(bodyBytes) &&
    !(contentType && isBinary(contentType))
  ) {
    const decoded = new TextDecoder("utf-8").decode(bodyBytes);
    textPreview =
      decoded.length > MAX_TEXT_PREVIEW_CHARS
        ? `${decoded.slice(0, MAX_TEXT_PREVIEW_CHARS)}\n...[truncated]`
        : decoded;
  }

  return JSON.stringify(
    {
      port,
      path: reqPath,
      status,
      contentType,
      bytes: bodyBytes.length,
      savedPath,
      openedInViewer: openInViewer,
      textPreview,
    },
    null,
    2,
  );
}

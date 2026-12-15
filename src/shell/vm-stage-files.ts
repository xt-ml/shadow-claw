import { hasPathTraversal } from "../utils/has-path-traversal.js";
import { sanitizeSharedFileName } from "../components/shadow-claw/utils/sanitize-shared-file-name.js";
import type { ShadowClawDatabase } from "../db/db.js";

export const DEFAULT_STAGE_DIR = "/home/user/drops";
export const DEFAULT_EXT2_STAGE_DIR = "/tmp/shadow-claw-drops";
export const DEFAULT_MAX_STAGE_FILE_BYTES = 100 * 1024 * 1024;
export const DEFAULT_MAX_STAGE_TOTAL_BYTES = 256 * 1024 * 1024;
export const DEFAULT_MAX_STAGE_FILES = 50;
export const DEFAULT_EXT2_MAX_STAGE_FILE_BYTES = 8 * 1024 * 1024;

export interface VMStageFileInput {
  name: string;
  bytes: Uint8Array;
  mimeType?: string;
}

export interface VMStageFilesOptions {
  stagingDir?: string;
  persistToWorkspace?: boolean;
  groupId?: string;
  db?: ShadowClawDatabase;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxFilesPerDrop?: number;
}

export interface VMStagedFileResult {
  originalName: string;
  name: string;
  guestPath: string;
  uri: string;
  bytes: number;
}

export interface VMStageFilesResult {
  ok: boolean;
  staged: VMStagedFileResult[];
  error?: string;
}

export function normalizeStagingDir(rawDir?: string | null): string {
  if (typeof rawDir !== "string") {
    return DEFAULT_STAGE_DIR;
  }
  const trimmed = rawDir.trim().replace(/\0/g, "").replace(/\\/g, "/");
  if (!trimmed.startsWith("/") || hasPathTraversal(trimmed)) {
    return DEFAULT_STAGE_DIR;
  }
  const normalized = trimmed.replace(/\/+/g, "/").replace(/\/+$/, "") || "/";
  return normalized === "/" ? DEFAULT_STAGE_DIR : normalized;
}

export function stagingDirToWorkspaceRelDir(stagingDir: string): string | null {
  const normalized = normalizeStagingDir(stagingDir);
  if (normalized === "/home/user") {
    return "";
  }
  if (normalized.startsWith("/home/user/")) {
    return normalized.slice("/home/user/".length);
  }
  return null;
}

export function sanitizeStagedFileName(
  rawName: string,
  fallbackBase: string,
): string {
  const sanitized = sanitizeSharedFileName(rawName || "", fallbackBase);
  const withoutLeadingDots = sanitized.replace(/^\.+/, "");
  const candidate =
    !withoutLeadingDots ||
    withoutLeadingDots === "." ||
    withoutLeadingDots === ".."
      ? `${fallbackBase}.txt`
      : withoutLeadingDots;

  if (candidate.length <= 180) {
    return candidate;
  }

  const dotIdx = candidate.lastIndexOf(".");
  if (dotIdx > 0 && candidate.length - dotIdx <= 16) {
    const ext = candidate.slice(dotIdx);
    const stem = candidate.slice(0, 180 - ext.length);
    return `${stem}${ext}`;
  }
  return candidate.slice(0, 180);
}

export function resolveUniqueStagedName(
  desiredName: string,
  exists: (candidate: string) => boolean,
): string {
  if (!exists(desiredName)) {
    return desiredName;
  }
  const dotIdx = desiredName.lastIndexOf(".");
  const hasExt = dotIdx > 0;
  const stem = hasExt ? desiredName.slice(0, dotIdx) : desiredName;
  const ext = hasExt ? desiredName.slice(dotIdx) : "";

  for (let i = 2; i < 10_000; i++) {
    const candidate = `${stem}-${i}${ext}`;
    if (!exists(candidate)) {
      return candidate;
    }
  }
  return `${stem}-${Date.now()}${ext}`;
}

export function guestPathToFileUri(guestPath: string): string {
  const normalized = guestPath.startsWith("/") ? guestPath : `/${guestPath}`;
  const encoded = normalized
    .split("/")
    .map((segment, index) => (index === 0 ? "" : encodeURIComponent(segment)))
    .join("/");
  return `file://${encoded}`;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const chunk = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function validateStagingFiles(
  files: VMStageFileInput[],
  limits: {
    maxFileBytes?: number;
    maxTotalBytes?: number;
    maxFilesPerDrop?: number;
  } = {},
): void {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error("At least one file is required for staging.");
  }

  const maxFilesPerDrop =
    typeof limits.maxFilesPerDrop === "number" && limits.maxFilesPerDrop > 0
      ? limits.maxFilesPerDrop
      : DEFAULT_MAX_STAGE_FILES;
  const maxFileBytes =
    typeof limits.maxFileBytes === "number" && limits.maxFileBytes > 0
      ? limits.maxFileBytes
      : DEFAULT_MAX_STAGE_FILE_BYTES;
  const maxTotalBytes =
    typeof limits.maxTotalBytes === "number" && limits.maxTotalBytes > 0
      ? limits.maxTotalBytes
      : DEFAULT_MAX_STAGE_TOTAL_BYTES;

  if (files.length > maxFilesPerDrop) {
    throw new Error(
      `Cannot stage ${files.length} files (maximum ${maxFilesPerDrop} per drop).`,
    );
  }

  let totalBytes = 0;
  for (const file of files) {
    const byteLength = file.bytes?.byteLength ?? 0;
    if (byteLength > maxFileBytes) {
      throw new Error(
        `File "${file.name}" (${byteLength} bytes) exceeds per-file staging limit (${maxFileBytes} bytes).`,
      );
    }
    totalBytes += byteLength;
    if (totalBytes > maxTotalBytes) {
      throw new Error(
        `Total dropped size exceeds staging limit (${maxTotalBytes} bytes).`,
      );
    }
  }
}

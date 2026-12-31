/**
 * ShadowClaw — Plain-TypeScript Line Diff & 3-Way Text Merge
 *
 * Zero-dependency UTF-8 text detection, LCS unified line diffing, and
 * conservative 3-way auto-merge used by `FolderSyncManager` and the inline
 * conflict diff viewer inside `<shadow-claw-shared-folders-panel>`.
 */

export const MAX_INLINE_TEXT_BYTES = 256 * 1024;
const MAX_LCS_CELLS = 250_000;

export interface DiffLine {
  type: "context" | "removed" | "added";
  text: string;
  localLine?: number;
  remoteLine?: number;
}

export interface UnifiedDiffResult {
  lines: DiffLine[];
  added: number;
  removed: number;
  unchanged: number;
  truncated: boolean;
}

export interface ThreeWayMergeResult {
  ok: boolean;
  merged: string | null;
}

function splitNormalizedLines(text: string): string[] {
  const normalized = text.replace(/\r\n/g, "\n");
  return normalized === "" ? [] : normalized.split("\n");
}

/**
 * Returns `true` when `bytes` is within `maxBytes`, contains no NUL bytes,
 * and decodes strictly as valid UTF-8.
 */
function isValidUtf8Bytes(bytes: Uint8Array): boolean {
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i];
    if (b0 === 0x00) {
      return false;
    }
    if (b0 <= 0x7f) {
      i += 1;
    } else if (b0 >= 0xc2 && b0 <= 0xdf) {
      if (i + 1 >= bytes.length || (bytes[i + 1] & 0xc0) !== 0x80) {
        return false;
      }
      i += 2;
    } else if (b0 >= 0xe0 && b0 <= 0xef) {
      if (i + 2 >= bytes.length) {
        return false;
      }
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) {
        return false;
      }
      if (b0 === 0xe0 && b1 < 0xa0) {
        return false;
      }
      if (b0 === 0xed && b1 >= 0xa0) {
        return false;
      }
      i += 3;
    } else if (b0 >= 0xf0 && b0 <= 0xf4) {
      if (i + 3 >= bytes.length) {
        return false;
      }
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if (
        (b1 & 0xc0) !== 0x80 ||
        (b2 & 0xc0) !== 0x80 ||
        (b3 & 0xc0) !== 0x80
      ) {
        return false;
      }
      if (b0 === 0xf0 && b1 < 0x90) {
        return false;
      }
      if (b0 === 0xf4 && b1 >= 0x90) {
        return false;
      }
      i += 4;
    } else {
      return false;
    }
  }
  return true;
}

export function isLikelyUtf8Text(
  bytes: Uint8Array,
  maxBytes = MAX_INLINE_TEXT_BYTES,
): boolean {
  if (bytes.byteLength > maxBytes) {
    return false;
  }
  return isValidUtf8Bytes(bytes);
}

interface RawOp {
  type: "context" | "removed" | "added";
  text: string;
  aIdx?: number;
  bIdx?: number;
}

function diffSequence(a: string[], b: string[]): RawOp[] {
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }

  let aEnd = a.length;
  let bEnd = b.length;
  while (aEnd > prefix && bEnd > prefix && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd--;
    bEnd--;
  }

  const ops: RawOp[] = [];
  for (let i = 0; i < prefix; i++) {
    ops.push({ type: "context", text: a[i], aIdx: i, bIdx: i });
  }

  const midA = a.slice(prefix, aEnd);
  const midB = b.slice(prefix, bEnd);
  const m = midA.length;
  const n = midB.length;

  if (m === 0 && n > 0) {
    for (let j = 0; j < n; j++) {
      ops.push({ type: "added", text: midB[j], bIdx: prefix + j });
    }
  } else if (n === 0 && m > 0) {
    for (let i = 0; i < m; i++) {
      ops.push({ type: "removed", text: midA[i], aIdx: prefix + i });
    }
  } else if (m > 0 && n > 0 && m * n <= MAX_LCS_CELLS) {
    const stride = n + 1;
    const dp = new Uint32Array((m + 1) * stride);
    for (let i = m - 1; i >= 0; i--) {
      const rowOffset = i * stride;
      const nextRowOffset = (i + 1) * stride;
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
        } else {
          const down = dp[nextRowOffset + j];
          const right = dp[rowOffset + j + 1];
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        ops.push({
          type: "context",
          text: midA[i],
          aIdx: prefix + i,
          bIdx: prefix + j,
        });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
        ops.push({ type: "removed", text: midA[i], aIdx: prefix + i });
        i++;
      } else {
        ops.push({ type: "added", text: midB[j], bIdx: prefix + j });
        j++;
      }
    }
    while (i < m) {
      ops.push({ type: "removed", text: midA[i], aIdx: prefix + i });
      i++;
    }
    while (j < n) {
      ops.push({ type: "added", text: midB[j], bIdx: prefix + j });
      j++;
    }
  } else if (m > 0 && n > 0) {
    for (let i = 0; i < m; i++) {
      ops.push({ type: "removed", text: midA[i], aIdx: prefix + i });
    }
    for (let j = 0; j < n; j++) {
      ops.push({ type: "added", text: midB[j], bIdx: prefix + j });
    }
  }

  for (let i = 0; i < a.length - aEnd; i++) {
    ops.push({
      type: "context",
      text: a[aEnd + i],
      aIdx: aEnd + i,
      bIdx: bEnd + i,
    });
  }

  return ops;
}

/**
 * Computes a compact unified line diff between `localText` and `remoteText`.
 */
export function computeUnifiedLineDiff(
  localText: string,
  remoteText: string,
  options: { contextLines?: number; maxLines?: number } = {},
): UnifiedDiffResult {
  const contextLines = Math.max(0, options.contextLines ?? 3);
  const maxLines = Math.max(1, options.maxLines ?? 200);

  const localLines = splitNormalizedLines(localText);
  const remoteLines = splitNormalizedLines(remoteText);
  const ops = diffSequence(localLines, remoteLines);

  let added = 0;
  let removed = 0;
  let unchanged = 0;
  const keep = new Uint8Array(ops.length);

  for (let i = 0; i < ops.length; i++) {
    if (ops[i].type === "context") {
      unchanged++;
    } else {
      if (ops[i].type === "added") {
        added++;
      } else {
        removed++;
      }
      const lo = Math.max(0, i - contextLines);
      const hi = Math.min(ops.length - 1, i + contextLines);
      for (let k = lo; k <= hi; k++) {
        keep[k] = 1;
      }
    }
  }

  const lines: DiffLine[] = [];
  let truncated = false;
  for (let i = 0; i < ops.length; i++) {
    if (!keep[i]) {
      continue;
    }
    if (lines.length >= maxLines) {
      truncated = true;
      break;
    }
    const op = ops[i];
    lines.push({
      type: op.type,
      text: op.text,
      ...(op.aIdx !== undefined ? { localLine: op.aIdx + 1 } : {}),
      ...(op.bIdx !== undefined ? { remoteLine: op.bIdx + 1 } : {}),
    });
  }

  return { lines, added, removed, unchanged, truncated };
}

interface EditChunk {
  start: number;
  end: number;
  lines: string[];
}

function buildEditChunks(base: string[], target: string[]): EditChunk[] {
  const ops = diffSequence(base, target);
  const chunks: EditChunk[] = [];
  let basePos = 0;
  let cur: EditChunk | null = null;

  for (const op of ops) {
    if (op.type === "context") {
      if (cur) {
        chunks.push(cur);
        cur = null;
      }
      basePos++;
    } else if (op.type === "removed") {
      if (!cur) {
        cur = { start: basePos, end: basePos, lines: [] };
      }
      cur.end++;
      basePos++;
    } else {
      if (!cur) {
        cur = { start: basePos, end: basePos, lines: [] };
      }
      cur.lines.push(op.text);
    }
  }
  if (cur) {
    chunks.push(cur);
  }
  return chunks;
}

function chunksOverlap(a: EditChunk, b: EditChunk): boolean {
  // Two pure insertions at the exact same base line overlap unless identical
  if (a.start === a.end && b.start === b.end) {
    return a.start === b.start;
  }
  if (a.start === a.end) {
    return a.start >= b.start && a.start <= b.end;
  }
  if (b.start === b.end) {
    return b.start >= a.start && b.start <= a.end;
  }
  return a.start < b.end && b.start < a.end;
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Conservative 3-way line merge. Auto-merges non-overlapping edits and
 * identical convergent edits; returns `{ ok: false, merged: null }` whenever
 * both sides modify overlapping base lines differently.
 */
export function threeWayMergeText(
  baseText: string,
  localText: string,
  remoteText: string,
): ThreeWayMergeResult {
  const baseNorm = baseText.replace(/\r\n/g, "\n");
  const localNorm = localText.replace(/\r\n/g, "\n");
  const remoteNorm = remoteText.replace(/\r\n/g, "\n");

  if (localNorm === remoteNorm) {
    return { ok: true, merged: localNorm };
  }
  if (localNorm === baseNorm) {
    return { ok: true, merged: remoteNorm };
  }
  if (remoteNorm === baseNorm) {
    return { ok: true, merged: localNorm };
  }

  const baseLines = splitNormalizedLines(baseNorm);
  const localChunks = buildEditChunks(
    baseLines,
    splitNormalizedLines(localNorm),
  );
  const remoteChunks = buildEditChunks(
    baseLines,
    splitNormalizedLines(remoteNorm),
  );

  const out: string[] = [];
  let cursor = 0;
  let li = 0;
  let ri = 0;

  while (li < localChunks.length || ri < remoteChunks.length) {
    const l = li < localChunks.length ? localChunks[li] : null;
    const r = ri < remoteChunks.length ? remoteChunks[ri] : null;

    if (l && r && chunksOverlap(l, r)) {
      if (
        l.start === r.start &&
        l.end === r.end &&
        arraysEqual(l.lines, r.lines)
      ) {
        out.push(...baseLines.slice(cursor, l.start));
        out.push(...l.lines);
        cursor = l.end;
        li++;
        ri++;
        continue;
      }
      return { ok: false, merged: null };
    }

    const pickLocal =
      l !== null &&
      (r === null ||
        l.start < r.start ||
        (l.start === r.start && l.end < r.end));
    const chosen = pickLocal ? l! : r!;

    out.push(...baseLines.slice(cursor, chosen.start));
    out.push(...chosen.lines);
    cursor = chosen.end;
    if (pickLocal) {
      li++;
    } else {
      ri++;
    }
  }

  out.push(...baseLines.slice(cursor));
  return { ok: true, merged: out.join("\n") };
}

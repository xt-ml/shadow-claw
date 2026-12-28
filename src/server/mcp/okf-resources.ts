import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import {
  DEFAULT_OKF_BUNDLE_PATH,
  isHiddenBundleRelativePath,
  isReservedOkfFile,
  normalizePosixRelativePath,
  parseOkfBundleIndex,
  parseOkfConcept,
} from "../../subsystems/okf/parse-okf.js";
import type {
  OkfBundleConfigEntry,
  OkfConceptRecord,
} from "../../subsystems/okf/types.js";
import type {
  McpResourceContent,
  McpResourceDescriptor,
  McpResourceProvider,
} from "./types.js";

export const OKF_URI_SCHEME = "okf://";
export const OKF_MIME_TYPE = "text/markdown";

const MAX_DIRECTORIES = 2000;

export interface ParsedOkfResourceUri {
  bundleId: string;
  targetId: string;
}

export interface OkfResourceProviderOptions {
  extraBundles?: OkfBundleConfigEntry[];
  nowMs?: () => number;
}

interface DiscoveredBundleFile {
  uri: string;
  descriptor: McpResourceDescriptor;
  absPath: string;
  bundleDir: string;
}

export function formatOkfResourceUri(
  bundleId: string,
  targetId: string,
): string {
  const encodedBundle = encodeURIComponent(bundleId.trim());
  const encodedTarget = normalizePosixRelativePath(targetId)
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `${OKF_URI_SCHEME}${encodedBundle}/${encodedTarget}`;
}

function safeDecodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

export function parseOkfResourceUri(uri: string): ParsedOkfResourceUri | null {
  if (typeof uri !== "string" || !uri.startsWith(OKF_URI_SCHEME)) {
    return null;
  }

  const rest = uri.slice(OKF_URI_SCHEME.length);
  if (!rest || rest.includes("\\") || rest.includes("\0")) {
    return null;
  }

  const rawSegments = rest.split("/");
  if (rawSegments.length < 2) {
    return null;
  }

  const decodedSegments: string[] = [];
  for (const rawSeg of rawSegments) {
    if (!rawSeg) {
      return null;
    }
    const decoded = safeDecodeSegment(rawSeg);
    if (
      decoded === null ||
      decoded === "" ||
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\") ||
      decoded.includes("\0")
    ) {
      return null;
    }
    decodedSegments.push(decoded);
  }

  const [bundleId, ...targetSegments] = decodedSegments;
  if (!bundleId || targetSegments.length === 0) {
    return null;
  }

  return {
    bundleId,
    targetId: targetSegments.join("/"),
  };
}

async function isDirectory(dirPath: string): Promise<boolean> {
  try {
    const info = await stat(dirPath);
    return info.isDirectory();
  } catch {
    return false;
  }
}

function deriveBundleId(relPath: string, explicitId?: string): string {
  if (explicitId && explicitId.trim()) {
    return explicitId.trim();
  }
  const norm = normalizePosixRelativePath(relPath);
  if (!norm || norm === ".") {
    return "workspace";
  }
  if (norm === DEFAULT_OKF_BUNDLE_PATH) {
    return "default";
  }
  const parts = norm.split("/");
  return parts[parts.length - 1] || "default";
}

function formatConceptDescription(concept: OkfConceptRecord): string {
  const badges = [concept.type];
  if (concept.status) {
    badges.push(concept.status);
  }
  if (concept.isStale) {
    badges.push("STALE");
  }
  const prefix = `[${badges.join(", ")}]`;
  return concept.description ? `${prefix} ${concept.description}` : prefix;
}

function isStrictlyInsideDir(filePath: string, bundleDir: string): boolean {
  const resolvedBundle = path.resolve(bundleDir);
  const resolvedFile = path.resolve(filePath);
  return resolvedFile.startsWith(resolvedBundle + path.sep);
}

async function scanBundleResources(
  bundleId: string,
  bundleDir: string,
  nowMs: number,
  skipAgentsDir: boolean,
): Promise<DiscoveredBundleFile[]> {
  const resolvedBundleDir = path.resolve(bundleDir);
  const markdownFiles: string[] = [];
  let visitedDirectories = 0;

  async function walk(currentDir: string, relDir: string): Promise<void> {
    visitedDirectories += 1;
    if (visitedDirectories > MAX_DIRECTORIES) {
      return;
    }

    let entries;
    try {
      entries = await readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith(".")) {
        continue;
      }
      if (skipAgentsDir && relDir === "" && entry.name === ".agents") {
        continue;
      }
      const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (isHiddenBundleRelativePath(childRel)) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath, childRel);
      } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
        markdownFiles.push(normalizePosixRelativePath(childRel));
      }
    }
  }

  await walk(resolvedBundleDir, "");
  markdownFiles.sort((a, b) => a.localeCompare(b));

  const results: DiscoveredBundleFile[] = [];

  for (const relPath of markdownFiles) {
    const absPath = path.resolve(resolvedBundleDir, relPath);
    if (!isStrictlyInsideDir(absPath, resolvedBundleDir)) {
      continue;
    }

    let rawContent: string;
    try {
      rawContent = await readFile(absPath, "utf8");
    } catch {
      continue;
    }

    const lowerRel = relPath.toLowerCase();
    if (lowerRel === "index.md") {
      const parsedIndex = parseOkfBundleIndex(rawContent);
      const uri = formatOkfResourceUri(bundleId, "index.md");
      results.push({
        uri,
        absPath,
        bundleDir: resolvedBundleDir,
        descriptor: {
          uri,
          name: parsedIndex.meta.title
            ? `${parsedIndex.meta.title} (index.md)`
            : `${bundleId} index.md`,
          description:
            parsedIndex.meta.description ||
            `OKF bundle index for "${bundleId}".`,
          mimeType: OKF_MIME_TYPE,
          _meta: {
            "org.okf/bundle": {
              id: bundleId,
              ...(parsedIndex.meta.okf_version
                ? { okfVersion: parsedIndex.meta.okf_version }
                : {}),
              ...(parsedIndex.meta.title
                ? { title: parsedIndex.meta.title }
                : {}),
              ...(parsedIndex.meta.license
                ? { license: parsedIndex.meta.license }
                : {}),
            },
          },
        },
      });
      continue;
    }

    if (lowerRel === "log.md") {
      const uri = formatOkfResourceUri(bundleId, "log.md");
      results.push({
        uri,
        absPath,
        bundleDir: resolvedBundleDir,
        descriptor: {
          uri,
          name: `${bundleId} log.md`,
          description: `OKF bundle changelog for "${bundleId}".`,
          mimeType: OKF_MIME_TYPE,
        },
      });
      continue;
    }

    if (isReservedOkfFile(relPath)) {
      continue;
    }

    const { concept } = parseOkfConcept(relPath, rawContent, {
      bundleId,
      nowMs,
    });
    if (!concept) {
      continue;
    }

    const uri = formatOkfResourceUri(bundleId, concept.id);
    results.push({
      uri,
      absPath,
      bundleDir: resolvedBundleDir,
      descriptor: {
        uri,
        name: concept.title,
        description: formatConceptDescription(concept),
        mimeType: OKF_MIME_TYPE,
        _meta: {
          "org.okf/concept": {
            id: concept.id,
            bundleId,
            type: concept.type,
            ...(concept.status ? { status: concept.status } : {}),
            ...(concept.tags.length > 0 ? { tags: concept.tags } : {}),
            ...(concept.staleAfter ? { staleAfter: concept.staleAfter } : {}),
            isStale: concept.isStale,
          },
        },
      },
    });
  }

  return results;
}

export function createOkfResourceProvider(
  workspaceDir: string,
  options: OkfResourceProviderOptions = {},
): McpResourceProvider {
  const rootDir = path.resolve(workspaceDir);
  const getNowMs = options.nowMs || (() => Date.now());

  async function discoverAll(): Promise<DiscoveredBundleFile[]> {
    if (!(await isDirectory(rootDir))) {
      return [];
    }

    const candidates: Array<{
      id: string;
      path: string;
      isRootOptIn?: boolean;
    }> = [{ id: "default", path: DEFAULT_OKF_BUNDLE_PATH }];

    for (const extra of options.extraBundles || []) {
      const normPath = normalizePosixRelativePath(extra.path);
      const id = deriveBundleId(normPath, extra.id);
      if (!candidates.some((c) => c.id === id && c.path === normPath)) {
        candidates.push({ id, path: normPath });
      }
    }

    if (!candidates.some((c) => c.path === "" || c.path === ".")) {
      candidates.push({ id: "workspace", path: "", isRootOptIn: true });
    }

    const seenBundleIds = new Set<string>();
    const allEntries: DiscoveredBundleFile[] = [];
    const nowMs = getNowMs();

    for (const candidate of candidates) {
      if (seenBundleIds.has(candidate.id)) {
        continue;
      }

      const isRoot = candidate.path === "" || candidate.path === ".";
      const bundleDir = isRoot
        ? rootDir
        : path.resolve(rootDir, candidate.path);
      if (!isRoot && !isStrictlyInsideDir(bundleDir, rootDir)) {
        continue;
      }
      if (!(await isDirectory(bundleDir))) {
        continue;
      }

      if (candidate.isRootOptIn) {
        try {
          const rootIndex = await readFile(
            path.join(bundleDir, "index.md"),
            "utf8",
          );
          if (!parseOkfBundleIndex(rootIndex).meta.okf_version) {
            continue;
          }
        } catch {
          continue;
        }
      }

      const entries = await scanBundleResources(
        candidate.id,
        bundleDir,
        nowMs,
        isRoot,
      );
      seenBundleIds.add(candidate.id);
      allEntries.push(...entries);
    }

    return allEntries.sort((a, b) => a.uri.localeCompare(b.uri));
  }

  return {
    async listResources(): Promise<McpResourceDescriptor[]> {
      const entries = await discoverAll();
      return entries.map((entry) => entry.descriptor);
    },

    async readResource(uri: string): Promise<McpResourceContent | null> {
      const parsed = parseOkfResourceUri(uri);
      if (!parsed) {
        return null;
      }

      const canonicalUri = formatOkfResourceUri(
        parsed.bundleId,
        parsed.targetId,
      );
      const entries = await discoverAll();
      const match = entries.find((entry) => entry.uri === canonicalUri);
      if (!match || !isStrictlyInsideDir(match.absPath, match.bundleDir)) {
        return null;
      }

      try {
        const text = await readFile(match.absPath, "utf8");
        return {
          uri: match.uri,
          mimeType: OKF_MIME_TYPE,
          text,
        };
      } catch {
        return null;
      }
    },
  };
}

import { DEFAULT_GROUP_ID } from "../../config/config.js";
import { isHeadlessMode } from "../../config/headless.js";
import { getGroupDir } from "../../storage/get-group-dir.js";
import { readGroupFile } from "../../storage/read-group-file.js";

import {
  DEFAULT_OKF_BUNDLE_PATH,
  isHiddenBundleRelativePath,
  isReservedOkfFile,
  normalizePosixRelativePath,
  parseOkfBundleIndex,
  parseOkfConcept,
} from "./parse-okf.js";
import type { ShadowClawDatabase } from "../../db/types.js";
import type {
  OkfBundleConfigEntry,
  OkfBundleRecord,
  OkfConceptRecord,
  OkfDiagnostic,
  OkfDiscoveryResult,
} from "./types.js";

const MAX_DIRECTORIES = 2000;

export interface OkfDiscoverOptions {
  extraBundles?: OkfBundleConfigEntry[];
  nowMs?: number;
}

export interface OkfLoadConceptResult {
  concept: OkfConceptRecord | null;
  bundle: OkfBundleRecord | null;
  reservedFile?: { name: "index.md" | "log.md"; content: string };
  inboundLinks: string[];
  availableConcepts: string[];
}

async function getDirectoryAtRelativePath(
  root: FileSystemDirectoryHandle,
  relativePath: string,
): Promise<FileSystemDirectoryHandle | null> {
  const norm = normalizePosixRelativePath(relativePath);
  if (!norm || norm === ".") {
    return root;
  }
  let current: FileSystemDirectoryHandle = root;
  for (const segment of norm.split("/").filter(Boolean)) {
    try {
      current = await current.getDirectoryHandle(segment);
    } catch {
      return null;
    }
  }
  return current;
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

async function scanBundleDirectory(
  db: ShadowClawDatabase,
  groupId: string,
  bundleId: string,
  bundleRootPath: string,
  bundleDir: FileSystemDirectoryHandle,
  nowMs: number,
  diagnostics: OkfDiagnostic[],
  skipAgentsDir = false,
): Promise<OkfBundleRecord> {
  const markdownFiles: string[] = [];
  let visitedDirectories = 0;

  async function visit(
    directory: FileSystemDirectoryHandle,
    relativeDir: string,
  ): Promise<void> {
    visitedDirectories += 1;
    if (visitedDirectories > MAX_DIRECTORIES) {
      diagnostics.push({
        severity: "warning",
        code: "max-directories",
        path: bundleRootPath || ".",
        message: `OKF bundle discovery stopped after ${MAX_DIRECTORIES} directories.`,
      });
      return;
    }

    for await (const [name, handle] of (directory as any).entries()) {
      // Never descend into hidden/dot entries INSIDE the bundle root
      if (typeof name === "string" && name.startsWith(".")) {
        continue;
      }
      if (skipAgentsDir && relativeDir === "" && name === ".agents") {
        continue;
      }
      const childRel = relativeDir ? `${relativeDir}/${name}` : name;
      if (isHiddenBundleRelativePath(childRel)) {
        continue;
      }
      if (handle.kind === "directory") {
        await visit(handle, childRel);
      } else if (typeof name === "string" && /\.md$/i.test(name)) {
        markdownFiles.push(childRel);
      }
    }
  }

  await visit(bundleDir, "");
  markdownFiles.sort((a, b) => a.localeCompare(b));

  const normRoot = normalizePosixRelativePath(bundleRootPath);
  const fullPathFor = (rel: string) =>
    normRoot && normRoot !== "." ? `${normRoot}/${rel}` : rel;

  let hasIndex = false;
  let hasLog = false;
  let indexContent: string | undefined;
  let logContent: string | undefined;
  let okfVersion: string | undefined;
  let title: string | undefined;
  let description: string | undefined;
  let license: string | undefined;
  const concepts: OkfConceptRecord[] = [];

  for (const relPath of markdownFiles) {
    const filePath = fullPathFor(relPath);
    let rawContent: string;
    try {
      rawContent = await readGroupFile(db, groupId, filePath);
    } catch {
      continue;
    }

    const lowerRel = relPath.toLowerCase();
    if (lowerRel === "index.md") {
      hasIndex = true;
      indexContent = rawContent;
      const parsedIndex = parseOkfBundleIndex(rawContent);
      okfVersion = parsedIndex.meta.okf_version;
      title = parsedIndex.meta.title;
      description = parsedIndex.meta.description;
      license = parsedIndex.meta.license;
      continue;
    }

    if (lowerRel === "log.md") {
      hasLog = true;
      logContent = rawContent;
      continue;
    }

    if (isReservedOkfFile(relPath)) {
      continue;
    }

    const { concept, diagnostics: conceptDiags } = parseOkfConcept(
      relPath,
      rawContent,
      {
        bundleId,
        rootPath: normRoot === "." ? "" : normRoot,
        nowMs,
      },
    );
    diagnostics.push(...conceptDiags);
    if (concept) {
      concept.groupId = groupId;
      concepts.push(concept);
    }
  }

  return {
    id: bundleId,
    rootPath: normRoot || ".",
    ...(okfVersion !== undefined ? { okfVersion } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(license !== undefined ? { license } : {}),
    hasIndex,
    hasLog,
    ...(indexContent !== undefined ? { indexContent } : {}),
    ...(logContent !== undefined ? { logContent } : {}),
    concepts,
    groupId,
  };
}

export async function discoverOkfBundles(
  db: ShadowClawDatabase,
  groupId: string = DEFAULT_GROUP_ID,
  options: OkfDiscoverOptions = {},
): Promise<OkfDiscoveryResult> {
  const bundles: OkfBundleRecord[] = [];
  const diagnostics: OkfDiagnostic[] = [];
  const seenBundleIds = new Set<string>();
  const nowMs = options.nowMs ?? Date.now();

  const groupIdsToScan =
    isHeadlessMode() || groupId === DEFAULT_GROUP_ID
      ? [groupId]
      : [groupId, DEFAULT_GROUP_ID];

  for (const targetGroupId of groupIdsToScan) {
    let root: FileSystemDirectoryHandle;
    try {
      root = await getGroupDir(db, targetGroupId);
    } catch {
      continue;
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

    // Strictly opt-in workspace root bundle: only if root index.md declares okf_version
    if (!candidates.some((c) => c.path === "" || c.path === ".")) {
      candidates.push({ id: "workspace", path: "", isRootOptIn: true });
    }

    for (const candidate of candidates) {
      if (seenBundleIds.has(candidate.id)) {
        continue;
      }

      if (candidate.isRootOptIn) {
        let rootIndex: string;
        try {
          rootIndex = await readGroupFile(db, targetGroupId, "index.md");
        } catch {
          continue;
        }
        const parsedRoot = parseOkfBundleIndex(rootIndex);
        if (!parsedRoot.meta.okf_version) {
          continue;
        }
      }

      const dirHandle = await getDirectoryAtRelativePath(root, candidate.path);
      if (!dirHandle) {
        continue;
      }

      try {
        const bundle = await scanBundleDirectory(
          db,
          targetGroupId,
          candidate.id,
          candidate.path,
          dirHandle,
          nowMs,
          diagnostics,
          candidate.path === "" || candidate.path === ".",
        );
        seenBundleIds.add(bundle.id);
        bundles.push(bundle);
      } catch {
        // Ignore unreadable bundle directories
      }
    }
  }

  return { bundles, diagnostics };
}

function normalizeConceptLookupId(rawId: string): {
  explicitBundle?: string;
  conceptId: string;
} {
  let trimmed = rawId.trim();
  let explicitBundle: string | undefined;

  const colonIdx = trimmed.indexOf(":");
  if (colonIdx > 0 && !trimmed.includes("://")) {
    explicitBundle = trimmed.slice(0, colonIdx).trim();
    trimmed = trimmed.slice(colonIdx + 1).trim();
  }

  trimmed = normalizePosixRelativePath(trimmed).replace(/\.md$/i, "");
  return { explicitBundle, conceptId: trimmed };
}

export async function loadOkfConcept(
  db: ShadowClawDatabase,
  groupId: string = DEFAULT_GROUP_ID,
  conceptId: string,
  options: {
    bundleId?: string;
    extraBundles?: OkfBundleConfigEntry[];
    nowMs?: number;
  } = {},
): Promise<OkfLoadConceptResult> {
  const discovery = await discoverOkfBundles(db, groupId, {
    extraBundles: options.extraBundles,
    nowMs: options.nowMs,
  });

  const availableConcepts = discovery.bundles
    .flatMap((b) => b.concepts.map((c) => `${b.id}:${c.id}`))
    .sort();

  const parsed = normalizeConceptLookupId(conceptId);
  const targetBundleId = options.bundleId?.trim() || parsed.explicitBundle;
  const targetId = parsed.conceptId;

  const candidateBundles = targetBundleId
    ? discovery.bundles.filter((b) => b.id === targetBundleId)
    : discovery.bundles;

  // Support reading reserved files ("index" / "index.md" / "log" / "log.md")
  const lowerTarget = targetId.toLowerCase();
  if (lowerTarget === "index" || lowerTarget === "log") {
    const fileName = lowerTarget === "index" ? "index.md" : "log.md";
    for (const bundle of candidateBundles) {
      const content =
        lowerTarget === "index" ? bundle.indexContent : bundle.logContent;
      if (content !== undefined) {
        return {
          concept: null,
          bundle,
          reservedFile: { name: fileName, content },
          inboundLinks: [],
          availableConcepts,
        };
      }
    }
  }

  for (const bundle of candidateBundles) {
    const concept = bundle.concepts.find(
      (c) => c.id === targetId || c.id.toLowerCase() === targetId.toLowerCase(),
    );
    if (concept) {
      const inboundLinks = bundle.concepts
        .filter(
          (other) =>
            other.id !== concept.id &&
            other.links.some((link) => link.targetConceptId === concept.id),
        )
        .map((other) => other.id)
        .sort();

      return {
        concept,
        bundle,
        inboundLinks,
        availableConcepts,
      };
    }
  }

  return {
    concept: null,
    bundle: candidateBundles[0] || null,
    inboundLinks: [],
    availableConcepts,
  };
}

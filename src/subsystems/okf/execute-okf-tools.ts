import { getGroupDir } from "../../storage/get-group-dir.js";
import { groupFileExists } from "../../storage/group-file-exists.js";
import { readGroupFile } from "../../storage/read-group-file.js";
import { writeGroupFile } from "../../storage/write-group-file.js";
import { discoverOkfBundles, loadOkfConcept } from "./discover-okf.js";
import {
  DEFAULT_OKF_BUNDLE_PATH,
  OKF_SPEC_VERSION,
  appendOkfLogEntry,
  buildOkfConceptMarkdown,
  buildOkfStarterFiles,
  generateOkfIndexMarkdown,
  isHiddenBundleRelativePath,
  isSafeOkfConceptId,
  normalizePosixRelativePath,
  parseOkfCommandArgs,
  validateOkfBundle,
} from "./parse-okf.js";
import type { ShadowClawDatabase } from "../../db/types.js";
import type { OkfConceptRecord } from "./types.js";

const KNOWN_FRONTMATTER_KEYS = new Set([
  "type",
  "title",
  "description",
  "resource",
  "tags",
  "sources",
  "generated",
  "verified",
  "status",
  "stale_after",
]);

const OKF_USAGE = [
  "OKF (Open Knowledge Format v0.3) zero-token commands:",
  '- `/okf init [--title "..."] [--description "..."] [--force]` — scaffold `.agents/knowledge/`',
  '- `/okf add <id> [--type <type>] [--title "..."] [--tags a,b] [--status <draft|stable|deprecated>] [--body "..."] [--force]` — add a concept (multiline body supported) and update `log.md` + `index.md`',
  "- `/okf list [query] [--type <type>] [--tag <tag>] [--status <status>] [--stale] [--limit <n>]` — search/filter concepts",
  "- `/okf read <id> [--bundle <id>]` — read a concept (or `index.md` / `log.md`)",
  "- `/okf validate [--strict]` — validate frontmatter, timestamps, staleness, and relative links",
  '- `/okf index [--title "..."] [--description "..."]` — regenerate `.agents/knowledge/index.md`',
].join("\n");

function mergeRawInput(input: Record<string, any> = {}): Record<string, any> {
  if (typeof input.rawInput === "string" && input.rawInput.trim()) {
    const parsed = parseOkfCommandArgs(input.rawInput);
    return { ...parsed.args, ...input };
  }
  return input;
}

async function listBundleRelativeFiles(
  db: ShadowClawDatabase,
  groupId: string,
  bundleRootPath: string,
): Promise<Set<string>> {
  const files = new Set<string>();
  const normRoot = normalizePosixRelativePath(bundleRootPath);
  let dir: FileSystemDirectoryHandle;
  try {
    dir = await getGroupDir(db, groupId);
    if (normRoot && normRoot !== ".") {
      for (const seg of normRoot.split("/").filter(Boolean)) {
        dir = await dir.getDirectoryHandle(seg);
      }
    }
  } catch {
    return files;
  }

  async function walk(
    current: FileSystemDirectoryHandle,
    relDir: string,
  ): Promise<void> {
    for await (const [name, handle] of (current as any).entries()) {
      if (typeof name === "string" && name.startsWith(".")) {
        continue;
      }
      const childRel = relDir ? `${relDir}/${name}` : name;
      if (isHiddenBundleRelativePath(childRel)) {
        continue;
      }
      if (handle.kind === "directory") {
        await walk(handle, childRel);
      } else {
        files.add(normalizePosixRelativePath(childRel));
      }
    }
  }

  await walk(dir, "");
  return files;
}

export async function executeOkfList(
  db: ShadowClawDatabase,
  input: Record<string, any> = {},
  groupId: string,
): Promise<string> {
  const resolved = mergeRawInput(input);
  const discovery = await discoverOkfBundles(db, groupId);
  if (discovery.bundles.length === 0) {
    return "No OKF knowledge bundles found in this workspace (expected .agents/knowledge/). Run `/okf init` to create one.";
  }

  const bundleFilter =
    typeof resolved.bundle === "string" && resolved.bundle.trim()
      ? resolved.bundle.trim().toLowerCase()
      : null;
  const typeFilter =
    typeof resolved.type === "string" && resolved.type.trim()
      ? resolved.type.trim().toLowerCase()
      : null;
  const tagFilter =
    typeof resolved.tag === "string" && resolved.tag.trim()
      ? resolved.tag.trim().toLowerCase()
      : null;
  const statusFilter =
    typeof resolved.status === "string" && resolved.status.trim()
      ? resolved.status.trim().toLowerCase()
      : null;
  const queryFilter =
    typeof resolved.query === "string" && resolved.query.trim()
      ? resolved.query.trim().toLowerCase()
      : null;
  const staleOnly = resolved.stale_only === true || resolved.stale === true;
  const rawLimit =
    typeof resolved.limit === "number" && Number.isFinite(resolved.limit)
      ? Math.floor(resolved.limit)
      : 50;
  const limit = Math.max(1, Math.min(200, rawLimit));

  const targetBundles = bundleFilter
    ? discovery.bundles.filter((b) => b.id.toLowerCase() === bundleFilter)
    : discovery.bundles;

  const matches: OkfConceptRecord[] = [];
  for (const bundle of targetBundles) {
    for (const concept of bundle.concepts) {
      if (typeFilter && concept.type.toLowerCase() !== typeFilter) {
        continue;
      }
      if (
        tagFilter &&
        !concept.tags.some((tag) => tag.toLowerCase() === tagFilter)
      ) {
        continue;
      }
      if (
        statusFilter &&
        (!concept.status || concept.status.toLowerCase() !== statusFilter)
      ) {
        continue;
      }
      if (staleOnly && !concept.isStale) {
        continue;
      }
      if (queryFilter) {
        const haystack = [
          concept.id,
          concept.title,
          concept.description || "",
          concept.tags.join(" "),
          concept.body,
        ]
          .join("\n")
          .toLowerCase();
        if (!haystack.includes(queryFilter)) {
          continue;
        }
      }
      matches.push(concept);
    }
  }

  matches.sort((a, b) => {
    const byBundle = a.bundleId.localeCompare(b.bundleId);
    return byBundle !== 0 ? byBundle : a.id.localeCompare(b.id);
  });

  if (matches.length === 0) {
    const bundleList = discovery.bundles.map((b) => b.id).join(", ");
    return `No OKF concepts matched the given filters. Available bundle(s): ${bundleList}.`;
  }

  const sliced = matches.slice(0, limit);
  const lines = sliced.map((c) => {
    const metaParts = [`type: ${c.type}`];
    if (c.status) {
      metaParts.push(`status: ${c.status}`);
    }
    if (c.isStale) {
      metaParts.push("STALE");
    }
    const desc = c.description ? ` — ${c.description}` : "";
    return `- [${c.bundleId}] ${c.id} (${metaParts.join(", ")}): ${c.title}${desc}`;
  });

  const header =
    matches.length > sliced.length
      ? `Found ${matches.length} OKF concept(s) (showing first ${sliced.length}):`
      : `Found ${matches.length} OKF concept(s):`;

  return [header, ...lines].join("\n");
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function formatMetaValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  return JSON.stringify(value);
}

export async function executeOkfRead(
  db: ShadowClawDatabase,
  input: Record<string, any> = {},
  groupId: string,
): Promise<string> {
  const resolved = mergeRawInput(input);
  const id = typeof resolved.id === "string" ? resolved.id.trim() : "";
  const bundleId =
    typeof resolved.bundle === "string" && resolved.bundle.trim()
      ? resolved.bundle.trim()
      : undefined;

  if (!id) {
    const discovery = await discoverOkfBundles(db, groupId);
    const available = discovery.bundles
      .flatMap((b) => b.concepts.map((c) => `${b.id}:${c.id}`))
      .sort();
    const list = available.length > 0 ? available.join(", ") : "(none)";
    return `Error: okf_read requires a concept id. Available concepts: ${list}.`;
  }

  const result = await loadOkfConcept(db, groupId, id, { bundleId });

  if (result.reservedFile && result.bundle) {
    return [
      `<okf_document bundle="${escapeXmlAttr(result.bundle.id)}" file="${escapeXmlAttr(result.reservedFile.name)}">`,
      result.reservedFile.content,
      "</okf_document>",
    ].join("\n");
  }

  if (!result.concept || !result.bundle) {
    const list =
      result.availableConcepts.length > 0
        ? result.availableConcepts.join(", ")
        : "(none)";
    return `Error: OKF concept "${id}" was not found. Available concepts: ${list}.`;
  }

  const { concept, inboundLinks } = result;
  const lines: string[] = [
    `<okf_concept id="${escapeXmlAttr(concept.id)}" bundle="${escapeXmlAttr(concept.bundleId)}" type="${escapeXmlAttr(concept.type)}" path="${escapeXmlAttr(concept.path)}">`,
  ];

  if (concept.isStale) {
    lines.push(
      `WARNING: This concept is stale (stale_after: ${concept.staleAfter}). Verify before relying on it.`,
    );
  }

  const metaLines: string[] = [`Title: ${concept.title}`];
  if (concept.status) {
    metaLines.push(`Status: ${concept.status}`);
  }
  if (concept.tags.length > 0) {
    metaLines.push(`Tags: ${concept.tags.join(", ")}`);
  }
  if (concept.frontmatter.resource) {
    metaLines.push(
      `Resource: ${formatMetaValue(concept.frontmatter.resource)}`,
    );
  }
  if (concept.staleAfter) {
    metaLines.push(`Stale After: ${concept.staleAfter}`);
  }
  if (concept.frontmatter.generated) {
    metaLines.push(
      `Generated: ${formatMetaValue(concept.frontmatter.generated)}`,
    );
  }
  if (concept.frontmatter.verified) {
    metaLines.push(
      `Verified: ${formatMetaValue(concept.frontmatter.verified)}`,
    );
  }
  if (concept.frontmatter.sources) {
    metaLines.push(`Sources: ${formatMetaValue(concept.frontmatter.sources)}`);
  }

  for (const [key, value] of Object.entries(concept.frontmatter)) {
    if (!KNOWN_FRONTMATTER_KEYS.has(key) && value !== undefined) {
      metaLines.push(`${key}: ${formatMetaValue(value)}`);
    }
  }

  lines.push(...metaLines);

  const outbound = Array.from(
    new Set(
      concept.links
        .filter((l) => !l.isExternal && !l.isTraversal && l.targetPath)
        .map((l) => l.targetConceptId || l.targetPath!),
    ),
  ).sort();
  if (outbound.length > 0) {
    lines.push(`Outbound Links: ${outbound.join(", ")}`);
  }
  if (inboundLinks.length > 0) {
    lines.push(`Inbound Links: ${inboundLinks.join(", ")}`);
  }

  lines.push("", concept.body || "(Empty concept body.)", "</okf_concept>");
  return lines.join("\n");
}

export async function executeOkfInit(
  db: ShadowClawDatabase,
  input: Record<string, any> = {},
  groupId: string,
): Promise<string> {
  const resolved = mergeRawInput(input);
  const force = resolved.force === true || resolved.overwrite === true;
  const starterFiles = buildOkfStarterFiles({
    title:
      typeof resolved.title === "string" ? resolved.title.trim() : undefined,
    description:
      typeof resolved.description === "string"
        ? resolved.description.trim()
        : undefined,
    generatedBy: "tool:okf-init",
  });

  const written: string[] = [];
  const skipped: string[] = [];
  for (const file of starterFiles) {
    const filePath = `${DEFAULT_OKF_BUNDLE_PATH}/${file.name}`;
    if (!force && (await groupFileExists(db, groupId, filePath))) {
      skipped.push(file.name);
      continue;
    }
    await writeGroupFile(db, groupId, filePath, file.content);
    written.push(file.name);
  }

  const lines = [
    `Initialized OKF v${OKF_SPEC_VERSION} bundle at \`${DEFAULT_OKF_BUNDLE_PATH}/\`.`,
  ];
  if (written.length > 0) {
    lines.push(`- Created: ${written.join(", ")}`);
  }
  if (skipped.length > 0) {
    lines.push(`- Skipped existing: ${skipped.join(", ")}`);
  }
  return lines.join("\n");
}

export async function executeOkfIndex(
  db: ShadowClawDatabase,
  input: Record<string, any> = {},
  groupId: string,
): Promise<string> {
  const resolved = mergeRawInput(input);
  const discovery = await discoverOkfBundles(db, groupId);
  const bundle =
    discovery.bundles.find((b) => b.id === "default") || discovery.bundles[0];
  if (!bundle) {
    return "No OKF knowledge bundle found (expected .agents/knowledge/). Run `/okf init` first.";
  }

  const markdown = generateOkfIndexMarkdown(bundle, {
    title:
      typeof resolved.title === "string" ? resolved.title.trim() : undefined,
    description:
      typeof resolved.description === "string"
        ? resolved.description.trim()
        : undefined,
  });

  const indexPath = `${bundle.rootPath === "." ? "" : `${bundle.rootPath}/`}index.md`;
  await writeGroupFile(db, groupId, indexPath, markdown);
  return `Updated ${indexPath} with ${bundle.concepts.length} concept(s).`;
}

export async function executeOkfAdd(
  db: ShadowClawDatabase,
  input: Record<string, any> = {},
  groupId: string,
): Promise<string> {
  const resolved = mergeRawInput(input);
  const safeId = isSafeOkfConceptId(resolved.id);
  if (!safeId) {
    return 'Error: okf_add requires a valid concept id (bundle-relative path without "..", leading dot, or reserved index/log).';
  }

  const conceptPath = `${DEFAULT_OKF_BUNDLE_PATH}/${safeId}.md`;
  const force = resolved.force === true || resolved.overwrite === true;
  if (!force && (await groupFileExists(db, groupId, conceptPath))) {
    return `Error: OKF concept "${safeId}" already exists at ${conceptPath}. Pass force/overwrite: true to replace it.`;
  }

  const markdown = buildOkfConceptMarkdown({
    id: safeId,
    type: resolved.type,
    title: resolved.title,
    description: resolved.description,
    tags: resolved.tags,
    status: resolved.status,
    resource: resolved.resource,
    staleAfter: resolved.staleAfter ?? resolved.stale_after,
    generatedBy: "tool:okf-add",
    body: resolved.body,
  });

  await writeGroupFile(db, groupId, conceptPath, markdown);

  const updatedParts: string[] = [];
  if (resolved.updateLog !== false) {
    const logPath = `${DEFAULT_OKF_BUNDLE_PATH}/log.md`;
    let existingLog: string | null = null;
    try {
      existingLog = await readGroupFile(db, groupId, logPath);
    } catch {}
    const label =
      typeof resolved.type === "string" && resolved.type.trim()
        ? resolved.type.trim()
        : "concept";
    const updatedLog = appendOkfLogEntry(
      existingLog,
      `Added ${label} concept \`${safeId}\`.`,
    );
    await writeGroupFile(db, groupId, logPath, updatedLog);
    updatedParts.push("log.md");
  }

  if (resolved.updateIndex !== false) {
    const discovery = await discoverOkfBundles(db, groupId);
    const defaultBundle = discovery.bundles.find((b) => b.id === "default");
    if (defaultBundle) {
      const updatedIndex = generateOkfIndexMarkdown(defaultBundle);
      await writeGroupFile(
        db,
        groupId,
        `${DEFAULT_OKF_BUNDLE_PATH}/index.md`,
        updatedIndex,
      );
      updatedParts.push("index.md");
    }
  }

  const suffix =
    updatedParts.length > 0 ? ` (updated ${updatedParts.join(", ")})` : "";
  return `Added OKF concept \`${safeId}\` at ${conceptPath}${suffix}.`;
}

export async function executeOkfValidate(
  db: ShadowClawDatabase,
  input: Record<string, any> = {},
  groupId: string,
): Promise<string> {
  const resolved = mergeRawInput(input);
  const discovery = await discoverOkfBundles(db, groupId);
  const bundle =
    discovery.bundles.find((b) => b.id === "default") || discovery.bundles[0];
  if (!bundle) {
    return "No OKF knowledge bundle found (expected .agents/knowledge/). Run `/okf init` first.";
  }

  const allFiles = await listBundleRelativeFiles(db, groupId, bundle.rootPath);
  const result = validateOkfBundle(bundle, allFiles, {
    extraDiagnostics: discovery.diagnostics,
  });

  const errorCount = result.diagnostics.filter(
    (d) => d.severity === "error",
  ).length;
  const warningCount = result.diagnostics.filter(
    (d) => d.severity === "warning",
  ).length;
  const strict = resolved.strict === true;
  const ok = result.valid && (!strict || warningCount === 0);

  const lines = [
    `${ok ? "VALID" : "INVALID"} — ${bundle.rootPath}: ${bundle.concepts.length} concept(s), ${errorCount} error(s), ${warningCount} warning(s).`,
  ];
  for (const diag of result.diagnostics) {
    const tag = diag.severity === "error" ? "ERROR" : "WARN";
    lines.push(`- [${tag}] ${diag.path} (${diag.code}): ${diag.message}`);
  }
  return lines.join("\n");
}

export async function executeOkfCommand(
  db: ShadowClawDatabase,
  input: Record<string, any> = {},
  groupId: string,
): Promise<string> {
  let action =
    typeof input.action === "string" && input.action.trim()
      ? input.action.trim().toLowerCase()
      : "";
  let args: Record<string, any> = { ...input };

  if (!action && typeof input.rawInput === "string") {
    const parsed = parseOkfCommandArgs(input.rawInput);
    action = parsed.action;
    args = parsed.args;
  }

  if (!action || action === "help") {
    return OKF_USAGE;
  }

  switch (action) {
    case "init":
      return executeOkfInit(db, args, groupId);
    case "add":
      return executeOkfAdd(db, args, groupId);
    case "list":
    case "ls":
      return executeOkfList(db, args, groupId);
    case "read":
    case "get":
      return executeOkfRead(db, args, groupId);
    case "validate":
    case "check":
      return executeOkfValidate(db, args, groupId);
    case "index":
    case "reindex":
      return executeOkfIndex(db, args, groupId);
    default:
      return `Unknown /okf command "${action}".\n\n${OKF_USAGE}`;
  }
}

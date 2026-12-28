import { splitFrontmatter } from "../../utils/frontmatter.js";
import type {
  OkfBundleMeta,
  OkfBundleRecord,
  OkfConceptFrontmatter,
  OkfConceptRecord,
  OkfDiagnostic,
  OkfLinkRef,
  OkfValidationResult,
} from "./types.js";

export const OKF_SPEC_VERSION = "0.3";
export const DEFAULT_OKF_BUNDLE_PATH = ".agents/knowledge";
export const RESERVED_OKF_FILENAMES: ReadonlySet<string> = new Set([
  "index.md",
  "log.md",
]);

const RFC3339_TIMESTAMP_REGEX =
  /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/;

export function normalizePosixRelativePath(inputPath: string): string {
  const normalized = inputPath
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "");
  return normalized;
}

function getPosixBasename(p: string): string {
  const norm = normalizePosixRelativePath(p);
  const idx = norm.lastIndexOf("/");
  return idx === -1 ? norm : norm.slice(idx + 1);
}

function getPosixDirname(p: string): string {
  const norm = normalizePosixRelativePath(p);
  const idx = norm.lastIndexOf("/");
  return idx === -1 ? "" : norm.slice(0, idx);
}

export function isReservedOkfFile(relativePath: string): boolean {
  return RESERVED_OKF_FILENAMES.has(
    getPosixBasename(relativePath).toLowerCase(),
  );
}

/**
 * Checks whether any segment of a path RELATIVE to an OKF bundle root starts
 * with `.`. Never call this on the bundle root path itself (e.g. `.agents/knowledge`).
 */
export function isHiddenBundleRelativePath(relativePath: string): boolean {
  const norm = normalizePosixRelativePath(relativePath);
  if (!norm) {
    return false;
  }
  return norm.split("/").some((segment) => segment.startsWith("."));
}

export function isValidRfc3339Timestamp(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (!RFC3339_TIMESTAMP_REGEX.test(trimmed)) {
    return false;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed);
}

export function isConceptStale(
  staleAfter: unknown,
  nowMs: number = Date.now(),
): boolean {
  if (!isValidRfc3339Timestamp(staleAfter)) {
    return false;
  }
  return nowMs >= Date.parse(staleAfter.trim());
}

export function hasYamlFrontmatter(raw: string): boolean {
  const trimmed = (raw || "").trimStart();
  const openMatch = trimmed.match(/^---[ \t]*\r?\n/);
  if (!openMatch) {
    return false;
  }
  const rest = trimmed.slice(openMatch[0].length);
  if (/^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.test(rest)) {
    return true;
  }
  return /\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.test(rest);
}

function safeDecodeURIComponent(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function stripLinkTitleAndAngleBrackets(rawHref: string): string {
  let href = rawHref.trim();
  if (href.startsWith("<")) {
    const closeAngle = href.indexOf(">");
    if (closeAngle !== -1) {
      return href.slice(1, closeAngle).trim();
    }
  }
  // Strip optional Markdown link title: path "title" or path 'title'
  const titleMatch = href.match(/^(\S+)\s+(?:"[^"]*"|'[^']*'|\([^)]*\))$/);
  if (titleMatch) {
    href = titleMatch[1];
  }
  return href.trim();
}

export function resolveOkfLinkTarget(
  fromRelativePath: string,
  rawHref: string,
): OkfLinkRef {
  const cleaned = stripLinkTitleAndAngleBrackets(rawHref);
  if (!cleaned) {
    return {
      raw: rawHref,
      targetPath: null,
      targetConceptId: null,
      isExternal: true,
      isTraversal: false,
    };
  }

  // Pure fragment anchor
  if (cleaned.startsWith("#")) {
    return {
      raw: rawHref,
      targetPath: null,
      targetConceptId: null,
      anchor: cleaned.slice(1),
      isExternal: true,
      isTraversal: false,
    };
  }

  // External URI scheme (http:, https:, mailto:, etc.) or protocol-relative //
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleaned) || cleaned.startsWith("//")) {
    return {
      raw: rawHref,
      targetPath: null,
      targetConceptId: null,
      isExternal: true,
      isTraversal: false,
    };
  }

  let pathPart = cleaned;
  let anchor: string | undefined;

  const hashIdx = pathPart.indexOf("#");
  if (hashIdx !== -1) {
    anchor = pathPart.slice(hashIdx + 1);
    pathPart = pathPart.slice(0, hashIdx);
  }

  const queryIdx = pathPart.indexOf("?");
  if (queryIdx !== -1) {
    pathPart = pathPart.slice(0, queryIdx);
  }

  pathPart = pathPart.replace(/\\/g, "/");
  const isRootRelative = pathPart.startsWith("/");
  const baseDir = isRootRelative ? "" : getPosixDirname(fromRelativePath);

  const stack = baseDir ? baseDir.split("/").filter(Boolean) : [];
  const segments = pathPart.split("/");

  for (const rawSeg of segments) {
    if (!rawSeg) {
      continue;
    }
    const seg = safeDecodeURIComponent(rawSeg);
    if (seg === ".") {
      continue;
    }
    if (seg === "..") {
      if (stack.length === 0) {
        return {
          raw: rawHref,
          targetPath: null,
          targetConceptId: null,
          ...(anchor !== undefined ? { anchor } : {}),
          isExternal: false,
          isTraversal: true,
        };
      }
      stack.pop();
    } else {
      stack.push(seg);
    }
  }

  const targetPath = stack.join("/");
  if (!targetPath) {
    return {
      raw: rawHref,
      targetPath: "",
      targetConceptId: null,
      ...(anchor !== undefined ? { anchor } : {}),
      isExternal: false,
      isTraversal: false,
    };
  }

  const isMd = /\.md$/i.test(targetPath);
  const targetConceptId =
    isMd && !isReservedOkfFile(targetPath) ? targetPath.slice(0, -3) : null;

  return {
    raw: rawHref,
    targetPath,
    targetConceptId,
    ...(anchor !== undefined ? { anchor } : {}),
    isExternal: false,
    isTraversal: false,
  };
}

function stripCodeForLinkExtraction(markdown: string): string {
  // Remove fenced code blocks (``` or ~~~)
  const withoutFenced = markdown.replace(
    /^[ \t]*(`{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?^[ \t]*\1[ \t]*$/gm,
    "",
  );
  // Remove inline code spans
  return withoutFenced.replace(/(`+)([^`]|(?!\1)`)*\1/g, "");
}

export function extractMarkdownLinks(
  body: string,
  fromRelativePath: string,
): OkfLinkRef[] {
  if (!body) {
    return [];
  }
  const stripped = stripCodeForLinkExtraction(body);
  const links: OkfLinkRef[] = [];
  // Match [text](href) while ignoring image embeds ![alt](href)
  const linkRegex = /(?<!!)\[[^\]]*\]\(([^)\r\n]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = linkRegex.exec(stripped)) !== null) {
    const rawHref = match[1];
    links.push(resolveOkfLinkTarget(fromRelativePath, rawHref));
  }
  return links;
}

export function parseOkfBundleIndex(rawContent: string): {
  meta: OkfBundleMeta;
  body: string;
  hasFrontmatter: boolean;
} {
  const hasFm = hasYamlFrontmatter(rawContent);
  if (!hasFm) {
    return {
      meta: {},
      body: rawContent || "",
      hasFrontmatter: false,
    };
  }
  const { data, content } = splitFrontmatter(rawContent);
  const meta: OkfBundleMeta = { ...(data || {}) };
  if (meta.okf_version !== undefined && meta.okf_version !== null) {
    meta.okf_version = String(meta.okf_version).trim();
  } else {
    delete meta.okf_version;
  }
  if (meta.title !== undefined && meta.title !== null) {
    meta.title = String(meta.title).trim();
  }
  if (meta.description !== undefined && meta.description !== null) {
    meta.description = String(meta.description).trim();
  }
  if (meta.license !== undefined && meta.license !== null) {
    meta.license = String(meta.license).trim();
  }
  return {
    meta,
    body: content || "",
    hasFrontmatter: true,
  };
}

function extractFirstHeading(body: string): string | null {
  const match = body.match(/^[ \t]*#[ \t]+(.+?)[ \t]*#*[ \t]*$/m);
  return match ? match[1].trim() : null;
}

function normalizeTags(rawTags: unknown): string[] {
  if (Array.isArray(rawTags)) {
    return rawTags.map((t) => String(t).trim()).filter(Boolean);
  }
  if (typeof rawTags === "string") {
    return rawTags
      .split(/[,\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);
  }
  return [];
}

function checkTimestampField(
  diagnostics: OkfDiagnostic[],
  relPath: string,
  fieldName: string,
  value: unknown,
): void {
  if (value === undefined || value === null || value === "") {
    return;
  }
  if (!isValidRfc3339Timestamp(value)) {
    diagnostics.push({
      severity: "warning",
      code: "invalid-timestamp",
      path: relPath,
      message: `Field "${fieldName}" should be an RFC 3339 timestamp with explicit UTC offset (got ${JSON.stringify(value)}).`,
    });
  }
}

export function parseOkfConcept(
  relativePath: string,
  rawContent: string,
  options: { bundleId?: string; rootPath?: string; nowMs?: number } = {},
): { concept: OkfConceptRecord | null; diagnostics: OkfDiagnostic[] } {
  const normRel = normalizePosixRelativePath(relativePath);
  const diagnostics: OkfDiagnostic[] = [];

  if (!normRel || isReservedOkfFile(normRel)) {
    return { concept: null, diagnostics };
  }

  if (!hasYamlFrontmatter(rawContent)) {
    return { concept: null, diagnostics };
  }

  const { data, content } = splitFrontmatter(rawContent);
  const rawData = (data || {}) as Record<string, unknown>;

  // Skip SKILL.md files with name+description and no type silently as non-concepts
  if (
    getPosixBasename(normRel).toLowerCase() === "skill.md" &&
    typeof rawData.name === "string" &&
    typeof rawData.description === "string" &&
    (rawData.type === undefined ||
      rawData.type === null ||
      String(rawData.type).trim() === "")
  ) {
    return { concept: null, diagnostics };
  }

  const type = typeof rawData.type === "string" ? rawData.type.trim() : "";
  if (!type) {
    diagnostics.push({
      severity: "error",
      code: "missing-type",
      path: normRel,
      message: `Concept file "${normRel}" has YAML frontmatter but is missing a required non-empty "type" field.`,
    });
    return { concept: null, diagnostics };
  }

  // Validate optional lifecycle / provenance timestamps
  checkTimestampField(diagnostics, normRel, "stale_after", rawData.stale_after);
  if (
    rawData.generated &&
    typeof rawData.generated === "object" &&
    !Array.isArray(rawData.generated)
  ) {
    checkTimestampField(
      diagnostics,
      normRel,
      "generated.at",
      (rawData.generated as Record<string, unknown>).at,
    );
  }
  if (Array.isArray(rawData.verified)) {
    rawData.verified.forEach((entry, idx) => {
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        checkTimestampField(
          diagnostics,
          normRel,
          `verified[${idx}].at`,
          (entry as Record<string, unknown>).at,
        );
      }
    });
  }
  if (Array.isArray(rawData.sources)) {
    rawData.sources.forEach((entry, idx) => {
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        checkTimestampField(
          diagnostics,
          normRel,
          `sources[${idx}].last_modified`,
          (entry as Record<string, unknown>).last_modified,
        );
      }
    });
  }

  const body = content || "";
  const id = normRel.replace(/\.md$/i, "");
  const titleFromFm =
    typeof rawData.title === "string" && rawData.title.trim()
      ? rawData.title.trim()
      : null;
  const title =
    titleFromFm || extractFirstHeading(body) || getPosixBasename(id);
  const description =
    typeof rawData.description === "string" && rawData.description.trim()
      ? rawData.description.trim()
      : undefined;
  const status =
    typeof rawData.status === "string" && rawData.status.trim()
      ? rawData.status.trim()
      : undefined;
  const staleAfter =
    typeof rawData.stale_after === "string" && rawData.stale_after.trim()
      ? rawData.stale_after.trim()
      : undefined;
  const tags = normalizeTags(rawData.tags);
  const nowMs = options.nowMs ?? Date.now();
  const isStale = isConceptStale(staleAfter, nowMs);

  const links = extractMarkdownLinks(body, normRel);
  for (const link of links) {
    if (link.isTraversal) {
      diagnostics.push({
        severity: "error",
        code: "path-traversal",
        path: normRel,
        message: `Link "${link.raw}" escapes the OKF bundle root.`,
      });
    }
  }

  // Preserve all unknown frontmatter keys per OKF v0.3 conformance
  const frontmatter: OkfConceptFrontmatter = {
    ...rawData,
    type,
  };

  const rootPath = options.rootPath
    ? normalizePosixRelativePath(options.rootPath)
    : "";
  const fullPath = rootPath ? `${rootPath}/${normRel}` : normRel;

  return {
    concept: {
      id,
      bundleId: options.bundleId || "default",
      path: fullPath,
      relativePath: normRel,
      type,
      title,
      ...(description !== undefined ? { description } : {}),
      tags,
      ...(status !== undefined ? { status } : {}),
      ...(staleAfter !== undefined ? { staleAfter } : {}),
      isStale,
      frontmatter,
      body,
      links,
    },
    diagnostics,
  };
}

export function validateOkfBundle(
  bundle: OkfBundleRecord,
  allRelativeFiles: ReadonlySet<string>,
  options: { nowMs?: number; extraDiagnostics?: OkfDiagnostic[] } = {},
): OkfValidationResult {
  const diagnostics: OkfDiagnostic[] = [...(options.extraDiagnostics || [])];
  const nowMs = options.nowMs ?? Date.now();

  if (!bundle.hasIndex) {
    diagnostics.push({
      severity: "warning",
      code: "missing-index",
      path: "index.md",
      message: `Bundle "${bundle.id}" does not have a root index.md.`,
    });
  } else if (!bundle.okfVersion) {
    diagnostics.push({
      severity: "warning",
      code: "missing-okf-version",
      path: "index.md",
      message: `Bundle "${bundle.id}" root index.md does not declare "okf_version".`,
    });
  }

  // Detect case-only collisions
  const normalizedFiles = new Set<string>();
  const byLower = new Map<string, string[]>();
  for (const file of allRelativeFiles) {
    const norm = normalizePosixRelativePath(file);
    normalizedFiles.add(norm);
    const lower = norm.toLowerCase();
    const list = byLower.get(lower);
    if (list) {
      list.push(norm);
    } else {
      byLower.set(lower, [norm]);
    }
  }

  for (const [, paths] of byLower) {
    if (paths.length > 1) {
      diagnostics.push({
        severity: "warning",
        code: "case-collision",
        path: paths[0],
        message: `Paths differ only by case: ${paths.sort().join(", ")}.`,
      });
    }
  }

  // Validate internal non-external, non-traversal links
  for (const concept of bundle.concepts) {
    for (const link of concept.links) {
      if (link.isExternal || link.isTraversal || link.targetPath === null) {
        continue;
      }
      if (link.targetPath === "") {
        continue;
      }
      const target = normalizePosixRelativePath(link.targetPath);
      const exists =
        normalizedFiles.has(target) ||
        normalizedFiles.has(`${target}.md`) ||
        normalizedFiles.has(`${target}/index.md`);
      if (!exists) {
        diagnostics.push({
          severity: "error",
          code: "broken-link",
          path: concept.relativePath,
          message: `Broken relative link "${link.raw}" (resolved to "${target}").`,
        });
      }
    }
  }

  // Collect stale concepts
  const staleConcepts: OkfConceptRecord[] = [];
  for (const concept of bundle.concepts) {
    const stale = concept.isStale || isConceptStale(concept.staleAfter, nowMs);
    if (stale) {
      staleConcepts.push(concept);
      diagnostics.push({
        severity: "warning",
        code: "stale-concept",
        path: concept.relativePath,
        message: `Concept "${concept.id}" is stale (stale_after: ${concept.staleAfter}).`,
      });
    }
  }

  const valid = !diagnostics.some((d) => d.severity === "error");
  return {
    valid,
    bundle,
    diagnostics,
    staleConcepts,
  };
}

function encodeLinkPath(relativePath: string): string {
  return normalizePosixRelativePath(relativePath)
    .split("/")
    .map((segment) =>
      segment
        .split("")
        .map((ch) => (ch === " " ? "%20" : ch))
        .join(""),
    )
    .join("/");
}

function quoteYamlString(value: string): string {
  return JSON.stringify(value);
}

export function generateOkfIndexMarkdown(
  bundle: OkfBundleRecord,
  options: {
    okfVersion?: string;
    title?: string;
    description?: string;
    license?: string;
  } = {},
): string {
  const okfVersion =
    options.okfVersion || bundle.okfVersion || OKF_SPEC_VERSION;
  const title = options.title || bundle.title || "Knowledge Bundle";
  const description = options.description ?? bundle.description;
  const license = options.license ?? bundle.license;

  const frontmatterLines = [
    "---",
    `okf_version: ${quoteYamlString(okfVersion)}`,
    `title: ${quoteYamlString(title)}`,
  ];
  if (description) {
    frontmatterLines.push(`description: ${quoteYamlString(description)}`);
  }
  if (license) {
    frontmatterLines.push(`license: ${quoteYamlString(license)}`);
  }
  frontmatterLines.push("---");

  const lines: string[] = [...frontmatterLines, "", `# ${title}`];
  if (description) {
    lines.push("", description);
  }

  const groups = new Map<string, OkfConceptRecord[]>();
  for (const concept of bundle.concepts) {
    const existing = groups.get(concept.type);
    if (existing) {
      existing.push(concept);
    } else {
      groups.set(concept.type, [concept]);
    }
  }

  const sortedTypes = Array.from(groups.keys()).sort((a, b) =>
    a.toLowerCase().localeCompare(b.toLowerCase()),
  );

  if (sortedTypes.length === 0) {
    lines.push("", "_No concepts indexed yet._");
  } else {
    for (const type of sortedTypes) {
      const concepts = groups
        .get(type)!
        .slice()
        .sort((a, b) => a.id.localeCompare(b.id));
      lines.push("", `## ${type}`, "");
      for (const concept of concepts) {
        const href = encodeLinkPath(concept.relativePath);
        const suffix = concept.description ? ` — ${concept.description}` : "";
        lines.push(`- [${concept.title}](${href})${suffix}`);
      }
    }
  }

  return lines.join("\n") + "\n";
}

export interface BuildOkfConceptOptions {
  id?: string;
  type?: string;
  title?: string;
  description?: string;
  tags?: string[] | string;
  status?: string;
  resource?: string;
  staleAfter?: string;
  generatedBy?: string;
  nowIso?: string;
  body?: string;
}

export function isSafeOkfConceptId(rawId: string): string | null {
  if (typeof rawId !== "string") {
    return null;
  }
  const trimmed = rawId.trim();
  if (!trimmed || trimmed.includes("\\") || trimmed.includes("\0")) {
    return null;
  }
  const withoutExt = normalizePosixRelativePath(trimmed).replace(/\.md$/i, "");
  if (!withoutExt) {
    return null;
  }
  const segments = withoutExt.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === ".." || seg.startsWith(".")) {
      return null;
    }
  }
  if (isReservedOkfFile(`${withoutExt}.md`)) {
    return null;
  }
  return withoutExt;
}

export function buildOkfConceptMarkdown(
  options: BuildOkfConceptOptions,
): string {
  const type =
    typeof options.type === "string" && options.type.trim()
      ? options.type.trim()
      : "concept";
  const fallbackTitle = options.id
    ? getPosixBasename(options.id)
    : "Untitled Concept";
  const title =
    typeof options.title === "string" && options.title.trim()
      ? options.title.trim()
      : fallbackTitle;
  const tags = normalizeTags(options.tags);
  const nowIso = options.nowIso || new Date().toISOString();
  const generatedBy = options.generatedBy || "tool:okf-add";

  const fmLines = [
    "---",
    `type: ${quoteYamlString(type)}`,
    `title: ${quoteYamlString(title)}`,
  ];
  if (options.description && options.description.trim()) {
    fmLines.push(`description: ${quoteYamlString(options.description.trim())}`);
  }
  if (options.resource && options.resource.trim()) {
    fmLines.push(`resource: ${quoteYamlString(options.resource.trim())}`);
  }
  if (tags.length > 0) {
    fmLines.push("tags:");
    for (const tag of tags) {
      fmLines.push(`  - ${quoteYamlString(tag)}`);
    }
  }
  if (options.status && options.status.trim()) {
    fmLines.push(`status: ${quoteYamlString(options.status.trim())}`);
  }
  if (options.staleAfter && options.staleAfter.trim()) {
    fmLines.push(`stale_after: ${quoteYamlString(options.staleAfter.trim())}`);
  }
  fmLines.push(
    "generated:",
    `  by: ${quoteYamlString(generatedBy)}`,
    `  at: ${quoteYamlString(nowIso)}`,
    "---",
  );

  const rawBody = (options.body || "").trim();
  const body = rawBody
    ? rawBody.startsWith("# ")
      ? rawBody
      : `# ${title}\n\n${rawBody}`
    : `# ${title}\n\nTODO: Add verified knowledge content.`;

  return [...fmLines, "", body, ""].join("\n");
}

export function appendOkfLogEntry(
  existingLog: string | null | undefined,
  entryText: string,
  dateIso: string = new Date().toISOString().slice(0, 10),
): string {
  const date = dateIso.slice(0, 10);
  const bullet = `- ${entryText.trim()}`;
  const current = (existingLog || "").trim();

  if (!current) {
    return ["# Knowledge Bundle Log", "", `## ${date}`, "", bullet, ""].join(
      "\n",
    );
  }

  const lines = current.split(/\r?\n/);
  const headingIdx = lines.findIndex((line) => line.trim() === `## ${date}`);

  if (headingIdx !== -1) {
    let insertIdx = headingIdx + 1;
    while (insertIdx < lines.length && lines[insertIdx].trim() === "") {
      insertIdx += 1;
    }
    lines.splice(insertIdx, 0, bullet);
    return lines.join("\n") + "\n";
  }

  const firstSectionIdx = lines.findIndex((line) =>
    /^##\s+\d{4}-\d{2}-\d{2}/.test(line.trim()),
  );
  const sectionBlock = [`## ${date}`, "", bullet, ""];
  if (firstSectionIdx !== -1) {
    lines.splice(firstSectionIdx, 0, ...sectionBlock);
    return lines.join("\n") + "\n";
  }

  return [...lines, "", `## ${date}`, "", bullet, ""].join("\n");
}

export function buildOkfStarterFiles(
  options: {
    title?: string;
    description?: string;
    generatedBy?: string;
    nowIso?: string;
  } = {},
): Array<{ name: "overview.md" | "log.md" | "index.md"; content: string }> {
  const nowIso = options.nowIso || new Date().toISOString();
  const today = nowIso.slice(0, 10);
  const title = options.title?.trim() || "Knowledge Bundle";
  const description =
    options.description?.trim() ||
    "Curated Open Knowledge Format (OKF v0.3) workspace knowledge bundle.";
  const generatedBy = options.generatedBy || "cli:shadow-claw-okf-init";

  const overviewContent = buildOkfConceptMarkdown({
    id: "overview",
    type: "concept",
    title: "Overview",
    description: "Starter concept for this OKF knowledge bundle.",
    tags: ["overview"],
    status: "draft",
    generatedBy,
    nowIso,
    body: "Replace this starter concept with curated domain knowledge, architecture notes, and verified facts.\n\nSee the [bundle index](index.md) for navigation and [log](log.md) for change history.",
  });

  const logContent = appendOkfLogEntry(
    null,
    `Initialized OKF v${OKF_SPEC_VERSION} bundle.`,
    today,
  );

  const indexContent = [
    "---",
    `okf_version: ${quoteYamlString(OKF_SPEC_VERSION)}`,
    `title: ${quoteYamlString(title)}`,
    `description: ${quoteYamlString(description)}`,
    "---",
    "",
    `# ${title}`,
    "",
    description,
    "",
    "## concept",
    "",
    "- [Overview](overview.md) — Starter concept for this OKF knowledge bundle.",
    "",
  ].join("\n");

  return [
    { name: "overview.md", content: overviewContent },
    { name: "log.md", content: logContent },
    { name: "index.md", content: indexContent },
  ];
}

function tokenizeCommandLine(line: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let hasToken = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\" && inDouble && i + 1 < line.length) {
      current += line[i + 1];
      i += 1;
      hasToken = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      hasToken = true;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      hasToken = true;
      continue;
    }
    if (!inSingle && !inDouble && /\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }

  if (hasToken) {
    tokens.push(current);
  }
  return tokens;
}

export function parseOkfCommandArgs(rawInput: string): {
  action: string;
  args: Record<string, any>;
} {
  const trimmed = (rawInput || "").trim();
  if (!trimmed) {
    return { action: "help", args: {} };
  }

  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const { action, ...rest } = parsed as Record<string, any>;
        return {
          action:
            typeof action === "string" && action.trim()
              ? action.trim().toLowerCase()
              : "help",
          args: rest,
        };
      }
    } catch {}
  }

  const newlineIdx = trimmed.indexOf("\n");
  const firstLine =
    newlineIdx === -1 ? trimmed : trimmed.slice(0, newlineIdx).trim();
  const trailingBody =
    newlineIdx === -1 ? "" : trimmed.slice(newlineIdx + 1).trim();

  const tokens = tokenizeCommandLine(firstLine);
  if (tokens.length === 0) {
    return { action: "help", args: {} };
  }

  const action = tokens[0].toLowerCase();
  if (action === "help" || action === "--help" || action === "-h") {
    return { action: "help", args: {} };
  }

  const restTokens = tokens.slice(1);
  if (restTokens.length === 1 && restTokens[0].startsWith("{")) {
    try {
      const parsed = JSON.parse(restTokens[0]);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return { action, args: parsed as Record<string, any> };
      }
    } catch {}
  }

  const args: Record<string, any> = {};
  const positional: string[] = [];

  for (let i = 0; i < restTokens.length; i++) {
    const tok = restTokens[i];
    if (tok === "--stale" || tok === "--stale-only") {
      args.stale_only = true;
    } else if (tok === "--strict") {
      args.strict = true;
    } else if (tok === "--force" || tok === "--overwrite") {
      args.force = true;
    } else if (tok === "--no-index") {
      args.updateIndex = false;
    } else if (tok === "--no-log") {
      args.updateLog = false;
    } else if (tok.startsWith("--") && i + 1 < restTokens.length) {
      const key = tok.slice(2);
      const val = restTokens[i + 1];
      i += 1;
      if (key === "tags") {
        args.tags = normalizeTags(val);
      } else if (key === "limit") {
        const n = Number(val);
        if (Number.isFinite(n)) {
          args.limit = Math.floor(n);
        }
      } else if (key === "stale-after") {
        args.staleAfter = val;
      } else {
        args[key] = val;
      }
    } else {
      positional.push(tok);
    }
  }

  if (positional.length > 0) {
    if (action === "list" && !args.query) {
      args.query = positional.join(" ");
    } else if ((action === "read" || action === "add") && !args.id) {
      args.id = positional[0];
    }
  }

  if (action === "add" && trailingBody && args.body === undefined) {
    args.body = trailingBody;
  }

  return { action, args };
}

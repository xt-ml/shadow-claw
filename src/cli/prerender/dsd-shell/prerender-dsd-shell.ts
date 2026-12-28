import {
  cp,
  mkdir,
  readFile,
  readdir,
  realpath,
  stat,
  writeFile,
} from "node:fs/promises";

import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { DOMImplementation, XMLSerializer } from "@xmldom/xmldom";
import { splitFrontmatter } from "../../../utils/frontmatter.js";
import { marked } from "marked";

// Configure marked with a custom tokenizer for custom elements
marked.use({
  tokenizer: {
    html(src: string) {
      // Treat custom elements (tags with a hyphen like <x-postpress-code>, <x-hook-component>)
      // as block-level HTML so marked does not wrap them in <p> tags or split them on blank lines.
      // Wrapping in <p> causes the browser's HTML parser to eject <pre> or other block children
      // out of the custom element into sibling position, breaking web component light DOM slots.
      const match =
        src.match(
          /^ {0,3}<([a-zA-Z][a-zA-Z0-9]*-[a-zA-Z0-9_-]*)(?:\s+[^>]*)?>[\s\S]*?<\/\1>(?:[ \t]*(?:\n+|$))?/i,
        ) ||
        src.match(
          /^ {0,3}<([a-zA-Z][a-zA-Z0-9]*-[a-zA-Z0-9_-]*)(?:\s+[^>]*)?\s*\/>(?:[ \t]*(?:\n+|$))?/i,
        );

      if (match) {
        return {
          type: "html",
          block: true,
          raw: match[0],
          text: match[0],
          pre: false,
        };
      }

      return false;
    },
  },
});

import {
  createFrontmatterDetailsElement,
  renderFrontmatterMarkup,
} from "../../../utils/frontmatter.js";

import { DEFAULT_MAIN_GROUP_INDEX_CONTENT } from "../../../storage/default-index-content.mjs";
import { DEFAULT_MAIN_GROUP_MEMORY_CONTENT } from "../../../storage/default-memory-content.mjs";
import { escapeHtml, escapeJsonForHtmlScript } from "../../../utils/html.js";
import { sanitizeRenderedHtml } from "../utils/sanitize-rendered-html.js";
import { toPosixPath } from "../../../utils/normalize-workspace-path.js";
import { normalizePrerenderPagesOption } from "../utils/normalize-prerender-pages-option.js";
import { insertBeforeClosingHead } from "../utils/insert-before-closing-head.js";
import { injectStaticManifestScript } from "../utils/inject-static-manifest-script.js";
import { optimizeImgTags } from "../utils/optimize-img-tags.js";
import { isPagePathAllowed } from "../../../utils/is-page-path-allowed.js";
import { resolvePageScriptDependencies } from "../../../utils/resolve-page-script-dependencies.js";
import { buildCustomElementScriptTags } from "../../site-config/custom-elements/build-custom-element-script-tags.js";
import { normalizeCustomElementScriptSrc } from "../../site-config/custom-elements/normalize-custom-element-script-src.js";
import { resolveSiteBasePath } from "../../site-config/apply.js";
import { resolveThemeStylesheetHref } from "../../../ui/iframe-theme.js";

export { escapeHtml };
export { sanitizeRenderedHtml };
export { toPosixPath };
export { escapeJsonForHtmlScript };
export { insertBeforeClosingHead };
export { injectStaticManifestScript };
export { normalizePrerenderPagesOption };

export interface PageSource {
  absolutePath: string | null;
  displayPath: string;
  inlineContent?: string;
  content?: string;
}

export interface SkillSource {
  absolutePath: string;
  displayPath: string;
  isPurgeMarker?: boolean;
  purgeId?: string;
}

export interface ToolSource {
  absolutePath: string;
  displayPath: string;
}

export interface KnowledgeSource {
  absolutePath: string;
  displayPath: string;
}

export interface PrerenderDsdShellOptions {
  indexPath?: string;
  sourcePath?: string;
  skillsSourcePath?: string;
  toolsSourcePath?: string;
  knowledgeSourcePath?: string;
  publicDir?: string;
  noSeed?: boolean;
  prerenderPages?: string | number | boolean | null;
  siteConfigPath?: string;
  siteConfig?: any;
  sortOrder?: "asc" | "desc";
  silent?: boolean;
  isProduction?: boolean;
  singleFile?: boolean;
  basePath?: string;
  pagesOrigin?: string;
}

const SHADOW_CLAW_TEMPLATE_START =
  '<template shadowrootmode="open" data-shadow-claw-dsd="true">';

const PAGE_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".html",
  ".htm",
  ".xhtml",
]);

const frontmatterDom = new DOMImplementation().createDocument(
  null,
  "html",
  null,
);
const frontmatterSerializer = new XMLSerializer();

function buildDefaultPageSource(): PageSource[] {
  return [
    {
      absolutePath: null,
      displayPath: "index.html",
      inlineContent: DEFAULT_MAIN_GROUP_INDEX_CONTENT,
    },
    {
      absolutePath: null,
      displayPath: "MEMORY.md",
      inlineContent: DEFAULT_MAIN_GROUP_MEMORY_CONTENT,
    },
  ];
}

export function parsePageFrontmatter(src: string): {
  data: Record<string, any>;
  content: string;
} {
  const parsed = splitFrontmatter(src);
  const data =
    parsed.data && typeof parsed.data === "object" ? parsed.data : {};

  return {
    data,
    content: parsed.content || "",
  };
}

export function extractTemplateContent(html: string): string {
  const templateMatch = html.match(/<template[^>]*>([\s\S]*?)<\/template>/iu);

  if (!templateMatch) {
    throw new Error("Template wrapper not found while generating DSD.");
  }

  return templateMatch[1].trim();
}

function applyPurgePreRenderedStaticPages(
  purgeTokens: Record<string, any>,
  sourcePath: string,
  displayPath: string,
): void {
  const group = `br-${path.basename(sourcePath)}`;
  if (!purgeTokens[group]) {
    purgeTokens[group] = {};
  }

  const parts = displayPath.split("/");
  let current = purgeTokens[group];

  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (!current[part]) {
      current[part] = {};
    }
    current = current[part];
  }
  current.purgePreRenderedStaticPages = true;
}

export function isPageFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return PAGE_EXTENSIONS.has(ext);
}

export function sortPagePaths(
  paths: string[],
  sortOrder: "asc" | "desc" = "desc",
): string[] {
  return [...paths].sort((left, right) => {
    const leftFileName = path.basename(left);
    const rightFileName = path.basename(right);

    const leftIsIndex = /^index\.(html?|xhtml)$/iu.test(leftFileName);
    const rightIsIndex = /^index\.(html?|xhtml)$/iu.test(rightFileName);

    if (leftIsIndex && !rightIsIndex) {
      return -1;
    }

    if (!leftIsIndex && rightIsIndex) {
      return 1;
    }

    const leftIsMemory = /^memory\.(md|markdown)$/iu.test(leftFileName);
    const rightIsMemory = /^memory\.(md|markdown)$/iu.test(rightFileName);

    if (leftIsMemory && !rightIsMemory) {
      return 1;
    }

    if (!leftIsMemory && rightIsMemory) {
      return -1;
    }

    if (sortOrder === "desc") {
      return right.localeCompare(left, undefined, {
        numeric: true,
        sensitivity: "base",
      });
    }

    return left.localeCompare(right, undefined, {
      numeric: true,
      sensitivity: "base",
    });
  });
}

export async function collectPageSources(
  sourcePath: string,
  sortOrder: "asc" | "desc" = "desc",
  filterOptions?: {
    allowList?: string[];
    denyList?: string[];
    allowlist?: string[];
    denylist?: string[];
  },
): Promise<PageSource[]> {
  let sourceStats;
  try {
    sourceStats = await stat(sourcePath);
  } catch (error: any) {
    if (error?.code === "ENOENT") {
      return buildDefaultPageSource();
    }
    throw error;
  }

  if (sourceStats.isFile()) {
    const displayPath = toPosixPath(path.basename(sourcePath));
    if (
      !isPagePathAllowed(displayPath, {
        allowList: filterOptions?.allowList ?? filterOptions?.allowlist,
        denyList: filterOptions?.denyList ?? filterOptions?.denylist,
        basePathPrefix: sourcePath,
      })
    ) {
      return buildDefaultPageSource();
    }
    return [{ absolutePath: sourcePath, displayPath }];
  }

  const pages: PageSource[] = [];

  async function visit(currentDir: string): Promise<void> {
    const entries = await readdir(currentDir, { withFileTypes: true });

    for (const entry of entries) {
      const absolutePath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await visit(absolutePath);
        continue;
      }

      if (!entry.isFile() || !isPageFile(entry.name)) {
        continue;
      }

      const displayPath = toPosixPath(path.relative(sourcePath, absolutePath));
      if (
        !isPagePathAllowed(displayPath, {
          allowList: filterOptions?.allowList ?? filterOptions?.allowlist,
          denyList: filterOptions?.denyList ?? filterOptions?.denylist,
          basePathPrefix: sourcePath,
        })
      ) {
        if (displayPath.endsWith(".md")) {
          try {
            const rawHead = await readFile(absolutePath, "utf8");
            if (rawHead.includes('slug: "shadow-claw--purge-pages"')) {
              pages.push({ absolutePath, displayPath });
            }
          } catch {}
        }
        continue;
      }
      pages.push({ absolutePath, displayPath });
    }
  }

  await visit(sourcePath);

  if (pages.length === 0) {
    return buildDefaultPageSource();
  }

  const pageByDisplayPath = new Map(
    pages.map((page) => [page.displayPath, page]),
  );

  return sortPagePaths(
    pages.map((page) => page.displayPath),
    sortOrder,
  ).map((displayPath) => pageByDisplayPath.get(displayPath)!);
}

export async function collectSkillSources(
  sourcePath: string,
): Promise<SkillSource[]> {
  const files: SkillSource[] = [];
  const seenDisplayPaths = new Set<string>();
  const visitedRealDirs = new Set<string>();

  async function visit(currentDir: string, baseRootDir: string): Promise<void> {
    try {
      const real = await realpath(currentDir);
      if (visitedRealDirs.has(real)) return;
      visitedRealDirs.add(real);
    } catch {
      return;
    }

    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const absolutePath = path.join(currentDir, entry.name);
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          const st = await stat(absolutePath);
          isDir = st.isDirectory();
          isFile = st.isFile();
        } catch {
          continue;
        }
      }
      if (isDir) {
        await visit(absolutePath, baseRootDir);
      } else if (isFile) {
        const displayPath = toPosixPath(
          path.relative(baseRootDir, absolutePath),
        );
        if (seenDisplayPaths.has(displayPath)) {
          continue;
        }
        seenDisplayPaths.add(displayPath);

        const file: SkillSource = {
          absolutePath,
          displayPath,
        };
        if (path.extname(entry.name).toLowerCase() === ".md") {
          try {
            const parsed = parsePageFrontmatter(
              await readFile(absolutePath, "utf8"),
            );
            if (parsed.data.slug === "shadow-claw--purge-skills") {
              file.isPurgeMarker = true;
              if (parsed.data["purge-id"] !== undefined) {
                file.purgeId = String(parsed.data["purge-id"]);
              }
            }
          } catch {}
        }
        files.push(file);
      }
    }
  }

  // 1. Collect from primary skillsSourcePath (typically .agents/skills/main)
  try {
    const sourceStats = await stat(sourcePath);
    if (sourceStats.isDirectory()) {
      await visit(sourcePath, sourcePath);
    }
  } catch (error: any) {
    if (error?.code !== "ENOENT") {
      throw error;
    }
  }

  // 2. When sourcePath is .agents/skills/main, also collect npx skills flat layout (.agents/skills/<name>)
  if (
    path.basename(sourcePath) === "main" &&
    path.basename(path.dirname(sourcePath)) === "skills"
  ) {
    const parentSkillsDir = path.dirname(sourcePath);
    try {
      const parentStats = await stat(parentSkillsDir);
      if (parentStats.isDirectory()) {
        const entries = await readdir(parentSkillsDir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.name === "main") continue;
          const entryPath = path.join(parentSkillsDir, entry.name);
          let isDir = entry.isDirectory();
          if (entry.isSymbolicLink()) {
            try {
              const st = await stat(entryPath);
              isDir = st.isDirectory();
            } catch {
              continue;
            }
          }
          if (isDir) {
            visitedRealDirs.clear();
            await visit(entryPath, parentSkillsDir);
          }
        }
      }
    } catch (error: any) {
      if (error?.code !== "ENOENT") {
        throw error;
      }
    }
  }

  return files.sort((left, right) =>
    left.displayPath.localeCompare(right.displayPath),
  );
}

export async function collectKnowledgeSources(
  sourcePath: string,
): Promise<KnowledgeSource[]> {
  try {
    const sourceStats = await stat(sourcePath);
    if (!sourceStats.isDirectory()) {
      return [];
    }
  } catch (error: any) {
    if (error?.code === "ENOENT") {
      return [];
    }
    throw error;
  }

  const files: KnowledgeSource[] = [];
  async function visit(currentDir: string): Promise<void> {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await visit(fullPath);
      } else if (entry.isFile()) {
        const displayPath = toPosixPath(path.relative(sourcePath, fullPath));
        files.push({ absolutePath: fullPath, displayPath });
      }
    }
  }

  await visit(sourcePath);
  return files.sort((a, b) => a.displayPath.localeCompare(b.displayPath));
}

export async function collectToolSources(
  sourcePath: string,
): Promise<ToolSource[]> {
  try {
    const sourceStats = await stat(sourcePath);
    if (!sourceStats.isDirectory()) {
      return [];
    }
  } catch (error: any) {
    if (error?.code === "ENOENT") {
      // If sourcePath ended with "main", also check parent directory (.agents/tools)
      if (
        path.basename(sourcePath) === "main" &&
        path.basename(path.dirname(sourcePath)) === "tools"
      ) {
        return collectToolSources(path.dirname(sourcePath));
      }
      return [];
    }
    throw error;
  }

  const files: ToolSource[] = [];
  async function visit(currentDir: string): Promise<void> {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const absolutePath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await visit(absolutePath);
      } else if (entry.isFile() && entry.name.endsWith(".json")) {
        const rel = toPosixPath(path.relative(sourcePath, absolutePath));
        const displayPath = rel.startsWith("main/") ? rel.slice(5) : rel;
        files.push({
          absolutePath,
          displayPath,
        });
      }
    }
  }

  await visit(sourcePath);
  return files.sort((left, right) =>
    left.displayPath.localeCompare(right.displayPath),
  );
}

export async function renderPageHtml(
  pageContent: string,
  pagePath: string,
  options?:
    { approvedScripts?: string[] | Set<string> } | string[] | Set<string>,
): Promise<string> {
  const ext = path.extname(pagePath).toLowerCase();
  const isHtml = ext === ".html" || ext === ".htm" || ext === ".xhtml";

  const approvedScripts =
    Array.isArray(options) || options instanceof Set
      ? options
      : options?.approvedScripts;

  let parsed: { data: Record<string, any>; content: string };
  let rendered: string;

  if (isHtml) {
    parsed = parsePageFrontmatter(pageContent);
    rendered = sanitizeRenderedHtml(parsed.content, approvedScripts);
  } else {
    try {
      parsed = parsePageFrontmatter(pageContent);
      const markdownHtml = await marked.parse(parsed.content);
      rendered = sanitizeRenderedHtml(markdownHtml, approvedScripts);
    } catch {
      parsed = { data: {}, content: pageContent };
      rendered = `<p>${escapeHtml(pageContent)}</p>`;
    }
  }

  if (pagePath) {
    const dir = path.posix.dirname(toPosixPath(pagePath));
    const prefix = `/files/main/${dir === "." ? "" : dir + "/"}`;
    rendered = rendered.replace(
      /<img\s+([^>]*?)src="([^"]+)"([^>]*)>/giu,
      (match, before, src, after) => {
        if (/^(?:[a-z]+:|#|\/)/iu.test(src)) {
          return match;
        }
        return `<img ${before}src="${prefix}${src}"${after}>`;
      },
    );
  }

  const baseDir =
    options &&
    typeof options === "object" &&
    !Array.isArray(options) &&
    !(options instanceof Set)
      ? (options as any).baseDir || (options as any).contentRoot
      : undefined;

  rendered = await optimizeImgTags(rendered, { pagePath, baseDir });

  if (parsed.data && Object.keys(parsed.data).length > 0) {
    const frontmatterMarkup = renderFrontmatterMarkup(
      parsed.data as any,
      createFrontmatterDetailsElement,
      {
        documentInstance: frontmatterDom as unknown as Document,
        serializeNode: (node: any) =>
          frontmatterSerializer.serializeToString(node),
      },
    );
    rendered = `${frontmatterMarkup}\n${rendered}`;
  }

  return rendered;
}

function findMatchingTemplateEnd(input: string, startIndex: number): number {
  const templateTagPattern = /<\/?template\b[^>]*>/giu;
  templateTagPattern.lastIndex = startIndex;

  let depth = 0;
  let sawRoot = false;
  let match = templateTagPattern.exec(input);

  while (match) {
    const raw = match[0].toLowerCase();
    const isClose = raw.startsWith("</template");

    if (!isClose) {
      depth += 1;
      sawRoot = true;
    } else {
      depth -= 1;
    }

    if (sawRoot && depth === 0) {
      return templateTagPattern.lastIndex;
    }

    match = templateTagPattern.exec(input);
  }

  return -1;
}

function removeExistingShadowClawDsd(innerHtml: string): string {
  const startIndex = innerHtml.indexOf(SHADOW_CLAW_TEMPLATE_START);
  if (startIndex === -1) {
    return innerHtml;
  }

  const endIndex = findMatchingTemplateEnd(innerHtml, startIndex);
  if (endIndex === -1) {
    return innerHtml;
  }

  return `${innerHtml.slice(0, startIndex)}${innerHtml.slice(endIndex)}`;
}

function removeLegacyBootShell(innerHtml: string): string {
  return innerHtml.replace(
    /\s*<div\s+aria-hidden="true"\s+class="boot-shell">[\s\S]*?<\/div>\s*/iu,
    "\n",
  );
}

function buildStaticPagesListMarkup(pageSources: PageSource[]): string {
  const rows = pageSources
    .map((page, index) => {
      const isActive = index === 0;
      const activeClass = isActive ? " active" : "";
      const defaultClass = isActive ? " is-default" : "";
      const displayPath = escapeHtml(page.displayPath);

      return [
        `    <div class="pages__list-item${activeClass}">`,
        '      <span class="pages__drag-handle" draggable="true" title="Drag to reorder">⠿</span>',
        `      <span class="pages__default-btn${defaultClass}" title="Default page">⭐</span>`,
        `      <button type="button" class="pages__select" title="Open ${displayPath}">`,
        `        <span class="pages__list-path">${displayPath}</span>`,
        "      </button>",
        `      <button class="pages__edit" type="button" title="Edit in file editor" aria-label="Edit ${displayPath} in file editor">✏️</button>`,
        `      <button class="pages__remove" type="button" title="Remove from Pages" aria-label="Remove ${displayPath} from Pages in Main">✕</button>`,
        "    </div>",
      ].join("\n");
    })
    .join("\n");

  return [
    '<details class="pages__group-details" open>',
    '  <summary class="pages__group-label">',
    '    <span>Main</span><span class="pages__group-icon">▼</span>',
    "  </summary>",
    '  <div class="pages__group-pages">',
    rows,
    "  </div>",
    "</details>",
  ].join("\n");
}

export function injectPageHeaderDsd(
  pagesContent: string,
  pageHeaderTemplateContent: string,
  frontmatterTitle = "",
  pageHeaderCss = "",
): string {
  return pagesContent.replace(
    /(<shadow-claw-page-header\b[^>]*>)([\s\S]*?)(<\/shadow-claw-page-header>)/iu,
    (full, openTag, innerContent, closeTag) => {
      if (/^\s*<template\s+shadowrootmode=/iu.test(innerContent)) {
        return full;
      }

      const iconMatch = openTag.match(/\sicon="([^"]*)"/iu);
      const titleMatch = openTag.match(/\stitle="([^"]*)"/iu);
      const icon = iconMatch ? iconMatch[1] : "";
      let title = titleMatch ? titleMatch[1] : "";
      if (frontmatterTitle) {
        title = `${title} — ${frontmatterTitle}`;
      }
      const renderedTitle = [icon, title].filter(Boolean).join(" ");

      let headerShadowContent = pageHeaderTemplateContent;
      headerShadowContent = headerShadowContent.replace(
        /<h2\s+class="header__title"><\/h2>/iu,
        () => `<h2 class="header__title">${escapeHtml(renderedTitle)}</h2>`,
      );
      headerShadowContent = headerShadowContent.replace(
        /<details\s+class="header__actions-disclosure">/iu,
        '<details class="header__actions-disclosure" hidden>',
      );
      headerShadowContent = headerShadowContent.replace(
        /<div\s+class="header__actions"\s+id="header-actions-panel">/iu,
        '<div class="header__actions" id="header-actions-panel" hidden>',
      );

      return [
        openTag,
        '<template shadowrootmode="open" data-shadow-claw-page-header-dsd="true">',
        `<style data-dsd-style>${pageHeaderCss}</style>`,
        headerShadowContent,
        "</template>",
        innerContent.trim(),
        closeTag,
      ].join("\n");
    },
  );
}

export function applyStaticPagesContent(
  templateContent: string,
  pageSources: PageSource[],
  renderedHtml: string,
  pageHeaderTemplateContent: string,
  frontmatterTitle = "",
  pageHeaderCss = "",
): string {
  const statusText =
    pageSources.length === 1
      ? "1 saved page"
      : `${pageSources.length} saved pages`;
  const listMarkup = buildStaticPagesListMarkup(pageSources);
  const selectedPath = pageSources[0]?.displayPath || "Select a page...";

  let next = templateContent;
  next = next.replace(
    /<div\b[^>]*\bdata-pages-status\b[^>]*><\/div>/iu,
    () =>
      `<div class="pages__status" data-pages-status>${escapeHtml(statusText)}</div>`,
  );
  next = next.replace(
    /<span\b[^>]*?\bdata-pages-dropdown-selected\b[^>]*>[\s\S]*?<\/span\s*>/iu,
    () =>
      `<span class="pages__dropdown-selected" data-pages-dropdown-selected>${escapeHtml(selectedPath)}</span>`,
  );
  next = next.replace(
    /<div\s+class="pages__list"\s+data-pages-list\s+role="list"><\/div>/giu,
    () =>
      `<div class="pages__list" data-pages-list role="list">\n${listMarkup}\n</div>`,
  );
  next = next.replace(
    /<div\s+class="pages__empty"\s+data-pages-empty>/iu,
    () => '<div class="pages__empty" data-pages-empty hidden>',
  );
  next = next.replace(
    /<div\s+class="pages__rendered"\s+data-pages-rendered\s+hidden><\/div>/iu,
    () =>
      `<div class="pages__rendered" data-pages-rendered data-initial-path="${escapeHtml(selectedPath)}">${renderedHtml}</div>`,
  );

  return injectPageHeaderDsd(
    next,
    pageHeaderTemplateContent,
    frontmatterTitle,
    pageHeaderCss,
  );
}

export function buildPagesDsdHost(
  pagesTemplateContent: string,
  pageSources: PageSource[],
  renderedHtml: string,
  pageHeaderTemplateContent: string,
  frontmatterTitle = "",
  pagesCss = "",
  pageHeaderCss = "",
  themeStylesheetHref = "",
): string {
  const pagesShadowContent = applyStaticPagesContent(
    pagesTemplateContent,
    pageSources,
    renderedHtml,
    pageHeaderTemplateContent,
    frontmatterTitle,
    pageHeaderCss,
  );

  const themeLinkTag = themeStylesheetHref
    ? `<link rel="stylesheet" data-theme-stylesheet="true" href="${escapeHtml(themeStylesheetHref)}">`
    : "";

  return [
    "<shadow-claw-pages>",
    '<template shadowrootmode="open" data-shadow-claw-pages-dsd="true">',
    `<style data-dsd-style>${pagesCss}</style>`,
    themeLinkTag,
    pagesShadowContent,
    "</template>",
    "</shadow-claw-pages>",
  ]
    .filter(Boolean)
    .join("\n");
}

function applyNoSeedPagesContent(templateContent: string): string {
  let next = templateContent;
  next = next.replace(
    /<div\s+class="pages__empty"\s+data-pages-empty>[\s\S]*?<\/div>/iu,
    '<div class="pages__empty" data-pages-empty hidden></div>',
  );

  return next;
}

function buildPagesDsdHostEmpty(
  pagesTemplateContent: string,
  pagesCss = "",
  themeStylesheetHref = "",
): string {
  const pagesShadowContent = applyNoSeedPagesContent(pagesTemplateContent);
  const themeLinkTag = themeStylesheetHref
    ? `<link rel="stylesheet" data-theme-stylesheet="true" href="${escapeHtml(themeStylesheetHref)}">`
    : "";

  return [
    "<shadow-claw-pages>",
    '<template shadowrootmode="open" data-shadow-claw-pages-dsd="true">',
    `<style data-dsd-style>${pagesCss}</style>`,
    themeLinkTag,
    pagesShadowContent,
    "</template>",
    "</shadow-claw-pages>",
  ]
    .filter(Boolean)
    .join("\n");
}

function wrapShadowClawDialogContentInTemplate(html: string): string {
  return html.replace(
    /(<shadow-claw-dialog\b[^>]*>)([\s\S]*?)(<\/shadow-claw-dialog>)/giu,
    (full, openTag, inner, closeTag) => {
      if (/^\s*<template\b/iu.test(inner)) {
        return full;
      }

      const trimmedInner = inner.trim();
      if (!trimmedInner) {
        return `${openTag}<template></template>${closeTag}`;
      }

      return [
        openTag,
        "<template>",
        trimmedInner,
        "</template>",
        closeTag,
      ].join("\n");
    },
  );
}

export function applySidebarVisibilityToTemplate(
  html: string,
  sidebarConfig: Record<string, any> = {},
): string {
  let next = html;
  if (!sidebarConfig || typeof sidebarConfig !== "object") {
    return next;
  }

  const hidePage = (page: string) => {
    const regex = new RegExp(
      `(<li\\s+class="[^"]*nav-item[^"]*"\\s+data-page="${page}")(?![^>]*\\bhidden\\b)([^>]*>)`,
      "iu",
    );
    next = next.replace(regex, '$1 hidden aria-hidden="true"$2');
  };

  if (sidebarConfig.pagesHidden) hidePage("pages");
  if (sidebarConfig.chatHidden) {
    hidePage("chat");
    next = next.replace(
      /(<shadow-claw-conversations)(?![^>]*\bhidden\b)([^>]*>)/iu,
      '$1 hidden aria-hidden="true"$2',
    );
  }
  if (sidebarConfig.tasksHidden) hidePage("tasks");
  if (sidebarConfig.filesHidden) hidePage("files");

  return next;
}

function addClassToTagAttrs(attrs: string, className: string): string {
  if (/class="([^"]*)"/i.test(attrs)) {
    return attrs.replace(/class="([^"]*)"/i, (_m, cls) => {
      const list = cls.split(/\s+/).filter(Boolean);
      if (!list.includes(className)) {
        list.push(className);
      }
      return `class="${list.join(" ")}"`;
    });
  }
  return ` class="${className}"${attrs}`;
}

function removeClassFromTagAttrs(attrs: string, className: string): string {
  if (/class="([^"]*)"/i.test(attrs)) {
    return attrs.replace(/class="([^"]*)"/i, (_m, cls) => {
      const list = cls.split(/\s+/).filter((c: string) => c && c !== className);
      return `class="${list.join(" ")}"`;
    });
  }
  return attrs;
}

export function buildShadowClawDsdTemplate(
  shadowClawTemplateContent: string,
  pagesDsdHost: string,
  shadowClawCss = "",
  sidebarConfig: Record<string, any> = {},
): string {
  let withPages = shadowClawTemplateContent.replace(
    /<shadow-claw-pages><\/shadow-claw-pages>/iu,
    () => pagesDsdHost,
  );

  const pagesDivRegex =
    /(<div\b)([^>]*\bdata-page-id="pages"[^>]*)>([\s\S]*?)<\/div>/iu;

  if (pagesDivRegex.test(withPages)) {
    withPages = withPages.replace(
      pagesDivRegex,
      (_match, tagStart, attrs, inner) => {
        let updatedAttrs = addClassToTagAttrs(attrs, "page");
        updatedAttrs = addClassToTagAttrs(updatedAttrs, "active");
        const content = inner.includes(pagesDsdHost)
          ? inner
          : `\n          ${pagesDsdHost}\n        `;
        return `${tagStart}${updatedAttrs}>${content}</div>`;
      },
    );
  }

  withPages = applySidebarVisibilityToTemplate(withPages, sidebarConfig);
  const content = wrapShadowClawDialogContentInTemplate(withPages);

  return [
    '<template shadowrootmode="open" data-shadow-claw-dsd="true">',
    `<style data-dsd-style>${shadowClawCss}</style>`,
    content,
    "</template>",
  ].join("\n");
}

export function buildShadowClawDsdTemplateWithoutPages(
  shadowClawTemplateContent: string,
  shadowClawCss = "",
  sidebarConfig: Record<string, any> = {},
): string {
  let next = shadowClawTemplateContent;

  // Remove "active" from nav-item data-page="pages"
  next = next.replace(
    /(<li\b)([^>]*\bdata-page="pages"[^>]*)>/iu,
    (_m, tagStart, attrs) =>
      `${tagStart}${removeClassFromTagAttrs(attrs, "active")}>`,
  );

  // Remove "active" from page div data-page-id="pages"
  next = next.replace(
    /(<div\b)([^>]*\bdata-page-id="pages"[^>]*)>/iu,
    (_m, tagStart, attrs) =>
      `${tagStart}${removeClassFromTagAttrs(attrs, "active")}>`,
  );

  next = next.replace(
    /(<li\s+class="[^"]*nav-item[^"]*"\s+data-page="pages")>/iu,
    '$1 hidden aria-hidden="true">',
  );

  const fallbackPage = !sidebarConfig?.chatHidden
    ? "chat"
    : !sidebarConfig?.tasksHidden
      ? "tasks"
      : !sidebarConfig?.filesHidden
        ? "files"
        : "chat";

  // Add "active" to fallback nav-item
  next = next.replace(
    new RegExp(`(<li\\b)([^>]*\\bdata-page="${fallbackPage}"[^>]*)>`, "iu"),
    (_m, tagStart, attrs) =>
      `${tagStart}${addClassToTagAttrs(attrs, "active")}>`,
  );

  // Add "active" to fallback page div
  next = next.replace(
    new RegExp(`(<div\\b)([^>]*\\bdata-page-id="${fallbackPage}"[^>]*)>`, "iu"),
    (_m, tagStart, attrs) =>
      `${tagStart}${addClassToTagAttrs(attrs, "active")}>`,
  );

  next = applySidebarVisibilityToTemplate(next, sidebarConfig);

  const content = wrapShadowClawDialogContentInTemplate(next);

  return [
    '<template shadowrootmode="open" data-shadow-claw-dsd="true">',
    `<style data-dsd-style>${shadowClawCss}</style>`,
    content,
    "</template>",
  ].join("\n");
}

export function injectShadowClawTemplate(
  indexHtml: string,
  dsdTemplate: string,
): string {
  const openTagMatch = indexHtml.match(/<shadow-claw\b[^>]*>/iu);
  const closeTag = "</shadow-claw>";
  const openTag = openTagMatch ? openTagMatch[0] : null;
  const start = openTagMatch?.index ?? -1;

  if (start === -1 || !openTag) {
    throw new Error("Unable to find <shadow-claw> host in index.html.");
  }

  const end = indexHtml.indexOf(closeTag, start);
  if (end === -1) {
    throw new Error("Unable to find </shadow-claw> host in index.html.");
  }

  const innerStart = start + openTag.length;
  const inner = indexHtml.slice(innerStart, end);
  const cleaned = removeLegacyBootShell(
    removeExistingShadowClawDsd(inner),
  ).trim();
  const nextInner = cleaned
    ? `\n      ${dsdTemplate}\n${cleaned}\n    `
    : `\n      ${dsdTemplate}\n    `;

  return `${indexHtml.slice(0, innerStart)}${nextInner}${indexHtml.slice(end)}`;
}

export function markNoSeedPrerenderHost(indexHtml: string): string {
  return indexHtml.replace(
    /<shadow-claw(\s[^>]*)?>/iu,
    (_fullMatch, attrs = "") => {
      if (/\sdata-prerender-no-seed\s*=\s*/iu.test(attrs)) {
        return `<shadow-claw${attrs}>`;
      }

      return `<shadow-claw${attrs} data-prerender-no-seed="true">`;
    },
  );
}

export interface InlineCriticalAssetsOptions {
  isProduction?: boolean;
  singleFile?: boolean;
  basePath?: string;
  pagesOrigin?: string;
}

export async function inlineCriticalAssets(
  html: string,
  publicDir: string,
  options?: InlineCriticalAssetsOptions,
): Promise<string> {
  if (options?.singleFile) {
    return html;
  }

  const isProduction =
    options?.isProduction !== undefined
      ? options.isProduction
      : process.env.NODE_ENV === "production";

  if (!isProduction) {
    return html;
  }

  let nextHtml = html;
  try {
    const cssPath = path.join(publicDir, "index.css");
    const cssContent = await readFile(cssPath, "utf8");
    nextHtml = nextHtml.replace(
      /<link\b[^>]*?href="(?:\/)?index\.css"[^>]*?>/iu,
      () => `<style>${cssContent}</style>`,
    );
  } catch (err: any) {
    console.warn("Failed to inline index.css", err.message);
  }

  // Inline remaining small local same-origin stylesheets (e.g. pages/main/theme.css)
  // so no tiny render-blocking stylesheet requests delay FCP/LCP.
  const MAX_INLINED_CSS_BYTES = 24 * 1024;
  const resolvedPublicDir = path.resolve(publicDir);
  const stylesheetLinkRegex = /<link\b[^>]*>/giu;
  const stylesheetMatches = Array.from(nextHtml.matchAll(stylesheetLinkRegex));
  for (const match of stylesheetMatches) {
    const tag = match[0];
    if (!/\brel\s*=\s*["']stylesheet["']/iu.test(tag)) {
      continue;
    }
    if (/\bmedia\s*=\s*["']print["']/iu.test(tag)) {
      continue;
    }
    const hrefMatch = tag.match(/\bhref\s*=\s*["']([^"']+)["']/iu);
    if (!hrefMatch) {
      continue;
    }
    const rawHref = hrefMatch[1].trim();
    if (
      !rawHref ||
      /^(?:https?:|\/\/|data:|fonts\.googleapis\.com)/iu.test(rawHref) ||
      rawHref.includes("fonts.googleapis.com")
    ) {
      continue;
    }
    const cleanHref = rawHref.split(/[?#]/)[0].replace(/^\/+/, "");
    if (
      !cleanHref ||
      cleanHref === "index.css" ||
      !cleanHref.endsWith(".css")
    ) {
      continue;
    }
    const candidatePath = path.resolve(resolvedPublicDir, cleanHref);
    if (!candidatePath.startsWith(resolvedPublicDir + path.sep)) {
      continue;
    }
    try {
      const fileStat = await stat(candidatePath);
      if (!fileStat.isFile() || fileStat.size > MAX_INLINED_CSS_BYTES) {
        continue;
      }
      const rawCss = await readFile(candidatePath, "utf8");
      const minifiedCss = rawCss
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\r?\n/g, " ")
        .replace(/\s{2,}/g, " ")
        .trim();
      const escapedHref = rawHref.replace(/"/g, "&quot;");
      nextHtml = nextHtml.replace(
        tag,
        () =>
          `<style data-inlined-stylesheet="${escapedHref}">${minifiedCss}</style>`,
      );
    } catch {
      // Leave stylesheet link intact if missing or unreadable.
    }
  }

  // Auto-inject <link rel="preload" as="image" ... fetchpriority="high" />
  // for the first hero <img fetchpriority="high"> so LCP image discovery starts immediately.
  if (
    !/<link\b[^>]*\brel\s*=\s*["']preload["'][^>]*\bas\s*=\s*["']image["']/iu.test(
      nextHtml,
    )
  ) {
    const scannableHtml = nextHtml.replace(
      /<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>/giu,
      (block) => " ".repeat(block.length),
    );
    const heroImgMatch = scannableHtml.match(
      /<img\b[^>]*\bfetchpriority\s*=\s*["']high["'][^>]*>/iu,
    );
    if (heroImgMatch && heroImgMatch.index !== undefined) {
      const imgTag = heroImgMatch[0];
      const imgIndex = heroImgMatch.index;
      const beforeImg = scannableHtml.slice(0, imgIndex);
      const lastPictureOpen = beforeImg.lastIndexOf("<picture");
      const lastPictureClose = beforeImg.lastIndexOf("</picture>");
      let preloadTag: string | null = null;

      if (lastPictureOpen !== -1 && lastPictureOpen > lastPictureClose) {
        const pictureSlice = scannableHtml.slice(lastPictureOpen, imgIndex);
        const sourceMatch = pictureSlice.match(
          /<source\b[^>]*\bsrcset\s*=\s*["']([^"']+)["'][^>]*>/iu,
        );
        if (sourceMatch) {
          const sourceTag = sourceMatch[0];
          const srcset = sourceMatch[1].replace(/\s+/g, " ").trim();
          const sizesMatch = sourceTag.match(
            /\bsizes\s*=\s*["']([^"']+)["']/iu,
          );
          const typeMatch = sourceTag.match(/\btype\s*=\s*["']([^"']+)["']/iu);
          if (srcset && !srcset.startsWith("data:")) {
            const attrs = [
              'rel="preload"',
              'as="image"',
              `imagesrcset="${srcset.replace(/"/g, "&quot;")}"`,
            ];
            if (sizesMatch) {
              attrs.push(
                `imagesizes="${sizesMatch[1].replace(/\s+/g, " ").trim().replace(/"/g, "&quot;")}"`,
              );
            }
            if (typeMatch) {
              attrs.push(
                `type="${typeMatch[1].trim().replace(/"/g, "&quot;")}"`,
              );
            }
            attrs.push('fetchpriority="high"');
            preloadTag = `<link ${attrs.join(" ")} />`;
          }
        }
      }

      if (!preloadTag) {
        const srcMatch = imgTag.match(/\bsrc\s*=\s*["']([^"']+)["']/iu);
        const src = srcMatch?.[1]?.trim();
        if (src && !src.startsWith("data:")) {
          preloadTag = `<link rel="preload" as="image" href="${src.replace(/"/g, "&quot;")}" fetchpriority="high" />`;
        }
      }

      if (preloadTag) {
        nextHtml = insertBeforeClosingHead(nextHtml, `  ${preloadTag}`);
      }
    }
  }

  try {
    const jsPath = path.join(publicDir, "theme-init.js");
    const jsContent = await readFile(jsPath, "utf8");
    nextHtml = nextHtml.replace(
      /<script\b[^>]*?src="(?:\/)?theme-init\.js"[^>]*?><\/script>/iu,
      () => `<script>${jsContent}</script>`,
    );
  } catch (err: any) {
    console.warn("Failed to inline theme-init.js", err.message);
  }

  try {
    const swInitPath = path.join(publicDir, "service-worker/init.js");
    const swInitContent = await readFile(swInitPath, "utf8");
    nextHtml = nextHtml.replace(
      /<script\b[^>]*?src="(?:\/)?service-worker\/init\.js"[^>]*?><\/script>/iu,
      () => `<script type="module">${swInitContent}</script>`,
    );
  } catch (err: any) {
    console.warn("Failed to inline service-worker/init.js", err.message);
  }

  try {
    const indexJsPath = path.join(publicDir, "index.js");
    const indexExists = await stat(indexJsPath)
      .then(() => true)
      .catch(() => false);

    if (indexExists) {
      const indexContent = await readFile(indexJsPath, "utf8");
      const criticalChunks = new Set<string>();
      criticalChunks.add("index.js");

      const lazyChunkPrefixes = [
        "e2e-bridge-",
        "transformers-",
        "webllm-",
        "monaco-",
        "v86-",
        "unkernel-",
        "openai-",
        "gemini-",
        "firebase-",
        "git-",
        "execute-tool-",
        "shadow-claw-pdf-viewer-",
      ];
      const isLazyChunk = (chunk: string) =>
        lazyChunkPrefixes.some((prefix) => chunk.startsWith(prefix));

      const importRegex =
        /(?:(?:import|export)\b[^;]*?\bfrom\s*|import\s*\(|import\s*)\s*[`"']\.\/([^`"']+?\.js)[`"']/g;
      let match: RegExpExecArray | null;
      while ((match = importRegex.exec(indexContent)) !== null) {
        if (!isLazyChunk(match[1])) {
          criticalChunks.add(match[1]);
        }
      }

      // Also scan static imports/re-exports of the main app shell chunks if discovered
      // (skip dynamic import(...) so lazy feature chunks are never eagerly preloaded).
      for (const chunk of Array.from(criticalChunks)) {
        if (chunk.startsWith("shadow-claw-") || chunk.startsWith("chunk-")) {
          try {
            const chunkPath = path.join(publicDir, chunk);
            const chunkContent = await readFile(chunkPath, "utf8");
            let subMatch: RegExpExecArray | null;
            const subRegex =
              /(?:(?:import|export)\b[^;]*?\bfrom\s*|import\s*)\s*[`"']\.\/([^`"']+?\.js)[`"']/g;
            while ((subMatch = subRegex.exec(chunkContent)) !== null) {
              if (!isLazyChunk(subMatch[1])) {
                criticalChunks.add(subMatch[1]);
              }
            }
          } catch {}
        }
      }

      const preloadTags: string[] = [];
      for (const chunk of criticalChunks) {
        const tag = `<link rel="modulepreload" href="${chunk}" />`;
        if (
          !nextHtml.includes(tag) &&
          !nextHtml.includes(`rel="modulepreload" href="${chunk}"`)
        ) {
          preloadTags.push(`  ${tag}`);
        }
      }

      if (preloadTags.length > 0) {
        nextHtml = insertBeforeClosingHead(nextHtml, preloadTags.join("\n"));
      }
    }
  } catch (err: any) {
    console.warn("Failed to inject modulepreload tags", err.message);
  }

  return nextHtml;
}

export function minifyDsdTemplateHtml(html: string): string {
  if (!html || typeof html !== "string") {
    return html;
  }

  const preserved: string[] = [];
  const withPlaceholders = html.replace(
    /<pre\b[^>]*>[\s\S]*?<\/pre>|<textarea\b[^>]*>[\s\S]*?<\/textarea>/gi,
    (match) => {
      const idx = preserved.length;
      preserved.push(match);
      return `___PRESERVED_BLOCK_${idx}___`;
    },
  );

  const minifySegment = (content: string) =>
    content.replace(/\s+/g, " ").replace(/>\s+</g, "><").trim();

  function processTemplates(str: string): string {
    const templateRegex = /<template\b[^>]*>/gi;
    let match;
    let pos = 0;
    let result = "";

    while ((match = templateRegex.exec(str)) !== null) {
      const openTag = match[0];
      const startIndex = match.index;

      const templateTagPattern = /<\/?template\b[^>]*>/gi;
      templateTagPattern.lastIndex = startIndex;
      let depth = 0;
      let sawRoot = false;
      let tagMatch = templateTagPattern.exec(str);
      let endMatchIndex = -1;
      let closeTagLen = 0;

      while (tagMatch) {
        const isClose = tagMatch[0].toLowerCase().startsWith("</template");
        if (!isClose) {
          depth += 1;
          sawRoot = true;
        } else {
          depth -= 1;
        }
        if (sawRoot && depth === 0) {
          endMatchIndex = tagMatch.index;
          closeTagLen = tagMatch[0].length;
          break;
        }
        tagMatch = templateTagPattern.exec(str);
      }

      if (endMatchIndex !== -1) {
        result += str.slice(pos, startIndex);
        const innerContent = str.slice(
          startIndex + openTag.length,
          endMatchIndex,
        );
        const processedInner = minifySegment(processTemplates(innerContent));
        result += `${openTag}${processedInner}</template>`;
        pos = endMatchIndex + closeTagLen;
        templateRegex.lastIndex = pos;
      }
    }
    result += str.slice(pos);
    return result;
  }

  let minified = processTemplates(withPlaceholders);

  minified = minified.replace(
    /(<template\s+shadowrootmode="?[a-z]+"?[^>]*>)([\s\S]*?)(<\/template>)/gi,
    (_match, startTag, innerContent, endTag) => {
      const minifiedContent = minifySegment(innerContent);
      return `${startTag}${minifiedContent}${endTag}`;
    },
  );

  for (let i = 0; i < preserved.length; i++) {
    minified = minified.replace(
      `___PRESERVED_BLOCK_${i}___`,
      () => preserved[i],
    );
  }

  return minified;
}

export async function prerenderDsdShell(
  options: PrerenderDsdShellOptions = {},
): Promise<void> {
  const indexPath = path.resolve(options.indexPath || "dist/public/index.html");
  const sourcePath = path.resolve(options.sourcePath || "pages/main");
  const skillsSourcePath = path.resolve(
    options.skillsSourcePath ||
      path.join(path.dirname(sourcePath), "..", ".agents", "skills", "main"),
  );
  const toolsSourcePath = path.resolve(
    options.toolsSourcePath ||
      path.join(path.dirname(sourcePath), "..", ".agents", "tools", "main"),
  );
  const knowledgeSourcePath = path.resolve(
    options.knowledgeSourcePath ||
      path.join(path.dirname(sourcePath), "..", ".agents", "knowledge"),
  );
  const publicDir = path.resolve(options.publicDir || path.dirname(indexPath));
  const isProduction =
    options.isProduction !== undefined
      ? options.isProduction
      : process.env.NODE_ENV === "production";
  const singleFile = options.singleFile ?? false;

  const rawPagesOpt =
    options.prerenderPages !== undefined
      ? options.prerenderPages
      : options.noSeed
        ? 0
        : (process.env.PRERENDER_PAGES ?? 1);
  const prerenderPages = normalizePrerenderPagesOption(rawPagesOpt);

  let siteConfig: any = options.siteConfig || {};
  if (!options.siteConfig) {
    const configCandidatePaths = [
      options.siteConfigPath,
      path.resolve("shadow-claw-config.json"),
      path.resolve("shadow-claw.config.json"),
      path.resolve("shadowclaw.config.json"),
      path.resolve("pages/shadow-claw-config.json"),
      path.resolve("pages/shadow-claw.config.json"),
      path.resolve("site-config.json"),
      path.resolve("pages/site-config.json"),
    ].filter(Boolean) as string[];

    for (const cfgPath of configCandidatePaths) {
      try {
        const raw = await readFile(path.resolve(cfgPath), "utf8");
        siteConfig = JSON.parse(raw);
        break;
      } catch {}
    }
  }

  const sortOrder = (options.sortOrder ||
    siteConfig?.pages?.sortOrder ||
    "desc") as "asc" | "desc";

  const shadowClawTemplatePath = path.join(
    publicDir,
    "components/shadow-claw/shadow-claw.html",
  );
  const pagesTemplatePath = path.join(
    publicDir,
    "components/shadow-claw-pages/shadow-claw-pages.html",
  );
  const pageHeaderTemplatePath = path.join(
    publicDir,
    "components/shadow-claw-page-header/shadow-claw-page-header.html",
  );

  const shadowClawCssPath = path.join(
    publicDir,
    "components/shadow-claw/shadow-claw.css",
  );
  const pagesCssPath = path.join(
    publicDir,
    "components/shadow-claw-pages/shadow-claw-pages.css",
  );
  const pageHeaderCssPath = path.join(
    publicDir,
    "components/shadow-claw-page-header/shadow-claw-page-header.css",
  );

  const [
    indexHtml,
    shadowClawTemplateSource,
    pagesTemplateSource,
    pageHeaderTemplateSource,
    pageSources,
    skillSources,
    toolSources,
    shadowClawCssSource,
    pagesCssSource,
    pageHeaderCssSource,
  ] = await Promise.all([
    readFile(indexPath, "utf8"),
    readFile(shadowClawTemplatePath, "utf8"),
    readFile(pagesTemplatePath, "utf8").catch(() => ""),
    readFile(pageHeaderTemplatePath, "utf8").catch(() => ""),
    collectPageSources(sourcePath, sortOrder, {
      allowList:
        siteConfig?.pages?.allowList ??
        siteConfig?.pages?.allowlist ??
        siteConfig?.allowList ??
        siteConfig?.allowlist,
      denyList:
        siteConfig?.pages?.denyList ??
        siteConfig?.pages?.denylist ??
        siteConfig?.denyList ??
        siteConfig?.denylist,
    }),
    collectSkillSources(skillsSourcePath),
    collectToolSources(toolsSourcePath),
    readFile(shadowClawCssPath, "utf8").catch(() => ""),
    readFile(pagesCssPath, "utf8").catch(() => ""),
    readFile(pageHeaderCssPath, "utf8").catch(() => ""),
  ]);

  const shouldSeedKnowledge = !(
    siteConfig?.okf === false ||
    (typeof siteConfig?.okf === "object" &&
      siteConfig?.okf !== null &&
      (siteConfig.okf.enabled === false ||
        siteConfig.okf.seedWorkspace === false))
  );
  const knowledgeSources = shouldSeedKnowledge
    ? await collectKnowledgeSources(knowledgeSourcePath)
    : [];

  const pageSourcesWithContent = await Promise.all(
    pageSources.map(async (page) => {
      const content =
        typeof page.inlineContent === "string"
          ? page.inlineContent
          : await readFile(page.absolutePath!, "utf8");
      return { ...page, content };
    }),
  );

  let manifestPurgeId: string | undefined;
  const purgeTokens: Record<string, any> = {};
  const filteredPageSources = pageSourcesWithContent.filter((page) => {
    if (
      page.displayPath.endsWith(".md") &&
      /^---\r?\n[\s\S]*?slug:\s*"shadow-claw--purge-pages"[\s\S]*?---/mu.test(
        page.content!,
      )
    ) {
      applyPurgePreRenderedStaticPages(
        purgeTokens,
        sourcePath,
        page.displayPath,
      );
      if (!manifestPurgeId) {
        const parsed = parsePageFrontmatter(page.content!);
        const rawPurgeId = parsed.data["purge-id"];
        if (rawPurgeId !== undefined && rawPurgeId !== null) {
          manifestPurgeId = String(rawPurgeId);
        }
      }
      return false;
    }
    return true;
  });

  const fullManifestPages = filteredPageSources.map((page) => ({
    displayPath: page.displayPath,
    content: page.content!,
  }));
  const fullManifest: Record<string, any> = { pages: fullManifestPages };
  const fullManifestSkills = await Promise.all(
    skillSources
      .filter((skill) => !skill.isPurgeMarker)
      .map(async (skill) => ({
        displayPath: skill.displayPath,
        content: await readFile(skill.absolutePath, "utf8"),
      })),
  );
  if (fullManifestSkills.length > 0) {
    fullManifest.skills = fullManifestSkills;
  }
  const fullManifestTools = await Promise.all(
    toolSources.map(async (tool) => ({
      displayPath: tool.displayPath,
      content: await readFile(tool.absolutePath, "utf8"),
    })),
  );
  if (fullManifestTools.length > 0) {
    fullManifest.tools = fullManifestTools;
  }
  const fullManifestKnowledge = await Promise.all(
    knowledgeSources.map(async (entry) => ({
      displayPath: entry.displayPath,
      content: await readFile(entry.absolutePath, "utf8"),
    })),
  );
  if (fullManifestKnowledge.length > 0) {
    fullManifest.knowledge = fullManifestKnowledge;
  }
  const skillPurgeMarker = skillSources.find((skill) => skill.isPurgeMarker);
  if (skillPurgeMarker?.purgeId) {
    fullManifest.skillsPurgeId = skillPurgeMarker.purgeId;
  }
  if (Object.keys(purgeTokens).length > 0) {
    fullManifest.preRenderedStaticPages = purgeTokens;
  }
  if (manifestPurgeId) {
    fullManifest.purgeId = manifestPurgeId;
  }
  const staticManifestPath = path.join(publicDir, "static-main-manifest.json");
  await mkdir(publicDir, { recursive: true });
  await writeFile(
    staticManifestPath,
    JSON.stringify(fullManifest, null, 2),
    "utf8",
  );

  try {
    const sourceStats = await stat(sourcePath);
    if (sourceStats.isDirectory()) {
      const targetDir = path.join(publicDir, "static-main");
      await mkdir(targetDir, { recursive: true });
      await cp(sourcePath, targetDir, { recursive: true });

      const filesTargetDir = path.join(publicDir, "files/main");
      await mkdir(filesTargetDir, { recursive: true });
      await cp(sourcePath, filesTargetDir, { recursive: true });
    }
  } catch {}

  try {
    const toolsStats = await stat(toolsSourcePath);
    if (toolsStats.isDirectory()) {
      await mkdir(path.join(publicDir, "tools/main"), { recursive: true });
      await cp(toolsSourcePath, path.join(publicDir, "tools/main"), {
        recursive: true,
      });
    }
  } catch {}

  try {
    const skillsStats = await stat(skillsSourcePath);
    if (skillsStats.isDirectory()) {
      await mkdir(path.join(publicDir, "skills/main"), { recursive: true });
      await cp(skillsSourcePath, path.join(publicDir, "skills/main"), {
        recursive: true,
      });
    }
  } catch {}

  for (const skill of skillSources) {
    if (skill.isPurgeMarker) continue;
    try {
      const destPath = path.join(publicDir, "skills/main", skill.displayPath);
      await mkdir(path.dirname(destPath), { recursive: true });
      await cp(skill.absolutePath, destPath, { force: true });
    } catch {}
  }

  const shadowClawTemplateContent = extractTemplateContent(
    shadowClawTemplateSource,
  );

  if (prerenderPages === 0) {
    const shadowClawDsdTemplate = buildShadowClawDsdTemplateWithoutPages(
      shadowClawTemplateContent,
      shadowClawCssSource,
      siteConfig.sidebar,
    );
    const markedHtml = markNoSeedPrerenderHost(indexHtml);
    const htmlWithDsd = injectShadowClawTemplate(
      markedHtml,
      shadowClawDsdTemplate,
    );
    const emptyManifestJson = JSON.stringify({ pages: [], skills: [] });
    const nextHtml = injectStaticManifestScript(htmlWithDsd, emptyManifestJson);
    const minifiedHtml = minifyDsdTemplateHtml(nextHtml);
    const finalHtml = await inlineCriticalAssets(minifiedHtml, publicDir, {
      isProduction,
      singleFile,
    });
    await writeFile(indexPath, finalHtml, "utf8");
    const isSilent = options.silent ?? process.env.NODE_ENV === "test";
    if (!isSilent) {
      console.log(`Injected DSD shell into ${indexPath} (pages DSD disabled).`);
    }
    return;
  }

  let dsdPages: PageSource[] = [];
  let embeddedManifestPages: any[] = [];

  if (prerenderPages === "all") {
    dsdPages = filteredPageSources;
    embeddedManifestPages = fullManifestPages;
  } else if (typeof prerenderPages === "number") {
    dsdPages = filteredPageSources.slice(0, prerenderPages);
    embeddedManifestPages = fullManifestPages.slice(0, prerenderPages);
  }

  const pagesTemplateContent = extractTemplateContent(pagesTemplateSource);
  const pageHeaderTemplateContent = extractTemplateContent(
    pageHeaderTemplateSource,
  );

  const themeStylesheet = siteConfig?.theme?.stylesheet;
  let normalizedThemeHref = "";
  if (typeof themeStylesheet === "string" && themeStylesheet.trim()) {
    const resolved = resolveThemeStylesheetHref(themeStylesheet.trim());
    normalizedThemeHref =
      resolved.startsWith("http://") ||
      resolved.startsWith("https://") ||
      resolved.startsWith("//")
        ? resolved
        : resolved.replace(/^\/+/, "");
  }

  let shadowClawDsdTemplate: string;
  if (filteredPageSources.length === 0) {
    const pagesDsdHost = buildPagesDsdHostEmpty(
      pagesTemplateContent,
      pagesCssSource,
      normalizedThemeHref,
    );
    shadowClawDsdTemplate = buildShadowClawDsdTemplate(
      shadowClawTemplateContent,
      pagesDsdHost,
      shadowClawCssSource,
      siteConfig.sidebar,
    );
  } else {
    const defaultPage = filteredPageSources[0];
    const parsed = parsePageFrontmatter(defaultPage.content!);
    const frontmatterTitle =
      parsed.data && parsed.data.title ? parsed.data.title : "";

    const approvedScripts = (siteConfig?.customElements?.scripts || [])
      .map((s: any) => (typeof s === "string" ? s : s?.src))
      .filter(Boolean);

    const renderedHtml = await renderPageHtml(
      defaultPage.content!,
      defaultPage.absolutePath || defaultPage.displayPath,
      { approvedScripts },
    );

    const pagesDsdHost = buildPagesDsdHost(
      pagesTemplateContent,
      dsdPages,
      renderedHtml,
      pageHeaderTemplateContent,
      frontmatterTitle,
      pagesCssSource,
      pageHeaderCssSource,
      normalizedThemeHref,
    );
    shadowClawDsdTemplate = buildShadowClawDsdTemplate(
      shadowClawTemplateContent,
      pagesDsdHost,
      shadowClawCssSource,
      siteConfig.sidebar,
    );
  }

  const htmlWithDsd = injectShadowClawTemplate(
    indexHtml,
    shadowClawDsdTemplate,
  );
  const markedHtml = markNoSeedPrerenderHost(htmlWithDsd);

  const embeddedManifest: Record<string, any> = {
    pages: embeddedManifestPages,
  };
  if (fullManifestSkills.length > 0) {
    embeddedManifest.skills = fullManifestSkills;
  }
  if (fullManifestTools.length > 0) {
    embeddedManifest.tools = fullManifestTools;
  }
  if (skillPurgeMarker?.purgeId) {
    embeddedManifest.skillsPurgeId = skillPurgeMarker.purgeId;
  }
  if (Object.keys(purgeTokens).length > 0) {
    embeddedManifest.preRenderedStaticPages = purgeTokens;
  }
  if (manifestPurgeId) {
    embeddedManifest.purgeId = manifestPurgeId;
  }
  const embeddedManifestJson = JSON.stringify(embeddedManifest);

  const nextHtml = injectStaticManifestScript(markedHtml, embeddedManifestJson);

  const rawScripts = siteConfig?.customElements?.scripts || [];
  const defaultPageParsed = filteredPageSources[0]?.content
    ? parsePageFrontmatter(filteredPageSources[0].content)
    : { data: {} };
  const resolvedScripts = resolvePageScriptDependencies(
    rawScripts,
    defaultPageParsed.data,
    filteredPageSources[0]?.content,
  );
  let htmlWithScripts = nextHtml;
  if (resolvedScripts.length > 0) {
    const rawBasePath = singleFile
      ? ""
      : options.basePath || process.env.PAGES_BASE_PATH || "";
    const basePath = isProduction
      ? resolveSiteBasePath({
          basePath: rawBasePath,
          pagesOrigin: options.pagesOrigin || process.env.PAGES_ORIGIN,
          siteUrl: siteConfig?.branding?.siteUrl,
          defaultBasePath: "/",
        })
      : rawBasePath || "/";

    const headMatch = htmlWithScripts.match(/<head[^>]*>([\s\S]*?)<\/head>/i);
    const headContent = headMatch ? headMatch[1] : "";
    const scriptsToInject = resolvedScripts.filter((s) => {
      const normSrc = normalizeCustomElementScriptSrc(s.src, basePath);
      return (
        !headContent.includes(`src="${s.src}"`) &&
        !headContent.includes(`src='${s.src}'`) &&
        !headContent.includes(`src="${normSrc}"`) &&
        !headContent.includes(`src='${normSrc}'`)
      );
    });
    if (scriptsToInject.length > 0) {
      const scriptTags = buildCustomElementScriptTags(
        scriptsToInject,
        undefined,
        basePath,
      );
      htmlWithScripts = insertBeforeClosingHead(
        htmlWithScripts,
        `  ${scriptTags.trim()}`,
      );
    }
  }

  const minifiedHtml = minifyDsdTemplateHtml(htmlWithScripts);
  const finalHtml = await inlineCriticalAssets(minifiedHtml, publicDir, {
    isProduction,
    singleFile,
  });
  await writeFile(indexPath, finalHtml, "utf8");
  const isSilent = options.silent ?? process.env.NODE_ENV === "test";
  if (!isSilent) {
    console.log(
      `Injected DSD shell into ${indexPath} from ${sourcePath} (${dsdPages.length} of ${pageSources.length} page${pageSources.length === 1 ? "" : "s"} prerendered).`,
    );
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const flags = process.argv.slice(2).filter((a) => a.startsWith("--"));
  const noSeed = flags.includes("--no-seed");

  let prerenderPages: string | undefined;
  for (const flag of flags) {
    if (flag.startsWith("--prerender-pages=")) {
      prerenderPages = flag.slice("--prerender-pages=".length);
    } else if (flag.startsWith("--pages=")) {
      prerenderPages = flag.slice("--pages=".length);
    }
  }

  const [indexPath = "dist/public/index.html", sourcePath = "pages/main"] =
    args;

  await prerenderDsdShell({
    indexPath,
    sourcePath,
    noSeed,
    prerenderPages,
  });
}

const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

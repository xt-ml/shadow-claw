import { CONFIG_KEYS, DEFAULT_GROUP_ID } from "../config/config.js";
import {
  getNamespacedItem,
  setNamespacedItem,
} from "../utils/namespaced-storage.js";
import { DEFAULT_MAIN_GROUP_INDEX_CONTENT } from "./default-index-content.mjs";
import { DEFAULT_MAIN_GROUP_MEMORY_CONTENT } from "./default-memory-content.mjs";

import { applyBasePath } from "../core/app-routes.js";
import { getConfig } from "../db/get-config.js";
import { setConfig } from "../db/set-config.js";

import { deleteAllGroupFiles } from "./delete-all-group-files.js";
import { deleteGroupDirectory } from "./delete-group-directory.js";
import { ensureMainGroupIndex } from "./ensure-main-group-index.js";
import { isShadowClawAppShell } from "./is-shadow-claw-app-shell.js";

import {
  ensureMainGroupMemory,
  isMainGroupMemorySuppressed,
} from "./ensure-main-group-memory.js";

import { groupFileExists } from "./group-file-exists.js";
import { isPageSuppressed, pageRefKey } from "./suppressed-pages.js";
import { writeGroupFile } from "./write-group-file.js";
import { isPagePathAllowed } from "../utils/is-page-path-allowed.js";
import { normalizeStringList } from "../utils/normalize-string-list.js";
import { dedentLeadingWhitespace } from "../utils/dedent.js";

import type { SavedPageRef, ShadowClawDatabase } from "../db/types.js";

export interface StaticPageSource {
  displayPath: string;
  content: string;
}

export interface StaticSkillSource {
  displayPath: string;
  content: string;
}

export interface StaticToolSource {
  displayPath: string;
  content: string;
}

export interface StaticKnowledgeSource {
  displayPath: string;
  content: string;
}

export interface StaticMainManifest {
  pages: StaticPageSource[];
  skills?: StaticSkillSource[];
  skillsPurgeId?: string;
  tools?: StaticToolSource[];
  knowledge?: StaticKnowledgeSource[];
  preRenderedStaticPages?: Record<string, any>;
  /** One-shot purge guard. Runtime stores this in localStorage after purging;
   *  subsequent boots skip the purge until the value changes. */
  purgeId?: string;
}

/** localStorage key that records the last completed purge run. */
export const PURGE_STORAGE_KEY = "sc:purge-id";
export const PURGE_CONFIG_KEY = "static_main_site_purge_id";
export const SKILLS_PURGE_STORAGE_KEY = "sc:skills-purge-id";
export const SKILLS_PURGE_CONFIG_KEY = "static_main_skills_purge_id";
const LEGACY_PURGE_ID = "__legacy_purge_pages__";

export const STATIC_MAIN_MANIFEST_PATH = "static-main-manifest.json";
export const STATIC_MAIN_DIR = "static-main";

export function staticMainSiteSeededKey(
  groupId: string = DEFAULT_GROUP_ID,
): string {
  return groupId === DEFAULT_GROUP_ID
    ? CONFIG_KEYS.STATIC_MAIN_SITE_SEEDED
    : `${CONFIG_KEYS.STATIC_MAIN_SITE_SEEDED}:${groupId}`;
}

export async function isStaticMainSiteSeeded(
  db: ShadowClawDatabase,
  groupId: string = DEFAULT_GROUP_ID,
): Promise<boolean> {
  const key = staticMainSiteSeededKey(groupId);
  const raw = (await getConfig(db, key)) as unknown;

  return raw === true || raw === "true";
}

export async function setStaticMainSiteSeeded(
  db: ShadowClawDatabase,
  groupId: string = DEFAULT_GROUP_ID,
  seeded: boolean = true,
): Promise<void> {
  const key = staticMainSiteSeededKey(groupId);
  await setConfig(db, key, seeded);
}

export function resolveStaticMainManifestUrl(): string {
  const targetPath = applyBasePath(`/${STATIC_MAIN_MANIFEST_PATH}`);

  if (typeof window !== "undefined" && window.location?.origin) {
    try {
      return new URL(targetPath, window.location.origin).toString();
    } catch {
      return targetPath;
    }
  }

  return targetPath;
}

export function resolveStaticMainFileUrl(displayPath: string): string {
  const cleanPath = displayPath.replace(/^\/+/, "");
  let baseDir: string = STATIC_MAIN_DIR;

  if (typeof document !== "undefined") {
    try {
      const scriptEl = document.getElementById("shadow-claw-site-config");
      if (scriptEl?.textContent) {
        const config = JSON.parse(scriptEl.textContent);
        if (typeof config?.pages?.baseUrl === "string") {
          baseDir = config.pages.baseUrl
            .replace(/^\/+/, "")
            .replace(/\/+$/, "");
        }
      }
    } catch {}
  }

  const targetPath = baseDir
    ? applyBasePath(`/${baseDir}/${cleanPath}`)
    : applyBasePath(`/${cleanPath}`);

  if (typeof window !== "undefined" && window.location?.origin) {
    try {
      return new URL(targetPath, window.location.origin).toString();
    } catch {
      return targetPath;
    }
  }

  return targetPath;
}

export async function fetchStaticMainManifest(): Promise<StaticMainManifest | null> {
  if (typeof fetch !== "function") {
    return null;
  }

  try {
    const url = resolveStaticMainManifestUrl();
    const res = await fetch(url);
    if (res.ok) {
      const contentType = res.headers?.get?.("content-type") || "";
      if (contentType.includes("text/html")) {
        return null;
      }
      const parsed = await res.json();
      if (parsed && Array.isArray(parsed.pages)) {
        return parsed as StaticMainManifest;
      }
    }
  } catch {
    // Fetch failed or unavailable
  }

  return null;
}

export async function fetchStaticMainFile(
  displayPath: string,
): Promise<string | null> {
  if (typeof fetch !== "function") {
    return null;
  }

  try {
    const url = resolveStaticMainFileUrl(displayPath);
    const res = await fetch(url);
    if (res.ok) {
      const contentType = res.headers?.get?.("content-type") || "";
      if (
        (displayPath.endsWith(".md") ||
          displayPath.endsWith(".markdown") ||
          displayPath.endsWith(".json")) &&
        contentType.includes("text/html")
      ) {
        return null;
      }
      const text = await res.text();
      if (isShadowClawAppShell(text)) {
        return null;
      }
      return text;
    }
  } catch {
    // Fetch failed or unavailable
  }

  return null;
}

export function findPrerenderedElement(
  displayPath?: string,
): HTMLElement | null {
  if (typeof document === "undefined") {
    return null;
  }
  const matchPath = (el: Element | null | undefined): el is HTMLElement => {
    if (!el || !(el instanceof HTMLElement)) return false;
    if (!displayPath) return true;
    const initialPath = el.getAttribute("data-initial-path")?.trim();
    return !initialPath || initialPath === displayPath;
  };

  // 1. Direct light DOM check
  const lightDirect = document.querySelector(
    displayPath
      ? `[data-pages-rendered][data-initial-path="${displayPath}"]`
      : "[data-pages-rendered]",
  );
  if (matchPath(lightDirect)) return lightDirect;

  // 2. Traversal through custom element shadow roots
  const sc = document.querySelector("shadow-claw");
  const scRoot = sc?.shadowRoot;
  const pagesEl = scRoot?.querySelector("shadow-claw-pages");
  const pagesRoot = pagesEl?.shadowRoot;
  const shadowRendered =
    pagesRoot?.querySelector(
      displayPath
        ? `[data-pages-rendered][data-initial-path="${displayPath}"]`
        : "[data-pages-rendered]",
    ) ||
    scRoot?.querySelector(
      displayPath
        ? `[data-pages-rendered][data-initial-path="${displayPath}"]`
        : "[data-pages-rendered]",
    );
  if (matchPath(shadowRendered)) return shadowRendered;

  // 3. Search unattached template elements (e.g. DSD templates prior to attachment / polyfills / jsdom)
  const templates = document.querySelectorAll("template");
  for (const t of Array.from(templates)) {
    const fromTemplate = t.content?.querySelector(
      displayPath
        ? `[data-pages-rendered][data-initial-path="${displayPath}"]`
        : "[data-pages-rendered]",
    );
    if (matchPath(fromTemplate)) return fromTemplate;
    const nestedTemplates = t.content?.querySelectorAll("template");
    if (nestedTemplates) {
      for (const nt of Array.from(nestedTemplates)) {
        const fromNested = nt.content?.querySelector(
          displayPath
            ? `[data-pages-rendered][data-initial-path="${displayPath}"]`
            : "[data-pages-rendered]",
        );
        if (matchPath(fromNested)) return fromNested;
      }
    }
  }

  return null;
}

export function extractPrerenderedPageContent(
  displayPath: string = "index.html",
): string | null {
  const renderedEl = findPrerenderedElement(displayPath);
  if (!renderedEl) {
    return null;
  }

  const initialPath = renderedEl.getAttribute("data-initial-path")?.trim();
  if (initialPath && initialPath !== displayPath) {
    return null;
  }

  // Check for frontmatter
  const fmEl = renderedEl.querySelector("[data-markdown-frontmatter]");
  let frontmatterData: Record<string, any> | null = null;
  if (fmEl) {
    const rawFm = fmEl.getAttribute("data-frontmatter");
    if (rawFm) {
      try {
        frontmatterData = JSON.parse(rawFm);
      } catch {}
    }
  }

  // Extract body: clone renderedEl and remove the frontmatter element if present
  const clone = renderedEl.cloneNode(true) as HTMLElement;
  const cloneFm = clone.querySelector("[data-markdown-frontmatter]");
  if (cloneFm) {
    cloneFm.remove();
  }
  const bodyHtml = clone.innerHTML.trim();
  if (!bodyHtml && !frontmatterData) {
    return null;
  }

  // If frontmatter exists, serialize to YAML
  if (frontmatterData && Object.keys(frontmatterData).length > 0) {
    const yamlLines = ["---"];
    for (const [key, value] of Object.entries(frontmatterData)) {
      if (typeof value === "string") {
        yamlLines.push(`${key}: ${JSON.stringify(value)}`);
      } else if (typeof value === "number" || typeof value === "boolean") {
        yamlLines.push(`${key}: ${value}`);
      } else {
        yamlLines.push(`${key}: ${JSON.stringify(value)}`);
      }
    }
    yamlLines.push("---", "");
    return `${yamlLines.join("\n")}\n${bodyHtml}`;
  }

  return bodyHtml;
}

export async function getStaticMainManifest(
  options: { preferEmbedded?: boolean; fetchFallback?: boolean } = {},
): Promise<StaticMainManifest> {
  const parseEmbedded = (): StaticMainManifest | null => {
    let manifest: StaticMainManifest | null = null;
    if (typeof document !== "undefined") {
      const scriptEl = document.getElementById("shadow-claw-static-manifest");
      if (scriptEl && scriptEl.textContent) {
        try {
          const parsed = JSON.parse(scriptEl.textContent);
          if (parsed && Array.isArray(parsed.pages)) {
            manifest = { ...parsed, pages: [...parsed.pages] };
          }
        } catch (err) {
          console.warn("Failed to parse embedded static main manifest:", err);
        }
      }

      // Discover inline markdown pages: <script type="text/markdown" data-shadow-claw-page="...">
      const inlinePageEls = document.querySelectorAll<HTMLScriptElement>(
        'script[type="text/markdown"][data-shadow-claw-page]',
      );
      if (inlinePageEls.length > 0) {
        if (!manifest) {
          manifest = { pages: [] };
        }
        for (const el of Array.from(inlinePageEls)) {
          const pagePath = el.getAttribute("data-shadow-claw-page")?.trim();
          if (pagePath) {
            let content = el.textContent || "";
            content = dedentLeadingWhitespace(content);
            // Deduplicate empty MEMORY.md: fallback to DEFAULT_MAIN_GROUP_MEMORY_CONTENT
            if (!content.trim() && /^memory\.(md|markdown)$/iu.test(pagePath)) {
              content = DEFAULT_MAIN_GROUP_MEMORY_CONTENT;
            }
            // Deduplicate empty index.html / initial page: fallback to pre-rendered DSD or DEFAULT_MAIN_GROUP_INDEX_CONTENT
            if (
              !content.trim() &&
              (pagePath === "index.html" ||
                /^index\.(html?|xhtml)$/iu.test(pagePath))
            ) {
              content =
                extractPrerenderedPageContent(pagePath) ??
                DEFAULT_MAIN_GROUP_INDEX_CONTENT;
            }
            const existingIndex = manifest.pages.findIndex(
              (p) => p.displayPath === pagePath,
            );
            if (existingIndex >= 0) {
              manifest.pages[existingIndex].content = content;
            } else {
              manifest.pages.push({ displayPath: pagePath, content });
            }
          }
        }
      }

      // Discover sidecar directory pages configured via pages.files
      const configScript = document.getElementById("shadow-claw-site-config");
      if (configScript?.textContent) {
        try {
          const config = JSON.parse(configScript.textContent);
          if (Array.isArray(config?.pages?.files)) {
            if (!manifest) {
              manifest = { pages: [] };
            }
            for (const file of config.pages.files) {
              if (typeof file === "string" && file.trim()) {
                const filePath = file.trim();
                let initialContent = "";
                if (/^memory\.(md|markdown)$/iu.test(filePath)) {
                  initialContent = DEFAULT_MAIN_GROUP_MEMORY_CONTENT;
                } else if (
                  filePath === "index.html" ||
                  /^index\.(html?|xhtml)$/iu.test(filePath)
                ) {
                  initialContent =
                    extractPrerenderedPageContent(filePath) ??
                    DEFAULT_MAIN_GROUP_INDEX_CONTENT;
                }
                if (!manifest.pages.some((p) => p.displayPath === filePath)) {
                  manifest.pages.push({
                    displayPath: filePath,
                    content: initialContent,
                  });
                }
              }
            }
          }
        } catch {}
      }

      // Discover inline OKF knowledge files: <script type="text/markdown" data-shadow-claw-knowledge="...">
      const inlineKnowledgeEls = document.querySelectorAll<HTMLScriptElement>(
        'script[type="text/markdown"][data-shadow-claw-knowledge]',
      );
      if (inlineKnowledgeEls.length > 0) {
        if (!manifest) {
          manifest = { pages: [] };
        }
        if (!Array.isArray(manifest.knowledge)) {
          manifest.knowledge = [];
        }
        for (const el of Array.from(inlineKnowledgeEls)) {
          const kbPath = el.getAttribute("data-shadow-claw-knowledge")?.trim();
          if (!kbPath) continue;
          const content = dedentLeadingWhitespace(el.textContent || "");
          const existingIdx = manifest.knowledge.findIndex(
            (k) => k.displayPath === kbPath,
          );
          if (existingIdx >= 0) {
            manifest.knowledge[existingIdx].content = content;
          } else {
            manifest.knowledge.push({ displayPath: kbPath, content });
          }
        }
      }

      // If no manifest or inline script existed, auto-discover pre-rendered DSD page
      const prerenderedEl = findPrerenderedElement();
      if (prerenderedEl) {
        if (!manifest) {
          manifest = { pages: [] };
        }
        const initialPath =
          prerenderedEl.getAttribute("data-initial-path")?.trim() ||
          "index.html";
        if (!manifest.pages.some((p) => p.displayPath === initialPath)) {
          const content =
            extractPrerenderedPageContent(initialPath) ??
            DEFAULT_MAIN_GROUP_INDEX_CONTENT;
          manifest.pages.push({ displayPath: initialPath, content });
        }
        if (
          !manifest.pages.some((p) =>
            /^memory\.(md|markdown)$/iu.test(p.displayPath),
          )
        ) {
          manifest.pages.push({
            displayPath: "MEMORY.md",
            content: DEFAULT_MAIN_GROUP_MEMORY_CONTENT,
          });
        }
      }
    }

    return manifest;
  };
  if (options.preferEmbedded !== false) {
    const embedded = parseEmbedded();
    if (
      embedded &&
      (embedded.pages.length > 0 ||
        (Array.isArray(embedded.knowledge) && embedded.knowledge.length > 0))
    ) {
      return embedded;
    }
  }

  if (options.fetchFallback !== false) {
    const fetched = await fetchStaticMainManifest();
    if (fetched && fetched.pages.length > 0) {
      return fetched;
    }
  }

  if (options.preferEmbedded === false) {
    const embedded = parseEmbedded();
    if (embedded && embedded.pages.length > 0) {
      return embedded;
    }
  }

  return {
    pages: [
      {
        displayPath: "index.html",
        content: DEFAULT_MAIN_GROUP_INDEX_CONTENT,
      },
      {
        displayPath: "MEMORY.md",
        content: DEFAULT_MAIN_GROUP_MEMORY_CONTENT,
      },
    ],
  };
}

export async function getStaticPageContent(
  displayPath: string,
): Promise<string | null> {
  if (typeof document !== "undefined") {
    // 1. Check embedded JSON manifest
    const scriptEl = document.getElementById("shadow-claw-static-manifest");
    if (scriptEl && scriptEl.textContent) {
      try {
        const parsed = JSON.parse(scriptEl.textContent);
        if (parsed && Array.isArray(parsed.pages)) {
          const found = parsed.pages.find(
            (p: StaticPageSource) => p.displayPath === displayPath,
          );
          if (
            found &&
            typeof found.content === "string" &&
            found.content.trim()
          ) {
            return found.content;
          }
        }
      } catch {}
    }

    // 2. Check inline markdown script tags: <script type="text/markdown" data-shadow-claw-page="...">
    const inlinePageEls = document.querySelectorAll<HTMLScriptElement>(
      'script[type="text/markdown"][data-shadow-claw-page]',
    );
    for (const el of Array.from(inlinePageEls)) {
      const pagePath = el.getAttribute("data-shadow-claw-page")?.trim();
      if (pagePath === displayPath) {
        const content = el.textContent || "";
        if (content.trim()) {
          return content;
        }
      }
    }

    // 3. Check pre-rendered DSD content
    const prerendered = extractPrerenderedPageContent(displayPath);
    if (typeof prerendered === "string" && prerendered.trim()) {
      return prerendered;
    }

    // 4. Default fallbacks for built-in files
    if (/^memory\.(md|markdown)$/iu.test(displayPath)) {
      return DEFAULT_MAIN_GROUP_MEMORY_CONTENT;
    }
    if (
      displayPath === "index.html" ||
      /^index\.(html?|xhtml)$/iu.test(displayPath)
    ) {
      return DEFAULT_MAIN_GROUP_INDEX_CONTENT;
    }
  }

  const fileContent = await fetchStaticMainFile(displayPath);
  if (typeof fileContent === "string") {
    return fileContent;
  }

  const manifest = await fetchStaticMainManifest();
  if (manifest && Array.isArray(manifest.pages)) {
    const found = manifest.pages.find((p) => p.displayPath === displayPath);
    if (found && typeof found.content === "string") {
      return found.content;
    }
  }

  return null;
}

async function processPurgeTokens(
  db: ShadowClawDatabase,
  node: Record<string, any>,
  currentPath: string[] = [],
) {
  for (const [key, value] of Object.entries(node)) {
    if (key === "purgePreRenderedStaticPages" && value === true) {
      if (currentPath.length > 0) {
        const groupId = currentPath[0];
        const dirPath = currentPath.slice(1).join("/");
        try {
          if (dirPath) {
            await deleteGroupDirectory(db, groupId, dirPath);
          } else {
            await deleteAllGroupFiles(db, groupId);
          }
        } catch (error) {
          console.warn(
            `Failed to purge pre-rendered static pages for ${groupId}/${dirPath}:`,
            error,
          );
        }
      }
    } else if (typeof value === "object" && value !== null) {
      await processPurgeTokens(db, value, [...currentPath, key]);
    }
  }
}

function getSiteConfigSortOrder(): "asc" | "desc" {
  if (typeof document !== "undefined") {
    try {
      const scriptEl = document.getElementById("shadow-claw-site-config");
      if (scriptEl?.textContent) {
        const config = JSON.parse(scriptEl.textContent);
        if (config?.pages?.sortOrder === "desc") {
          return "desc";
        }
        if (config?.pages?.sortOrder === "asc") {
          return "asc";
        }
      }
    } catch {}
  }
  return "desc";
}

export function getSiteConfigDefaultPinnedPage(): string | null {
  if (typeof document !== "undefined") {
    try {
      const scriptEl = document.getElementById("shadow-claw-site-config");
      if (scriptEl?.textContent) {
        const config = JSON.parse(scriptEl.textContent);
        const def = config?.pages?.defaultPinnedPage;
        if (typeof def === "string" && def.trim().length > 0) {
          return def.trim();
        }
      }
    } catch {}
  }
  return null;
}

export function getSiteConfigSeoSettings(): {
  siteTitle: string;
  separator?: string;
  titleTemplate?: string;
} {
  let siteTitle = "ShadowClaw";
  let separator: string | undefined;
  let titleTemplate: string | undefined;

  if (typeof document !== "undefined") {
    try {
      const scriptEl = document.getElementById("shadow-claw-site-config");
      if (scriptEl?.textContent) {
        const config = JSON.parse(scriptEl.textContent);
        if (config?.site?.title) {
          siteTitle = String(config.site.title).trim();
        }
        if (config?.site?.titleSeparator ?? config?.site?.sep) {
          separator = String(config.site.titleSeparator ?? config.site.sep);
        }
        if (config?.site?.titleTemplate) {
          titleTemplate = String(config.site.titleTemplate);
        }
      }
    } catch {}

    if (siteTitle === "ShadowClaw" && document.title) {
      const parts = document.title.split(/\s*[-|—•·]\s*/);
      const possibleSite = parts[parts.length - 1]?.trim();
      if (possibleSite) {
        siteTitle = possibleSite;
      }
    }
  }

  return { siteTitle, separator, titleTemplate };
}

export function getSiteConfigPageFilter(): {
  allowList: string[];
  denyList: string[];
} {
  if (typeof document !== "undefined") {
    try {
      const scriptEl = document.getElementById("shadow-claw-site-config");
      if (scriptEl?.textContent) {
        const config = JSON.parse(scriptEl.textContent);
        const allowList = normalizeStringList(
          config?.pages?.allowList ??
            config?.pages?.allowlist ??
            config?.allowList ??
            config?.allowlist ??
            [],
        );
        const denyList = normalizeStringList(
          config?.pages?.denyList ??
            config?.pages?.denylist ??
            config?.denyList ??
            config?.denylist ??
            [],
        );
        return { allowList, denyList };
      }
    } catch {}
  }
  return { allowList: [], denyList: [] };
}

export function sortSavedPageRefs(
  refs: SavedPageRef[],
  sortOrder?: "asc" | "desc",
): SavedPageRef[] {
  const order = sortOrder ?? getSiteConfigSortOrder();
  return [...refs].sort((left, right) => {
    const leftPath = left.path;
    const rightPath = right.path;

    const leftFileName = leftPath.split("/").pop() || "";
    const rightFileName = rightPath.split("/").pop() || "";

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

    if (order === "asc") {
      return leftPath.localeCompare(rightPath, undefined, {
        numeric: true,
        sensitivity: "base",
      });
    }

    // Sort right-to-left (Z-A) with natural numeric handling
    return rightPath.localeCompare(leftPath, undefined, {
      numeric: true,
      sensitivity: "base",
    });
  });
}

/** Returns true when a purge should be skipped because it already ran for
 * this deployment on this client. */
async function checkAndMarkPurge(
  db: ShadowClawDatabase,
  purgeId: string | undefined,
  storageKey: string = PURGE_STORAGE_KEY,
  configKey: string = PURGE_CONFIG_KEY,
): Promise<boolean> {
  const effectivePurgeId = purgeId ?? LEGACY_PURGE_ID;
  try {
    const lastPurgeId = getNamespacedItem(storageKey);
    if (lastPurgeId === effectivePurgeId) {
      return true;
    }
  } catch {
    // Continue with IndexedDB when localStorage is unavailable.
  }

  try {
    const lastPurgeId = await getConfig(db, configKey);
    if (lastPurgeId === effectivePurgeId) {
      try {
        setNamespacedItem(storageKey, effectivePurgeId);
      } catch {
        // IndexedDB is the durable record when localStorage is unavailable.
      }
      return true;
    }

    await setConfig(db, configKey, effectivePurgeId);
    try {
      setNamespacedItem(storageKey, effectivePurgeId);
    } catch {
      // IndexedDB is the durable record when localStorage is unavailable.
    }
  } catch {
    // Fall back to localStorage when IndexedDB is unavailable.
    try {
      setNamespacedItem(storageKey, effectivePurgeId);
    } catch {
      // If neither store is available, allow the purge to proceed.
    }
  }
  return false;
}

export async function seedStaticMainSite(
  db: ShadowClawDatabase,
  groupId: string = DEFAULT_GROUP_ID,
  existingPages: SavedPageRef[] = [],
  options: { preferEmbedded?: boolean; fetchFallback?: boolean } = {},
): Promise<SavedPageRef[] & { didPurge?: boolean }> {
  await ensureMainGroupIndex(db, groupId);
  // When seeding on initial boot, prefer the embedded manifest so first paint / hydration
  // does not block on a heavy network request. Full background seeding can run separately.
  const manifest = await getStaticMainManifest(options);

  let didPurge = false;
  if (manifest.preRenderedStaticPages) {
    if (!(await checkAndMarkPurge(db, manifest.purgeId))) {
      didPurge = true;
      await processPurgeTokens(db, manifest.preRenderedStaticPages);
    }
  }

  let didPurgeSkills = false;
  if (
    groupId === DEFAULT_GROUP_ID &&
    manifest.skillsPurgeId !== undefined &&
    !(await checkAndMarkPurge(
      db,
      manifest.skillsPurgeId,
      SKILLS_PURGE_STORAGE_KEY,
      SKILLS_PURGE_CONFIG_KEY,
    ))
  ) {
    didPurgeSkills = true;
    try {
      await deleteGroupDirectory(db, groupId, ".agents/skills/main");
    } catch (error) {
      if (!(
        error &&
        typeof error === "object" &&
        "name" in error &&
        error.name === "NotFoundError"
      )) {
        throw error;
      }
    }
    try {
      await deleteGroupDirectory(db, groupId, ".agents/tools/main");
    } catch (error) {
      // A fresh workspace has no bundled-tool directory to remove yet.
      if (!(
        error &&
        typeof error === "object" &&
        "name" in error &&
        error.name === "NotFoundError"
      )) {
        throw error;
      }
    }
  }

  for (const page of manifest.pages) {
    if (page.content?.includes('slug: "shadow-claw--purge-pages"')) {
      if (!didPurge && !(await checkAndMarkPurge(db, manifest.purgeId))) {
        didPurge = true;
        await deleteAllGroupFiles(db, groupId);
      }
      break;
    }
  }

  const isMemorySuppressed =
    groupId === DEFAULT_GROUP_ID
      ? await isMainGroupMemorySuppressed(db)
      : false;

  const manifestKeys = new Set(
    manifest.pages.map((p) => pageRefKey(groupId, p.displayPath)),
  );

  const resultPages: SavedPageRef[] & { didPurge?: boolean } = didPurge
    ? existingPages.filter(
        (ref) =>
          ref.groupId !== groupId ||
          manifestKeys.has(pageRefKey(ref.groupId, ref.path)),
      )
    : [...existingPages];

  const { allowList, denyList } = getSiteConfigPageFilter();

  let pageIndex = 0;
  for (const page of manifest.pages) {
    pageIndex++;
    if (pageIndex % 5 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    if (page.content?.includes('slug: "shadow-claw--purge-pages"')) {
      continue;
    }

    if (
      !isPagePathAllowed(page.displayPath, {
        allowList,
        denyList,
        groupId,
      })
    ) {
      continue;
    }

    const isMemoryPath = /^memory\.(md|markdown)$/iu.test(page.displayPath);
    if (isMemoryPath) {
      if (isMemorySuppressed) {
        continue;
      }

      const hasCustomContent =
        typeof page.content === "string" &&
        page.content.trim().length > 0 &&
        page.content !== DEFAULT_MAIN_GROUP_MEMORY_CONTENT;
      const customContent = hasCustomContent ? page.content : undefined;
      const ensured =
        customContent === undefined
          ? await ensureMainGroupMemory(db, groupId)
          : await ensureMainGroupMemory(db, groupId, customContent);
      if (ensured) {
        const refKey = pageRefKey(groupId, page.displayPath);
        if (
          !resultPages.some(
            (ref) => pageRefKey(ref.groupId, ref.path) === refKey,
          )
        ) {
          resultPages.push({ groupId, path: page.displayPath });
        }
      }
      continue;
    }

    if (await isPageSuppressed(db, groupId, page.displayPath)) {
      continue;
    }

    try {
      const exists = await groupFileExists(db, groupId, page.displayPath);
      if (!exists) {
        let contentToWrite = page.content;
        if (typeof contentToWrite !== "string" || !contentToWrite.trim()) {
          if (page.displayPath === "index.html") {
            contentToWrite =
              extractPrerenderedPageContent("index.html") ??
              DEFAULT_MAIN_GROUP_INDEX_CONTENT;
          } else {
            contentToWrite =
              (await fetchStaticMainFile(page.displayPath)) ?? "";
          }
        }
        await writeGroupFile(db, groupId, page.displayPath, contentToWrite);
      }

      const refKey = pageRefKey(groupId, page.displayPath);
      if (
        !resultPages.some((ref) => pageRefKey(ref.groupId, ref.path) === refKey)
      ) {
        resultPages.push({ groupId, path: page.displayPath });
      }
    } catch (error) {
      console.warn(
        `Failed to seed static page file ${page.displayPath}:`,
        error,
      );
    }
  }

  // Bundled skills belong to the main conversation only. Other groups can
  // provide their own skills under their isolated workspace.
  if (groupId === DEFAULT_GROUP_ID) {
    for (const skill of manifest.skills || []) {
      const skillPath = `.agents/skills/main/${skill.displayPath}`;
      try {
        if (!(await groupFileExists(db, groupId, skillPath))) {
          await writeGroupFile(db, groupId, skillPath, skill.content);
        }
      } catch (error) {
        console.warn(`Failed to seed skill file ${skillPath}:`, error);
      }
    }

    for (const tool of manifest.tools || []) {
      const toolPath = `.agents/tools/main/${tool.displayPath}`;
      try {
        if (didPurgeSkills || !(await groupFileExists(db, groupId, toolPath))) {
          await writeGroupFile(db, groupId, toolPath, tool.content);
        }
      } catch (error) {
        console.warn(`Failed to seed tool file ${toolPath}:`, error);
      }
    }

    for (const kb of manifest.knowledge || []) {
      const kbPath = `.agents/knowledge/${kb.displayPath}`;
      try {
        if (!(await groupFileExists(db, groupId, kbPath))) {
          await writeGroupFile(db, groupId, kbPath, kb.content);
        }
      } catch (error) {
        console.warn(`Failed to seed knowledge file ${kbPath}:`, error);
      }
    }
  }

  const hasEmbeddedScript =
    typeof document !== "undefined" &&
    (document.getElementById("shadow-claw-static-manifest") !== null ||
      document.querySelector(
        'script[type="text/markdown"][data-shadow-claw-page]',
      ) !== null ||
      findPrerenderedElement() !== null);
  const isPartialEmbeddedSeed =
    options.preferEmbedded !== false && hasEmbeddedScript;

  if (!isPartialEmbeddedSeed) {
    await setStaticMainSiteSeeded(db, groupId, true);
  }

  const filteredResultPages = (resultPages as SavedPageRef[]).filter((ref) =>
    isPagePathAllowed(ref.path, {
      allowList,
      denyList,
      groupId: ref.groupId,
    }),
  );

  Object.defineProperty(filteredResultPages, "didPurge", {
    value: didPurge,
    enumerable: false,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(filteredResultPages, "didPurgeSkills", {
    value: didPurgeSkills,
    enumerable: false,
    writable: true,
    configurable: true,
  });
  return sortSavedPageRefs(filteredResultPages);
}

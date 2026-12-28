import {
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { getRoutesCandidates } from "../build/utils/get-routes-candidates.js";
import { generateSitemapXml } from "./sitemap/generate-sitemap.js";
import { generateAllFeeds, patchFeed } from "./feed/generate-feed.js";
import { resolveCustomElementScripts } from "./custom-elements/resolve-custom-element-scripts.js";
import { sanitizeEmbeddedCustomElementScripts } from "./custom-elements/sanitize-embedded-custom-element-scripts.js";
import {
  findClosingHeadIndex,
  insertBeforeClosingHead,
} from "../prerender/utils/insert-before-closing-head.js";
import { applySidebarVisibilityToTemplate } from "../prerender/dsd-shell/prerender-dsd-shell.js";
import { patchHtmlHeadMetadata } from "../../utils/seo.js";
import { ensureTemplateIconSet } from "./generate-icons.js";
import { resolveSiteConfigWebVMRecipes } from "./webvm/resolve-webvm-recipes.js";
import {
  emitBlueskyArtifacts,
  readExistingAtprotoDid,
} from "./bluesky/emit-bluesky-artifacts.js";
import { emitArdManifest } from "./ard/emit-ard-manifest.js";
import { isArdEnabled, type SiteConfigArd } from "../../utils/ard-manifest.js";
import {
  normalizeOkfSiteConfig,
  type SiteConfigOkf,
} from "../../utils/okf-config.js";
import {
  isBlueskySiteEnabled,
  normalizeBlueskySiteConfig,
  type SiteConfigBluesky,
} from "../../utils/bluesky-config.js";
import type { SiteConfigWebVM } from "../../utils/webvm-config.js";

export interface SiteConfigSite {
  title?: string;
  description?: string;
  themeColor?: string;
  lang?: string;
}

export interface SiteConfigBranding {
  faviconPath?: string;
  appleTouchIconPath?: string;
  ogImagePath?: string;
  appleStatusBarStyle?: string;
  appleMobileWebAppCapable?: boolean | string;
  titleText?: string;
  siteUrl?: string;
  logoSlotHtml?: string | null;
  repoUrl?: string;
  repoLabel?: string;
  notFoundPath?: string;
  overwriteAssets?: boolean;
}

export interface SiteConfigTheme {
  stylesheet?: string;
  scripts?: any[];
}

export interface ManifestIcon {
  src: string;
  sizes?: string;
  type?: string;
  purpose?: string;
}

export interface SiteConfigPwa {
  id?: string;
  scope?: string;
  name?: string;
  shortName?: string;
  backgroundColor?: string;
  themeColor?: string;
  startUrl?: string;
  manifestPath?: string;
  appleStatusBarStyle?: string;
  appleMobileWebAppCapable?: boolean | string;
  icons?: ManifestIcon[];
  screenshots?: any[];
}

export interface SiteConfigSidebarSectionItem {
  title?: string;
  label?: string;
  href?: string;
  target?: string;
  rel?: string;
  active?: boolean;
}

export interface SiteConfigSidebarSection {
  title?: string;
  headerHref?: string;
  items?: SiteConfigSidebarSectionItem[];
  html?: string;
}

export interface SiteConfigSidebar {
  pagesHidden?: boolean;
  chatHidden?: boolean;
  tasksHidden?: boolean;
  filesHidden?: boolean;
  defaultPage?: string;
  slotHtml?: string;
  slotPath?: string;
  sections?: SiteConfigSidebarSection[];
}

export interface SiteConfigSettings {
  /**
   * When `false`, disables the "Override pre-rendered content with workspace
   * skeleton loader" behaviour at build time so that pre-rendered DSD content
   * is shown immediately without a skeleton overlay on first paint.
   * Defaults to `true` (skeleton overlay enabled) when omitted.
   */
  overridePrerenderSkeleton?: boolean;
  /** Default tools profile for the agent (e.g. "none"). */
  defaultToolsProfile?: string;
  /** Display name shown as the assistant name in the UI. */
  assistantName?: string;
  /**
   * Default custom element tag name (or route-prefix map) that handles `#file=`
   * URL parameters instead of the built-in `shadow-claw-file-viewer`.
   */
  defaultViewerComponents?: string | Record<string, string>;
}

export interface SiteConfigFeed {
  enabled?: boolean;
  path?: string;
  allowList?: string[];
  denyList?: string[];
  allowlist?: string[];
  denylist?: string[];
}

export interface SiteConfig {
  site?: SiteConfigSite;
  branding?: SiteConfigBranding;
  theme?: SiteConfigTheme;
  pwa?: SiteConfigPwa;
  sidebar?: SiteConfigSidebar;
  settings?: SiteConfigSettings;
  feed?: boolean | SiteConfigFeed;
  feedPath?: string;
  pages?: {
    notFoundPath?: string;
    sortOrder?: string;
    defaultPinnedPage?: string;
    allowList?: string[];
    denyList?: string[];
    allowlist?: string[];
    denylist?: string[];
  };
  allowList?: string[];
  denyList?: string[];
  allowlist?: string[];
  denylist?: string[];
  notFoundPath?: string;
  manifestPath?: string;
  sitemapPath?: string;
  overwriteAssets?: boolean;
  assets?: string | string[];
  assetsDir?: string;
  scripts?: any[];
  allowedCustomElementDomains?: string[];
  customElements?: any;
  webvm?: SiteConfigWebVM;
  bluesky?: boolean | SiteConfigBluesky;
  ard?: boolean | SiteConfigArd;
  okf?: boolean | SiteConfigOkf;
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export { insertBeforeClosingHead, findClosingHeadIndex };

const FLATTENED_STYLESHEET_PREFIXES = [
  "pages/resources/",
  "pages/deps/",
  "resources/",
  "deps/",
  "pages/assets/",
  "pages/main/assets/",
];

function resolveThemeStylesheetHref(stylesheet: string): string {
  for (const prefix of FLATTENED_STYLESHEET_PREFIXES) {
    if (stylesheet.startsWith(prefix)) {
      return stylesheet.slice(prefix.length).replace(/^\/+/, "");
    }
  }
  return stylesheet.replace(/^\/+/, "");
}

async function readJson(filePath: string): Promise<any | null> {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch {
    return null;
  }
}

async function readText(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function writeText(filePath: string, content: string): Promise<void> {
  await writeFile(filePath, content, "utf8");
}

export function renderSidebarSectionsHtml(
  sections: SiteConfigSidebarSection[],
): string {
  if (!Array.isArray(sections) || sections.length === 0) {
    return "";
  }

  const sectionsHtml = sections
    .map((section, idx) => {
      if (section.html) {
        return section.html;
      }
      const sectionId = section.title
        ? `sidebar-${section.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`
        : `sidebar-section-${idx + 1}`;

      const headerContent = section.headerHref
        ? `<a href="${escapeHtml(section.headerHref)}" class="sidebar-link">${escapeHtml(section.title || "")}</a>`
        : `<span>${escapeHtml(section.title || "")}</span>`;

      const headerHtml = section.title
        ? `    <div class="sidebar-section-header">${headerContent}</div>`
        : "";

      const itemsHtml = (section.items || [])
        .map((item) => {
          const title = item.title || item.label || "";
          const href = item.href || "#";
          const targetAttr = item.target
            ? ` target="${escapeHtml(item.target)}"`
            : "";
          const relAttr = item.rel
            ? ` rel="${escapeHtml(item.rel)}"`
            : item.target === "_blank"
              ? ' rel="noopener noreferrer"'
              : "";
          const activeClass = item.active ? " active" : "";
          const ariaCurrent = item.active ? ' aria-current="page"' : "";
          return `    <div class="sidebar-item"><a href="${escapeHtml(href)}"${targetAttr}${relAttr} class="sidebar-link${activeClass}"${ariaCurrent}>${escapeHtml(title)}</a></div>`;
        })
        .join("\n");

      return [
        `  <section class="sidebar-section" id="${sectionId}">`,
        headerHtml,
        itemsHtml,
        `  </section>`,
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n");

  return `<nav slot="sidebar" class="sidebar-custom-sections" aria-label="Site Navigation">\n${sectionsHtml}\n</nav>`;
}

export interface ResolveSiteBasePathOptions {
  basePath?: string;
  pagesOrigin?: string;
  siteUrl?: string;
  defaultBasePath?: string;
}

function normalizeBasePathString(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "/") return "/";
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLeading.endsWith("/") ? withLeading : `${withLeading}/`;
}

function extractUrlBasePath(urlStr?: string): string | null {
  if (!urlStr || typeof urlStr !== "string" || !urlStr.trim()) return null;
  const trimmed = urlStr.trim();
  try {
    const parsed = new URL(trimmed);
    return normalizeBasePathString(parsed.pathname || "/");
  } catch {
    if (trimmed.startsWith("/")) {
      return normalizeBasePathString(trimmed);
    }
    return null;
  }
}

export function resolveSiteBasePath(
  options: ResolveSiteBasePathOptions = {},
): string {
  if (options.basePath && options.basePath.trim()) {
    return normalizeBasePathString(options.basePath);
  }
  const fromPagesOrigin = extractUrlBasePath(options.pagesOrigin);
  if (fromPagesOrigin) {
    return fromPagesOrigin;
  }
  const fromSiteUrl = extractUrlBasePath(options.siteUrl);
  if (fromSiteUrl) {
    return fromSiteUrl;
  }
  if (options.defaultBasePath && options.defaultBasePath.trim()) {
    return normalizeBasePathString(options.defaultBasePath);
  }
  return "/";
}

export function patchBaseHref(html: string, basePath: string): string {
  const normalized = normalizeBasePathString(basePath);
  return html.replace(
    /<base\s+href=(?:"[^"]*"|'[^']*'|[^\s>]+)\s*\/?>/iu,
    `<base href="${escapeHtml(normalized)}" />`,
  );
}

export interface AppleTouchIconLink {
  href: string;
  sizes?: string;
}

export interface PatchIndexHtmlOptions {
  basePath?: string;
  pagesOrigin?: string;
  isProduction?: boolean;
  resolvedAppleTouchIconPath?: string;
  appleTouchIcons?: AppleTouchIconLink[];
  resolvedBlueskyDid?: string;
  singleFile?: boolean;
}

export function resolveRootRelativeAssetHref(
  rawHref: string,
  basePath = "/",
): string {
  const trimmed = String(rawHref || "").trim();
  if (!trimmed) {
    return "";
  }
  if (/^(?:https?:)?\/\/|^(?:data|blob):/iu.test(trimmed)) {
    return trimmed;
  }

  const normalizedBase = normalizeBasePathString(basePath);
  const cleaned = trimmed
    .replace(/^pages\/main\//u, "")
    .replace(/^(?:\.\/)+/u, "")
    .replace(/^\/+/u, "");

  if (!cleaned) {
    return normalizedBase;
  }

  if (normalizedBase !== "/" && cleaned.startsWith(normalizedBase.slice(1))) {
    return `/${cleaned}`;
  }

  return `${normalizedBase}${cleaned}`;
}

function extractHtmlAttr(tag: string, attrName: string): string | undefined {
  const m = tag.match(
    new RegExp(
      `\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
      "iu",
    ),
  );
  if (!m) {
    return undefined;
  }
  return m[1] ?? m[2] ?? m[3] ?? "";
}

function insertHeadAssetLink(html: string, tagBlock: string): string {
  const closingHeadIdx = findClosingHeadIndex(html);
  const headEnd = closingHeadIdx !== -1 ? closingHeadIdx : html.length;
  const headContent = html.slice(0, headEnd);

  const baseMatch = headContent.match(/<base\b[^>]*>/iu);
  if (baseMatch && baseMatch.index !== undefined) {
    const afterBaseIdx = baseMatch.index + baseMatch[0].length;
    const scriptRelMatch = headContent.slice(afterBaseIdx).match(/<script\b/iu);
    if (scriptRelMatch && scriptRelMatch.index !== undefined) {
      const insertIdx = afterBaseIdx + scriptRelMatch.index;
      return (
        html.slice(0, insertIdx) + `${tagBlock}\n    ` + html.slice(insertIdx)
      );
    }
    return (
      html.slice(0, afterBaseIdx) +
      `\n    ${tagBlock}` +
      html.slice(afterBaseIdx)
    );
  }

  const firstScriptMatch = headContent.match(/<script\b/iu);
  if (firstScriptMatch && firstScriptMatch.index !== undefined) {
    const insertIdx = firstScriptMatch.index;
    return (
      html.slice(0, insertIdx) + `${tagBlock}\n    ` + html.slice(insertIdx)
    );
  }

  return insertBeforeClosingHead(html, `  ${tagBlock}`);
}

function replaceTagOccurrencesInHead(
  html: string,
  tagRegex: RegExp,
  replacementBlock: string,
): { html: string; replaced: boolean } {
  const closingHeadIdx = findClosingHeadIndex(html);
  const headEnd = closingHeadIdx !== -1 ? closingHeadIdx : html.length;
  const headPart = html.slice(0, headEnd);
  const restPart = html.slice(headEnd);

  let replaced = false;
  const linePrefixRe = new RegExp(
    `(?:\\r?\\n[ \\t]*)?${tagRegex.source}`,
    tagRegex.flags.includes("g") ? tagRegex.flags : `${tagRegex.flags}g`,
  );

  const updatedHead = headPart.replace(linePrefixRe, (fullMatch) => {
    if (!replaced) {
      replaced = true;
      const leadingMatch = fullMatch.match(/^\r?\n[ \t]*/);
      const leading = leadingMatch ? leadingMatch[0] : "";
      return `${leading}${replacementBlock}`;
    }
    return "";
  });

  return { html: updatedHead + restPart, replaced };
}

function patchHeadIconAndManifestLinks(
  html: string,
  config: SiteConfig,
  effectiveBasePath: string,
  options?: PatchIndexHtmlOptions,
): string {
  let next = html;
  const branding = config.branding || {};
  const pwa = config.pwa || {};

  const getHeadSlice = (doc: string) => {
    const idx = findClosingHeadIndex(doc);
    return idx !== -1 ? doc.slice(0, idx) : doc;
  };

  // 1. Manifest link
  const manifestTagRe = /<link\b[^>]*\brel=["']?manifest["']?[^>]*\/?>/giu;
  const existingManifestTags = getHeadSlice(next).match(manifestTagRe) || [];
  const configuredManifest = pwa.manifestPath || config.manifestPath;
  if (configuredManifest || existingManifestTags.length > 0) {
    const rawManifestHref =
      configuredManifest ||
      (existingManifestTags[0]
        ? extractHtmlAttr(existingManifestTags[0], "href")
        : undefined) ||
      "manifest.json";
    const resolvedManifestHref = resolveRootRelativeAssetHref(
      rawManifestHref,
      effectiveBasePath,
    );
    const newManifestTag = `<link rel="manifest" href="${escapeHtml(resolvedManifestHref)}" />`;
    if (existingManifestTags.length > 0) {
      next = replaceTagOccurrencesInHead(
        next,
        manifestTagRe,
        newManifestTag,
      ).html;
    } else {
      next = insertHeadAssetLink(next, newManifestTag);
    }
  }

  // 2. Favicon link
  const faviconTagRe =
    /<link\b[^>]*\brel=["']?(?:shortcut\s+)?icon(?=["'\s/>])["']?[^>]*\/?>/giu;
  const existingFaviconTags = getHeadSlice(next).match(faviconTagRe) || [];
  if (branding.faviconPath || existingFaviconTags.length > 0) {
    const rawFaviconHref =
      branding.faviconPath ||
      (existingFaviconTags[0]
        ? extractHtmlAttr(existingFaviconTags[0], "href")
        : undefined) ||
      "";
    if (rawFaviconHref) {
      const cleanFavicon = rawFaviconHref.replace(/^pages\/main\//, "");
      const iconType = cleanFavicon.endsWith(".svg")
        ? "image/svg+xml"
        : cleanFavicon.endsWith(".png")
          ? "image/png"
          : "image/x-icon";
      const resolvedFavicon = resolveRootRelativeAssetHref(
        cleanFavicon,
        effectiveBasePath,
      );
      const newFaviconTag = `<link rel="icon" href="${escapeHtml(resolvedFavicon)}" type="${iconType}" />`;
      if (existingFaviconTags.length > 0) {
        next = replaceTagOccurrencesInHead(
          next,
          faviconTagRe,
          newFaviconTag,
        ).html;
      } else {
        next = insertHeadAssetLink(next, newFaviconTag);
      }
    }
  }

  // 3. Apple touch icon links
  const appleTagRe =
    /<link\b[^>]*\brel=["']?apple-touch-icon(?:-precomposed)?["']?[^>]*\/?>/giu;
  const existingAppleTags = getHeadSlice(next).match(appleTagRe) || [];
  const effectiveAppleTouchIconPath =
    options?.resolvedAppleTouchIconPath || branding.appleTouchIconPath;

  let targetIcons: AppleTouchIconLink[] = [];
  if (options?.appleTouchIcons && options.appleTouchIcons.length > 0) {
    targetIcons = options.appleTouchIcons.map((item) => ({
      ...item,
      href: resolveRootRelativeAssetHref(item.href, effectiveBasePath),
    }));
  } else if (effectiveAppleTouchIconPath) {
    const cleanApple = effectiveAppleTouchIconPath.replace(
      /^pages\/main\//,
      "",
    );
    const resolvedPrimary = resolveRootRelativeAssetHref(
      cleanApple,
      effectiveBasePath,
    );
    const isStandardTouchPng = /(?:^|\/)(?:180|apple-touch-icon)\.png$/iu.test(
      cleanApple,
    );
    if (isStandardTouchPng) {
      const existingSizedStandard: AppleTouchIconLink[] = [];
      for (const tag of existingAppleTags) {
        const sizes = extractHtmlAttr(tag, "sizes");
        const href = extractHtmlAttr(tag, "href");
        if (
          sizes &&
          href &&
          /(?:^|\/)assets\/icons\/(?:180|167|152)\.png$/iu.test(
            href.replace(/^\/+/, ""),
          )
        ) {
          existingSizedStandard.push({
            sizes,
            href: resolveRootRelativeAssetHref(href, effectiveBasePath),
          });
        }
      }
      if (existingSizedStandard.length > 0) {
        targetIcons = [...existingSizedStandard, { href: resolvedPrimary }];
      } else {
        targetIcons = [
          { sizes: "180x180", href: resolvedPrimary },
          { href: resolvedPrimary },
        ];
      }
    } else {
      targetIcons = [{ href: resolvedPrimary }];
    }
  } else if (existingAppleTags.length > 0) {
    for (const tag of existingAppleTags) {
      const rawHref = extractHtmlAttr(tag, "href");
      const sizes = extractHtmlAttr(tag, "sizes");
      if (rawHref) {
        targetIcons.push({
          ...(sizes ? { sizes } : {}),
          href: resolveRootRelativeAssetHref(rawHref, effectiveBasePath),
        });
      }
    }
  }

  if (targetIcons.length > 0) {
    const renderedTags = targetIcons
      .map((item) =>
        item.sizes
          ? `<link rel="apple-touch-icon" sizes="${escapeHtml(item.sizes)}" href="${escapeHtml(item.href)}" />`
          : `<link rel="apple-touch-icon" href="${escapeHtml(item.href)}" />`,
      )
      .join("\n    ");

    if (existingAppleTags.length > 0) {
      next = replaceTagOccurrencesInHead(next, appleTagRe, renderedTags).html;
    } else {
      next = insertHeadAssetLink(next, renderedTags);
    }
  }

  return next;
}

function upsertMetaNameTag(
  html: string,
  metaName: string,
  content: string,
): string {
  const escapedName = metaName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tagRegex = new RegExp(
    `<meta\\b[^>]*\\bname=["']${escapedName}["'][^>]*\\/?>`,
    "iu",
  );
  const newTag = `<meta name="${escapeHtml(metaName)}" content="${escapeHtml(content)}" />`;
  if (tagRegex.test(html)) {
    return html.replace(tagRegex, newTag);
  }
  return insertBeforeClosingHead(html, `  ${newTag}`);
}

function patchAppleAndAppMetaTags(html: string, config: SiteConfig): string {
  let next = html;
  const site = config.site || {};
  const branding = config.branding || {};
  const pwa = config.pwa || {};

  const appTitle = (
    pwa.shortName ||
    pwa.name ||
    branding.titleText ||
    site.title ||
    ""
  ).trim();
  const statusBarStyle = (
    pwa.appleStatusBarStyle ||
    branding.appleStatusBarStyle ||
    "black-translucent"
  ).trim();
  const capableRaw =
    pwa.appleMobileWebAppCapable ?? branding.appleMobileWebAppCapable;
  const capableContent =
    capableRaw === false || capableRaw === "no" ? "no" : "yes";

  const hasAppMetaConfig = Boolean(
    appTitle ||
    pwa.appleStatusBarStyle ||
    branding.appleStatusBarStyle ||
    pwa.appleMobileWebAppCapable !== undefined ||
    branding.appleMobileWebAppCapable !== undefined,
  );

  if (hasAppMetaConfig) {
    next = upsertMetaNameTag(
      next,
      "apple-mobile-web-app-capable",
      capableContent,
    );
    next = upsertMetaNameTag(next, "mobile-web-app-capable", capableContent);
    next = upsertMetaNameTag(
      next,
      "apple-mobile-web-app-status-bar-style",
      statusBarStyle,
    );
    if (appTitle) {
      next = upsertMetaNameTag(next, "apple-mobile-web-app-title", appTitle);
      next = upsertMetaNameTag(next, "application-name", appTitle);
    }
  }

  return next;
}

export function patchIndexHtml(
  html: string,
  config: SiteConfig,
  customSidebarHtml?: string,
  options?: PatchIndexHtmlOptions,
): string {
  let next = html;

  const site = config.site || {};
  const branding = config.branding || {};
  const isProd = options?.isProduction ?? process.env.NODE_ENV === "production";

  let defaultImageUrl: string | undefined;
  if (branding.siteUrl) {
    try {
      const rawImagePath = (
        branding.ogImagePath || "assets/icons/512.png"
      ).replace(/^\/+/, "");
      defaultImageUrl = new URL(rawImagePath, branding.siteUrl).href;
    } catch {}
  }

  if (site.title || site.description || branding.siteUrl) {
    next = patchHtmlHeadMetadata(next, {
      title: site.title,
      description: site.description,
      canonicalUrl: branding.siteUrl,
      image: defaultImageUrl,
    });
  }

  if (site.themeColor) {
    next = next.replace(
      /<meta\s+name="theme-color"\s+content="[^"]*"\s*\/?>/iu,
      `<meta name="theme-color" content="${escapeHtml(site.themeColor)}" />`,
    );
  }

  next = patchAppleAndAppMetaTags(next, config);

  if (site.lang) {
    next = next.replace(/<html\s+lang="[^"]*"/iu, `<html lang="${site.lang}"`);
  }

  let effectiveBasePath = "/";
  if (options?.basePath && options.basePath.trim()) {
    effectiveBasePath = normalizeBasePathString(options.basePath);
    next = patchBaseHref(next, effectiveBasePath);
  } else if (isProd && (options?.pagesOrigin || branding.siteUrl)) {
    effectiveBasePath = resolveSiteBasePath({
      pagesOrigin: options?.pagesOrigin,
      siteUrl: branding.siteUrl,
    });
    next = patchBaseHref(next, effectiveBasePath);
  } else {
    const existingBaseMatch = next.match(/<base\s+href="([^"]*)"/iu);
    if (existingBaseMatch?.[1]) {
      effectiveBasePath = normalizeBasePathString(existingBaseMatch[1]);
    }
  }

  next = patchHeadIconAndManifestLinks(
    next,
    config,
    effectiveBasePath,
    options,
  );

  if (
    branding.titleText ||
    branding.siteUrl ||
    branding.logoSlotHtml !== undefined
  ) {
    const siteUrl = branding.siteUrl || "";

    next = next.replace(
      /<a\b([^>]*\bslot="header-title-link"[^>]*)>([\s\S]*?)<\/a>/iu,
      (_match, _attrs, innerContent) => {
        let logoHtml = "";
        if (branding.logoSlotHtml !== undefined) {
          const trimmed =
            typeof branding.logoSlotHtml === "string"
              ? branding.logoSlotHtml.trim()
              : "";
          if (trimmed !== "" && trimmed.toLowerCase() !== "none") {
            logoHtml = branding.logoSlotHtml as string;
          }
        } else {
          const logoMatch =
            innerContent.match(/<svg\b[\s\S]*?<\/svg>/iu) ||
            innerContent.match(
              /<img\b[^>]*\bclass="[^"]*header-title-logo[^"]*"[^>]*\/?>/iu,
            );
          if (logoMatch) {
            logoHtml = logoMatch[0];
          }
        }

        const titleMatch = innerContent.match(
          /<(h1|span)\b[^>]*\bclass="[^"]*header-title[^"]*"[^>]*>([\s\S]*?)<\/\1>/iu,
        );
        const titleTag = titleMatch
          ? titleMatch[1]
          : /<h1\b/i.test(innerContent)
            ? "h1"
            : "span";
        const existingTitle = titleMatch ? titleMatch[2].trim() : "ShadowClaw";
        const titleText =
          branding.titleText || config.site?.title || existingTitle;

        return [
          `<a`,
          `      aria-label="${escapeHtml(titleText)}"`,
          `      class="header-title-link"`,
          siteUrl ? `      href="${escapeHtml(siteUrl)}"` : "",
          `      slot="header-title-link"`,
          `    >`,
          logoHtml ? `      ${logoHtml.trim()}` : "",
          `      <${titleTag} class="header-title">${escapeHtml(titleText)}</${titleTag}>`,
          `    </a>`,
        ]
          .filter(Boolean)
          .join("\n");
      },
    );
  }

  if (branding.repoUrl) {
    const repoLabel = branding.repoLabel || "Project on GitHub";
    next = next.replace(
      /<a\b[^>]*\bslot="header-actions-logo"[^>]*>[\s\S]*?<\/a>/iu,
      [
        `<a`,
        `      aria-label="${escapeHtml(repoLabel)}"`,
        `      class="header-actions-logo-link"`,
        `      href="${escapeHtml(branding.repoUrl)}"`,
        `      slot="header-actions-logo"`,
        `    >`,
        `      <svg aria-hidden="true" focusable="false" viewBox="0 0 496 512" xmlns="http://www.w3.org/2000/svg">`,
        `        <path d="M165.9 397.4c0 2-2.3 3.6-5.2 3.6-3.3.3-5.6-1.3-5.6-3.6 0-2 2.3-3.6 5.2-3.6 3-.3 5.6 1.3 5.6 3.6zm-31.1-4.5c-.7 2 1.3 4.3 4.3 4.9 2.6 1 5.6 0 6.2-2s-1.3-4.3-4.3-5.2c-2.6-.7-5.5.3-6.2 2.3zm44.2-1.7c-2.9.7-4.9 2.6-4.6 4.9.3 2 2.9 3.3 5.9 2.6 2.9-.7 4.9-2.6 4.6-4.6-.3-1.9-3-3.2-5.9-2.9zM244.8 8C106.1 8 0 113.3 0 252c0 110.9 69.8 205.8 169.5 239.2 12.8 2.3 17.3-5.6 17.3-12.1 0-6.2-.3-40.4-.3-61.4 0 0-70 15-84.7-29.8 0 0-11.4-29.1-27.8-36.6 0 0-22.9-15.7 1.6-15.4 0 0 24.9 2 38.6 25.8 21.9 38.6 58.6 27.5 72.9 20.9 2.3-16 8.8-27.1 16-33.7-55.9-6.2-112.3-14.3-112.3-110.5 0-27.5 7.6-41.3 23.6-58.9-2.6-6.5-11.1-33.3 2.6-67.9 20.9-6.5 69 27 69 27 20-5.6 41.5-8.5 62.8-8.5s42.8 2.9 62.8 8.5c0 0 48.1-33.6 69-27 13.7 34.7 5.2 61.4 2.6 67.9 16 17.7 25.8 31.5 25.8 58.9 0 96.5-58.9 104.2-114.8 110.5 9.2 7.9 17 22.9 17 46.4 0 33.7-.3 75.4-.3 83.6 0 6.5 4.6 14.4 17.3 12.1C428.2 457.8 496 362.9 496 252 496 113.3 383.5 8 244.8 8z" fill="var(--shadow-claw-bg-primary-reverse, currentColor)"></path>`,
        `      </svg>`,
        `    </a>`,
      ].join("\n"),
    );
  }

  if (branding.siteUrl && !branding.siteUrl.includes("xt-ml.github.io")) {
    next = next.replace(
      /\s*<meta\s+http-equiv="origin-trial"\s+content="[^"]*"\s*\/?>\s*/iu,
      "\n",
    );
  }

  const theme = config.theme || {};
  if (theme.stylesheet) {
    const stylesheetHref = resolveThemeStylesheetHref(theme.stylesheet);
    const themeCssTag = `<link rel="stylesheet" href="${escapeHtml(stylesheetHref)}" />`;
    const escapedHrefPattern = escapeHtml(stylesheetHref).replace(
      /[.*+?^${}()|[\]\\]/g,
      "\\$&",
    );
    const rawHrefPattern = stylesheetHref.replace(
      /[.*+?^${}()|[\]\\]/g,
      "\\$&",
    );
    const linkRegex = new RegExp(
      `<link\\s+[^>]*href=["'](?:${rawHrefPattern}|${escapedHrefPattern})["'][^>]*>`,
      "iu",
    );
    const closingHeadIdx = findClosingHeadIndex(next);
    const headContent =
      closingHeadIdx !== -1 ? next.slice(0, closingHeadIdx) : next;
    const headWithoutScripts = headContent.replace(
      /<script\b[\s\S]*?<\/script>/gi,
      "",
    );
    if (!linkRegex.test(headWithoutScripts)) {
      if (/<link\s+rel="stylesheet"\s+href="index\.css"\s*\/?>/iu.test(next)) {
        next = next.replace(
          /(<link\s+rel="stylesheet"\s+href="index\.css"\s*\/?>)/iu,
          `$1\n    ${themeCssTag}`,
        );
      } else {
        next = insertBeforeClosingHead(next, `  ${themeCssTag}`);
      }
    }
  }

  const { allowedDomains } = resolveCustomElementScripts(config, theme);

  const sanitizedConfig = sanitizeEmbeddedCustomElementScripts(
    config,
    allowedDomains,
  );

  const configBlueskyDid =
    typeof config.bluesky === "object" && config.bluesky !== null
      ? config.bluesky.did?.trim()
      : "";
  const effectiveEnvDid =
    process.env.BLUESKY_DID?.trim() ||
    (!configBlueskyDid ? options?.resolvedBlueskyDid : undefined);

  const normalizedBluesky = normalizeBlueskySiteConfig(config.bluesky, {
    envDid: effectiveEnvDid,
    envHandle: process.env.BLUESKY_HANDLE,
    envPdsUrl: process.env.BLUESKY_PDS_URL,
    envAppViewUrl: process.env.BLUESKY_APPVIEW_URL,
  });

  if (normalizedBluesky.enabled) {
    sanitizedConfig.bluesky = {
      enabled: true,
      handle: normalizedBluesky.handle,
      did: normalizedBluesky.did,
      pdsUrl: normalizedBluesky.pdsUrl,
      appViewUrl: normalizedBluesky.appViewUrl,
      profileUrl: normalizedBluesky.profileUrl,
      emitAtprotoDid: normalizedBluesky.emitAtprotoDid,
      emitProfileLink: normalizedBluesky.emitProfileLink,
      comments: {
        enabled: normalizedBluesky.comments.enabled,
        autoAppend: normalizedBluesky.comments.autoAppend,
        appViewUrl: normalizedBluesky.comments.appViewUrl,
        maxDepth: normalizedBluesky.comments.maxDepth,
        maxReplies: normalizedBluesky.comments.maxReplies,
        heading: normalizedBluesky.comments.heading,
        sort: normalizedBluesky.comments.sort,
      },
    };
  }

  const safeJson = JSON.stringify(sanitizedConfig)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\//g, "\\u002f");

  const siteConfigScript = `<script id="shadow-claw-site-config" type="application/json">${safeJson}</script>`;

  if (next.includes('<script id="shadow-claw-site-config"')) {
    next = next.replace(
      /<script\s+id="shadow-claw-site-config"[\s\S]*?<\/script>/iu,
      () => siteConfigScript,
    );
  } else if (next.includes('<script src="theme-init.js">')) {
    next = next.replace(
      '<script src="theme-init.js">',
      `${siteConfigScript}\n    <script src="theme-init.js">`,
    );
  } else if (/<script\b[^>]*>\s*var\s+ShadowClawThemeInit\b/iu.test(next)) {
    next = next.replace(
      /(<script\b[^>]*>\s*var\s+ShadowClawThemeInit\b)/iu,
      `${siteConfigScript}\n    $1`,
    );
  } else {
    next = insertBeforeClosingHead(next, `  ${siteConfigScript}`);
  }

  next = next.replace(
    /\s*<meta\s+name="shadow-claw-override-prerender-skeleton"[^>]*>/giu,
    "",
  );
  if (typeof config.settings?.overridePrerenderSkeleton === "boolean") {
    // Runtime default read by theme-init.js and the settings panel.
    next = next.replace(
      '<script id="shadow-claw-site-config"',
      `<meta name="shadow-claw-override-prerender-skeleton" content="${config.settings.overridePrerenderSkeleton}" />\n    <script id="shadow-claw-site-config"`,
    );
  }

  next = next.replace(/\s*<meta\s+name="shadow-claw-kiosk-mode"[^>]*>/giu, "");
  const isKioskMetaEnabled =
    config.webvm?.mode === "kiosk" && config.webvm?.enabled !== false;
  if (isKioskMetaEnabled) {
    next = next.replace(
      '<script id="shadow-claw-site-config"',
      `<meta name="shadow-claw-kiosk-mode" content="true" />\n    <script id="shadow-claw-site-config"`,
    );
  }

  const sidebarHtmlToInject =
    customSidebarHtml ||
    config.sidebar?.slotHtml ||
    (config.sidebar?.sections
      ? renderSidebarSectionsHtml(config.sidebar.sections)
      : "");

  if (sidebarHtmlToInject) {
    let formattedSidebarHtml = sidebarHtmlToInject.trim();
    if (
      !/\bslot="sidebar(?:-nav|-content|-footer)?"/iu.test(formattedSidebarHtml)
    ) {
      formattedSidebarHtml = `<div slot="sidebar" class="sidebar-custom-sections">\n${formattedSidebarHtml}\n</div>`;
    }

    const existingMatch = next.match(
      /<[^>]+?\bslot="sidebar(?:-nav|-content|-footer)?"[^>]*>[\s\S]*?<\/[^>]+>/iu,
    );
    if (existingMatch) {
      next = next.replace(existingMatch[0], "");
    }

    if (next.includes("</shadow-claw>")) {
      next = next.replace(
        "</shadow-claw>",
        `  ${formattedSidebarHtml}\n</shadow-claw>`,
      );
    } else if (next.includes("<shadow-claw></shadow-claw>")) {
      next = next.replace(
        "<shadow-claw></shadow-claw>",
        `<shadow-claw>\n  ${formattedSidebarHtml}\n</shadow-claw>`,
      );
    }
  }

  if (config.sidebar) {
    next = applySidebarVisibilityToTemplate(next, config.sidebar);
  }

  const isFeedEnabled = Boolean(
    config.feed === true ||
    (typeof config.feed === "object" && (config.feed as any)?.enabled === true),
  );

  if (isFeedEnabled) {
    const siteTitle = branding.titleText || site.title || "ShadowClaw";
    const origin = branding.siteUrl
      ? branding.siteUrl.endsWith("/")
        ? branding.siteUrl
        : `${branding.siteUrl}/`
      : "";
    const rssTag = `<link rel="alternate" type="application/rss+xml" title="${escapeHtml(siteTitle)} &raquo; Feed" href="${escapeHtml(origin)}feed/" />`;
    const atomTag = `<link rel="alternate" type="application/atom+xml" title="${escapeHtml(siteTitle)} &raquo; Atom Feed" href="${escapeHtml(origin)}feed/atom/" />`;
    const rdfTag = `<link rel="alternate" type="application/rdf+xml" title="${escapeHtml(siteTitle)} &raquo; RDF Feed" href="${escapeHtml(origin)}feed/rdf/" />`;

    if (!next.includes('type="application/rss+xml"')) {
      next = insertBeforeClosingHead(next, `  ${rssTag}`);
    }
    if (!next.includes('type="application/atom+xml"')) {
      next = insertBeforeClosingHead(next, `  ${atomTag}`);
    }
    if (!next.includes('type="application/rdf+xml"')) {
      next = insertBeforeClosingHead(next, `  ${rdfTag}`);
    }
  }

  if (
    normalizedBluesky.enabled &&
    normalizedBluesky.emitProfileLink &&
    normalizedBluesky.profileUrl
  ) {
    const escapedProfileUrl = escapeHtml(normalizedBluesky.profileUrl);
    const relMeTag = `<link rel="me" href="${escapedProfileUrl}" />`;
    if (
      !next.includes(`href="${escapedProfileUrl}"`) ||
      !/<link\b[^>]*\brel=["']me["'][^>]*>/iu.test(next)
    ) {
      const hasSameRelMe = new RegExp(
        `<link\\b[^>]*\\brel=["']me["'][^>]*\\bhref=["']${escapedProfileUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'][^>]*\\/?>`,
        "iu",
      ).test(next);
      if (!hasSameRelMe) {
        next = insertBeforeClosingHead(next, `  ${relMeTag}`);
      }
    }
  }

  if (!options?.singleFile && isArdEnabled(config.ard)) {
    const ardHref = resolveRootRelativeAssetHref(
      ".well-known/ard.json",
      options?.basePath || "/",
    );
    const ardLinkTag = `<link rel="ard" href="${escapeHtml(ardHref)}" type="application/json" />`;
    const ardTagRe = /<link\b[^>]*\brel=["']?ard["']?[^>]*\/?>/giu;
    const headEnd = findClosingHeadIndex(next);
    const headSlice = headEnd !== -1 ? next.slice(0, headEnd) : next;
    if (ardTagRe.test(headSlice)) {
      ardTagRe.lastIndex = 0;
      next = replaceTagOccurrencesInHead(next, ardTagRe, ardLinkTag).html;
    } else {
      next = insertBeforeClosingHead(next, `  ${ardLinkTag}`);
    }
  }

  return next;
}

function normalizeManifestIcon(icon: ManifestIcon): ManifestIcon[] {
  const src = (icon.src || "").replace(
    /^(pages\/)?(resources\/|deps\/|main\/)?/,
    "",
  );
  const iconType =
    icon.type ||
    (src.endsWith(".svg")
      ? "image/svg+xml"
      : src.endsWith(".png")
        ? "image/png"
        : "image/x-icon");

  const rawPurpose = (icon.purpose || "any").trim();

  if (iconType === "image/svg+xml" || src.endsWith(".svg")) {
    return [
      {
        ...icon,
        src,
        type: iconType,
        purpose: "any",
      },
    ];
  }

  if (rawPurpose.includes("any") && rawPurpose.includes("maskable")) {
    return [
      { ...icon, src, type: iconType, purpose: "any" },
      { ...icon, src, type: iconType, purpose: "maskable" },
    ];
  }

  return [
    {
      ...icon,
      src,
      type: iconType,
      purpose: rawPurpose,
    },
  ];
}

export function patchShareTargetHtml(
  html: string,
  config: SiteConfig,
  options?: PatchIndexHtmlOptions,
): string {
  let next = html;
  const site = config.site || {};
  const branding = config.branding || {};
  const pwa = config.pwa || {};
  const isProd = options?.isProduction ?? process.env.NODE_ENV === "production";

  const title = site.title || pwa.name || branding.titleText;
  if (title) {
    next = next.replace(
      /<title>[^<]*<\/title>/iu,
      `<title>${escapeHtml(title)}</title>`,
    );
  }

  if (site.description) {
    next = next.replace(
      /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/iu,
      `<meta name="description" content="${escapeHtml(site.description)}" />`,
    );
  }

  const themeColor = site.themeColor || pwa.themeColor;
  if (themeColor) {
    next = next.replace(
      /<meta\s+name="theme-color"\s+content="[^"]*"\s*\/?>/iu,
      `<meta name="theme-color" content="${escapeHtml(themeColor)}" />`,
    );
  }

  next = patchAppleAndAppMetaTags(next, config);

  let effectiveBasePath = "/";
  if (options?.basePath && options.basePath.trim()) {
    effectiveBasePath = normalizeBasePathString(options.basePath);
  } else if (isProd && (options?.pagesOrigin || branding.siteUrl)) {
    effectiveBasePath = resolveSiteBasePath({
      pagesOrigin: options?.pagesOrigin,
      siteUrl: branding.siteUrl,
    });
  }
  next = patchBaseHref(next, effectiveBasePath);

  next = patchHeadIconAndManifestLinks(
    next,
    config,
    effectiveBasePath,
    options,
  );

  const brandName = (
    branding.titleText ||
    pwa.shortName ||
    site.title ||
    pwa.name ||
    ""
  ).trim();
  if (brandName && brandName !== "ShadowClaw") {
    next = next.replace(
      /<div\s+class="boot-shell-brand">[\s\S]*?<\/div>/iu,
      `<div class="boot-shell-brand">${escapeHtml(brandName)}</div>`,
    );
  }

  return next;
}

function deriveTemplateManifestId(config: SiteConfig): string | null {
  const pwa = config.pwa || {};
  const branding = config.branding || {};
  const site = config.site || {};

  if (pwa.id && pwa.id.trim()) {
    return pwa.id.trim();
  }

  if (branding.siteUrl) {
    try {
      const parsed = new URL(branding.siteUrl);
      const pathSlug = parsed.pathname
        .replace(/^\/+|\/+$/g, "")
        .replace(/[^a-zA-Z0-9_-]+/g, "-")
        .toLowerCase();
      if (pathSlug && pathSlug !== "shadow-claw") {
        return pathSlug;
      }
      if (!pathSlug && parsed.hostname) {
        const hostSlug = parsed.hostname
          .replace(/^www\./i, "")
          .replace(/[^a-zA-Z0-9_-]+/g, "-")
          .toLowerCase();
        if (hostSlug) {
          return hostSlug;
        }
      }
    } catch {}
  }

  const rawTitle = (
    pwa.shortName ||
    branding.titleText ||
    site.title ||
    pwa.name ||
    ""
  ).trim();
  if (rawTitle && rawTitle !== "ShadowClaw") {
    const slug = rawTitle
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (slug) {
      return slug;
    }
  }

  return null;
}

export function patchManifest(
  manifestJson: string | any,
  config: SiteConfig,
): string {
  const manifest =
    typeof manifestJson === "string" ? JSON.parse(manifestJson) : manifestJson;
  const pwa = config.pwa || {};
  const site = config.site || {};
  const pagesOrigin = process.env.PAGES_ORIGIN;

  if (pwa.id) {
    manifest.id = pwa.id;
  } else {
    const derivedId = deriveTemplateManifestId(config);
    if (derivedId && (!manifest.id || manifest.id === "shadow-claw")) {
      manifest.id = derivedId;
    }
  }

  if (pwa.scope) {
    manifest.scope = pwa.scope;
  }

  if (pwa.name || site.title) {
    manifest.name = pwa.name || site.title;
  }

  if (pwa.shortName || site.title) {
    manifest.short_name = pwa.shortName || site.title;
  }

  if (site.description) {
    manifest.description = site.description;
  }

  if (pwa.backgroundColor) {
    manifest.background_color = pwa.backgroundColor;
  }

  if (pwa.themeColor || site.themeColor) {
    manifest.theme_color = pwa.themeColor || site.themeColor;
  }

  if (pwa.startUrl) {
    manifest.start_url = pwa.startUrl;
  } else if (pagesOrigin) {
    manifest.start_url = pagesOrigin;
  } else if (!manifest.start_url) {
    manifest.start_url = "./";
  }

  if (pwa.icons && Array.isArray(pwa.icons) && pwa.icons.length > 0) {
    manifest.icons = pwa.icons.flatMap(normalizeManifestIcon);
  } else if (Array.isArray(manifest.icons)) {
    manifest.icons = manifest.icons.flatMap(normalizeManifestIcon);
  }

  if (pwa.screenshots && Array.isArray(pwa.screenshots)) {
    manifest.screenshots = pwa.screenshots.map((screen: any) => {
      const src = (screen.src || "").replace(
        /^(pages\/)?(resources\/|deps\/|main\/)?/,
        "",
      );
      return {
        ...screen,
        src,
      };
    });
  }

  return JSON.stringify(manifest, null, 2);
}

export function patchSitemap(content: string, pagesOrigin?: string): string {
  if (!pagesOrigin) {
    return content;
  }

  const normalizedOrigin = pagesOrigin.endsWith("/")
    ? pagesOrigin
    : pagesOrigin + "/";

  if (/<loc>/i.test(content)) {
    return content.replace(/<loc>([^<]*)<\/loc>/giu, (_match, loc: string) => {
      try {
        const u = new URL(loc.trim());
        const originUrl = new URL(normalizedOrigin);
        const basePath = originUrl.pathname.replace(/\/$/, "");

        return `<loc>${escapeHtml(
          originUrl.origin + basePath + u.pathname + u.search,
        )}</loc>`;
      } catch {
        return `<loc>${escapeHtml(normalizedOrigin)}</loc>`;
      }
    });
  }

  return content
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
        try {
          const u = new URL(trimmed);
          const originUrl = new URL(normalizedOrigin);
          u.protocol = originUrl.protocol;
          u.host = originUrl.host;
          const basePath = originUrl.pathname.endsWith("/")
            ? originUrl.pathname.slice(0, -1)
            : originUrl.pathname;
          const pagePath = u.pathname;
          u.pathname = basePath + pagePath;
          return u.toString();
        } catch {
          return normalizedOrigin;
        }
      } else if (trimmed.startsWith("/")) {
        try {
          return new URL(trimmed, normalizedOrigin).toString();
        } catch {
          return line;
        }
      }
      return line;
    })
    .join("\n");
}

export { patchFeed };

export function patch404Html(
  html: string,
  config: SiteConfig,
  basePath?: string,
): string {
  let next = html;
  const site = config.site || {};

  if (site.title) {
    next = next.replace(
      /<title>[^<]*<\/title>/iu,
      `<title>${escapeHtml(site.title)} - Not Found</title>`,
    );
  }

  if (basePath) {
    const safeBasePath = basePath.endsWith("/") ? basePath : basePath + "/";
    next = next.replace(
      /l\.replace\(["']\/shadow-claw\/["']\)/gu,
      `l.replace("${escapeHtml(safeBasePath)}")`,
    );
  }

  return next;
}

function getRepoRootDir(configDir: string): string {
  const resolved = path.resolve(configDir);
  const parts = resolved.split(path.sep);
  const last = parts[parts.length - 1];
  const secondLast = parts[parts.length - 2];
  if ((last === "resources" || last === "deps") && secondLast === "pages") {
    return path.resolve(resolved, "../..");
  }
  if (last === "resources" || last === "deps" || last === "pages") {
    return path.resolve(resolved, "..");
  }
  return resolved;
}

function getTemplateRootDir(configDir: string): string {
  const resolved = path.resolve(configDir);
  const last = path.basename(resolved);
  if (last === "resources" || last === "deps" || last === "pages") {
    return path.resolve(resolved, "..");
  }
  return resolved;
}

function getCandidateFilePaths(
  relativePath: string | undefined | null,
  configDir: string,
  templateRootDir: string,
): string[] {
  if (!relativePath || typeof relativePath !== "string") return [];
  if (path.isAbsolute(relativePath)) return [relativePath];

  const relPath = relativePath.replace(/^\/+/, "");
  const cleanPath = relPath.replace(
    /^(pages\/)?(resources\/|deps\/|main\/)?/,
    "",
  );
  const repoRootDir = getRepoRootDir(configDir);

  return [
    path.resolve(configDir, "resources", cleanPath),
    path.resolve(configDir, "deps", cleanPath),
    path.resolve(configDir, "main", cleanPath),
    path.resolve(repoRootDir, "pages", "resources", cleanPath),
    path.resolve(repoRootDir, "pages", "resources", relativePath),
    path.resolve(repoRootDir, "pages", "deps", cleanPath),
    path.resolve(repoRootDir, "pages", "deps", relativePath),
    path.resolve(repoRootDir, "resources", cleanPath),
    path.resolve(repoRootDir, "resources", relativePath),
    path.resolve(repoRootDir, "deps", cleanPath),
    path.resolve(repoRootDir, "deps", relativePath),
    path.resolve(templateRootDir, "pages", "resources", cleanPath),
    path.resolve(templateRootDir, "pages", "deps", cleanPath),
    path.resolve(templateRootDir, "resources", cleanPath),
    path.resolve(templateRootDir, "deps", cleanPath),
    path.resolve(templateRootDir, "pages", relativePath),
    path.resolve(templateRootDir, "pages", cleanPath),
    path.resolve(templateRootDir, "pages", "main", cleanPath),
    path.resolve(repoRootDir, "pages", relativePath),
    path.resolve(repoRootDir, "pages", cleanPath),
    path.resolve(repoRootDir, "pages", "main", cleanPath),
    path.resolve(repoRootDir, "pages", "main", relativePath),
    path.resolve(configDir, relativePath),
    path.resolve(configDir, cleanPath),
    path.resolve(templateRootDir, relativePath),
    path.resolve(templateRootDir, cleanPath),
    path.resolve(repoRootDir, relativePath),
    path.resolve(repoRootDir, cleanPath),
  ];
}

async function generateSitemapFromRoutes(
  configDir: string,
  templateRootDir: string,
  origin: string,
): Promise<string | null> {
  if (!origin) {
    return null;
  }

  const routesPath = await findFirstExisting([
    ...getRoutesCandidates(configDir),
    ...getRoutesCandidates(templateRootDir),
    ...getRoutesCandidates(getRepoRootDir(configDir)),
  ]);

  if (!routesPath) {
    return null;
  }

  const routes = await readJson(routesPath);

  return routes ? generateSitemapXml(routes, origin) : null;
}

async function findFirstExisting(candidates: string[]): Promise<string | null> {
  for (const cand of candidates) {
    if (!cand) continue;
    try {
      await stat(cand);
      return cand;
    } catch {}
  }
  return null;
}

export async function copyCustomSiteFiles(
  config: SiteConfig,
  distPublicDir: string,
  siteConfigPath?: string,
): Promise<void> {
  const configDir = siteConfigPath
    ? path.dirname(path.resolve(siteConfigPath))
    : process.cwd();
  const templateRootDir = getTemplateRootDir(configDir);
  const repoRootDir = getRepoRootDir(configDir);

  const resourceDirCandidates = [
    path.resolve(configDir, "resources"),
    path.resolve(configDir, "deps"),
    path.resolve(templateRootDir, "resources"),
    path.resolve(templateRootDir, "deps"),
    path.resolve(templateRootDir, "pages", "resources"),
    path.resolve(templateRootDir, "pages", "deps"),
    path.resolve(repoRootDir, "resources"),
    path.resolve(repoRootDir, "deps"),
    path.resolve(repoRootDir, "pages", "resources"),
    path.resolve(repoRootDir, "pages", "deps"),
  ];

  for (const resDir of resourceDirCandidates) {
    try {
      const entries = await readdir(resDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile()) {
          const lowerName = entry.name.toLowerCase();
          if (lowerName === "readme.md" || lowerName === "agents.md") {
            continue;
          }
        }
        const srcPath = path.join(resDir, entry.name);
        const destPath = path.join(distPublicDir, entry.name);
        if (entry.isDirectory()) {
          await cp(srcPath, destPath, { recursive: true, force: true });
        } else if (entry.isFile()) {
          await mkdir(path.dirname(destPath), { recursive: true });
          await copyFile(srcPath, destPath);
        }
      }
    } catch {}
  }

  const rootCandidates = [repoRootDir, configDir, templateRootDir];
  const rootReadmeCandidates: string[] = [];
  const rootAgentsCandidates: string[] = [];
  for (const dir of rootCandidates) {
    if (!dir) continue;
    rootReadmeCandidates.push(
      path.resolve(dir, "README.md"),
      path.resolve(dir, "README.MD"),
    );
    rootAgentsCandidates.push(
      path.resolve(dir, "AGENTS.md"),
      path.resolve(dir, "AGENTS.MD"),
    );
  }

  const foundReadme = await findFirstExisting(rootReadmeCandidates);
  if (foundReadme) {
    try {
      await copyFile(foundReadme, path.join(distPublicDir, "README.md"));
      await copyFile(foundReadme, path.join(distPublicDir, "README.MD"));
    } catch {}
  }

  const foundAgents = await findFirstExisting(rootAgentsCandidates);
  if (foundAgents) {
    try {
      await copyFile(foundAgents, path.join(distPublicDir, "AGENTS.md"));
      await copyFile(foundAgents, path.join(distPublicDir, "AGENTS.MD"));
    } catch {}
  }

  const notFoundCandidates = [
    ...(config.pages?.notFoundPath
      ? getCandidateFilePaths(
          config.pages.notFoundPath,
          configDir,
          templateRootDir,
        )
      : []),
    ...(config.branding?.notFoundPath
      ? getCandidateFilePaths(
          config.branding.notFoundPath,
          configDir,
          templateRootDir,
        )
      : []),
    ...(config.notFoundPath
      ? getCandidateFilePaths(config.notFoundPath, configDir, templateRootDir)
      : []),
    ...getCandidateFilePaths("404.html", configDir, templateRootDir),
  ];

  const found404 = await findFirstExisting(notFoundCandidates);
  if (found404) {
    try {
      await copyFile(found404, path.join(distPublicDir, "404.html"));
      console.log(`  Copied custom 404.html: ${found404}`);
    } catch (err: any) {
      console.warn(`  Warning: Could not copy custom 404.html: ${err.message}`);
    }
  }

  const manifestCandidates = [
    ...(config.pwa?.manifestPath
      ? getCandidateFilePaths(
          config.pwa.manifestPath,
          configDir,
          templateRootDir,
        )
      : []),
    ...(config.manifestPath
      ? getCandidateFilePaths(config.manifestPath, configDir, templateRootDir)
      : []),
    ...getCandidateFilePaths("manifest.json", configDir, templateRootDir),
  ];

  const foundManifest = await findFirstExisting(manifestCandidates);
  if (foundManifest) {
    try {
      await copyFile(foundManifest, path.join(distPublicDir, "manifest.json"));
      console.log(`  Copied custom manifest.json: ${foundManifest}`);
    } catch (err: any) {
      console.warn(
        `  Warning: Could not copy custom manifest.json: ${err.message}`,
      );
    }
  }

  if (config.feedPath) {
    const feedCandidates = getCandidateFilePaths(
      config.feedPath,
      configDir,
      templateRootDir,
    );
    const foundFeed = await findFirstExisting(feedCandidates);
    if (foundFeed) {
      try {
        const destName = path.basename(foundFeed);
        await copyFile(foundFeed, path.join(distPublicDir, destName));
        console.log(`  Copied custom feed: ${foundFeed} → ${destName}`);
      } catch (err: any) {
        console.warn(`  Warning: Could not copy custom feed: ${err.message}`);
      }
    }
  }

  let copiedSitemap = false;
  if (config.sitemapPath) {
    const sitemapCandidates = getCandidateFilePaths(
      config.sitemapPath,
      configDir,
      templateRootDir,
    );
    const foundSitemap = await findFirstExisting(sitemapCandidates);
    if (foundSitemap) {
      try {
        const destName = path.basename(foundSitemap);
        await copyFile(foundSitemap, path.join(distPublicDir, destName));
        console.log(`  Copied custom sitemap: ${foundSitemap} → ${destName}`);
        copiedSitemap = true;
      } catch (err: any) {
        console.warn(
          `  Warning: Could not copy custom sitemap: ${err.message}`,
        );
      }
    }
  }

  if (!copiedSitemap) {
    const foundXml = await findFirstExisting(
      getCandidateFilePaths("sitemap.xml", configDir, templateRootDir),
    );
    if (foundXml) {
      try {
        await copyFile(foundXml, path.join(distPublicDir, "sitemap.xml"));
        console.log(`  Copied custom sitemap.xml: ${foundXml}`);
      } catch (err: any) {
        console.warn(
          `  Warning: Could not copy custom sitemap.xml: ${err.message}`,
        );
      }
    }

    const foundTxt = await findFirstExisting(
      getCandidateFilePaths("sitemap.txt", configDir, templateRootDir),
    );
    if (foundTxt) {
      try {
        await copyFile(foundTxt, path.join(distPublicDir, "sitemap.txt"));
        console.log(`  Copied custom sitemap.txt: ${foundTxt}`);
      } catch (err: any) {
        console.warn(
          `  Warning: Could not copy custom sitemap.txt: ${err.message}`,
        );
      }
    }
  }

  const overwriteAssets =
    config.overwriteAssets === true ||
    config.branding?.overwriteAssets === true;

  const rawAssetPaths = Array.isArray(config.assets)
    ? config.assets
    : [config.assetsDir, config.assets].filter(Boolean);

  const assetCandidates = Array.from(
    new Set(
      [
        ...rawAssetPaths.flatMap((ap) =>
          getCandidateFilePaths(ap as string, configDir, templateRootDir),
        ),
        ...getCandidateFilePaths("assets", configDir, templateRootDir),
      ].filter((item) => item && typeof item === "string"),
    ),
  );

  const destAssetsDir = path.join(distPublicDir, "assets");

  if (overwriteAssets) {
    try {
      await rm(destAssetsDir, { recursive: true, force: true });
      await mkdir(destAssetsDir, { recursive: true });
      console.log(
        `  Cleared dist public assets for complete template asset overwrite.`,
      );
    } catch {}
  }

  const copiedAssetSources = new Set<string>();
  const reversedCandidates = [...assetCandidates].reverse();
  for (const candidate of reversedCandidates) {
    if (copiedAssetSources.has(candidate)) continue;
    try {
      const st = await stat(candidate);
      copiedAssetSources.add(candidate);
      if (st.isDirectory()) {
        await cp(candidate, destAssetsDir, { recursive: true, force: true });
        console.log(`  Copied custom assets: ${candidate} → ${destAssetsDir}`);
      } else if (st.isFile()) {
        const fileName = path.basename(candidate);
        await mkdir(destAssetsDir, { recursive: true });
        await copyFile(candidate, path.join(destAssetsDir, fileName));
        console.log(
          `  Copied custom asset file: ${candidate} → ${destAssetsDir}`,
        );
      }
    } catch {}
  }
}

export async function copyThemeStylesheet(
  config: SiteConfig,
  distPublicDir: string,
  siteConfigPath?: string,
): Promise<void> {
  const theme = config.theme || {};
  if (!theme.stylesheet) {
    return;
  }

  const configDir = siteConfigPath
    ? path.dirname(path.resolve(siteConfigPath))
    : process.cwd();
  const templateRootDir = getTemplateRootDir(configDir);

  const candidatePaths = getCandidateFilePaths(
    theme.stylesheet,
    configDir,
    templateRootDir,
  );

  const sourcePath = await findFirstExisting(candidatePaths);
  if (!sourcePath) return;

  const destFilename = theme.stylesheet.replace(
    /^(pages\/)?(resources\/|deps\/|main\/)?/,
    "",
  );
  const destPath = path.join(distPublicDir, destFilename);

  try {
    await mkdir(path.dirname(destPath), { recursive: true });
    await copyFile(sourcePath, destPath);
    console.log(`  Copied theme stylesheet: ${sourcePath} → ${destPath}`);
  } catch (err: any) {
    console.warn(
      `  Warning: Could not copy theme stylesheet ${sourcePath}: ${err.message}`,
    );
  }
}

export async function copyLocalScripts(
  config: SiteConfig,
  distPublicDir: string,
  siteConfigPath?: string,
): Promise<void> {
  const rawScripts =
    (config.customElements &&
    typeof config.customElements === "object" &&
    !Array.isArray(config.customElements)
      ? config.customElements?.scripts
      : undefined) ||
    config.scripts ||
    [];

  if (!Array.isArray(rawScripts) || rawScripts.length === 0) {
    return;
  }

  const configDir = siteConfigPath
    ? path.dirname(path.resolve(siteConfigPath))
    : process.cwd();
  const templateRootDir = getTemplateRootDir(configDir);

  for (const entry of rawScripts) {
    const src = typeof entry === "string" ? entry : entry?.src;
    if (
      !src ||
      src.startsWith("http://") ||
      src.startsWith("https://") ||
      src.startsWith("//")
    ) {
      continue;
    }

    const candidatePaths = getCandidateFilePaths(
      src,
      configDir,
      templateRootDir,
    );
    const sourcePath = await findFirstExisting(candidatePaths);

    if (sourcePath) {
      const destFilename = src.replace(
        /^(pages\/)?(resources\/|deps\/|main\/)?/,
        "",
      );
      const destPath = path.join(distPublicDir, destFilename);
      try {
        await mkdir(path.dirname(destPath), { recursive: true });
        await copyFile(sourcePath, destPath);
        console.log(`  Copied custom script: ${sourcePath} → ${destPath}`);
      } catch (err: any) {
        console.warn(
          `  Warning: Could not copy custom script ${sourcePath}: ${err.message}`,
        );
      }
    }
  }
}

export async function copyBrandingAssets(
  config: SiteConfig,
  distPublicDir: string,
  siteConfigPath?: string,
): Promise<void> {
  const branding = config.branding || {};
  const pwa = config.pwa || {};

  const configDir = siteConfigPath
    ? path.dirname(path.resolve(siteConfigPath))
    : process.cwd();
  const templateRootDir = getTemplateRootDir(configDir);

  let manifestIconSrcs: string[] = [];
  const manifestCandidate = await findFirstExisting(
    getCandidateFilePaths(
      pwa.manifestPath || config.manifestPath || "manifest.json",
      configDir,
      templateRootDir,
    ),
  );
  if (manifestCandidate) {
    const manifestData = await readJson(manifestCandidate);
    if (manifestData && Array.isArray(manifestData.icons)) {
      manifestIconSrcs = manifestData.icons
        .map((i: any) => i?.src)
        .filter(Boolean);
    }
  }

  const candidateAssets = [
    branding.faviconPath,
    branding.appleTouchIconPath,
    "assets/icons/favicon.svg",
    "assets/icons/favicon.ico",
    "favicon.svg",
    "favicon.ico",
    "pages/resources/assets/icons/favicon.svg",
    "pages/resources/assets/icons/favicon.ico",
    "pages/resources/favicon.svg",
    "pages/deps/favicon.svg",
    "pages/main/favicon.svg",
    ...(Array.isArray(pwa.icons) ? pwa.icons.map((i) => i.src) : []),
    ...manifestIconSrcs,
  ].filter(
    (p): p is string =>
      Boolean(p) &&
      typeof p === "string" &&
      !p.startsWith("http://") &&
      !p.startsWith("https://") &&
      !p.startsWith("//"),
  );

  if (candidateAssets.length === 0) {
    return;
  }

  const copiedPaths = new Set<string>();
  const copiedDestPaths = new Set<string>();

  for (const assetPath of candidateAssets) {
    if (copiedPaths.has(assetPath)) continue;
    copiedPaths.add(assetPath);

    const candidatePaths = getCandidateFilePaths(
      assetPath,
      configDir,
      templateRootDir,
    );
    const sourcePath = await findFirstExisting(candidatePaths);

    if (sourcePath) {
      const destFilename = assetPath.replace(
        /^(pages\/)?(resources\/|deps\/|main\/)?/,
        "",
      );
      const destPath = path.join(distPublicDir, destFilename);
      if (copiedDestPaths.has(destPath)) continue;
      copiedDestPaths.add(destPath);
      try {
        await mkdir(path.dirname(destPath), { recursive: true });
        await copyFile(sourcePath, destPath);
        console.log(`  Copied branding asset: ${sourcePath} → ${destPath}`);
      } catch (err: any) {
        console.warn(
          `  Warning: Could not copy branding asset ${sourcePath}: ${err.message}`,
        );
      }
    }
  }
}

export interface ApplySiteConfigOptions {
  basePath?: string;
  pagesOrigin?: string;
  isProduction?: boolean;
  singleFile?: boolean;
}

export async function applySiteConfig(
  distPublicDir: string,
  siteConfigPath: string,
  options?: ApplySiteConfigOptions,
): Promise<{ applied: boolean }> {
  const rawConfig = await readJson(siteConfigPath);
  if (!rawConfig) {
    console.log("No site-config.json found — skipping site configuration.");
    return { applied: false };
  }

  console.log("Applying site-config.json...");

  const pagesOrigin = options?.pagesOrigin || process.env.PAGES_ORIGIN || "";
  const basePath = options?.basePath || process.env.PAGES_BASE_PATH || "";
  const isProduction =
    options?.isProduction ?? process.env.NODE_ENV === "production";

  const configDirForWebvm = siteConfigPath
    ? path.dirname(path.resolve(siteConfigPath))
    : process.cwd();
  const contentRootForWebvm = getTemplateRootDir(configDirForWebvm);
  const config = rawConfig.webvm
    ? await resolveSiteConfigWebVMRecipes(rawConfig, {
        contentRoot: contentRootForWebvm,
        distPublicDir,
        singleFile: options?.singleFile,
      })
    : rawConfig;

  await copyCustomSiteFiles(config, distPublicDir, siteConfigPath);

  const configDir = siteConfigPath
    ? path.dirname(path.resolve(siteConfigPath))
    : process.cwd();
  const templateRootDir = getTemplateRootDir(configDir);
  const repoRootDir = getRepoRootDir(configDir);

  await copyThemeStylesheet(config, distPublicDir, siteConfigPath);
  await copyLocalScripts(config, distPublicDir, siteConfigPath);
  await copyBrandingAssets(config, distPublicDir, siteConfigPath);

  await ensureTemplateIconSet({
    targetIconsDir: path.join(distPublicDir, "assets/icons"),
    searchDirs: [
      path.join(repoRootDir, "pages/resources/assets/icons"),
      path.join(repoRootDir, "pages/resources"),
      path.join(templateRootDir, "pages/resources/assets/icons"),
      path.join(templateRootDir, "pages/resources"),
      path.join(configDir, "resources/assets/icons"),
      path.join(configDir, "resources"),
      distPublicDir,
    ],
    config,
  });

  let resolvedAppleTouchIconPath: string | undefined;
  const rawAppleTouch = (config.branding?.appleTouchIconPath || "").trim();
  if (rawAppleTouch.toLowerCase().endsWith(".svg")) {
    const raster180 = await findFirstExisting([
      path.join(distPublicDir, "assets/icons/180.png"),
      path.join(distPublicDir, "assets/icons/apple-touch-icon.png"),
    ]);
    if (raster180) {
      resolvedAppleTouchIconPath = `assets/icons/${path.basename(raster180)}`;
    }
  }

  const effectiveAppleTouch = (
    resolvedAppleTouchIconPath || rawAppleTouch
  ).trim();
  const rootAppleDest = path.join(distPublicDir, "apple-touch-icon.png");
  const appleCopyCandidates = [
    effectiveAppleTouch &&
    !effectiveAppleTouch.toLowerCase().endsWith(".svg") &&
    !/^(?:https?:)?\/\//iu.test(effectiveAppleTouch)
      ? path.join(
          distPublicDir,
          effectiveAppleTouch
            .replace(/^pages\/main\//u, "")
            .replace(/^\/+/u, ""),
        )
      : "",
    path.join(distPublicDir, "assets/icons/apple-touch-icon.png"),
    path.join(distPublicDir, "assets/icons/180.png"),
  ].filter(Boolean);
  const appleSourceOnDisk = await findFirstExisting(appleCopyCandidates);
  if (
    appleSourceOnDisk &&
    path.resolve(appleSourceOnDisk) !== path.resolve(rootAppleDest)
  ) {
    try {
      await copyFile(appleSourceOnDisk, rootAppleDest);
    } catch {}
  }

  let appleTouchIcons: AppleTouchIconLink[] | undefined;
  const cleanEffectiveApple = effectiveAppleTouch
    .replace(/^pages\/main\//u, "")
    .replace(/^\/+/u, "");
  const isStandardTouchSet =
    !cleanEffectiveApple ||
    /(?:^|\/)(?:180|apple-touch-icon)\.png$/iu.test(cleanEffectiveApple);

  if (isStandardTouchSet) {
    const sizedLinks: AppleTouchIconLink[] = [];
    for (const size of [180, 167, 152]) {
      const relIconPath = `assets/icons/${size}.png`;
      const found = await findFirstExisting([
        path.join(distPublicDir, relIconPath),
      ]);
      if (found) {
        sizedLinks.push({
          sizes: `${size}x${size}`,
          href: relIconPath,
        });
      }
    }
    const primaryHref = cleanEffectiveApple || "assets/icons/180.png";
    if (
      sizedLinks.length > 0 ||
      (await findFirstExisting([path.join(distPublicDir, primaryHref)]))
    ) {
      appleTouchIcons = [...sizedLinks, { href: primaryHref }];
    }
  } else {
    appleTouchIcons = [{ href: cleanEffectiveApple }];
  }

  let sidebarHtml: string | undefined;
  if (config.sidebar?.slotHtml) {
    sidebarHtml = config.sidebar.slotHtml;
  } else if (config.sidebar?.sections) {
    sidebarHtml = renderSidebarSectionsHtml(config.sidebar.sections);
  } else {
    const sidebarCandidates = [
      config.sidebar?.slotPath,
      "pages/main/sidebar.html",
      "pages/sidebar.html",
      "sidebar.html",
      "resources/sidebar.html",
    ].filter(Boolean) as string[];

    const candidatePaths = sidebarCandidates.flatMap((c) =>
      getCandidateFilePaths(c, configDir, templateRootDir),
    );
    const foundSidebar = await findFirstExisting(candidatePaths);
    if (foundSidebar) {
      sidebarHtml = (await readText(foundSidebar)) ?? undefined;
      console.log(`  Found slotted sidebar: ${foundSidebar}`);
    }
  }

  const indexPath = path.join(distPublicDir, "index.html");
  const indexHtml = await readText(indexPath);
  const configBlueskyDid =
    typeof config.bluesky === "object" && config.bluesky !== null
      ? config.bluesky.did?.trim()
      : "";
  const resolvedBlueskyDid =
    isBlueskySiteEnabled(config) &&
    !process.env.BLUESKY_DID?.trim() &&
    !configBlueskyDid
      ? (await readExistingAtprotoDid(distPublicDir)) || undefined
      : undefined;

  if (indexHtml) {
    const patched = patchIndexHtml(indexHtml, config, sidebarHtml, {
      basePath,
      pagesOrigin,
      isProduction,
      resolvedAppleTouchIconPath,
      appleTouchIcons,
      resolvedBlueskyDid,
      singleFile: Boolean(options?.singleFile),
    });
    await writeText(indexPath, patched);
    console.log("  Patched index.html");
  }

  const shareTargetPath = path.join(distPublicDir, "share/share-target.html");
  const shareTargetHtml = await readText(shareTargetPath);
  if (shareTargetHtml) {
    const patched = patchShareTargetHtml(shareTargetHtml, config, {
      basePath,
      pagesOrigin,
      isProduction,
      resolvedAppleTouchIconPath,
      appleTouchIcons,
    });
    await writeText(shareTargetPath, patched);
    console.log("  Patched share/share-target.html");
  }

  const manifestPath = path.join(distPublicDir, "manifest.json");
  const manifestText = await readText(manifestPath);
  if (manifestText) {
    const patched = patchManifest(manifestText, config);
    await writeText(manifestPath, patched);
    console.log("  Patched manifest.json");
  }

  const sitemapXmlPath = path.join(distPublicDir, "sitemap.xml");
  const sitemapTxtExists = Boolean(
    await readText(path.join(distPublicDir, "sitemap.txt")),
  );

  let generatedSitemap = false;
  if (!(await readText(sitemapXmlPath)) && !sitemapTxtExists) {
    const generated = await generateSitemapFromRoutes(
      configDir,
      templateRootDir,
      pagesOrigin || config.branding?.siteUrl || "",
    );

    if (generated) {
      await writeText(sitemapXmlPath, generated);
      generatedSitemap = true;
      console.log("  Generated sitemap.xml from routes.json");
    }
  }

  const sitemapXmlText = generatedSitemap ? "" : await readText(sitemapXmlPath);
  if (sitemapXmlText) {
    const patched = patchSitemap(sitemapXmlText, pagesOrigin);
    await writeText(sitemapXmlPath, patched);
    console.log("  Patched sitemap.xml");
  }

  const sitemapTxtPath = path.join(distPublicDir, "sitemap.txt");
  const sitemapTxtText = await readText(sitemapTxtPath);
  if (sitemapTxtText) {
    const patched = patchSitemap(sitemapTxtText, pagesOrigin);
    await writeText(sitemapTxtPath, patched);
    console.log("  Patched sitemap.txt");
  }

  const isFeedEnabled = Boolean(
    config.feed === true ||
    (typeof config.feed === "object" && (config.feed as any)?.enabled === true),
  );

  if (isFeedEnabled) {
    const routesPath = await findFirstExisting([
      ...getRoutesCandidates(configDir),
      ...getRoutesCandidates(templateRootDir),
      ...getRoutesCandidates(getRepoRootDir(configDir)),
    ]);

    if (routesPath) {
      const routes = await readJson(routesPath);
      if (routes) {
        const pagesDirCandidates = [
          path.join(distPublicDir, "pages/main"),
          path.join(distPublicDir, "files/main"),
          path.join(distPublicDir, "static-main"),
          path.join(configDir, "pages/main"),
          path.join(configDir, "main"),
          path.join(templateRootDir, "pages/main"),
          path.resolve("pages/main"),
        ];
        const pagesDir = await findFirstExisting(pagesDirCandidates);

        const feedOrigin = pagesOrigin || config.branding?.siteUrl || "";
        const feedResult = await generateAllFeeds({
          routesJson: routes,
          siteConfig: config,
          origin: feedOrigin,
          pagesDir: pagesDir || undefined,
        });

        for (const [relPath, content] of Object.entries(feedResult.files)) {
          const targetPath = path.join(distPublicDir, relPath);
          await mkdir(path.dirname(targetPath), { recursive: true });
          const finalContent = relPath.endsWith(".xml")
            ? patchFeed(content, pagesOrigin)
            : content;
          await writeText(targetPath, finalContent);
        }
        console.log("  Generated RSS 2.0, Atom, and RDF feeds");
      }
    }
  }

  const notFoundPath = path.join(distPublicDir, "404.html");
  const notFoundHtml = await readText(notFoundPath);
  if (notFoundHtml) {
    const patched = patch404Html(notFoundHtml, config, basePath);
    await writeText(notFoundPath, patched);
    console.log("  Patched 404.html");
  }

  await emitBlueskyArtifacts(config, distPublicDir, {
    env: process.env,
    singleFile: Boolean(options?.singleFile),
  });

  const toolchainRootDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../..",
  );
  const preserveExistingCustomArdPath =
    config.ard === undefined && path.resolve(repoRootDir) !== toolchainRootDir
      ? path.join(repoRootDir, ".well-known", "ard.json")
      : undefined;

  const origin = pagesOrigin || config.branding?.siteUrl || "";
  let okfBundleIndexUrl: string | undefined;
  const normalizedOkf = normalizeOkfSiteConfig(config.okf);
  if (
    normalizedOkf.enabled &&
    normalizedOkf.ardEntry &&
    normalizedOkf.bundles.length > 0
  ) {
    const firstBundle = normalizedOkf.bundles[0];
    const indexRel = firstBundle.path
      ? `${firstBundle.path}/index.md`
      : "index.md";
    const candidates = [
      path.join(distPublicDir, indexRel),
      path.join(repoRootDir, indexRel),
    ];
    for (const candidate of candidates) {
      try {
        const st = await stat(candidate);
        if (st.isFile()) {
          const normalizedOrigin = origin.replace(/\/+$/, "");
          if (normalizedOrigin) {
            okfBundleIndexUrl = `${normalizedOrigin}/${indexRel}`;
          }
          break;
        }
      } catch {}
    }
  }

  await emitArdManifest(config, distPublicDir, {
    origin,
    preserveExistingCustomArdPath,
    singleFile: Boolean(options?.singleFile),
    okfBundleIndexUrl,
  });

  console.log("Site configuration applied successfully.");
  return { applied: true };
}

async function main(): Promise<void> {
  const [distPublicDir, siteConfigPath] = process.argv.slice(2);

  if (!distPublicDir || !siteConfigPath) {
    console.error(
      "Usage: node bin/site-config/apply.mjs <distPublicDir> <siteConfigPath>",
    );
    process.exit(1);
  }

  await applySiteConfig(distPublicDir, siteConfigPath);
}

const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  main().catch((err) => {
    console.error("site-config/apply.ts failed:", err);
    process.exit(1);
  });
}

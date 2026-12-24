import type { Config } from "dompurify";
import {
  applyBasePath,
  getFileRouteDirPath,
} from "../../../core/app-routes.js";
import { rewriteWorkspacePreviewHtml } from "./rewrite-workspace-preview-html.js";
import { sanitizeSrcdocHtml } from "../../../security/trusted-types.js";
import {
  buildIframeCustomElementScriptsHtml,
  buildIframeImportMapHtml,
} from "../../../ui/iframe-importmap.js";
import { isBlueskySiteEnabled } from "../../../utils/bluesky-config.js";
import {
  getIframeHtmlClass,
  getIframeThemeStyleHtml,
  getIframeThemeStylesheetLink,
} from "../../../ui/iframe-theme.js";
import {
  getApprovedCustomElementScriptDescriptors,
  getIframeCsp,
  hasApprovedCustomElement,
  isAllowedCustomElement,
} from "../../../security/custom-element-security.js";
import {
  FILE_VIEWER_PREVIEW_BRIDGE_SCRIPT,
  IFRAME_STORAGE_BRIDGE_SCRIPT,
  safeInlineScript,
} from "../../shadow-claw-file-viewer/utils/iframe-bridge-scripts.js";

export const defaultPreviewSanitizeOptions: Config = {
  // Allow blob URLs for locally resolved OPFS preview assets.
  ALLOWED_URI_REGEXP:
    /^(?:(?:https?|mailto|ftp|tel|file|blob|data):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
  ADD_TAGS: ["iframe", "figure", "figcaption"],
  CUSTOM_ELEMENT_HANDLING: {
    tagNameCheck: (tagName: string) => isAllowedCustomElement(tagName),
    attributeNameCheck: () => true,
    allowCustomizedBuiltInElements: false,
  },
  ADD_ATTR: [
    "allow",
    "allowfullscreen",
    "frameborder",
    "scrolling",
    "referrerpolicy",
    "loading",
  ],
};

export interface BuildHtmlSrcdocOptions {
  content: string;
  filePath: string;
  searchParams?: string;
  groupId: string;
  origin?: string;
  sanitizeOptions?: Config;
  resolveRelativeImagesInHtmlFn?: (
    html: string,
    filePath: string,
    groupId: string,
  ) => Promise<string>;
}

/**
 * Builds complete HTML srcdoc document string for sandboxed iframe previews.
 */
export async function buildHtmlPageSrcdoc({
  content,
  filePath,
  searchParams = "",
  groupId,
  origin = typeof window !== "undefined" ? window.location?.origin : "",
  sanitizeOptions = defaultPreviewSanitizeOptions,
  resolveRelativeImagesInHtmlFn,
}: BuildHtmlSrcdocOptions): Promise<string> {
  const routeDir = applyBasePath(getFileRouteDirPath(groupId, filePath));
  const resolvedHtml = rewriteWorkspacePreviewHtml(
    content,
    filePath,
    routeDir,
    groupId,
    origin,
  );

  const inlinedHtml = resolveRelativeImagesInHtmlFn
    ? await resolveRelativeImagesInHtmlFn(resolvedHtml, filePath, groupId)
    : resolvedHtml;

  const safeContent = sanitizeSrcdocHtml(inlinedHtml, sanitizeOptions);

  // Nonce-gated CSP: only the bridge script and approved custom element scripts may run.
  const nonce = crypto.randomUUID().replace(/-/g, "");

  const approvedScripts = getApprovedCustomElementScriptDescriptors();
  const cspContent = getIframeCsp(nonce);

  const configScript =
    typeof document !== "undefined"
      ? document.getElementById("shadow-claw-site-config")
      : null;
  let embeddedSiteConfig: any = null;
  if (configScript && configScript.textContent) {
    try {
      embeddedSiteConfig = JSON.parse(configScript.textContent);
    } catch {}
  }
  const siteConfigHtml =
    configScript && configScript.textContent
      ? `<script id="shadow-claw-site-config" type="application/json">${configScript.textContent}</script>`
      : "";

  const searchScriptHtml = searchParams
    ? `<script nonce="${nonce}">(function(){try{Object.defineProperty(globalThis.location,"search",{get:function(){return ${JSON.stringify(searchParams)};},configurable:true});}catch(e){}})();</script>`
    : "";

  const scopedScripts = approvedScripts.filter((s) => !s.global);
  const shouldInjectCustomElementScripts =
    scopedScripts.length > 0 && hasApprovedCustomElement(safeContent);

  const shouldInjectBlueskyThread =
    isBlueskySiteEnabled(embeddedSiteConfig) &&
    /<shadow-claw-bluesky-thread[\s>]/i.test(safeContent);

  const customElementScriptsHtml = shouldInjectCustomElementScripts
    ? buildIframeCustomElementScriptsHtml(scopedScripts, nonce)
    : "";

  const blueskyThreadScriptHtml = shouldInjectBlueskyThread
    ? `<script type="module" nonce="${nonce}">import("shadow-claw/components/shadow-claw-bluesky-thread");</script>`
    : "";

  const iframeImportMapHtml =
    shouldInjectCustomElementScripts || shouldInjectBlueskyThread
      ? buildIframeImportMapHtml({ origin, nonce })
      : "";

  const themeStylesheetLink = getIframeThemeStylesheetLink();

  return [
    "<!doctype html>",
    `<html class="${getIframeHtmlClass()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<meta http-equiv="Content-Security-Policy" content="${cspContent}">`,
    `<base href="${routeDir}" target="_blank">`,
    searchScriptHtml,
    siteConfigHtml,
    iframeImportMapHtml,
    `<script nonce="${nonce}">${safeInlineScript(IFRAME_STORAGE_BRIDGE_SCRIPT)}</script>`,
    `<script nonce="${nonce}">${safeInlineScript(FILE_VIEWER_PREVIEW_BRIDGE_SCRIPT)}</script>`,
    getIframeThemeStyleHtml(),
    themeStylesheetLink,
    customElementScriptsHtml,
    blueskyThreadScriptHtml,
    `</head><body class="${getIframeHtmlClass()}">`,
    safeContent,
    "</body></html>",
  ].join("");
}

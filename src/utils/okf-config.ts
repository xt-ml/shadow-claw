import {
  DEFAULT_OKF_BUNDLE_PATH,
  normalizePosixRelativePath,
} from "../subsystems/okf/parse-okf.js";
import type { OkfBundleConfigEntry } from "../subsystems/okf/types.js";

export interface SiteConfigOkf {
  enabled?: boolean;
  bundles?: OkfBundleConfigEntry[];
  publish?: boolean;
  seedWorkspace?: boolean;
  ardEntry?: boolean;
}

export interface NormalizedOkfBundleConfigEntry {
  id: string;
  path: string;
}

export interface NormalizedSiteConfigOkf {
  enabled: boolean;
  bundles: NormalizedOkfBundleConfigEntry[];
  publish: boolean;
  seedWorkspace: boolean;
  ardEntry: boolean;
}

export function isOkfSiteEnabled(config?: boolean | SiteConfigOkf): boolean {
  if (config === undefined || config === null || config === false) {
    return false;
  }
  if (config === true) {
    return true;
  }
  return config.enabled !== false;
}

function isSafeBundleRelativePath(rawPath: string): boolean {
  const cleaned = rawPath.replace(/\\/g, "/").trim();
  if (!cleaned || cleaned.includes("\0")) {
    return false;
  }
  const segments = cleaned.split("/");
  return !segments.some((seg) => seg === "..");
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
  const parts = norm.split("/").filter(Boolean);
  return parts[parts.length - 1] || "default";
}

export function normalizeOkfSiteConfig(
  config?: boolean | SiteConfigOkf,
): NormalizedSiteConfigOkf {
  if (!isOkfSiteEnabled(config)) {
    return {
      enabled: false,
      bundles: [],
      publish: false,
      seedWorkspace: false,
      ardEntry: false,
    };
  }

  const obj: SiteConfigOkf =
    typeof config === "object" && config !== null ? config : {};

  const rawBundles =
    Array.isArray(obj.bundles) && obj.bundles.length > 0
      ? obj.bundles
      : [{ id: "default", path: DEFAULT_OKF_BUNDLE_PATH }];

  const bundles: NormalizedOkfBundleConfigEntry[] = [];
  const seenIds = new Set<string>();

  for (const entry of rawBundles) {
    if (!entry || typeof entry !== "object" || typeof entry.path !== "string") {
      continue;
    }
    if (!isSafeBundleRelativePath(entry.path)) {
      continue;
    }
    const normPath = normalizePosixRelativePath(entry.path);
    const id = deriveBundleId(normPath, entry.id);
    if (seenIds.has(id)) {
      continue;
    }
    seenIds.add(id);
    bundles.push({ id, path: normPath });
  }

  return {
    enabled: true,
    bundles,
    publish: obj.publish !== false,
    seedWorkspace: obj.seedWorkspace !== false,
    ardEntry: obj.ardEntry !== false,
  };
}

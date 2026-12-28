export const DEFAULT_ARD_ORIGIN = "https://xt-ml.github.io/shadow-claw";
export const DEFAULT_ARD_SPEC_VERSION = "1.0";

const ARD_IDENTIFIER_RE = /^urn:air:[a-z0-9.-]+:[a-z0-9-]+:[a-z0-9-]+$/i;
const IANA_MEDIA_TYPE_RE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;

export interface ArdEntry {
  identifier: string;
  displayName: string;
  type: string;
  url?: string;
  data?: Record<string, unknown>;
  description?: string;
  representativeQueries?: string[];
  [key: string]: unknown;
}

export interface ArdManifest {
  specVersion: string;
  entries: ArdEntry[];
  [key: string]: unknown;
}

export interface SiteConfigArd {
  enabled?: boolean;
  specVersion?: string;
  identifier?: string;
  displayName?: string;
  description?: string;
  representativeQueries?: string[];
  entries?: ArdEntry[];
}

export interface BuildArdManifestOptions {
  origin?: string;
  siteTitle?: string;
  siteDescription?: string;
  config?: boolean | SiteConfigArd;
  okfBundleIndexUrl?: string;
}

export function isArdEnabled(config?: boolean | SiteConfigArd): boolean {
  if (config === false) return false;
  if (
    typeof config === "object" &&
    config !== null &&
    config.enabled === false
  ) {
    return false;
  }
  return true;
}

export function isValidArdIdentifier(identifier: unknown): boolean {
  return typeof identifier === "string" && ARD_IDENTIFIER_RE.test(identifier);
}

export function isValidArdManifest(value: unknown): value is ArdManifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  if (!Array.isArray(obj.entries)) {
    return false;
  }
  for (const entry of obj.entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return false;
    }
    const e = entry as Record<string, unknown>;
    if (!isValidArdIdentifier(e.identifier)) {
      return false;
    }
    if (
      typeof e.displayName !== "string" ||
      e.displayName.trim().length === 0
    ) {
      return false;
    }
    if (typeof e.type !== "string" || !IANA_MEDIA_TYPE_RE.test(e.type)) {
      return false;
    }
    const hasUrl = typeof e.url === "string" && e.url.trim().length > 0;
    const hasData =
      typeof e.data === "object" && e.data !== null && !Array.isArray(e.data);
    if (hasUrl === hasData) {
      return false;
    }
  }
  return true;
}

function sanitizeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "shadow-claw";
}

export function buildArdManifest(
  options: BuildArdManifestOptions = {},
): ArdManifest {
  const rawOrigin = (options.origin || "").trim() || DEFAULT_ARD_ORIGIN;
  const normalizedOrigin = rawOrigin.replace(/\/+$/, "");

  let hostname = "localhost";
  let slug = "shadow-claw";
  try {
    const parsed = new URL(normalizedOrigin);
    if (parsed.hostname) {
      hostname = parsed.hostname.toLowerCase();
    }
    const firstSegment = parsed.pathname
      .split("/")
      .map((s) => s.trim())
      .find(Boolean);
    if (firstSegment) {
      slug = sanitizeSlug(firstSegment);
    }
  } catch {
    // Fall back to defaults when origin is not a valid absolute URL
  }

  const ardConfig: SiteConfigArd =
    typeof options.config === "object" && options.config !== null
      ? options.config
      : {};

  const specVersion = ardConfig.specVersion || DEFAULT_ARD_SPEC_VERSION;

  if (Array.isArray(ardConfig.entries) && ardConfig.entries.length > 0) {
    return {
      specVersion,
      entries: ardConfig.entries,
    };
  }

  const siteLabel = (options.siteTitle || "").trim() || hostname;
  const identifier = ardConfig.identifier || `urn:air:${hostname}:mcp:${slug}`;
  const displayName =
    ardConfig.displayName ||
    (siteLabel.toLowerCase().endsWith("mcp server")
      ? siteLabel
      : `${siteLabel} MCP Server`);
  const description =
    ardConfig.description ||
    (options.siteDescription || "").trim() ||
    `${siteLabel} MCP server card and agentic capabilities.`;
  const representativeQueries =
    Array.isArray(ardConfig.representativeQueries) &&
    ardConfig.representativeQueries.length > 0
      ? ardConfig.representativeQueries
      : [
          `discover MCP tools and capabilities on ${siteLabel}`,
          `browse pages and documentation on ${siteLabel}`,
          `inspect the ${displayName} configuration`,
        ];

  const entries: ArdEntry[] = [
    {
      identifier,
      displayName,
      type: "application/mcp-server-card+json",
      url: `${normalizedOrigin}/.well-known/mcp.json`,
      description,
      representativeQueries,
    },
  ];

  const okfUrl = (options.okfBundleIndexUrl || "").trim();
  if (okfUrl) {
    entries.push({
      identifier: `urn:air:${hostname}:okf:${slug}`,
      displayName: `${siteLabel} Knowledge Bundle (OKF)`,
      type: "text/markdown",
      url: okfUrl,
      description: `Open Knowledge Format (OKF v0.3) index for ${siteLabel}.`,
      representativeQueries: [
        `browse OKF knowledge concepts on ${siteLabel}`,
        `read the ${siteLabel} knowledge bundle index`,
      ],
    });
  }

  return {
    specVersion,
    entries,
  };
}

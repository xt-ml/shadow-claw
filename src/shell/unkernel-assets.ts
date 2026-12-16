// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

export const UNKERNEL_RELEASE_TAG = "v0.3.0-261211-8c60aa6";
export const UNKERNEL_ASSETS_SUBPATH = `/assets/${UNKERNEL_RELEASE_TAG}/`;

export const DEFAULT_UNKERNEL_ASSET_BASE_URL =
  "https://xt-ml.github.io/unkernel/";

export type UnkernelDistro = "alpine" | "debian";

export const DEFAULT_UNKERNEL_DISTRO: UnkernelDistro = "alpine";
export const SUPPORTED_UNKERNEL_DISTROS: readonly UnkernelDistro[] = [
  "alpine",
  "debian",
];
export const DEFAULT_UNKERNEL_GITHUB_RELEASES_API_URL =
  "https://api.github.com/repos/xt-ml/unkernel/contents/assets?ref=gh-pages";

export interface UnkernelAssetUrls {
  sdk: string;
  kernel: string;
  distro: string;
}

export interface UnkernelAssetResolveOptions {
  releaseTag?: string | null;
  distro?: string | null;
}

export interface PublishedUnkernelRelease {
  tag: string;
  apiUrl?: string;
  distros?: UnkernelDistro[];
}

const RELEASE_TAG_RE = /^v\d+\.\d+\.\d+[A-Za-z0-9._-]*$/;
const SEMVER_TAG_PARTS_RE =
  /^v(\d+)\.(\d+)\.(\d+)(?:-(\d{6})-([0-9a-f]+))?(.*)$/i;
const PINNED_RELEASE_SUFFIX_RE = /\/assets\/(v\d+\.\d+\.\d+[^/]*)$/;

export function normalizeUnkernelReleaseTag(value: unknown): string {
  if (typeof value !== "string") {
    return UNKERNEL_RELEASE_TAG;
  }
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("..") ||
    !RELEASE_TAG_RE.test(trimmed)
  ) {
    return UNKERNEL_RELEASE_TAG;
  }
  return trimmed;
}

export function normalizeUnkernelDistro(value: unknown): UnkernelDistro {
  if (typeof value === "string" && value.trim().toLowerCase() === "debian") {
    return "debian";
  }
  return DEFAULT_UNKERNEL_DISTRO;
}

export function getUnkernelDistroFilename(distro?: string | null): string {
  return `${normalizeUnkernelDistro(distro)}.erofs`;
}

export function compareUnkernelReleaseTags(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  const ma = SEMVER_TAG_PARTS_RE.exec(a);
  const mb = SEMVER_TAG_PARTS_RE.exec(b);
  if (ma && mb) {
    for (let i = 1; i <= 3; i += 1) {
      const diff = Number(ma[i]) - Number(mb[i]);
      if (diff !== 0) {
        return diff;
      }
    }
    const dateA = ma[4] ? Number(ma[4]) : -1;
    const dateB = mb[4] ? Number(mb[4]) : -1;
    if (dateA !== dateB) {
      return dateA - dateB;
    }
  } else if (ma) {
    return 1;
  } else if (mb) {
    return -1;
  }
  return a < b ? -1 : 1;
}

export function resolveUnkernelAssetUrls(
  assetBaseUrl: string = DEFAULT_UNKERNEL_ASSET_BASE_URL,
  options?: UnkernelAssetResolveOptions,
): UnkernelAssetUrls {
  let base: URL;
  try {
    base = new URL(assetBaseUrl);
  } catch {
    throw new Error("Unkernel asset host must be a valid HTTP(S) URL");
  }

  if (base.protocol !== "https:" && base.protocol !== "http:") {
    throw new Error("Unkernel assets must use HTTP or HTTPS");
  }

  const explicitReleaseTag =
    typeof options?.releaseTag === "string" && options.releaseTag.trim()
      ? normalizeUnkernelReleaseTag(options.releaseTag)
      : null;
  const releaseTag = explicitReleaseTag ?? UNKERNEL_RELEASE_TAG;
  const distroFile = getUnkernelDistroFilename(options?.distro);

  const normalizedPath = base.pathname.replace(/\/+$/, "");
  const pinnedMatch = PINNED_RELEASE_SUFFIX_RE.exec(normalizedPath);
  if (pinnedMatch) {
    if (explicitReleaseTag) {
      const prefix = normalizedPath.slice(0, pinnedMatch.index);
      base.pathname = `${prefix}/assets/${explicitReleaseTag}/`;
    } else {
      base.pathname = `${normalizedPath}/`;
    }
  } else if (normalizedPath.endsWith("/assets")) {
    base.pathname = `${normalizedPath}/${releaseTag}/`;
  } else {
    base.pathname = `${normalizedPath}/assets/${releaseTag}/`;
  }

  return {
    sdk: new URL("web.mjs", base).href,
    kernel: new URL("unkernel.wasm", base).href,
    distro: new URL(distroFile, base).href,
  };
}

export function deriveGitHubAssetsContentsUrl(
  assetBaseUrl?: string | null,
): string {
  const raw =
    typeof assetBaseUrl === "string" && assetBaseUrl.trim()
      ? assetBaseUrl.trim()
      : DEFAULT_UNKERNEL_ASSET_BASE_URL;
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    if (host.endsWith(".github.io")) {
      const owner = host.slice(0, -".github.io".length);
      const firstSegment = parsed.pathname
        .split("/")
        .map((s) => s.trim())
        .filter(Boolean)[0];
      const repo =
        firstSegment && firstSegment !== "assets"
          ? firstSegment
          : `${owner}.github.io`;
      if (owner && repo) {
        return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/assets?ref=gh-pages`;
      }
    }
  } catch {
    /* fall back to default GitHub contents URL */
  }
  return DEFAULT_UNKERNEL_GITHUB_RELEASES_API_URL;
}

export async function fetchPublishedUnkernelReleases(
  options: {
    assetBaseUrl?: string | null;
    apiUrl?: string;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
  } = {},
): Promise<PublishedUnkernelRelease[]> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error("fetch is unavailable for discovering published unkernels");
  }

  const apiUrl =
    options.apiUrl ?? deriveGitHubAssetsContentsUrl(options.assetBaseUrl);
  const res = await fetchImpl(apiUrl, {
    headers: { Accept: "application/vnd.github+json" },
    signal: options.signal,
  });
  if (!res.ok) {
    throw new Error(
      `Failed to fetch published unkernel releases (${res.status})`,
    );
  }

  const payload = (await res.json()) as unknown;
  if (!Array.isArray(payload)) {
    throw new Error("Unexpected GitHub contents payload for unkernel releases");
  }

  const releasesByTag = new Map<string, PublishedUnkernelRelease>();
  for (const item of payload) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const entry = item as { type?: unknown; name?: unknown; url?: unknown };
    if (entry.type !== "dir" || typeof entry.name !== "string") {
      continue;
    }
    const name = entry.name.trim();
    if (!RELEASE_TAG_RE.test(name)) {
      continue;
    }
    releasesByTag.set(name, {
      tag: name,
      ...(typeof entry.url === "string" && entry.url.trim()
        ? { apiUrl: entry.url.trim() }
        : {}),
    });
  }

  return Array.from(releasesByTag.values()).sort((a, b) =>
    compareUnkernelReleaseTags(b.tag, a.tag),
  );
}

function resolveFallbackDistros(
  fallbackDistros?: readonly UnkernelDistro[],
): UnkernelDistro[] {
  if (!fallbackDistros || fallbackDistros.length === 0) {
    return [DEFAULT_UNKERNEL_DISTRO];
  }
  const allowed = new Set<UnkernelDistro>();
  for (const distro of fallbackDistros) {
    allowed.add(normalizeUnkernelDistro(distro));
  }
  const ordered = SUPPORTED_UNKERNEL_DISTROS.filter((d) => allowed.has(d));
  return ordered.length > 0 ? ordered : [DEFAULT_UNKERNEL_DISTRO];
}

export async function fetchAvailableDistrosForKernel(
  releaseTag: string,
  options: {
    assetBaseUrl?: string | null;
    apiUrl?: string;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    fallbackDistros?: readonly UnkernelDistro[];
  } = {},
): Promise<UnkernelDistro[]> {
  const fallback = resolveFallbackDistros(options.fallbackDistros);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    return fallback;
  }

  const normalizedTag = normalizeUnkernelReleaseTag(releaseTag);
  const baseContentsUrl = deriveGitHubAssetsContentsUrl(options.assetBaseUrl);
  const contentsUrl =
    options.apiUrl ??
    baseContentsUrl.replace(
      /\/contents\/assets(?=\?|$)/,
      `/contents/assets/${encodeURIComponent(normalizedTag)}`,
    );

  try {
    const res = await fetchImpl(contentsUrl, {
      headers: { Accept: "application/vnd.github+json" },
      signal: options.signal,
    });
    if (res.ok) {
      const payload = (await res.json()) as unknown;
      if (Array.isArray(payload)) {
        const fileNames = new Set<string>();
        for (const item of payload) {
          if (!item || typeof item !== "object") {
            continue;
          }
          const entry = item as { type?: unknown; name?: unknown };
          if (entry.type === "file" && typeof entry.name === "string") {
            fileNames.add(entry.name.trim().toLowerCase());
          }
        }
        const detected = SUPPORTED_UNKERNEL_DISTROS.filter((distro) =>
          fileNames.has(`${distro}.erofs`),
        );
        if (detected.length > 0) {
          return detected;
        }
      }
    }
  } catch {
    /* fall back to HEAD probing */
  }

  const probed: UnkernelDistro[] = [];
  for (const distro of SUPPORTED_UNKERNEL_DISTROS) {
    try {
      const targetUrl = resolveUnkernelAssetUrls(
        options.assetBaseUrl || DEFAULT_UNKERNEL_ASSET_BASE_URL,
        { releaseTag: normalizedTag, distro },
      ).distro;
      const headRes = await fetchImpl(targetUrl, {
        method: "HEAD",
        signal: options.signal,
      });
      if (headRes.ok) {
        probed.push(distro);
      }
    } catch {
      /* ignore individual HEAD probe failures */
    }
  }

  return probed.length > 0 ? probed : fallback;
}

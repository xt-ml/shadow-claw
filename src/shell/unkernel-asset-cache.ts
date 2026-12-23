// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import {
  DEFAULT_UNKERNEL_ASSET_BASE_URL,
  UNKERNEL_RELEASE_TAG,
  normalizeUnkernelReleaseTag,
  resolveUnkernelAssetUrls,
  type UnkernelAssetUrls,
} from "./unkernel-assets.js";

export const UNKERNEL_ASSET_CACHE_NAME = "shadow-claw-unkernel-assets-v1";

export interface UnkernelAssetCacheStatus {
  supported: boolean;
  cached: boolean;
  cachedCount: number;
  totalCount: number;
  totalBytes: number;
  releaseTag: string;
}

export interface UnkernelAssetCacheOptions {
  cacheStorage?: CacheStorage | null;
  fetchImpl?: typeof fetch;
  releaseTag?: string | null;
  distro?: string | null;
}

export interface LoadCachedUnkernelSdkOptions extends UnkernelAssetCacheOptions {
  importModule?: (url: string) => Promise<unknown>;
}

const STATIC_FROM_RE =
  /(?:^|[;\n])\s*(?:import|export)\b[^;\n]*?\bfrom\s*["'](\.\.?\/[^"']+)["']/gm;
const STATIC_BARE_IMPORT_RE =
  /(?:^|[;\n])\s*import\s*["'](\.\.?\/[^"']+)["']/gm;
const RELEASE_TAG_PATH_RE = /\/assets\/(v\d+\.\d+\.\d+[^/]*)\//;

const loadedSdkCache = new Map<string, Promise<unknown>>();
let compiledKernelModuleCache: {
  url: string;
  module: WebAssembly.Module;
} | null = null;
let cachedDistroDeviceCache: {
  url: string;
  device: unknown;
} | null = null;

function resolveCacheStorage(
  explicit?: CacheStorage | null,
): CacheStorage | null {
  if (explicit === null) {
    return null;
  }
  const candidate =
    explicit !== undefined
      ? explicit
      : ((globalThis as { caches?: CacheStorage }).caches ?? null);
  if (!candidate || typeof candidate.open !== "function") {
    return null;
  }
  return candidate;
}

export function isUnkernelAssetCacheAvailable(
  cacheStorage?: CacheStorage | null,
): boolean {
  return resolveCacheStorage(cacheStorage) !== null;
}

export function resetLoadedUnkernelSdkCacheForTests(): void {
  loadedSdkCache.clear();
  compiledKernelModuleCache = null;
  cachedDistroDeviceCache = null;
}

export function extractRelativeEsmSpecifiers(source: string): string[] {
  const seen = new Set<string>();
  const matches: Array<{ index: number; spec: string }> = [];

  STATIC_FROM_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = STATIC_FROM_RE.exec(source)) !== null) {
    matches.push({ index: m.index, spec: m[1] });
  }

  STATIC_BARE_IMPORT_RE.lastIndex = 0;
  while ((m = STATIC_BARE_IMPORT_RE.exec(source)) !== null) {
    matches.push({ index: m.index, spec: m[1] });
  }

  matches.sort((a, b) => a.index - b.index);
  for (const item of matches) {
    seen.add(item.spec);
  }
  return Array.from(seen);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function rewriteRelativeStaticImports(
  source: string,
  replacements: Map<string, string>,
  originalUrl: string,
): string {
  let out = source;
  for (const [spec, blobUrl] of replacements.entries()) {
    const escaped = escapeRegExp(spec);
    const fromRe = new RegExp(`(\\bfrom\\s*["'])${escaped}(["'])`, "g");
    const bareRe = new RegExp(
      `((?:^|[;\\n])\\s*import\\s*["'])${escaped}(["'])`,
      "gm",
    );
    out = out.replace(fromRe, `$1${blobUrl}$2`);
    out = out.replace(bareRe, `$1${blobUrl}$2`);
  }
  return out.replace(/\bimport\.meta\.url\b/g, JSON.stringify(originalUrl));
}

async function pruneStaleUnkernelReleaseEntries(
  cache: Cache,
  activeReleaseTag: string,
): Promise<void> {
  if (typeof cache.keys !== "function" || typeof cache.delete !== "function") {
    return;
  }
  try {
    const keys = await cache.keys();
    await Promise.all(
      keys.map(async (req) => {
        const reqUrl = typeof req === "string" ? req : req?.url;
        if (!reqUrl) {
          return;
        }
        const match = RELEASE_TAG_PATH_RE.exec(reqUrl);
        if (match && match[1] !== activeReleaseTag) {
          await cache.delete(req);
        }
      }),
    );
  } catch {
    /* ignore cache pruning errors */
  }
}

export async function fetchCachedUnkernelResponse(
  url: string,
  options: UnkernelAssetCacheOptions = {},
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const storage = resolveCacheStorage(options.cacheStorage);

  if (!storage) {
    const res = await fetchImpl(url);
    if (!res.ok) {
      throw new Error(
        `Failed to fetch Unkernel asset from ${url}: HTTP ${res.status}`,
      );
    }
    return res;
  }

  let cache: Cache | null = null;
  try {
    cache = await storage.open(UNKERNEL_ASSET_CACHE_NAME);
    const cached = await cache.match(url);
    if (cached) {
      return cached;
    }
  } catch {
    cache = null;
  }

  const res = await fetchImpl(url);
  if (!res.ok) {
    throw new Error(
      `Failed to fetch Unkernel asset from ${url}: HTTP ${res.status}`,
    );
  }

  if (cache) {
    try {
      await cache.put(url, res.clone());
      const activeReleaseTag =
        RELEASE_TAG_PATH_RE.exec(url)?.[1] ?? UNKERNEL_RELEASE_TAG;
      await pruneStaleUnkernelReleaseEntries(cache, activeReleaseTag);
    } catch {
      /* ignore quota/cache-write failures; network response remains usable */
    }
  }

  return res;
}

async function defaultImportModule(url: string): Promise<unknown> {
  return import(/* @vite-ignore */ url);
}

function canUseBlobModuleImport(): boolean {
  return (
    typeof Blob === "function" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function" &&
    typeof URL.revokeObjectURL === "function"
  );
}

export async function loadCachedUnkernelSdk<T = unknown>(
  sdkUrl: string,
  options: LoadCachedUnkernelSdkOptions = {},
): Promise<T> {
  const existing = loadedSdkCache.get(sdkUrl);
  if (existing) {
    return existing as Promise<T>;
  }

  const importModule = options.importModule ?? defaultImportModule;
  const storage = resolveCacheStorage(options.cacheStorage);

  const loadPromise = (async () => {
    if (!storage || !canUseBlobModuleImport()) {
      return importModule(sdkUrl);
    }

    const createdBlobUrls: string[] = [];
    const compiledByUrl = new Map<string, string>();
    const activeUrls = new Set<string>();

    const compileModuleTree = async (moduleUrl: string): Promise<string> => {
      const cachedBlob = compiledByUrl.get(moduleUrl);
      if (cachedBlob) {
        return cachedBlob;
      }
      if (activeUrls.has(moduleUrl)) {
        throw new Error(`Circular ESM dependency while caching ${moduleUrl}`);
      }
      activeUrls.add(moduleUrl);

      try {
        const res = await fetchCachedUnkernelResponse(moduleUrl, options);
        const source = await res.text();
        const specifiers = extractRelativeEsmSpecifiers(source);
        const replacements = new Map<string, string>();

        for (const spec of specifiers) {
          const childUrl = new URL(spec, moduleUrl).href;
          const childBlobUrl = await compileModuleTree(childUrl);
          replacements.set(spec, childBlobUrl);
        }

        const rewritten = rewriteRelativeStaticImports(
          source,
          replacements,
          moduleUrl,
        );
        const blobUrl = URL.createObjectURL(
          new Blob([rewritten], { type: "application/javascript" }),
        );
        createdBlobUrls.push(blobUrl);
        compiledByUrl.set(moduleUrl, blobUrl);
        return blobUrl;
      } finally {
        activeUrls.delete(moduleUrl);
      }
    };

    try {
      const entryBlobUrl = await compileModuleTree(sdkUrl);
      return await importModule(entryBlobUrl);
    } catch {
      return await importModule(sdkUrl);
    } finally {
      for (const blobUrl of createdBlobUrls) {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {
          /* ignore */
        }
      }
    }
  })();

  loadedSdkCache.set(sdkUrl, loadPromise);
  try {
    return (await loadPromise) as T;
  } catch (err) {
    if (loadedSdkCache.get(sdkUrl) === loadPromise) {
      loadedSdkCache.delete(sdkUrl);
    }
    throw err;
  }
}

export async function loadCachedUnkernelKernel(
  kernelUrl: string,
  options: UnkernelAssetCacheOptions = {},
): Promise<Response | WebAssembly.Module | string> {
  if (!isUnkernelAssetCacheAvailable(options.cacheStorage)) {
    return kernelUrl;
  }
  if (
    compiledKernelModuleCache &&
    compiledKernelModuleCache.url === kernelUrl
  ) {
    return compiledKernelModuleCache.module;
  }
  const response = await fetchCachedUnkernelResponse(kernelUrl, options);
  if (typeof WebAssembly !== "object") {
    return response;
  }
  try {
    const clonedForCompile =
      typeof response.clone === "function" ? response.clone() : null;
    if (!clonedForCompile) {
      return response;
    }
    let compiled: WebAssembly.Module | null = null;
    if (
      typeof WebAssembly.compileStreaming === "function" &&
      response.headers?.get?.("content-type")?.includes("application/wasm")
    ) {
      try {
        compiled = await WebAssembly.compileStreaming(clonedForCompile);
      } catch {
        compiled = null;
      }
    }
    if (!compiled && typeof WebAssembly.compile === "function") {
      const retryClone =
        typeof response.clone === "function" ? response.clone() : null;
      if (retryClone) {
        const bytes = await retryClone.arrayBuffer();
        compiled = await WebAssembly.compile(bytes);
      }
    }
    if (compiled) {
      compiledKernelModuleCache = { url: kernelUrl, module: compiled };
      return compiled;
    }
  } catch {
    /* fall back to returning unconsumed Response */
  }
  return response;
}

export async function loadCachedDistroBlockDevice<T>(
  distroUrl: string,
  buildDevice: () => Promise<T>,
): Promise<T> {
  if (cachedDistroDeviceCache && cachedDistroDeviceCache.url === distroUrl) {
    return cachedDistroDeviceCache.device as T;
  }
  const device = await buildDevice();
  cachedDistroDeviceCache = { url: distroUrl, device };
  return device;
}

async function collectCachedSdkGraphUrls(
  cache: Cache,
  entrySdkUrl: string,
): Promise<{ urls: string[]; complete: boolean }> {
  const visited = new Set<string>();
  const queue = [entrySdkUrl];
  let complete = true;

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) {
      continue;
    }
    visited.add(current);

    const matched = await cache.match(current);
    if (!matched) {
      complete = false;
      continue;
    }

    try {
      const source = await matched.text();
      for (const spec of extractRelativeEsmSpecifiers(source)) {
        const childUrl = new URL(spec, current).href;
        if (!visited.has(childUrl)) {
          queue.push(childUrl);
        }
      }
    } catch {
      complete = false;
    }
  }

  return { urls: Array.from(visited), complete };
}

export async function hasCachedUnkernelAssets(
  urls: UnkernelAssetUrls,
  options: Pick<UnkernelAssetCacheOptions, "cacheStorage"> = {},
): Promise<boolean> {
  const storage = resolveCacheStorage(options.cacheStorage);
  if (!storage) {
    return false;
  }

  try {
    const cache = await storage.open(UNKERNEL_ASSET_CACHE_NAME);
    const sdkGraph = await collectCachedSdkGraphUrls(cache, urls.sdk);
    if (!sdkGraph.complete) {
      return false;
    }

    const [kernelHit, distroHit] = await Promise.all([
      cache.match(urls.kernel),
      cache.match(urls.distro),
    ]);
    return Boolean(kernelHit && distroHit);
  } catch {
    return false;
  }
}

async function readCachedResponseByteLength(res: Response): Promise<number> {
  const headerVal = res.headers?.get?.("content-length");
  if (headerVal) {
    const parsed = Number(headerVal);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.floor(parsed);
    }
  }
  try {
    const buf = await res.clone().arrayBuffer();
    return buf.byteLength;
  } catch {
    return 0;
  }
}

export async function getUnkernelAssetCacheStatus(
  assetBaseUrl: string = DEFAULT_UNKERNEL_ASSET_BASE_URL,
  options: Pick<
    UnkernelAssetCacheOptions,
    "cacheStorage" | "releaseTag" | "distro"
  > = {},
): Promise<UnkernelAssetCacheStatus> {
  const releaseTag = normalizeUnkernelReleaseTag(options.releaseTag);
  const urls = resolveUnkernelAssetUrls(assetBaseUrl, {
    releaseTag: options.releaseTag,
    distro: options.distro,
  });
  const storage = resolveCacheStorage(options.cacheStorage);
  if (!storage) {
    return {
      supported: false,
      cached: false,
      cachedCount: 0,
      totalCount: 3,
      totalBytes: 0,
      releaseTag,
    };
  }

  try {
    const cache = await storage.open(UNKERNEL_ASSET_CACHE_NAME);
    const sdkGraph = await collectCachedSdkGraphUrls(cache, urls.sdk);
    const allUrls = Array.from(
      new Set([...sdkGraph.urls, urls.kernel, urls.distro]),
    );

    let cachedCount = 0;
    let totalBytes = 0;

    for (const url of allUrls) {
      const hit = await cache.match(url);
      if (hit) {
        cachedCount += 1;
        totalBytes += await readCachedResponseByteLength(hit);
      }
    }

    return {
      supported: true,
      cached: sdkGraph.complete && cachedCount === allUrls.length,
      cachedCount,
      totalCount: allUrls.length,
      totalBytes,
      releaseTag,
    };
  } catch {
    return {
      supported: true,
      cached: false,
      cachedCount: 0,
      totalCount: 3,
      totalBytes: 0,
      releaseTag,
    };
  }
}

export async function precacheUnkernelAssets(
  assetBaseUrl: string = DEFAULT_UNKERNEL_ASSET_BASE_URL,
  options: UnkernelAssetCacheOptions = {},
): Promise<UnkernelAssetCacheStatus> {
  const urls = resolveUnkernelAssetUrls(assetBaseUrl, {
    releaseTag: options.releaseTag,
    distro: options.distro,
  });
  const visited = new Set<string>();

  const cacheSdkGraph = async (moduleUrl: string): Promise<void> => {
    if (visited.has(moduleUrl)) {
      return;
    }
    visited.add(moduleUrl);

    const res = await fetchCachedUnkernelResponse(moduleUrl, options);
    const source = await res.text();
    for (const spec of extractRelativeEsmSpecifiers(source)) {
      await cacheSdkGraph(new URL(spec, moduleUrl).href);
    }
  };

  await cacheSdkGraph(urls.sdk);
  await Promise.all([
    fetchCachedUnkernelResponse(urls.kernel, options),
    fetchCachedUnkernelResponse(urls.distro, options),
  ]);

  try {
    const storageMgr = (
      globalThis as {
        navigator?: { storage?: { persist?: () => Promise<boolean> } };
      }
    ).navigator?.storage;
    if (typeof storageMgr?.persist === "function") {
      await storageMgr.persist();
    }
  } catch {
    /* ignore storage persistence prompt/rejection */
  }

  return getUnkernelAssetCacheStatus(assetBaseUrl, options);
}

export async function clearUnkernelAssetCache(
  options: Pick<UnkernelAssetCacheOptions, "cacheStorage"> = {},
): Promise<boolean> {
  loadedSdkCache.clear();
  compiledKernelModuleCache = null;
  cachedDistroDeviceCache = null;
  const storage = resolveCacheStorage(options.cacheStorage);
  if (!storage || typeof storage.delete !== "function") {
    return false;
  }
  try {
    return await storage.delete(UNKERNEL_ASSET_CACHE_NAME);
  } catch {
    return false;
  }
}

import { jest } from "@jest/globals";
import {
  UNKERNEL_ASSET_CACHE_NAME,
  clearUnkernelAssetCache,
  extractRelativeEsmSpecifiers,
  fetchCachedUnkernelResponse,
  getUnkernelAssetCacheStatus,
  hasCachedUnkernelAssets,
  isUnkernelAssetCacheAvailable,
  loadCachedDistroBlockDevice,
  loadCachedUnkernelKernel,
  loadCachedUnkernelSdk,
  precacheUnkernelAssets,
  resetLoadedUnkernelSdkCacheForTests,
} from "./unkernel-asset-cache.js";
import { UNKERNEL_RELEASE_TAG } from "./unkernel-assets.js";

function createFakeResponse(
  body: string | Uint8Array,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  const bytes =
    typeof body === "string" ? new TextEncoder().encode(body) : body;
  const status = init.status ?? 200;
  const headersMap = new Map<string, string>();
  for (const [k, v] of Object.entries(init.headers ?? {})) {
    headersMap.set(k.toLowerCase(), v);
  }
  const cloneImpl = (): Response =>
    createFakeResponse(new Uint8Array(bytes), {
      status,
      headers: Object.fromEntries(headersMap.entries()),
    });

  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => headersMap.get(name.toLowerCase()) ?? null,
    },
    clone: cloneImpl,
    text: async () => new TextDecoder().decode(bytes),
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as unknown as Response;
}

function createFakeCacheStorage() {
  const buckets = new Map<string, Map<string, Response>>();

  const storage = {
    buckets,
    async open(name: string) {
      let map = buckets.get(name);
      if (!map) {
        map = new Map<string, Response>();
        buckets.set(name, map);
      }
      return {
        async match(request: RequestInfo | URL) {
          const key = typeof request === "string" ? request : String(request);
          const found = map!.get(key);
          return found ? found.clone() : undefined;
        },
        async put(request: RequestInfo | URL, response: Response) {
          const key = typeof request === "string" ? request : String(request);
          map!.set(key, response.clone());
        },
        async keys() {
          return Array.from(map!.keys()).map((url) => ({ url }) as Request);
        },
        async delete(request: RequestInfo | URL) {
          const key =
            typeof request === "string"
              ? request
              : typeof (request as Request)?.url === "string"
                ? (request as Request).url
                : String(request);
          return map!.delete(key);
        },
      };
    },
    async delete(name: string) {
      return buckets.delete(name);
    },
  };

  return storage as unknown as CacheStorage & {
    buckets: Map<string, Map<string, Response>>;
  };
}

describe("unkernel-asset-cache", () => {
  beforeEach(() => {
    resetLoadedUnkernelSdkCacheForTests();
  });

  it("detects CacheStorage availability safely", () => {
    expect(isUnkernelAssetCacheAvailable(null)).toBe(false);
    expect(isUnkernelAssetCacheAvailable({} as CacheStorage)).toBe(false);
    expect(isUnkernelAssetCacheAvailable(createFakeCacheStorage())).toBe(true);
  });

  it("extracts only static relative ESM specifiers", () => {
    const source = [
      'import { Kernel, MemoryFs } from "./_chunks/core.mjs";',
      "export * from '../shared/utils.mjs';",
      'import "./side-effect.mjs";',
      'import pkg from "bare-pkg";',
      'import remote from "https://cdn.example.com/mod.mjs";',
      'const lazy = () => import("./client.mjs");',
    ].join("\n");

    expect(extractRelativeEsmSpecifiers(source)).toEqual([
      "./_chunks/core.mjs",
      "../shared/utils.mjs",
      "./side-effect.mjs",
    ]);
  });

  it("serves fetchCachedUnkernelResponse cache-first and falls back cleanly without CacheStorage", async () => {
    const cacheStorage = createFakeCacheStorage();
    const url = `https://xt-ml.github.io/unkernel/assets/${UNKERNEL_RELEASE_TAG}/alpine.erofs`;

    const fetchImpl = jest.fn(async () =>
      createFakeResponse(new Uint8Array([1, 2, 3, 4]), {
        headers: { "content-length": "4" },
      }),
    );

    // 1. Miss -> fetches and populates cache
    const first = await fetchCachedUnkernelResponse(url, {
      cacheStorage,
      fetchImpl: fetchImpl as any,
    });
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3, 4]),
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // 2. Hit -> zero network calls (offline)
    const offlineFetch = jest.fn(async () => {
      throw new Error("Network offline");
    });
    const second = await fetchCachedUnkernelResponse(url, {
      cacheStorage,
      fetchImpl: offlineFetch as any,
    });
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3, 4]),
    );
    expect(offlineFetch).not.toHaveBeenCalled();

    // 3. Non-OK responses are rejected and not cached
    const badUrl = `https://xt-ml.github.io/unkernel/assets/${UNKERNEL_RELEASE_TAG}/missing.wasm`;
    await expect(
      fetchCachedUnkernelResponse(badUrl, {
        cacheStorage,
        fetchImpl: (async () =>
          createFakeResponse("Not found", { status: 404 })) as any,
      }),
    ).rejects.toThrow(/404/);
    const bucket = cacheStorage.buckets.get(UNKERNEL_ASSET_CACHE_NAME);
    expect(bucket?.has(badUrl)).toBe(false);

    // 4. Null CacheStorage falls back directly to fetchImpl
    const fallbackFetch = jest.fn(async () => createFakeResponse("raw"));
    const direct = await fetchCachedUnkernelResponse(url, {
      cacheStorage: null,
      fetchImpl: fallbackFetch as any,
    });
    expect(await direct.text()).toBe("raw");
    expect(fallbackFetch).toHaveBeenCalledTimes(1);
  });

  it("caches web.mjs + static relative chunks, rewrites imports/import.meta.url to blob URLs, revokes blobs, and works offline", async () => {
    const cacheStorage = createFakeCacheStorage();
    const base = `https://xt-ml.github.io/unkernel/assets/${UNKERNEL_RELEASE_TAG}/`;
    const sdkUrl = `${base}web.mjs`;
    const chunkUrl = `${base}_chunks/core.mjs`;

    const fetchImpl = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === sdkUrl) {
        return createFakeResponse(
          'import { Kernel } from "./_chunks/core.mjs";\nexport const k = new URL("./unkernel.wasm", import.meta.url).href;',
        );
      }
      if (url === chunkUrl) {
        return createFakeResponse("export const Kernel = class {};");
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const createdBlobs = new Map<string, string>();
    const revokedUrls: string[] = [];
    let blobSeq = 0;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = jest.fn((blob: Blob) => {
      const u = `blob:mock-${++blobSeq}`;
      void (async () => {
        createdBlobs.set(u, await (blob as any).text?.());
      })();
      // Synchronous fallback for reading via FileReader or internal parts if needed
      return u;
    }) as any;
    URL.revokeObjectURL = jest.fn((u: string) => {
      revokedUrls.push(u);
    });

    // Capture the blob contents synchronously via custom Blob spy or arrayBuffer
    const capturedTexts: string[] = [];
    const OrigBlob = globalThis.Blob;
    (globalThis as any).Blob = class SpyBlob extends OrigBlob {
      constructor(parts?: BlobPart[], opts?: BlobPropertyBag) {
        super(parts, opts);
        capturedTexts.push((parts ?? []).map(String).join(""));
      }
    };

    const importedUrls: string[] = [];
    const fakeSdk = { MemoryFs: class {}, createKernel: jest.fn() };
    const importModule = jest.fn(async (u: string) => {
      importedUrls.push(u);
      return fakeSdk;
    });

    try {
      const loaded = await loadCachedUnkernelSdk(sdkUrl, {
        cacheStorage,
        fetchImpl: fetchImpl as any,
        importModule: importModule as any,
      });
      expect(loaded).toBe(fakeSdk);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(importedUrls[0]).toMatch(/^blob:mock-/);
      // Both chunk blob + entry blob must be revoked
      expect(revokedUrls).toHaveLength(2);

      // Rewritten entry source replaces ./_chunks/core.mjs with blob URL and import.meta.url with original URL
      const entrySource = capturedTexts.find((t) =>
        t.includes("export const k"),
      );
      expect(entrySource).toContain('from "blob:mock-');
      expect(entrySource).not.toContain("./_chunks/core.mjs");
      expect(entrySource).toContain(JSON.stringify(sdkUrl));
      expect(entrySource).not.toContain("import.meta.url");

      // Offline second load (resetting in-memory SDK cache to force CacheStorage path)
      resetLoadedUnkernelSdkCacheForTests();
      const offlineFetch = jest.fn(async () => {
        throw new Error("Offline");
      });
      const loadedOffline = await loadCachedUnkernelSdk(sdkUrl, {
        cacheStorage,
        fetchImpl: offlineFetch as any,
        importModule: importModule as any,
      });
      expect(loadedOffline).toBe(fakeSdk);
      expect(offlineFetch).not.toHaveBeenCalled();
    } finally {
      globalThis.Blob = OrigBlob;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it("falls back to direct importModule when CacheStorage is unavailable or blob import fails", async () => {
    const fakeSdk = { MemoryFs: class {}, createKernel: jest.fn() };
    const directImport = jest.fn(async () => fakeSdk);

    const noCacheResult = await loadCachedUnkernelSdk(
      "https://example.com/web.mjs",
      {
        cacheStorage: null,
        importModule: directImport as any,
      },
    );
    expect(noCacheResult).toBe(fakeSdk);
    expect(directImport).toHaveBeenCalledWith("https://example.com/web.mjs");

    resetLoadedUnkernelSdkCacheForTests();
    const cacheStorage = createFakeCacheStorage();
    const cspImport = jest.fn(async (u: string) => {
      if (u.startsWith("blob:")) {
        throw new Error("Refused to load script from blob: due to CSP");
      }
      return fakeSdk;
    });

    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = jest.fn(() => "blob:csp-test") as any;
    URL.revokeObjectURL = jest.fn();

    try {
      const cspFallback = await loadCachedUnkernelSdk(
        "https://example.com/web.mjs",
        {
          cacheStorage,
          fetchImpl: (async () =>
            createFakeResponse("export const MemoryFs = class {};")) as any,
          importModule: cspImport as any,
        },
      );
      expect(cspFallback).toBe(fakeSdk);
      expect(cspImport).toHaveBeenLastCalledWith("https://example.com/web.mjs");
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it("returns cached Response from loadCachedUnkernelKernel when CacheStorage is available", async () => {
    const cacheStorage = createFakeCacheStorage();
    const kernelUrl = `https://xt-ml.github.io/unkernel/assets/${UNKERNEL_RELEASE_TAG}/unkernel.wasm`;

    const res = await loadCachedUnkernelKernel(kernelUrl, {
      cacheStorage,
      fetchImpl: (async () =>
        createFakeResponse(new Uint8Array([0, 97, 115, 109]))) as any,
    });
    expect(typeof res).not.toBe("string");
    expect(new Uint8Array(await (res as Response).arrayBuffer())).toEqual(
      new Uint8Array([0, 97, 115, 109]),
    );

    const urlFallback = await loadCachedUnkernelKernel(kernelUrl, {
      cacheStorage: null,
    });
    expect(urlFallback).toBe(kernelUrl);
  });

  it("reports completeness in hasCachedUnkernelAssets, precaches + prunes stale releases, and clears cache", async () => {
    const cacheStorage = createFakeCacheStorage();
    const baseUrl = "https://xt-ml.github.io/unkernel/";
    const releaseBase = `${baseUrl}assets/${UNKERNEL_RELEASE_TAG}/`;

    // Seed a stale version entry to verify pruning
    const bucket = await cacheStorage.open(UNKERNEL_ASSET_CACHE_NAME);
    await bucket.put(
      `${baseUrl}assets/v0.1.0-old/unkernel.wasm`,
      createFakeResponse("stale"),
    );

    const urls = {
      sdk: `${releaseBase}web.mjs`,
      kernel: `${releaseBase}unkernel.wasm`,
      distro: `${releaseBase}alpine.erofs`,
    };

    expect(await hasCachedUnkernelAssets(urls, { cacheStorage })).toBe(false);

    const fetchImpl = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === urls.sdk) {
        return createFakeResponse(
          'import { Kernel } from "./_chunks/core.mjs";',
          { headers: { "content-length": "44" } },
        );
      }
      if (url === `${releaseBase}_chunks/core.mjs`) {
        return createFakeResponse("export const Kernel = class {};", {
          headers: { "content-length": "31" },
        });
      }
      if (url === urls.kernel) {
        return createFakeResponse(new Uint8Array(100), {
          headers: { "content-length": "100" },
        });
      }
      if (url === urls.distro) {
        return createFakeResponse(new Uint8Array(200), {
          headers: { "content-length": "200" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const status = await precacheUnkernelAssets(baseUrl, {
      cacheStorage,
      fetchImpl: fetchImpl as any,
    });

    expect(status).toEqual({
      supported: true,
      cached: true,
      cachedCount: 4,
      totalCount: 4,
      totalBytes: 375,
      releaseTag: UNKERNEL_RELEASE_TAG,
    });
    expect(await hasCachedUnkernelAssets(urls, { cacheStorage })).toBe(true);

    // Stale release entry must have been pruned
    const rawMap = cacheStorage.buckets.get(UNKERNEL_ASSET_CACHE_NAME);
    expect(rawMap?.has(`${baseUrl}assets/v0.1.0-old/unkernel.wasm`)).toBe(
      false,
    );

    // Clear cache resets status
    await clearUnkernelAssetCache({ cacheStorage });
    expect(await hasCachedUnkernelAssets(urls, { cacheStorage })).toBe(false);
    const clearedStatus = await getUnkernelAssetCacheStatus(baseUrl, {
      cacheStorage,
    });
    expect(clearedStatus.cached).toBe(false);
    expect(clearedStatus.cachedCount).toBe(0);
    expect(clearedStatus.totalBytes).toBe(0);
  });

  it("supports custom releaseTag and distro when precaching and pruning against the selected release tag", async () => {
    const cacheStorage = createFakeCacheStorage();
    const baseUrl = "https://xt-ml.github.io/unkernel/";
    const selectedTag = "v0.3.0-261211-8c60aa6";
    const releaseBase = `${baseUrl}assets/${selectedTag}/`;

    const fetchImpl = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${releaseBase}web.mjs`) {
        return createFakeResponse("export const Kernel = class {};", {
          headers: { "content-length": "31" },
        });
      }
      if (url === `${releaseBase}unkernel.wasm`) {
        return createFakeResponse(new Uint8Array(64), {
          headers: { "content-length": "64" },
        });
      }
      if (url === `${releaseBase}debian.erofs`) {
        return createFakeResponse(new Uint8Array(128), {
          headers: { "content-length": "128" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const status = await precacheUnkernelAssets(baseUrl, {
      cacheStorage,
      fetchImpl: fetchImpl as any,
      releaseTag: selectedTag,
      distro: "debian",
    });

    expect(status).toEqual({
      supported: true,
      cached: true,
      cachedCount: 3,
      totalCount: 3,
      totalBytes: 223,
      releaseTag: selectedTag,
    });
    expect(
      cacheStorage.buckets
        .get(UNKERNEL_ASSET_CACHE_NAME)
        ?.has(`${releaseBase}debian.erofs`),
    ).toBe(true);
  });

  it("caches compiled WebAssembly.Module and read-only distro BlockDevice, falls back on invalid wasm, and evicts on clear or URL switch", async () => {
    const cacheStorage = createFakeCacheStorage();
    const minimalWasm = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ]);
    const validKernelUrl = `https://xt-ml.github.io/unkernel/assets/${UNKERNEL_RELEASE_TAG}/unkernel.wasm`;
    const invalidKernelUrl = `https://xt-ml.github.io/unkernel/assets/v0.9.9-000000-bad/unkernel.wasm`;

    const fetchImpl = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === validKernelUrl) {
        return createFakeResponse(minimalWasm, {
          headers: { "content-type": "application/wasm" },
        });
      }
      if (url === invalidKernelUrl) {
        return createFakeResponse(new Uint8Array([0, 97, 115, 109]), {
          headers: { "content-type": "application/wasm" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    // Valid WASM compiles once and returns the exact cached WebAssembly.Module
    const mod1 = await loadCachedUnkernelKernel(validKernelUrl, {
      cacheStorage,
      fetchImpl: fetchImpl as any,
    });
    expect(mod1).toBeInstanceOf(WebAssembly.Module);
    const mod2 = await loadCachedUnkernelKernel(validKernelUrl, {
      cacheStorage,
      fetchImpl: (async () => {
        throw new Error("Should hit module cache");
      }) as any,
    });
    expect(mod2).toBe(mod1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Invalid WASM falls back to returning an unconsumed Response
    const fallbackRes = await loadCachedUnkernelKernel(invalidKernelUrl, {
      cacheStorage,
      fetchImpl: fetchImpl as any,
    });
    expect(fallbackRes).not.toBeInstanceOf(WebAssembly.Module);
    expect(
      new Uint8Array(await (fallbackRes as Response).arrayBuffer()),
    ).toEqual(new Uint8Array([0, 97, 115, 109]));

    // clearUnkernelAssetCache evicts compiled module cache
    await clearUnkernelAssetCache({ cacheStorage });
    const fetchAfterClear = jest.fn(async () =>
      createFakeResponse(minimalWasm, {
        headers: { "content-type": "application/wasm" },
      }),
    );
    const mod3 = await loadCachedUnkernelKernel(validKernelUrl, {
      cacheStorage,
      fetchImpl: fetchAfterClear as any,
    });
    expect(mod3).toBeInstanceOf(WebAssembly.Module);
    expect(fetchAfterClear).toHaveBeenCalledTimes(1);

    // Distro BlockDevice cache reuses device across calls and evicts on URL switch / clear
    const urlA = `https://xt-ml.github.io/unkernel/assets/${UNKERNEL_RELEASE_TAG}/alpine.erofs`;
    const urlB = `https://xt-ml.github.io/unkernel/assets/${UNKERNEL_RELEASE_TAG}/debian.erofs`;
    let builds = 0;
    const devA1 = await loadCachedDistroBlockDevice(urlA, async () => ({
      id: ++builds,
      size: 64,
    }));
    const devA2 = await loadCachedDistroBlockDevice(urlA, async () => ({
      id: ++builds,
      size: 64,
    }));
    expect(devA2).toBe(devA1);
    expect(builds).toBe(1);

    const devB = await loadCachedDistroBlockDevice(urlB, async () => ({
      id: ++builds,
      size: 128,
    }));
    expect(devB).not.toBe(devA1);
    expect(builds).toBe(2);

    await clearUnkernelAssetCache({ cacheStorage });
    const devB2 = await loadCachedDistroBlockDevice(urlB, async () => ({
      id: ++builds,
      size: 128,
    }));
    expect(devB2).not.toBe(devB);
    expect(builds).toBe(3);
  });
});

import { jest } from "@jest/globals";

type GroupTree = Map<string, Uint8Array>;
const groupTrees = new Map<string, GroupTree>();

function getOrCreateGroupTree(groupId: string): GroupTree {
  let tree = groupTrees.get(groupId);
  if (!tree) {
    tree = new Map();
    groupTrees.set(groupId, tree);
  }
  return tree;
}

function makeDirHandle(groupId: string, prefix = ""): any {
  const tree = getOrCreateGroupTree(groupId);
  const fullPrefix = prefix ? `${prefix}/` : "";

  return {
    kind: "directory",
    name: prefix.split("/").pop() || groupId,
    async *entries() {
      const seenDirs = new Set<string>();
      for (const key of tree.keys()) {
        if (!key.startsWith(fullPrefix)) continue;
        const rest = key.slice(fullPrefix.length);
        if (!rest) continue;
        const slash = rest.indexOf("/");
        if (slash === -1) {
          yield [
            rest,
            {
              kind: "file",
              name: rest,
              getFile: async () => ({
                arrayBuffer: async () => {
                  const bytes = tree.get(key) || new Uint8Array(0);
                  return bytes.slice().buffer;
                },
              }),
            },
          ];
        } else {
          const dirName = rest.slice(0, slash);
          if (!seenDirs.has(dirName)) {
            seenDirs.add(dirName);
            yield [dirName, makeDirHandle(groupId, `${fullPrefix}${dirName}`)];
          }
        }
      }
    },
    async getDirectoryHandle(name: string, _opts?: { create?: boolean }) {
      const subPrefix = `${fullPrefix}${name}`;
      return makeDirHandle(groupId, subPrefix);
    },
    async getFileHandle(name: string, opts?: { create?: boolean }) {
      const key = `${fullPrefix}${name}`;
      if (!tree.has(key) && !opts?.create) {
        const err = new Error(`File not found: ${key}`);
        err.name = "NotFoundError";
        throw err;
      }
      if (!tree.has(key) && opts?.create) {
        tree.set(key, new Uint8Array(0));
      }
      return {
        kind: "file",
        name,
        async getFile() {
          const bytes = tree.get(key) || new Uint8Array(0);
          return {
            async arrayBuffer() {
              return bytes.slice().buffer;
            },
          };
        },
        async createWritable() {
          return {
            async write(data: Uint8Array) {
              tree.set(key, new Uint8Array(data));
            },
            async close() {},
          };
        },
      };
    },
    async removeEntry(name: string) {
      const key = `${fullPrefix}${name}`;
      if (!tree.has(key)) {
        const err = new Error(`File not found: ${key}`);
        err.name = "NotFoundError";
        throw err;
      }
      tree.delete(key);
    },
  };
}

jest.unstable_mockModule("../storage/get-group-dir.js", () => ({
  getGroupDir: jest.fn(async (_db: any, groupId: string) =>
    makeDirHandle(groupId),
  ),
}));

const {
  ALPINE_PACKAGES_HTTP_REWRITE_CMD,
  DEBIAN_PACKAGES_HTTP_REWRITE_CMD,
  DEFAULT_ALPINE_CORS_MIRRORS,
  DEFAULT_DEBIAN_CORS_MIRRORS,
  DEFAULT_UNKERNEL_DATA_DISK_MODE,
  DEFAULT_UNKERNEL_DATA_DISK_SIZE_GIB,
  DEFAULT_UNKERNEL_MEMORY_MIB,
  UNKERNEL_LOCALHOST_DEBIAN_CORS_MIRROR,
  UnkernelWorkspaceBridge,
  checkUnkernelRuntimeSupport,
  collectNetBridgeProbeOrigins,
  createAlpinePackagesBackend,
  createMemoryBlockDevice,
  createPackagesBackend,
  createUnkernelBootOutputForwarder,
  createUnkernelVM,
  fetchDistroBlockDevice,
  getDefaultDebianCorsMirrors,
  isPrivateOrLoopbackHost,
  normalizeUnkernelDataDiskMode,
  normalizeUnkernelDataDiskSizeGiB,
  normalizeUnkernelMemoryMiB,
  normalizeUnkernelNetMode,
  normalizeUnkernelPackageMirrorUrl,
  normalizeWorkspaceRelPath,
  probeLocalWispBridgeUrl,
  resetUnkernelDataDisk,
  resolveUnkernelDataDiskSpec,
  resolveUnkernelMemoryMiB,
  resolveUnkernelNetOption,
  resolveUnkernelNetwork,
} = await import("./unkernel-vm.js");

class FakeMemoryFs {
  private files = new Map<string, Uint8Array>();
  private dirs = new Set<string>(["/"]);
  private listeners = new Set<(c: any) => void>();

  writeFile(path: string, content: string | Uint8Array) {
    const norm = path.startsWith("/") ? path : `/${path}`;
    const parts = norm.split("/").filter(Boolean);
    let cur = "";
    for (let i = 0; i < parts.length - 1; i++) {
      cur += `/${parts[i]}`;
      this.dirs.add(cur);
    }
    const bytes =
      typeof content === "string"
        ? new TextEncoder().encode(content)
        : new Uint8Array(content);
    const existed = this.files.has(norm);
    this.files.set(norm, bytes);
    for (const l of this.listeners) {
      l({ type: existed ? "write" : "create", path: norm });
    }
  }

  readFile(path: string): Uint8Array {
    const norm = path.startsWith("/") ? path : `/${path}`;
    const data = this.files.get(norm);
    if (!data) throw new Error(`ENOENT: ${norm}`);
    return data.slice();
  }

  mkdirp(path: string) {
    const parts = path.split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) {
      cur += `/${p}`;
      this.dirs.add(cur);
    }
  }

  rm(path: string, opts: { recursive?: boolean; force?: boolean } = {}) {
    const norm = path.startsWith("/") ? path : `/${path}`;
    if (this.files.delete(norm)) {
      for (const l of this.listeners) l({ type: "remove", path: norm });
      return;
    }
    if (this.dirs.has(norm)) {
      if (opts.recursive) {
        for (const k of [...this.files.keys()]) {
          if (k.startsWith(`${norm}/`)) this.files.delete(k);
        }
        for (const d of [...this.dirs]) {
          if (d === norm || d.startsWith(`${norm}/`)) this.dirs.delete(d);
        }
      } else {
        this.dirs.delete(norm);
      }
      for (const l of this.listeners) l({ type: "remove", path: norm });
      return;
    }
    if (!opts.force) throw new Error(`ENOENT: ${norm}`);
  }

  rename(fromPath: string, toPath: string) {
    const fromNorm = fromPath.startsWith("/") ? fromPath : `/${fromPath}`;
    const toNorm = toPath.startsWith("/") ? toPath : `/${toPath}`;
    const fileData = this.files.get(fromNorm);
    if (fileData !== undefined) {
      const parts = toNorm.split("/").filter(Boolean);
      let cur = "";
      for (let i = 0; i < parts.length - 1; i++) {
        cur += `/${parts[i]}`;
        this.dirs.add(cur);
      }
      this.files.delete(fromNorm);
      this.files.set(toNorm, fileData);
      for (const l of this.listeners) {
        l({ type: "rename", path: fromNorm, to: toNorm });
      }
      return;
    }
    if (this.dirs.has(fromNorm)) {
      this.dirs.delete(fromNorm);
      this.dirs.add(toNorm);
      for (const k of [...this.files.keys()]) {
        if (k.startsWith(`${fromNorm}/`)) {
          const suffix = k.slice(fromNorm.length);
          const data = this.files.get(k)!;
          this.files.delete(k);
          this.files.set(`${toNorm}${suffix}`, data);
        }
      }
      for (const d of [...this.dirs]) {
        if (d.startsWith(`${fromNorm}/`)) {
          const suffix = d.slice(fromNorm.length);
          this.dirs.delete(d);
          this.dirs.add(`${toNorm}${suffix}`);
        }
      }
      for (const l of this.listeners) {
        l({ type: "rename", path: fromNorm, to: toNorm });
      }
      return;
    }
    throw new Error(`ENOENT: ${fromNorm}`);
  }

  list(path = "/"): string[] {
    const norm = path === "/" ? "/" : path.replace(/\/+$/, "");
    const prefix = norm === "/" ? "/" : `${norm}/`;
    const names = new Set<string>();
    for (const k of this.files.keys()) {
      if (k.startsWith(prefix)) {
        const rest = k.slice(prefix.length);
        if (rest && !rest.includes("/")) names.add(rest);
      }
    }
    for (const d of this.dirs) {
      if (d !== norm && d.startsWith(prefix)) {
        const rest = d.slice(prefix.length);
        if (rest && !rest.includes("/")) names.add(rest);
      }
    }
    return [...names];
  }

  stat(path: string) {
    const norm = path.startsWith("/") ? path : `/${path}`;
    const f = this.files.get(norm);
    if (f) return { type: "file" as const, size: f.length };
    if (this.dirs.has(norm)) return { type: "dir" as const };
    return undefined;
  }

  exists(path: string) {
    return this.stat(path) !== undefined;
  }

  onChange(listener: (c: any) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

const jspiGlobals = () => ({
  instantiate: WebAssembly.instantiate,
  Suspending: function Suspending() {},
  promising: function promising() {},
});

describe("unkernel-vm", () => {
  const originalSuspending = (WebAssembly as any).Suspending;
  const originalPromising = (WebAssembly as any).promising;

  beforeEach(() => {
    groupTrees.clear();
    (WebAssembly as any).Suspending = function Suspending() {};
    (WebAssembly as any).promising = function promising() {};
  });

  afterEach(() => {
    (WebAssembly as any).Suspending = originalSuspending;
    (WebAssembly as any).promising = originalPromising;
  });

  describe("JSPI support checks", () => {
    it("detects missing JSPI primitives deterministically", () => {
      expect(checkUnkernelRuntimeSupport(undefined).supported).toBe(false);
      expect(
        checkUnkernelRuntimeSupport({ instantiate: jest.fn() }),
      ).toMatchObject({
        supported: false,
        reason: expect.stringContaining("WebAssembly JSPI"),
      });
      expect(checkUnkernelRuntimeSupport(jspiGlobals()).supported).toBe(true);
    });

    it("fails fast before loading SDK when JSPI is unavailable", async () => {
      delete (WebAssembly as any).Suspending;
      const loadSdk = jest.fn<any>();
      await expect(createUnkernelVM({ loadSdk })).rejects.toThrow(
        /WebAssembly JSPI/,
      );
      expect(loadSdk).not.toHaveBeenCalled();
    });
  });

  describe("networking policy", () => {
    it("enforces default-deny when Internet Access is disabled", () => {
      const wispBackend = jest.fn(() => ({ kind: "wisp" }));
      expect(
        resolveUnkernelNetOption({
          allowFullInternetAccess: false,
          wispUrl: "wss://wisp.example/",
          sdk: { wispBackend },
        }),
      ).toBeUndefined();
      expect(wispBackend).not.toHaveBeenCalled();
    });

    it("blocks private and loopback Wisp proxy hosts", () => {
      expect(isPrivateOrLoopbackHost("localhost")).toBe(true);
      expect(isPrivateOrLoopbackHost("127.0.0.1")).toBe(true);
      expect(isPrivateOrLoopbackHost("10.0.0.5")).toBe(true);
      expect(isPrivateOrLoopbackHost("172.16.0.1")).toBe(true);
      expect(isPrivateOrLoopbackHost("192.168.1.10")).toBe(true);
      expect(isPrivateOrLoopbackHost("169.254.169.254")).toBe(true);
      expect(isPrivateOrLoopbackHost("::1")).toBe(true);
      expect(isPrivateOrLoopbackHost("fc00::1")).toBe(true);
      expect(isPrivateOrLoopbackHost("fe80::1")).toBe(true);
      expect(isPrivateOrLoopbackHost("wisp.example")).toBe(false);

      const wispBackend = jest.fn(() => ({ kind: "wisp" }));
      expect(() =>
        resolveUnkernelNetOption({
          allowFullInternetAccess: true,
          wispUrl: "ws://127.0.0.1:8080/",
          sdk: { wispBackend },
        }),
      ).toThrow(/private\/loopback/);

      expect(
        resolveUnkernelNetOption({
          allowFullInternetAccess: true,
          wispUrl: "wss://wisp.example/",
          sdk: { wispBackend },
        }),
      ).toEqual({ kind: "wisp" });
    });

    it("permits loopback Wisp URLs only when allowLoopbackProxy is true", () => {
      const wispBackend = jest.fn((url: string) => ({ kind: "wisp", url }));
      expect(
        resolveUnkernelNetOption({
          allowFullInternetAccess: true,
          wispUrl: "ws://127.0.0.1:8888/ws/wisp",
          allowLoopbackProxy: true,
          sdk: { wispBackend },
        }),
      ).toEqual({ kind: "wisp", url: "ws://127.0.0.1:8888/ws/wisp" });

      expect(() =>
        resolveUnkernelNetOption({
          allowFullInternetAccess: true,
          wispUrl: "ws://10.0.0.5:8888/ws/wisp",
          allowLoopbackProxy: true,
          sdk: { wispBackend },
        }),
      ).toThrow(/private\/loopback/);
    });

    it("resolves auto, wisp, gateway, packages, and off modes cleanly", async () => {
      expect(normalizeUnkernelNetMode("gateway")).toBe("gateway");
      expect(normalizeUnkernelNetMode("unknown")).toBe("auto");

      const wispBackend = jest.fn((url: string) => ({ kind: "wisp", url }));
      const fetchRoutes = jest.fn(
        (inner: unknown, routes: Record<string, unknown>) => ({
          kind: "fetchRoutes",
          inner,
          routes,
        }),
      );
      const sdk = { wispBackend, fetchRoutes };

      // off -> offline even when allowFullInternetAccess is true
      await expect(
        resolveUnkernelNetwork({
          allowFullInternetAccess: true,
          netMode: "off",
          wispUrl: "wss://wisp.example/",
          sdk,
        }),
      ).resolves.toEqual({
        net: undefined,
        mode: "offline",
        needsAlpineHttpRepos: false,
        needsPackagesHttpRepos: false,
      });

      // auto prefers explicit wispUrl, then explicit gatewayUrl
      await expect(
        resolveUnkernelNetwork({
          allowFullInternetAccess: true,
          netMode: "auto",
          wispUrl: "wss://wisp.example/",
          gatewayUrl: "wss://gw.example/",
          sdk,
        }),
      ).resolves.toMatchObject({
        mode: "wisp",
        needsAlpineHttpRepos: false,
        net: { kind: "wisp", url: "wss://wisp.example/" },
      });

      await expect(
        resolveUnkernelNetwork({
          allowFullInternetAccess: true,
          netMode: "auto",
          gatewayUrl: "ws://127.0.0.1:8888/ws/gateway",
          allowLoopbackProxy: true,
          sdk,
        }),
      ).resolves.toMatchObject({
        mode: "gateway",
        needsAlpineHttpRepos: false,
      });

      // auto probes local server: gateway preferred over wisp
      const probedGateway = await resolveUnkernelNetwork({
        allowFullInternetAccess: true,
        netMode: "auto",
        assetBaseUrl: "http://localhost:8888",
        allowLoopbackProxy: true,
        probeNetCapabilities: async () => ({
          gateway: true,
          wisp: true,
          gatewayPath: "/ws/gateway",
          wispPath: "/ws/wisp",
        }),
        sdk,
      });
      expect(probedGateway.mode).toBe("gateway");

      // auto falls back to wisp when only wisp capability exists
      const probedWisp = await resolveUnkernelNetwork({
        allowFullInternetAccess: true,
        netMode: "auto",
        assetBaseUrl: "https://host.example",
        probeNetCapabilities: async () => ({
          gateway: false,
          wisp: true,
          wispPath: "/ws/wisp",
        }),
        sdk,
      });
      expect(probedWisp).toMatchObject({
        mode: "wisp",
        net: { kind: "wisp", url: "wss://host.example/ws/wisp" },
      });

      // auto falls back to zero-server Alpine/Debian packages when no server capabilities exist
      const pkgFallback = await resolveUnkernelNetwork({
        allowFullInternetAccess: true,
        netMode: "auto",
        assetBaseUrl: "https://static.example",
        probeNetCapabilities: async () => null,
        sdk,
      });
      expect(pkgFallback.mode).toBe("packages");
      expect(pkgFallback.needsAlpineHttpRepos).toBe(true);
      expect(pkgFallback.needsPackagesHttpRepos).toBe(true);
      expect(fetchRoutes).toHaveBeenCalled();

      // explicit wisp / gateway modes respect probed endpoints or stay offline
      await expect(
        resolveUnkernelNetwork({
          allowFullInternetAccess: true,
          netMode: "wisp",
          assetBaseUrl: "http://localhost:8888",
          probeNetCapabilities: async () => null,
          sdk,
        }),
      ).resolves.toEqual({
        net: undefined,
        mode: "offline",
        needsAlpineHttpRepos: false,
        needsPackagesHttpRepos: false,
      });

      await expect(
        resolveUnkernelNetwork({
          allowFullInternetAccess: true,
          netMode: "gateway",
          assetBaseUrl: "http://localhost:8888",
          probeNetCapabilities: async () => ({ gateway: true }),
          sdk,
        }),
      ).resolves.toMatchObject({
        mode: "gateway",
        needsAlpineHttpRepos: false,
      });
    });

    it("probes serverBaseUrl and localhost fallback even when assetBaseUrl is a static GitHub Pages host", async () => {
      const wispBackend = jest.fn((url: string) => ({ kind: "wisp", url }));
      const sdk = { wispBackend };

      expect(
        collectNetBridgeProbeOrigins({
          serverBaseUrl: "http://localhost:8888/files",
          assetBaseUrl: "https://xt-ml.github.io/unkernel/",
        }),
      ).toEqual(["http://localhost:8888", "https://xt-ml.github.io"]);

      expect(
        collectNetBridgeProbeOrigins({
          serverBaseUrl: "https://xt-ml.github.io/shadow-claw/",
          assetBaseUrl: "https://xt-ml.github.io/unkernel/",
        }),
      ).toEqual(["https://xt-ml.github.io", "http://localhost:8888"]);

      // 1. serverBaseUrl answers gateway/wisp while assetBaseUrl is static
      const probedOrder: string[] = [];
      const gwFromServer = await resolveUnkernelNetwork({
        allowFullInternetAccess: true,
        netMode: "gateway",
        serverBaseUrl: "http://localhost:8888",
        assetBaseUrl: "https://xt-ml.github.io/unkernel/",
        probeNetCapabilities: async (origin) => {
          probedOrder.push(origin);
          if (origin === "http://localhost:8888") {
            return {
              gateway: true,
              wisp: true,
              gatewayPath: "/ws/gateway",
              wispPath: "/ws/wisp",
            };
          }
          return null;
        },
        sdk,
      });
      expect(probedOrder).toEqual(["http://localhost:8888"]);
      expect(gwFromServer.mode).toBe("gateway");

      const wispOrder: string[] = [];
      const wispFromServer = await resolveUnkernelNetwork({
        allowFullInternetAccess: true,
        netMode: "wisp",
        serverBaseUrl: "http://localhost:8888",
        assetBaseUrl: "https://xt-ml.github.io/unkernel/",
        probeNetCapabilities: async (origin) => {
          wispOrder.push(origin);
          if (origin === "http://localhost:8888") {
            return { gateway: true, wisp: true, wispPath: "/ws/wisp" };
          }
          return null;
        },
        sdk,
      });
      expect(wispOrder).toEqual(["http://localhost:8888"]);
      expect(wispFromServer).toMatchObject({
        mode: "wisp",
        net: { kind: "wisp", url: "ws://localhost:8888/ws/wisp" },
      });

      // 2. Static serverBaseUrl returns null -> falls back to http://localhost:8888
      const fallbackOrder: string[] = [];
      const gwFromLocalFallback = await resolveUnkernelNetwork({
        allowFullInternetAccess: true,
        netMode: "gateway",
        serverBaseUrl: "https://xt-ml.github.io",
        assetBaseUrl: "https://xt-ml.github.io/unkernel/",
        probeNetCapabilities: async (origin) => {
          fallbackOrder.push(origin);
          if (origin === "http://localhost:8888") {
            return { gateway: true, gatewayPath: "/ws/gateway" };
          }
          return null;
        },
        sdk,
      });
      expect(fallbackOrder).toEqual([
        "https://xt-ml.github.io",
        "http://localhost:8888",
      ]);
      expect(gwFromLocalFallback.mode).toBe("gateway");
    });

    it("defaultProbeNetCapabilities sets targetAddressSpace loopback and ignores non-capability JSON", async () => {
      const originalFetch = globalThis.fetch;
      const calls: Array<{ url: string; init: any }> = [];

      try {
        globalThis.fetch = jest.fn<any>(async (url: string, init: any) => {
          calls.push({ url, init });
          if (url === "https://static.example/api/vm/net-capabilities") {
            // Simulate SPA/mock returning empty JSON without wisp/gateway booleans
            return { ok: true, status: 200, json: async () => ({}) };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              wisp: true,
              gateway: false,
              wispPath: "/ws/wisp",
            }),
          };
        }) as any;

        const wispBackend = jest.fn((url: string) => ({ kind: "wisp", url }));
        const resolved = await resolveUnkernelNetwork({
          allowFullInternetAccess: true,
          netMode: "wisp",
          serverBaseUrl: "https://static.example",
          assetBaseUrl: "https://static.example/unkernel/",
          sdk: { wispBackend },
        });

        expect(calls).toHaveLength(2);
        expect(calls[0]!.url).toBe(
          "https://static.example/api/vm/net-capabilities",
        );
        expect(calls[1]!.url).toBe(
          "http://localhost:8888/api/vm/net-capabilities",
        );
        expect(calls[1]!.init.targetAddressSpace).toBe("loopback");
        expect(resolved).toMatchObject({
          mode: "wisp",
          net: { kind: "wisp", url: "ws://localhost:8888/ws/wisp" },
        });
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("probeLocalWispBridgeUrl returns wisp:// or wisps:// when available and null otherwise", async () => {
      expect(
        await probeLocalWispBridgeUrl({
          serverBaseUrl: "http://localhost:8888",
          probeNetCapabilities: async () => ({
            wisp: true,
            wispPath: "/ws/wisp",
          }),
        }),
      ).toBe("wisp://localhost:8888/ws/wisp");

      expect(
        await probeLocalWispBridgeUrl({
          serverBaseUrl: "https://hub.example",
          probeNetCapabilities: async (origin) =>
            origin === "https://hub.example"
              ? { wisp: true, wispPath: "/ws/wisp" }
              : null,
        }),
      ).toBe("wisps://hub.example/ws/wisp");

      expect(
        await probeLocalWispBridgeUrl({
          serverBaseUrl: "https://static.example",
          probeNetCapabilities: async () => ({ wisp: false, gateway: true }),
        }),
      ).toBeNull();
    });

    it("createPackagesBackend validates paths, supports Alpine/Debian routes, and rewrites Alpine repos on boot", async () => {
      const fetchMock = jest.fn<any>(async (url: string) => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        url,
      }));
      let capturedRoutes: Record<string, (req: Request) => Promise<Response>> =
        {};
      const execMock = jest.fn<any>(async () => ({
        stdout: "",
        stderr: "",
        exitCode: 0,
        signal: null,
      }));
      const sdk = {
        MemoryFs: FakeMemoryFs as any,
        fetchRoutes: jest.fn((_inner: unknown, routes: Record<string, any>) => {
          capturedRoutes = routes;
          return { kind: "fetchRoutes" };
        }),
        createKernel: jest.fn(async () => ({
          exited: new Promise(() => {}),
          exec: execMock,
          spawn: jest.fn(),
          stop: jest.fn(),
        })),
      };

      createPackagesBackend(sdk, {
        fetchImpl: fetchMock,
        origin: "https://xt-ml.github.io",
        alpineStartIndex: 0,
        debianStartIndex: 0,
      });
      const alpineHandler = capturedRoutes["dl-cdn.alpinelinux.org"];
      const debianHandler = capturedRoutes["deb.debian.org"];
      const securityHandler = capturedRoutes["security.debian.org"];
      expect(alpineHandler).toBeDefined();
      expect(debianHandler).toBeDefined();
      expect(securityHandler).toBeDefined();

      const badRes = await alpineHandler!(
        new Request("http://dl-cdn.alpinelinux.org/etc/passwd"),
      );
      expect(badRes.status).toBe(404);

      const encodedRes = await alpineHandler!(
        new Request("http://dl-cdn.alpinelinux.org/alpine/%2fetc/passwd"),
      );
      expect(encodedRes.status).toBe(404);

      await alpineHandler!(
        new Request(
          "http://dl-cdn.alpinelinux.org/alpine/v3.24/main/aarch64/APKINDEX.tar.gz",
        ),
      );
      expect(fetchMock).toHaveBeenCalledWith(
        `${DEFAULT_ALPINE_CORS_MIRRORS[0]}/alpine/v3.24/main/aarch64/APKINDEX.tar.gz`,
        expect.objectContaining({
          method: "GET",
          credentials: "omit",
          redirect: "error",
        }),
      );

      expect(
        (await debianHandler!(new Request("http://deb.debian.org/etc/passwd")))
          .status,
      ).toBe(404);
      expect(
        (
          await debianHandler!(
            new Request("http://deb.debian.org/debian/%2fetc/passwd"),
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await securityHandler!(
            new Request(
              "http://security.debian.org/debian/dists/trixie/InRelease",
            ),
          )
        ).status,
      ).toBe(404);

      await debianHandler!(
        new Request("http://deb.debian.org/debian/dists/trixie/InRelease"),
      );
      expect(fetchMock).toHaveBeenLastCalledWith(
        `${DEFAULT_DEBIAN_CORS_MIRRORS[0]}/debian/dists/trixie/InRelease`,
        expect.objectContaining({
          method: "GET",
          credentials: "omit",
          redirect: "error",
        }),
      );

      await securityHandler!(
        new Request(
          "http://security.debian.org/debian-security/dists/trixie-security/InRelease",
        ),
      );
      expect(fetchMock).toHaveBeenLastCalledWith(
        `${DEFAULT_DEBIAN_CORS_MIRRORS[0]}/debian-security/dists/trixie-security/InRelease`,
        expect.objectContaining({
          method: "GET",
          credentials: "omit",
          redirect: "error",
        }),
      );

      // Backward-compatible wrapper still registers Alpine + Debian routes
      createAlpinePackagesBackend(sdk, fetchMock);
      expect(capturedRoutes["dl-cdn.alpinelinux.org"]).toBeDefined();
      expect(capturedRoutes["deb.debian.org"]).toBeDefined();

      const vm = await createUnkernelVM({
        allowFullInternetAccess: true,
        netMode: "packages",
        loadDistro: async () => new Uint8Array(64),
        loadSdk: async () => sdk as any,
      });

      expect(vm.getNetworkMode?.()).toBe("packages");
      expect(execMock).toHaveBeenCalledWith(
        "/bin/sh",
        ["-c", ALPINE_PACKAGES_HTTP_REWRITE_CMD],
        expect.objectContaining({ cwd: "/home/user" }),
      );
    });

    it("uses cached APKs while falling back upstream for uncached indexes", async () => {
      const routes: Record<string, (req: Request) => Promise<Response>>[] = [];
      const calledUrls: string[] = [];
      const fetchImpl = jest.fn<any>(async (url: string) => {
        calledUrls.push(url);
        if (
          url.startsWith("https://pages.example") &&
          url.endsWith("APKINDEX.tar.gz")
        ) {
          return new Response("index not cached", { status: 404 });
        }
        return new Response("asset available", { status: 200 });
      });
      const sdk = {
        fetchRoutes: jest.fn(
          (_inner: unknown, handlers: Record<string, any>) => {
            routes.push(handlers);
            return { kind: "fetchRoutes" };
          },
        ),
      };

      createPackagesBackend(sdk, {
        fetchImpl,
        alpineMirrors: [
          "https://custom-alpine.example",
          DEFAULT_ALPINE_CORS_MIRRORS[0]!,
        ],
        alpineCacheMirror: "https://pages.example/xeyes-assets",
        alpineStartIndex: 0,
      });

      const indexResponse = await routes[0]!["dl-cdn.alpinelinux.org"]!(
        new Request(
          "http://dl-cdn.alpinelinux.org/alpine/v3.25/main/aarch64/APKINDEX.tar.gz",
        ),
      );
      const response = await routes[0]!["dl-cdn.alpinelinux.org"]!(
        new Request(
          "http://dl-cdn.alpinelinux.org/alpine/v3.25/main/aarch64/xeyes.apk",
        ),
      );
      const secondResponse = await routes[0]!["dl-cdn.alpinelinux.org"]!(
        new Request(
          "http://dl-cdn.alpinelinux.org/alpine/v3.25/main/aarch64/libxau.apk",
        ),
      );

      expect(indexResponse.status).toBe(200);
      expect(response.status).toBe(200);
      expect(secondResponse.status).toBe(200);
      expect(calledUrls).toEqual([
        "https://pages.example/xeyes-assets/alpine/v3.25/main/aarch64/APKINDEX.tar.gz",
        "https://custom-alpine.example/alpine/v3.25/main/aarch64/APKINDEX.tar.gz",
        "https://pages.example/xeyes-assets/alpine/v3.25/main/aarch64/xeyes.apk",
        "https://pages.example/xeyes-assets/alpine/v3.25/main/aarch64/libxau.apk",
      ]);
    });

    it("does not request the APK cache for non-aarch64 Alpine paths", async () => {
      const routes: Record<string, (req: Request) => Promise<Response>>[] = [];
      const calledUrls: string[] = [];
      const sdk = {
        fetchRoutes: jest.fn(
          (_inner: unknown, handlers: Record<string, any>) => {
            routes.push(handlers);
            return { kind: "fetchRoutes" };
          },
        ),
      };

      createPackagesBackend(sdk, {
        fetchImpl: jest.fn<any>(async (url: string) => {
          calledUrls.push(url);
          return new Response("upstream", { status: 200 });
        }),
        alpineMirrors: ["https://custom-alpine.example"],
        alpineCacheMirror: "https://pages.example/xeyes-assets",
        alpineStartIndex: 0,
      });

      const response = await routes[0]!["dl-cdn.alpinelinux.org"]!(
        new Request(
          "http://dl-cdn.alpinelinux.org/alpine/v3.25/main/x86_64/xeyes.apk",
        ),
      );

      expect(response.status).toBe(200);
      expect(calledUrls).toEqual([
        "https://custom-alpine.example/alpine/v3.25/main/x86_64/xeyes.apk",
      ]);

      calledUrls.length = 0;
      const debianResponse = await routes[0]!["deb.debian.org"]!(
        new Request("http://deb.debian.org/debian/dists/trixie/InRelease"),
      );
      expect(debianResponse.status).toBe(200);
      expect(
        calledUrls.some((url) => url.startsWith("https://pages.example")),
      ).toBe(false);
    });

    it.each(["429", "503", "network"] as const)(
      "falls back after an APK cache %s failure and skips it for the rest of the session",
      async (failure) => {
        const routes: Record<string, (req: Request) => Promise<Response>>[] =
          [];
        const calledUrls: string[] = [];
        const sdk = {
          fetchRoutes: jest.fn(
            (_inner: unknown, handlers: Record<string, any>) => {
              routes.push(handlers);
              return { kind: "fetchRoutes" };
            },
          ),
        };

        createPackagesBackend(sdk, {
          fetchImpl: jest.fn<any>(async (url: string) => {
            calledUrls.push(url);
            if (url.startsWith("https://pages.example")) {
              if (failure === "network") {
                throw new TypeError("Failed to fetch");
              }
              return new Response("cache unavailable", {
                status: Number(failure),
              });
            }
            return new Response("upstream", { status: 200 });
          }),
          alpineMirrors: ["https://custom-alpine.example"],
          alpineCacheMirror: "https://pages.example/xeyes-assets",
          alpineStartIndex: 0,
        });

        const handler = routes[0]!["dl-cdn.alpinelinux.org"]!;
        for (const packageName of ["xeyes", "libxau"]) {
          const response = await handler(
            new Request(
              `http://dl-cdn.alpinelinux.org/alpine/v3.25/main/aarch64/${packageName}.apk`,
            ),
          );
          expect(response.status).toBe(200);
        }

        expect(calledUrls).toEqual([
          "https://pages.example/xeyes-assets/alpine/v3.25/main/aarch64/xeyes.apk",
          "https://custom-alpine.example/alpine/v3.25/main/aarch64/xeyes.apk",
          "https://custom-alpine.example/alpine/v3.25/main/aarch64/libxau.apk",
        ]);
      },
    );

    it("returns the last upstream failure when the cache misses and all mirrors fail", async () => {
      const routes: Record<string, (req: Request) => Promise<Response>>[] = [];
      const calledUrls: string[] = [];
      const sdk = {
        fetchRoutes: jest.fn(
          (_inner: unknown, handlers: Record<string, any>) => {
            routes.push(handlers);
            return { kind: "fetchRoutes" };
          },
        ),
      };

      createPackagesBackend(sdk, {
        fetchImpl: jest.fn<any>(async (url: string) => {
          calledUrls.push(url);
          if (url.startsWith("https://pages.example")) {
            return new Response("not cached", { status: 404 });
          }
          return new Response("upstream unavailable", { status: 503 });
        }),
        alpineMirrors: [
          "https://custom-alpine.example",
          "https://secondary-alpine.example",
        ],
        alpineCacheMirror: "https://pages.example/xeyes-assets",
        alpineStartIndex: 0,
      });

      const response = await routes[0]!["dl-cdn.alpinelinux.org"]!(
        new Request(
          "http://dl-cdn.alpinelinux.org/alpine/v3.25/main/aarch64/xeyes.apk",
        ),
      );

      expect(response.status).toBe(503);
      expect(calledUrls).toEqual([
        "https://pages.example/xeyes-assets/alpine/v3.25/main/aarch64/xeyes.apk",
        "https://custom-alpine.example/alpine/v3.25/main/aarch64/xeyes.apk",
        "https://secondary-alpine.example/alpine/v3.25/main/aarch64/xeyes.apk",
      ]);
    });

    it("rotates mirrors round-robin across sessions while staying sticky within a session and failing over cleanly", async () => {
      const makeSdk = (
        routesOut: Record<string, (req: Request) => Promise<Response>>[],
      ) => ({
        fetchRoutes: jest.fn((_inner: unknown, routes: Record<string, any>) => {
          routesOut.push(routes);
          return { kind: "fetchRoutes" };
        }),
      });

      // 1. Round-robin across sessions + per-session stickiness
      const routesPerSession: Record<
        string,
        (req: Request) => Promise<Response>
      >[] = [];
      const calledUrls: string[] = [];
      const okFetch = jest.fn<any>(async (url: string) => {
        calledUrls.push(url);
        return new Response("ok", { status: 200 });
      });

      createPackagesBackend(makeSdk(routesPerSession), {
        fetchImpl: okFetch,
        origin: "https://xt-ml.github.io",
      });
      createPackagesBackend(makeSdk(routesPerSession), {
        fetchImpl: okFetch,
        origin: "https://xt-ml.github.io",
      });

      await routesPerSession[0]!["deb.debian.org"]!(
        new Request("http://deb.debian.org/debian/dists/trixie/InRelease"),
      );
      await routesPerSession[0]!["deb.debian.org"]!(
        new Request(
          "http://deb.debian.org/debian/dists/trixie/main/binary-arm64/Packages.xz",
        ),
      );
      await routesPerSession[1]!["deb.debian.org"]!(
        new Request("http://deb.debian.org/debian/dists/trixie/InRelease"),
      );

      // Session 0 stays sticky to the same mirror for InRelease + Packages.xz
      const host0a = new URL(calledUrls[0]!).origin;
      const host0b = new URL(calledUrls[1]!).origin;
      const host1 = new URL(calledUrls[2]!).origin;
      expect(host0a).toBe(host0b);
      expect(host1).not.toBe(host0a);

      // 2. Failover on 503 / 403 / network throw promotes fallback on 200,
      //    but does NOT promote when fallback returns 404 (e.g., CORS-less 404 on primary)
      const failoverRoutes: Record<
        string,
        (req: Request) => Promise<Response>
      >[] = [];
      const failoverCalls: string[] = [];
      let primaryBehavior: "throw" | "503" | "200" = "throw";
      let secondaryStatus = 404;

      const failoverFetch = jest.fn<any>(async (url: string) => {
        failoverCalls.push(url);
        if (url.startsWith("https://mirror-a.example")) {
          if (primaryBehavior === "throw") {
            throw new TypeError("Failed to fetch");
          }
          if (primaryBehavior === "503") {
            return new Response("busy", { status: 503 });
          }
          return new Response("from-a", { status: 200 });
        }
        return new Response("from-b", { status: secondaryStatus });
      });

      createPackagesBackend(makeSdk(failoverRoutes), {
        fetchImpl: failoverFetch,
        debianMirrors: ["https://mirror-a.example", "https://mirror-b.example"],
        debianStartIndex: 0,
      });

      // Active mirror A throws (e.g. CORS-blocked 404) -> fallback B returns 404 -> A stays active
      const res404 = await failoverRoutes[0]!["deb.debian.org"]!(
        new Request(
          "http://deb.debian.org/debian/dists/trixie/main/i18n/Translation-en.bz2",
        ),
      );
      expect(res404.status).toBe(404);
      expect(failoverCalls).toEqual([
        "https://mirror-a.example/debian/dists/trixie/main/i18n/Translation-en.bz2",
        "https://mirror-b.example/debian/dists/trixie/main/i18n/Translation-en.bz2",
      ]);

      primaryBehavior = "200";
      failoverCalls.length = 0;
      const resStillA = await failoverRoutes[0]!["deb.debian.org"]!(
        new Request("http://deb.debian.org/debian/dists/trixie/InRelease"),
      );
      expect(await resStillA.text()).toBe("from-a");
      expect(failoverCalls).toEqual([
        "https://mirror-a.example/debian/dists/trixie/InRelease",
      ]);

      // Normal 404 on active mirror does NOT fail over
      const noFailoverRoutes: Record<
        string,
        (req: Request) => Promise<Response>
      >[] = [];
      const noFailoverFetch = jest.fn<any>(
        async () => new Response("missing", { status: 404 }),
      );
      createPackagesBackend(makeSdk(noFailoverRoutes), {
        fetchImpl: noFailoverFetch,
        debianMirrors: ["https://mirror-a.example", "https://mirror-b.example"],
        debianStartIndex: 0,
      });
      const direct404 = await noFailoverRoutes[0]!["deb.debian.org"]!(
        new Request("http://deb.debian.org/debian/dists/trixie/missing"),
      );
      expect(direct404.status).toBe(404);
      expect(noFailoverFetch).toHaveBeenCalledTimes(1);

      // 503 on active mirror fails over to B (200) and promotes B as sticky
      primaryBehavior = "503";
      secondaryStatus = 200;
      failoverCalls.length = 0;
      const promotedRes = await failoverRoutes[0]!["deb.debian.org"]!(
        new Request("http://deb.debian.org/debian/dists/trixie/InRelease"),
      );
      expect(await promotedRes.text()).toBe("from-b");
      await failoverRoutes[0]!["deb.debian.org"]!(
        new Request("http://deb.debian.org/debian/dists/trixie/Packages.xz"),
      );
      expect(failoverCalls).toEqual([
        "https://mirror-a.example/debian/dists/trixie/InRelease",
        "https://mirror-b.example/debian/dists/trixie/InRelease",
        "https://mirror-b.example/debian/dists/trixie/Packages.xz",
      ]);

      // Range request preflight failure falls back to simple GET on the same mirror
      const rangeRoutes: Record<string, (req: Request) => Promise<Response>>[] =
        [];
      const rangeCalls: Array<{ url: string; hasRange: boolean }> = [];
      const rangeFetch = jest.fn<any>(
        async (url: string, init?: RequestInit) => {
          const hasRange = Boolean(
            init?.headers &&
            "Range" in (init.headers as Record<string, string>),
          );
          rangeCalls.push({ url, hasRange });
          if (hasRange) {
            throw new TypeError("CORS preflight failed");
          }
          return new Response("full", { status: 200 });
        },
      );
      createPackagesBackend(makeSdk(rangeRoutes), {
        fetchImpl: rangeFetch,
        alpineMirrors: ["https://mirror-a.example", "https://mirror-b.example"],
        alpineStartIndex: 0,
      });
      const rangeReq = new Request(
        "http://dl-cdn.alpinelinux.org/alpine/v3.24/main/aarch64/busybox.apk",
      );
      const fakeRangeHeaders = new Map([["range", "bytes=0-100"]]);
      Object.defineProperty(rangeReq, "headers", {
        value: {
          get: (k: string) => fakeRangeHeaders.get(k.toLowerCase()) ?? null,
          has: (k: string) => fakeRangeHeaders.has(k.toLowerCase()),
        },
      });
      const rangeRes =
        await rangeRoutes[0]!["dl-cdn.alpinelinux.org"]!(rangeReq);
      expect(await rangeRes.text()).toBe("full");
      expect(rangeCalls).toEqual([
        {
          url: "https://mirror-a.example/alpine/v3.24/main/aarch64/busybox.apk",
          hasRange: true,
        },
        {
          url: "https://mirror-a.example/alpine/v3.24/main/aarch64/busybox.apk",
          hasRange: false,
        },
      ]);
    });

    it("getDefaultDebianCorsMirrors includes mirror.unkernel.dev only for localhost and unkernel.dev origins", () => {
      expect(getDefaultDebianCorsMirrors("http://localhost:8888")).toEqual([
        UNKERNEL_LOCALHOST_DEBIAN_CORS_MIRROR,
        ...DEFAULT_DEBIAN_CORS_MIRRORS,
      ]);
      expect(getDefaultDebianCorsMirrors("https://lab.unkernel.dev")).toEqual([
        UNKERNEL_LOCALHOST_DEBIAN_CORS_MIRROR,
        ...DEFAULT_DEBIAN_CORS_MIRRORS,
      ]);
      expect(getDefaultDebianCorsMirrors("https://xt-ml.github.io")).toEqual([
        ...DEFAULT_DEBIAN_CORS_MIRRORS,
      ]);
      expect(getDefaultDebianCorsMirrors("http://127.0.0.1:8888")).toEqual([
        ...DEFAULT_DEBIAN_CORS_MIRRORS,
      ]);
      expect(getDefaultDebianCorsMirrors("null")).toEqual([
        ...DEFAULT_DEBIAN_CORS_MIRRORS,
      ]);
    });

    it("DEBIAN_PACKAGES_HTTP_REWRITE_CMD leaves stock http:// sources untouched and rewrites https://deb.debian.org entries idempotently", async () => {
      const { execFileSync } = await import("node:child_process");
      const fs = await import("node:fs");
      const os = await import("node:os");
      const path = await import("node:path");

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sc-apt-rewrite-"));
      try {
        const binDir = path.join(tmpDir, "bin");
        fs.mkdirSync(binDir);
        const fakeSudo = path.join(binDir, "sudo");
        fs.writeFileSync(
          fakeSudo,
          `#!/bin/sh\n[ "$1" = "-n" ] && shift\nexec "$@"\n`,
          { mode: 0o755 },
        );

        const sourcesList = path.join(tmpDir, "sources.list");
        const sourcesDir = path.join(tmpDir, "sources.list.d");
        fs.mkdirSync(sourcesDir);
        const deb822File = path.join(sourcesDir, "debian.sources");

        const runScript = () =>
          execFileSync("/bin/sh", ["-c", DEBIAN_PACKAGES_HTTP_REWRITE_CMD], {
            env: {
              ...process.env,
              PATH: `${binDir}:${process.env.PATH || "/usr/bin:/bin"}`,
              DEBIAN_SOURCES_LIST_FILE: sourcesList,
              DEBIAN_SOURCES_DIR: sourcesDir,
            },
            encoding: "utf8",
          });

        // Stock http:// entries are a no-op
        const stockContent =
          "deb http://deb.debian.org/debian trixie main\ndeb http://deb.debian.org/debian-security trixie-security main\n";
        fs.writeFileSync(sourcesList, stockContent);
        expect(runScript()).toBe("");
        expect(fs.readFileSync(sourcesList, "utf8")).toBe(stockContent);

        // HTTPS stock entries in both .list and .sources are rewritten to http:// while custom mirrors are preserved
        fs.writeFileSync(
          sourcesList,
          "deb https://deb.debian.org/debian trixie main\ndeb https://custom.example/debian trixie main\n",
        );
        fs.writeFileSync(
          deb822File,
          "Types: deb\nURIs: https://deb.debian.org/debian https://security.debian.org/debian-security\nSuites: trixie\n",
        );

        const firstOut = runScript();
        expect(firstOut).toContain("changed");
        expect(fs.readFileSync(sourcesList, "utf8")).toBe(
          "deb http://deb.debian.org/debian trixie main\ndeb https://custom.example/debian trixie main\n",
        );
        expect(fs.readFileSync(deb822File, "utf8")).toBe(
          "Types: deb\nURIs: http://deb.debian.org/debian http://security.debian.org/debian-security\nSuites: trixie\n",
        );

        // Idempotent on second run
        expect(runScript()).toBe("");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it("normalizeUnkernelPackageMirrorUrl normalizes valid mirrors, strips repo suffixes, and rejects invalid URLs", () => {
      expect(
        normalizeUnkernelPackageMirrorUrl(
          " https://repo.c48.uk/alpine/ ",
          "alpine",
        ),
      ).toBe("https://repo.c48.uk");
      expect(
        normalizeUnkernelPackageMirrorUrl(
          "https://mirrors.sdu.edu.cn/debian/",
          "debian",
        ),
      ).toBe("https://mirrors.sdu.edu.cn");
      expect(
        normalizeUnkernelPackageMirrorUrl(
          "https://mirror.unkernel.dev/deb/",
          "debian",
        ),
      ).toBe("https://mirror.unkernel.dev/deb");
      expect(
        normalizeUnkernelPackageMirrorUrl(
          "https://mirrors.sdu.edu.cn/debian-security/",
          "debian",
        ),
      ).toBe("https://mirrors.sdu.edu.cn");
      expect(
        normalizeUnkernelPackageMirrorUrl("javascript:alert(1)", "alpine"),
      ).toBe("");
      expect(
        normalizeUnkernelPackageMirrorUrl(
          "https://user:pass@example.com",
          "debian",
        ),
      ).toBe("");
      expect(
        normalizeUnkernelPackageMirrorUrl(
          "https://example.com?foo=1",
          "debian",
        ),
      ).toBe("");
    });

    it("resolveUnkernelNetwork prioritizes alpineMirror and debianMirror overrides with built-in failover", async () => {
      const capturedRoutes: Array<
        Record<string, (req: Request) => Promise<Response>>
      > = [];
      const sdk = {
        wispBackend: jest.fn(),
        fetchRoutes: jest.fn((_inner: unknown, routes: Record<string, any>) => {
          capturedRoutes.push(routes);
          return { kind: "fetchRoutes" };
        }),
      };

      const originalFetch = globalThis.fetch;
      const calls: string[] = [];
      globalThis.fetch = jest.fn<any>(async (url: string) => {
        calls.push(url);
        if (url.startsWith("https://custom-alpine.example")) {
          return new Response("busy", { status: 503 });
        }
        return new Response("ok", { status: 200 });
      }) as any;

      try {
        const resolved = await resolveUnkernelNetwork({
          allowFullInternetAccess: true,
          netMode: "packages",
          alpineMirror: "https://custom-alpine.example/alpine/",
          debianMirror: "https://custom-debian.example/debian/",
          sdk,
        });
        expect(resolved.mode).toBe("packages");
        expect(capturedRoutes).toHaveLength(1);

        const debRes = await capturedRoutes[0]!["deb.debian.org"]!(
          new Request("http://deb.debian.org/debian/dists/trixie/InRelease"),
        );
        expect(debRes.status).toBe(200);
        expect(calls[0]).toBe(
          "https://custom-debian.example/debian/dists/trixie/InRelease",
        );

        calls.length = 0;
        const alpRes = await capturedRoutes[0]!["dl-cdn.alpinelinux.org"]!(
          new Request(
            "http://dl-cdn.alpinelinux.org/alpine/v3.24/main/aarch64/APKINDEX.tar.gz",
          ),
        );
        expect(alpRes.status).toBe(200);
        expect(calls).toEqual([
          "https://custom-alpine.example/alpine/v3.24/main/aarch64/APKINDEX.tar.gz",
          `${DEFAULT_ALPINE_CORS_MIRRORS[0]}/alpine/v3.24/main/aarch64/APKINDEX.tar.gz`,
        ]);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("rewrites /etc/apk/repositories and /etc/kw-apk-lazy to http:// via sudo -n when non-root and enables community idempotently", async () => {
      expect(ALPINE_PACKAGES_HTTP_REWRITE_CMD).toContain("sudo -n");
      expect(ALPINE_PACKAGES_HTTP_REWRITE_CMD).toContain(
        "/etc/apk/repositories",
      );
      expect(ALPINE_PACKAGES_HTTP_REWRITE_CMD).toContain("/etc/kw-apk-lazy");

      const { execFileSync } = await import("node:child_process");
      const fs = await import("node:fs");
      const os = await import("node:os");
      const path = await import("node:path");

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sc-apk-rewrite-"));
      try {
        const binDir = path.join(tmpDir, "bin");
        fs.mkdirSync(binDir);
        const sudoLog = path.join(tmpDir, "sudo.log");
        const fakeSudo = path.join(binDir, "sudo");
        fs.writeFileSync(
          fakeSudo,
          `#!/bin/sh\nprintf '%s\\n' "$*" >> "${sudoLog}"\n[ "$1" = "-n" ] && shift\nexec "$@"\n`,
          { mode: 0o755 },
        );

        const reposFile = path.join(tmpDir, "repositories");
        const lazyFile = path.join(tmpDir, "kw-apk-lazy");
        fs.writeFileSync(
          reposFile,
          "https://dl-cdn.alpinelinux.org/alpine/v3.24/main\n",
        );
        fs.writeFileSync(
          lazyFile,
          "https://dl-cdn.alpinelinux.org/alpine/v3.24/community\n",
        );

        const runScript = () =>
          execFileSync("/bin/sh", ["-c", ALPINE_PACKAGES_HTTP_REWRITE_CMD], {
            env: {
              ...process.env,
              PATH: `${binDir}:${process.env.PATH || "/usr/bin:/bin"}`,
              ALPINE_REPOS_FILE: reposFile,
              ALPINE_LAZY_REPOS_FILE: lazyFile,
            },
          });

        // First run rewrites https -> http in both files and appends community once
        runScript();
        const expectedRepos = [
          "http://dl-cdn.alpinelinux.org/alpine/v3.24/main",
          "http://dl-cdn.alpinelinux.org/alpine/v3.24/community",
          "",
        ].join("\n");
        expect(fs.readFileSync(reposFile, "utf8")).toBe(expectedRepos);
        expect(fs.readFileSync(lazyFile, "utf8")).toBe(
          "http://dl-cdn.alpinelinux.org/alpine/v3.24/community\n",
        );
        if (typeof process.getuid === "function" && process.getuid() !== 0) {
          expect(fs.readFileSync(sudoLog, "utf8")).toContain("-n ");
        }

        // Second run is idempotent (no duplicate community lines, no changed output)
        const secondOut = runScript().toString("utf8");
        expect(fs.readFileSync(reposFile, "utf8")).toBe(expectedRepos);
        expect(secondOut).toBe("");

        // Self-heals 0-byte (empty) repositories & kw-apk-lazy using ALPINE_RELEASE_FILE
        const releaseFile = path.join(tmpDir, "alpine-release");
        fs.writeFileSync(releaseFile, "3.24.4\n");
        fs.writeFileSync(reposFile, "");
        fs.writeFileSync(lazyFile, "");

        const runWithRelease = () =>
          execFileSync("/bin/sh", ["-c", ALPINE_PACKAGES_HTTP_REWRITE_CMD], {
            env: {
              ...process.env,
              PATH: `${binDir}:${process.env.PATH || "/usr/bin:/bin"}`,
              ALPINE_REPOS_FILE: reposFile,
              ALPINE_LAZY_REPOS_FILE: lazyFile,
              ALPINE_RELEASE_FILE: releaseFile,
            },
            encoding: "utf8",
          });

        const healedEmptyOut = runWithRelease();
        expect(healedEmptyOut).toContain("changed");
        expect(fs.readFileSync(reposFile, "utf8")).toBe(expectedRepos);
        expect(fs.readFileSync(lazyFile, "utf8")).toBe(
          "http://dl-cdn.alpinelinux.org/alpine/v3.24/community\n",
        );

        // Idempotent after healing
        expect(runWithRelease()).toBe("");

        // Self-heals comment/whitespace-only repositories
        fs.writeFileSync(reposFile, "# disabled\n\n");
        const healedCommentOut = runWithRelease();
        expect(healedCommentOut).toContain("changed");
        expect(fs.readFileSync(reposFile, "utf8")).toBe(expectedRepos);

        // Rewrites tagged and version-pinned dl-cdn entries while preserving tags and version
        fs.writeFileSync(
          reposFile,
          [
            "https://dl-cdn.alpinelinux.org/alpine/v3.25/main",
            "https://dl-cdn.alpinelinux.org/alpine/v3.25/community",
            "@testing https://dl-cdn.alpinelinux.org/alpine/edge/testing",
            "",
          ].join("\n"),
        );
        const taggedOut = runWithRelease();
        expect(taggedOut).toContain("changed");
        expect(fs.readFileSync(reposFile, "utf8")).toBe(
          [
            "http://dl-cdn.alpinelinux.org/alpine/v3.25/main",
            "http://dl-cdn.alpinelinux.org/alpine/v3.25/community",
            "@testing http://dl-cdn.alpinelinux.org/alpine/edge/testing",
            "",
          ].join("\n"),
        );
        expect(runWithRelease()).toBe("");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it("syncs persistent data disk during boot only when repo rewrite reports changed", async () => {
      let rewriteStdout = "changed\n";
      const syncMock = jest.fn(async () => true);
      const execMock = jest.fn<any>(async (_f: string, args: string[]) => {
        if (args[1] === ALPINE_PACKAGES_HTTP_REWRITE_CMD) {
          return {
            stdout: rewriteStdout,
            stderr: "",
            exitCode: 0,
            signal: null,
          };
        }
        return { stdout: "", stderr: "", exitCode: 0, signal: null };
      });
      const sdk = {
        MemoryFs: FakeMemoryFs as any,
        fetchRoutes: jest.fn(() => ({ kind: "fetchRoutes" })),
        createKernel: jest.fn(async () => ({
          exited: new Promise(() => {}),
          exec: execMock,
          sync: syncMock,
          spawn: jest.fn(),
          stop: jest.fn(),
        })),
      };

      const vmChanged = await createUnkernelVM({
        allowFullInternetAccess: true,
        netMode: "packages",
        dataDiskMode: "persistent",
        acquireDiskLock: async () => ({ held: true, release: jest.fn() }),
        loadDistro: async () => new Uint8Array(64),
        loadSdk: async () => sdk as any,
      });
      expect(syncMock).toHaveBeenCalledTimes(1);
      await vmChanged.destroy();

      syncMock.mockClear();
      rewriteStdout = "";
      const vmUnchanged = await createUnkernelVM({
        allowFullInternetAccess: true,
        netMode: "packages",
        dataDiskMode: "persistent",
        acquireDiskLock: async () => ({ held: true, release: jest.fn() }),
        loadDistro: async () => new Uint8Array(64),
        loadSdk: async () => sdk as any,
      });
      expect(syncMock).not.toHaveBeenCalled();
      await vmUnchanged.destroy();
    });
  });

  describe("boot, execution, and teardown", () => {
    it("streams both command output pipes before exit and kills an aborted command", async () => {
      let endKernel!: (value: unknown) => void;
      const exited = new Promise((resolve) => {
        endKernel = resolve;
      });
      let stdout!: ReadableStreamDefaultController<Uint8Array>;
      let stderr!: ReadableStreamDefaultController<Uint8Array>;
      let endProcess!: (
        value:
          { type: "exit"; code: number } | { type: "signal"; signal: number },
      ) => void;
      const kill = jest.fn(() => {
        stdout.close();
        stderr.close();
        endProcess({ type: "signal", signal: 9 });
      });
      const spawn = jest.fn<any>(async () => ({
        stdin: new WritableStream(),
        stdout: new ReadableStream<Uint8Array>({
          start: (c) => {
            stdout = c;
          },
        }),
        stderr: new ReadableStream<Uint8Array>({
          start: (c) => {
            stderr = c;
          },
        }),
        ended: new Promise((resolve) => {
          endProcess = resolve;
        }),
        kill,
        close: async () => {},
      }));
      const vm = await createUnkernelVM({
        loadDistro: async () => new Uint8Array(64),
        loadSdk: async () => ({
          MemoryFs: FakeMemoryFs as any,
          createKernel: async () => ({
            exited,
            exec: async () => ({
              stdout: "",
              stderr: "",
              exitCode: 0,
              signal: null,
            }),
            spawn,
            stop: () => endKernel({ code: 0 }),
          }),
        }),
      });

      let received!: () => void;
      const firstOutput = new Promise<void>((resolve) => {
        received = resolve;
      });
      const chunks: string[] = [];
      let finished = false;
      const run = vm
        .execute("apk add example", 30, undefined, (chunk) => {
          chunks.push(chunk);
          received();
        })
        .then((result) => {
          finished = true;
          return result;
        });
      await Promise.resolve();
      stdout.enqueue(new TextEncoder().encode("Installing "));
      await firstOutput;
      expect(finished).toBe(false);
      expect(chunks.join("")).toBe("Installing ");
      stderr.enqueue(new TextEncoder().encode("warning\n"));
      stdout.enqueue(new TextEncoder().encode("example\n"));
      stdout.close();
      stderr.close();
      endProcess({ type: "exit", code: 0 });
      expect(await run).toEqual({
        stdout: "Installing example",
        stderr: "warning",
        exitCode: 0,
        timedOut: false,
      });
      expect(spawn).toHaveBeenCalledWith(
        "/bin/sh",
        ["-c", "apk add example"],
        expect.objectContaining({ pty: false }),
      );

      const abort = new AbortController();
      const aborted = vm.execute("slow", 30, abort.signal, () => {});
      await Promise.resolve();
      abort.abort();
      expect(await aborted).toEqual({
        stdout: "",
        stderr: "Command aborted.",
        exitCode: 1,
        timedOut: false,
      });
      expect(kill).toHaveBeenCalledWith("KILL");
      expect(await vm.execute("timeout", 0.02, undefined, () => {})).toEqual({
        stdout: "",
        stderr: "",
        exitCode: 1,
        timedOut: true,
      });
      expect(kill).toHaveBeenCalledTimes(2);
      await vm.destroy();
    });

    it("boots using pinned hosted URLs and maps exec results, signals, and timeouts", async () => {
      let exitResolve!: (v: unknown) => void;
      const exited = new Promise((res) => {
        exitResolve = res;
      });
      const stop = jest.fn(() => exitResolve({ code: 0 }));

      const exec = jest.fn<any>(
        async (_file: string, args: string[], opts: any) => {
          if (args[1] === "slow") {
            return await new Promise((_res, rej) => {
              opts.signal.addEventListener("abort", () =>
                rej(new Error("aborted")),
              );
            });
          }
          if (args[1] === "sig") {
            return { stdout: "", stderr: "killed", exitCode: null, signal: 9 };
          }
          return { stdout: "hello\n", stderr: "", exitCode: 0, signal: null };
        },
      );

      const createKernel = jest.fn<any>(async (opts: any) => {
        opts.onOutput?.(new TextEncoder().encode("Linux 7.3 booting...\n"));
        return {
          exited,
          distro: { name: "alpine" },
          exec,
          spawn: jest.fn(),
          stop,
        };
      });

      const bootChunks: string[] = [];
      const loadDistro = jest.fn(async () => new Uint8Array(64));
      const vm = await createUnkernelVM({
        onBootOutput: (chunk) => bootChunks.push(chunk),
        loadDistro,
        loadSdk: async () => ({
          checkSupport: async () => ({
            ok: true,
            wasm: true,
            bigint: true,
            jspi: true,
            problems: [],
          }),
          MemoryFs: FakeMemoryFs as any,
          createKernel,
        }),
      });

      expect(loadDistro).toHaveBeenCalledWith(
        "https://xt-ml.github.io/unkernel/assets/v0.3.0-261211-8c60aa6/alpine.erofs",
      );
      expect(createKernel).toHaveBeenCalledWith(
        expect.objectContaining({
          kernel:
            "https://xt-ml.github.io/unkernel/assets/v0.3.0-261211-8c60aa6/unkernel.wasm",
          distro: expect.objectContaining({
            size: 64,
            readOnly: true,
            read: expect.any(Function),
          }),
        }),
      );
      expect(bootChunks.join("")).toContain("Linux 7.3 booting...");
      expect(vm.isReady()).toBe(true);
      expect(vm.getEngine?.()).toBe("unkernel");
      expect(vm.getMode()).toBe("9p");

      const okRes = await vm.execute("echo hello", 30);
      expect(okRes).toEqual({
        stdout: "hello",
        stderr: "",
        exitCode: 0,
        timedOut: false,
      });

      const sigRes = await vm.execute("sig", 30);
      expect(sigRes).toEqual({
        stdout: "",
        stderr: "killed",
        exitCode: 137,
        timedOut: false,
      });

      const timeoutRes = await vm.execute("slow", 0.02);
      expect(timeoutRes).toEqual({
        stdout: "",
        stderr: "",
        exitCode: 1,
        timedOut: true,
      });

      await vm.destroy();
      await vm.destroy(); // idempotent
      expect(stop).toHaveBeenCalledTimes(1);
      expect(vm.isReady()).toBe(false);
    });

    it("passes both sound and soundIn to sdk.createKernel when soundEnabled is true and omits them when false", async () => {
      class FakeMemoryFs {}
      const origMessageChannel = (globalThis as any).MessageChannel;
      (globalThis as any).MessageChannel = class FakeMessageChannel {
        port1 = {
          onmessage: null,
          postMessage: jest.fn(),
          close: jest.fn(),
          start: jest.fn(),
        };
        port2 = {
          onmessage: null,
          postMessage: jest.fn(),
          close: jest.fn(),
          start: jest.fn(),
        };
      };

      try {
        const createKernelEnabled = jest.fn<any>(async () => ({
          exited: new Promise(() => {}),
          exec: jest.fn(async () => ({
            stdout: "",
            stderr: "",
            exitCode: 0,
            signal: null,
          })),
          spawn: jest.fn(),
          stop: jest.fn(),
        }));

        const onAudioConnection = jest.fn();
        const vmEnabled = await createUnkernelVM({
          soundEnabled: true,
          onAudioConnection,
          loadDistro: jest.fn(async () => new Uint8Array(64)),
          loadSdk: async () => ({
            MemoryFs: FakeMemoryFs as any,
            createKernel: createKernelEnabled,
          }),
        });

        expect(onAudioConnection).toHaveBeenCalledTimes(1);
        expect(createKernelEnabled).toHaveBeenCalledWith(
          expect.objectContaining({
            sound: expect.objectContaining({
              onChunk: expect.any(Function),
            }),
            soundIn: expect.objectContaining({
              onState: expect.any(Function),
              read: expect.any(Function),
            }),
          }),
        );
        await vmEnabled.destroy();

        const createKernelDisabled = jest.fn<any>(async () => ({
          exited: new Promise(() => {}),
          exec: jest.fn(async () => ({
            stdout: "",
            stderr: "",
            exitCode: 0,
            signal: null,
          })),
          spawn: jest.fn(),
          stop: jest.fn(),
        }));
        const onAudioConnectionDisabled = jest.fn();
        const vmDisabled = await createUnkernelVM({
          soundEnabled: false,
          onAudioConnection: onAudioConnectionDisabled,
          loadDistro: jest.fn(async () => new Uint8Array(64)),
          loadSdk: async () => ({
            MemoryFs: FakeMemoryFs as any,
            createKernel: createKernelDisabled,
          }),
        });

        expect(onAudioConnectionDisabled).not.toHaveBeenCalled();
        const disabledOpts = createKernelDisabled.mock.calls[0]?.[0];
        expect(disabledOpts?.sound).toBeUndefined();
        expect(disabledOpts?.soundIn).toBeUndefined();
        await vmDisabled.destroy();
      } finally {
        (globalThis as any).MessageChannel = origMessageChannel;
      }
    });

    it("normalizes data disk modes, disk sizes, and memory settings with autoMemoryMiB fallback", async () => {
      expect(DEFAULT_UNKERNEL_DATA_DISK_MODE).toBe("persistent");
      expect(DEFAULT_UNKERNEL_DATA_DISK_SIZE_GIB).toBe(4);
      expect(DEFAULT_UNKERNEL_MEMORY_MIB).toBe(512);

      expect(normalizeUnkernelDataDiskMode("persistent")).toBe("persistent");
      expect(normalizeUnkernelDataDiskMode("ephemeral")).toBe("ephemeral");
      expect(normalizeUnkernelDataDiskMode("off")).toBe("off");
      expect(normalizeUnkernelDataDiskMode("invalid")).toBe("persistent");

      expect(normalizeUnkernelDataDiskSizeGiB(4)).toBe(4);
      expect(normalizeUnkernelDataDiskSizeGiB("16")).toBe(16);
      expect(normalizeUnkernelDataDiskSizeGiB(32)).toBe(32);
      expect(normalizeUnkernelDataDiskSizeGiB(999)).toBe(32);
      expect(normalizeUnkernelDataDiskSizeGiB(1)).toBe(4);
      expect(normalizeUnkernelDataDiskSizeGiB("bad")).toBe(4);

      expect(normalizeUnkernelMemoryMiB("auto")).toBe("auto");
      expect(normalizeUnkernelMemoryMiB(undefined)).toBe("auto");
      expect(normalizeUnkernelMemoryMiB(1024)).toBe(1024);
      expect(normalizeUnkernelMemoryMiB("2048")).toBe(2048);
      expect(normalizeUnkernelMemoryMiB(64)).toBe(128);
      expect(normalizeUnkernelMemoryMiB(9999)).toBe(2048);

      expect(
        resolveUnkernelMemoryMiB("auto", {
          autoMemoryMiB: () => ({ mib: 2048, why: "auto" }),
        }),
      ).toBe(2048);
      expect(resolveUnkernelMemoryMiB("auto", {})).toBe(512);
      expect(
        resolveUnkernelMemoryMiB(1024, {
          autoMemoryMiB: () => ({ mib: 2048, why: "auto" }),
        }),
      ).toBe(1024);
    });

    it("resolves persistent, ephemeral fallback on busy lock, and tmpfs-off disk specs with quota clamping", async () => {
      const gib = 1024 ** 3;

      // 1. off -> tmpfs, no disk, no lock acquired
      const acquireOff = jest.fn<any>();
      await expect(
        resolveUnkernelDataDiskSpec({
          mode: "off",
          sizeGiB: 8,
          acquireDiskLock: acquireOff,
        }),
      ).resolves.toEqual({
        disks: undefined,
        activeMode: "tmpfs",
        releaseLock: null,
      });
      expect(acquireOff).not.toHaveBeenCalled();

      // 2. ephemeral -> snapshot disk, no lock acquired
      const acquireEph = jest.fn<any>();
      await expect(
        resolveUnkernelDataDiskSpec({
          mode: "ephemeral",
          sizeGiB: 8,
          acquireDiskLock: acquireEph,
        }),
      ).resolves.toEqual({
        disks: [
          {
            kind: "data",
            template: "bundled",
            mode: "snapshot",
            snapshotLimit: 0,
            size: 8 * gib,
          },
        ],
        activeMode: "ephemeral",
        releaseLock: null,
      });
      expect(acquireEph).not.toHaveBeenCalled();

      // 3. persistent with lock held and quota clamping (e.g. 6 GiB quota clamps 16 GiB down to 6 GiB, >= 4 GiB)
      const release = jest.fn();
      const persistent = await resolveUnkernelDataDiskSpec({
        mode: "persistent",
        sizeGiB: 16,
        acquireDiskLock: async () => ({ held: true, release }),
        estimateStorageQuota: async () => 6 * gib,
      });
      expect(persistent.activeMode).toBe("persistent");
      expect(persistent.releaseLock).toBe(release);
      expect(persistent.disks).toEqual([
        {
          kind: "data",
          template: "bundled",
          mode: "persistent",
          size: 6 * gib,
        },
      ]);

      // 4. persistent when another tab holds the lock -> falls back to ephemeral snapshot
      const contended = await resolveUnkernelDataDiskSpec({
        mode: "persistent",
        sizeGiB: 4,
        acquireDiskLock: async () => ({ held: false, release: jest.fn() }),
      });
      expect(contended).toEqual({
        disks: [
          {
            kind: "data",
            template: "bundled",
            mode: "snapshot",
            snapshotLimit: 0,
            size: 4 * gib,
          },
        ],
        activeMode: "ephemeral",
        releaseLock: null,
      });
    });

    it("attaches bundled kwdata disk, uses autoMemoryMiB, syncs before stop on destroy, and releases disk lock", async () => {
      let lockHeld = false;
      const acquireDiskLock = jest.fn(async () => {
        if (lockHeld) {
          return { held: false, release: () => {} };
        }
        lockHeld = true;
        return {
          held: true,
          release: () => {
            lockHeld = false;
          },
        };
      });

      const callOrder: string[] = [];
      let exitResolve!: (v: unknown) => void;
      const exited = new Promise((res) => {
        exitResolve = res;
      });
      const sync = jest.fn(async () => {
        callOrder.push("sync");
        return true;
      });
      const stop = jest.fn(() => {
        callOrder.push("stop");
        exitResolve({ code: 0 });
      });
      const createKernel = jest.fn<any>(async () => ({
        exited,
        exec: jest.fn(async () => ({
          stdout: "",
          stderr: "",
          exitCode: 0,
          signal: null,
        })),
        spawn: jest.fn(),
        sync,
        stop,
      }));
      const resetDataDisk = jest.fn(async () => {});

      const sdk = {
        MemoryFs: FakeMemoryFs as any,
        autoMemoryMiB: () => ({ mib: 1024, why: "auto" }),
        resetDataDisk,
        createKernel,
      };

      const vm = await createUnkernelVM({
        memoryMiB: "auto",
        dataDiskMode: "persistent",
        dataDiskSizeGiB: 8,
        acquireDiskLock,
        estimateStorageQuota: async () => 16 * 1024 ** 3,
        loadDistro: async () => new Uint8Array(64),
        loadSdk: async () => sdk as any,
      });

      expect(createKernel).toHaveBeenCalledWith(
        expect.objectContaining({
          memoryMiB: 1024,
          disks: [
            {
              kind: "data",
              template: "bundled",
              mode: "persistent",
              size: 8 * 1024 ** 3,
            },
          ],
        }),
      );
      expect(vm.getDiskMode?.()).toBe("persistent");
      expect(lockHeld).toBe(true);

      await vm.destroy();
      expect(callOrder).toEqual(["sync", "stop"]);
      expect(lockHeld).toBe(false);

      // Subsequent boot in the same tab re-acquires the lock cleanly
      const vm2 = await createUnkernelVM({
        dataDiskMode: "persistent",
        acquireDiskLock,
        loadDistro: async () => new Uint8Array(64),
        loadSdk: async () => sdk as any,
      });
      expect(vm2.getDiskMode?.()).toBe("persistent");
      await vm2.destroy();

      await resetUnkernelDataDisk({
        assetBaseUrl: "http://localhost:8888",
        loadSdk: async () => sdk as any,
      });
      expect(resetDataDisk).toHaveBeenCalledTimes(1);
    });

    it("surfaces boot errors and teardown errors cleanly", async () => {
      await expect(
        createUnkernelVM({
          loadSdk: async () => {
            throw new Error("network down");
          },
        }),
      ).rejects.toThrow(/Failed to load unkernel SDK/);

      await expect(
        createUnkernelVM({
          loadSdk: async () => ({
            checkSupport: async () => ({
              ok: false,
              wasm: true,
              bigint: true,
              jspi: false,
              problems: ["no jspi"],
            }),
            MemoryFs: FakeMemoryFs as any,
            createKernel: jest.fn<any>(),
          }),
        }),
      ).rejects.toThrow("no jspi");

      const execSpy = jest.fn<any>(async () => ({
        stdout: "",
        stderr: "",
        exitCode: 0,
        signal: null,
      }));
      const vm = await createUnkernelVM({
        loadDistro: async () => new Uint8Array(64),
        loadSdk: async () => ({
          MemoryFs: FakeMemoryFs as any,
          createKernel: async () => ({
            exited: Promise.resolve({ code: 0 }),
            exec: execSpy,
            spawn: jest.fn<any>(),
            stop: () => {
              throw new Error("teardown failure");
            },
          }),
        }),
      });

      expect(execSpy).toHaveBeenCalledWith(
        "/bin/sh",
        ["-c", "true"],
        expect.any(Object),
      );
      await expect(vm.destroy()).rejects.toThrow("teardown failure");

      const stopSpy = jest.fn();
      await expect(
        createUnkernelVM({
          loadDistro: async () => new Uint8Array(64),
          loadSdk: async () => ({
            MemoryFs: FakeMemoryFs as any,
            createKernel: async () => ({
              exited: new Promise(() => {}),
              exec: async () => ({
                stdout: "",
                stderr: "init incomplete",
                exitCode: 127,
                signal: null,
              }),
              spawn: jest.fn<any>(),
              stop: stopSpy,
            }),
          }),
        }),
      ).rejects.toThrow(
        /readiness check failed with exit code 127: init incomplete/,
      );
      expect(stopSpy).toHaveBeenCalledTimes(1);
    });

    it("creates read-only in-memory block devices and fetches distro via plain GET", async () => {
      expect(() => createMemoryBlockDevice(new Uint8Array(0), "empty")).toThrow(
        /empty/,
      );

      const dev = createMemoryBlockDevice(
        new Uint8Array([10, 20, 30, 40, 50]),
        "alpine.erofs",
      );
      expect(dev.size).toBe(5);
      expect(dev.readOnly).toBe(true);
      expect(() => dev.write(0, [new Uint8Array([1])])).toThrow(/read-only/);
      expect(dev.snapshotState?.()).toEqual({
        name: "alpine.erofs",
        identity: "memory:alpine.erofs:5",
        gen: 0,
      });

      const v1 = new Uint8Array(2);
      const v2 = new Uint8Array(4);
      await dev.read(2, [v1, v2]);
      expect([...v1]).toEqual([30, 40]);
      expect([...v2]).toEqual([50, 0, 0, 0]);

      const fakeFetch = jest.fn<any>(async () => ({
        ok: true,
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      }));
      const fetched = await fetchDistroBlockDevice(
        "https://example.com/alpine.erofs",
        fakeFetch as any,
      );
      expect(fakeFetch).toHaveBeenCalledWith(
        "https://example.com/alpine.erofs",
      );
      expect(fetched.size).toBe(4);

      const failFetch = jest.fn<any>(async () => ({ ok: false, status: 404 }));
      await expect(
        fetchDistroBlockDevice(
          "https://example.com/missing.erofs",
          failFetch as any,
        ),
      ).rejects.toThrow(/HTTP 404/);
    });
  });

  describe("PTY terminal session & backpressure", () => {
    it("streams output, buffers early input/resize, and suspends without dropping chunks", async () => {
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const output = new ReadableStream<Uint8Array>({
        start(c) {
          controller = c;
        },
      });
      const write = jest.fn<any>(async () => {});
      const resize = jest.fn<any>();
      const close = jest.fn<any>(async () => {});
      let resolveSpawn!: (pty: any) => void;

      const vm = await createUnkernelVM({
        loadDistro: async () => new Uint8Array(64),
        loadSdk: async () => ({
          MemoryFs: FakeMemoryFs as any,
          createKernel: async () => ({
            exited: new Promise(() => {}),
            exec: jest.fn<any>(async () => ({
              stdout: "",
              stderr: "",
              exitCode: 0,
              signal: null,
            })),
            spawn: () =>
              new Promise((res) => {
                resolveSpawn = res;
              }),
            stop: jest.fn(),
          }),
        }),
      });

      const received: string[] = [];
      const session = vm.createTerminalSession!((chunk) =>
        received.push(chunk),
      );

      // Early input and resize before spawn resolves
      session.resize!(120, 40);
      session.send("pwd\n");

      resolveSpawn({
        output,
        write,
        resize,
        kill: jest.fn(),
        close,
        ended: new Promise(() => {}),
      });

      await new Promise((r) => setTimeout(r, 15));
      expect(resize).toHaveBeenCalledWith(120, 40);
      expect(write).toHaveBeenCalledWith("pwd\n");

      controller.enqueue(new TextEncoder().encode("first\n"));
      await new Promise((r) => setTimeout(r, 15));
      expect(received.join("")).toBe("first\n");

      // Suspend terminal: chunk enqueued while suspended must not be delivered until resumed
      vm.setTerminalSuspended!(true);
      controller.enqueue(new TextEncoder().encode("held\n"));
      await new Promise((r) => setTimeout(r, 15));
      expect(received.join("")).toBe("first\n");

      vm.setTerminalSuspended!(false);
      await new Promise((r) => setTimeout(r, 15));
      expect(received.join("")).toBe("first\nheld\n");

      session.close();
      expect(close).toHaveBeenCalledTimes(1);
    });

    it("invokes onExit once when PTY output ends or ended settles, and skips onExit on host close/destroy", async () => {
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      let resolveEnded!: (val: unknown) => void;
      const close = jest.fn(async () => {});

      const vm = await createUnkernelVM({
        assetBaseUrl: "http://localhost:8888",
        loadDistro: async () => new Uint8Array([1, 2, 3]),
        loadSdk: async () => ({
          MemoryFs: FakeMemoryFs as any,
          createKernel: async () => ({
            exited: new Promise(() => {}),
            exec: jest.fn<any>(async () => ({
              stdout: "",
              stderr: "",
              exitCode: 0,
              signal: null,
            })),
            spawn: async () => ({
              output: new ReadableStream<Uint8Array>({
                start(c) {
                  controller = c;
                },
              }),
              write: jest.fn(async () => {}),
              resize: jest.fn(),
              kill: jest.fn(),
              close,
              ended: new Promise((res) => {
                resolveEnded = res;
              }),
            }),
            stop: jest.fn(),
          }),
        }),
      });

      const chunks: string[] = [];
      const onExit = jest.fn();
      (vm.createTerminalSession as any)(
        (chunk: string) => chunks.push(chunk),
        onExit,
      );

      await new Promise((r) => setTimeout(r, 15));
      controller.enqueue(new TextEncoder().encode("logout\n"));
      controller.close();
      resolveEnded(0);
      await new Promise((r) => setTimeout(r, 15));

      expect(chunks.join("")).toBe("logout\n");
      expect(onExit).toHaveBeenCalledTimes(1);

      // Host-initiated close() must not fire onExit
      const hostCloseOnExit = jest.fn();
      const hostClosedSession = (vm.createTerminalSession as any)(
        () => {},
        hostCloseOnExit,
      );
      await new Promise((r) => setTimeout(r, 15));
      hostClosedSession.close();
      await new Promise((r) => setTimeout(r, 15));
      expect(hostCloseOnExit).not.toHaveBeenCalled();

      // Host-initiated destroy() must not fire onExit
      const destroyOnExit = jest.fn();
      (vm.createTerminalSession as any)(() => {}, destroyOnExit);
      await new Promise((r) => setTimeout(r, 15));
      await vm.destroy();
      expect(destroyOnExit).not.toHaveBeenCalled();
    });
  });

  describe("OPFS / 9p workspace bridge", () => {
    it("rejects path traversal and unsafe paths", () => {
      expect(normalizeWorkspaceRelPath("../secret.txt")).toBeNull();
      expect(normalizeWorkspaceRelPath("sub/../../escape")).toBeNull();
      expect(normalizeWorkspaceRelPath("/etc/passwd")).toBeNull();
      expect(normalizeWorkspaceRelPath(".git/config")).toBeNull();
      expect(normalizeWorkspaceRelPath("foo\0bar")).toBeNull();
      expect(normalizeWorkspaceRelPath("foo.swp")).toBeNull();
      expect(normalizeWorkspaceRelPath("src/app.ts")).toBe("src/app.ts");
    });

    it("enforces group-root isolation and bidirectional persistence", async () => {
      const memfs = new FakeMemoryFs();
      const bridge = new UnkernelWorkspaceBridge(memfs as any, {
        metadataCacheWindowMs: 5,
      });

      getOrCreateGroupTree("group-a").set(
        "a.txt",
        new TextEncoder().encode("alpha"),
      );
      getOrCreateGroupTree("group-b").set(
        "b.txt",
        new TextEncoder().encode("beta"),
      );

      await bridge.syncHostToGuest({ db: {} as any, groupId: "group-a" });
      expect(new TextDecoder().decode(memfs.readFile("/a.txt"))).toBe("alpha");

      // Guest writes new file & modifies existing file in group-a
      memfs.writeFile("/created.txt", "guest-created");
      await bridge.syncGuestToHost({ db: {} as any, groupId: "group-a" });
      expect(
        new TextDecoder().decode(
          getOrCreateGroupTree("group-a").get("created.txt"),
        ),
      ).toBe("guest-created");

      // Switching to group-b wipes group-a files from 9p mount
      await bridge.syncHostToGuest({ db: {} as any, groupId: "group-b" });
      expect(memfs.exists("/a.txt")).toBe(false);
      expect(memfs.exists("/created.txt")).toBe(false);
      expect(new TextDecoder().decode(memfs.readFile("/b.txt"))).toBe("beta");

      // Host mutation updates existing file and records timestamp
      getOrCreateGroupTree("group-b").set(
        "b.txt",
        new TextEncoder().encode("beta-v2"),
      );
      await bridge.syncHostToGuest({ db: {} as any, groupId: "group-b" });
      expect(new TextDecoder().decode(memfs.readFile("/b.txt"))).toBe(
        "beta-v2",
      );
      expect(bridge.lastHostMutationAt).toBeGreaterThan(0);

      // Guest deletion mirrors back to OPFS
      memfs.rm("/b.txt");
      await bridge.syncGuestToHost({ db: {} as any, groupId: "group-b" });
      expect(getOrCreateGroupTree("group-b").has("b.txt")).toBe(false);

      bridge.dispose();
    });

    it("does not clobber host edits when unrelated guest activity (e.g. .ash_history) triggers auto-sync", async () => {
      const memfs = new FakeMemoryFs();
      const bridge = new UnkernelWorkspaceBridge(memfs as any);
      const context = { db: {} as any, groupId: "repro-group" };
      const onFlushed = jest.fn();

      bridge.attachAutoSync(context, onFlushed);

      // 1. Guest runs `echo > MYFILE.md`
      memfs.writeFile("/MYFILE.md", "\n");
      await new Promise((resolve) => setTimeout(resolve, 260));

      expect(
        new TextDecoder().decode(
          getOrCreateGroupTree("repro-group").get("MYFILE.md"),
        ),
      ).toBe("\n");
      expect(onFlushed).toHaveBeenCalledTimes(1);

      // 2. Host edits MYFILE.md before Host -> VM sync has arrived
      getOrCreateGroupTree("repro-group").set(
        "MYFILE.md",
        new TextEncoder().encode("WOW IT WORKS!"),
      );

      // 3. Guest runs `cat MYFILE.md`, which updates .ash_history in /home/user
      memfs.writeFile("/.ash_history", "echo > MYFILE.md\ncat MYFILE.md\n");
      await new Promise((resolve) => setTimeout(resolve, 260));

      // .ash_history synced to OPFS, AND MYFILE.md in OPFS was NOT clobbered
      expect(
        new TextDecoder().decode(
          getOrCreateGroupTree("repro-group").get(".ash_history"),
        ),
      ).toBe("echo > MYFILE.md\ncat MYFILE.md\n");
      expect(
        new TextDecoder().decode(
          getOrCreateGroupTree("repro-group").get("MYFILE.md"),
        ),
      ).toBe("WOW IT WORKS!");

      bridge.dispose();
    });

    it("suppresses auto-sync echo when syncHostToGuest writes to MemoryFs", async () => {
      const memfs = new FakeMemoryFs();
      const bridge = new UnkernelWorkspaceBridge(memfs as any);
      const context = { db: {} as any, groupId: "echo-group" };
      const onFlushed = jest.fn();

      bridge.attachAutoSync(context, onFlushed);

      getOrCreateGroupTree("echo-group").set(
        "MYFILE.md",
        new TextEncoder().encode("WOW IT WORKS!"),
      );

      await bridge.syncHostToGuest(context);
      expect(new TextDecoder().decode(memfs.readFile("/MYFILE.md"))).toBe(
        "WOW IT WORKS!",
      );

      await new Promise((resolve) => setTimeout(resolve, 260));
      expect(onFlushed).not.toHaveBeenCalled();

      bridge.dispose();
    });

    it("preserves host-ahead edits during full syncGuestToHost while flushing genuine guest edits", async () => {
      const memfs = new FakeMemoryFs();
      const bridge = new UnkernelWorkspaceBridge(memfs as any);
      const context = { db: {} as any, groupId: "baseline-group" };

      getOrCreateGroupTree("baseline-group").set(
        "MYFILE.md",
        new TextEncoder().encode("\n"),
      );
      await bridge.syncHostToGuest(context);

      // Host updates MYFILE.md; guest leaves /MYFILE.md untouched and creates /other.txt
      getOrCreateGroupTree("baseline-group").set(
        "MYFILE.md",
        new TextEncoder().encode("WOW IT WORKS!"),
      );
      memfs.writeFile("/other.txt", "from-vm");

      await bridge.syncGuestToHost(context);
      expect(
        new TextDecoder().decode(
          getOrCreateGroupTree("baseline-group").get("other.txt"),
        ),
      ).toBe("from-vm");
      expect(
        new TextDecoder().decode(
          getOrCreateGroupTree("baseline-group").get("MYFILE.md"),
        ),
      ).toBe("WOW IT WORKS!");

      // Now guest genuinely modifies /MYFILE.md -> full flush writes guest-v2 to OPFS
      memfs.writeFile("/MYFILE.md", "guest-v2");
      await bridge.syncGuestToHost(context);
      expect(
        new TextDecoder().decode(
          getOrCreateGroupTree("baseline-group").get("MYFILE.md"),
        ),
      ).toBe("guest-v2");

      bridge.dispose();
    });

    it("does not wipe pending dirty guest files when syncHostToGuest runs before auto-sync debounce", async () => {
      const memfs = new FakeMemoryFs();
      const bridge = new UnkernelWorkspaceBridge(memfs as any);
      const context = { db: {} as any, groupId: "pending-group" };
      const onFlushed = jest.fn();

      bridge.attachAutoSync(context, onFlushed);

      // Guest creates /new-from-vm.txt; before 200ms debounce fires, Host writes host-file.txt and syncs
      memfs.writeFile("/new-from-vm.txt", "hi");
      getOrCreateGroupTree("pending-group").set(
        "host-file.txt",
        new TextEncoder().encode("from-host"),
      );

      await bridge.syncHostToGuest(context);

      expect(new TextDecoder().decode(memfs.readFile("/host-file.txt"))).toBe(
        "from-host",
      );
      expect(new TextDecoder().decode(memfs.readFile("/new-from-vm.txt"))).toBe(
        "hi",
      );

      await new Promise((resolve) => setTimeout(resolve, 260));
      expect(
        new TextDecoder().decode(
          getOrCreateGroupTree("pending-group").get("new-from-vm.txt"),
        ),
      ).toBe("hi");

      bridge.dispose();
    });

    it("handles guest remove and rename via dirty-path auto-sync without clobbering untouched host files", async () => {
      const memfs = new FakeMemoryFs();
      const bridge = new UnkernelWorkspaceBridge(memfs as any);
      const context = { db: {} as any, groupId: "ops-group" };
      const tree = getOrCreateGroupTree("ops-group");

      tree.set("delete-me.txt", new TextEncoder().encode("bye"));
      tree.set("old-name.txt", new TextEncoder().encode("moved"));
      tree.set("dir/a.txt", new TextEncoder().encode("in-dir"));
      tree.set("untouched.txt", new TextEncoder().encode("v1"));

      await bridge.syncHostToGuest(context);
      bridge.attachAutoSync(context);

      // Host moves untouched.txt ahead without syncing to VM yet
      tree.set("untouched.txt", new TextEncoder().encode("v2-from-host"));

      // Guest deletes a file, renames a file, and removes a directory
      memfs.rm("/delete-me.txt");
      memfs.rename("/old-name.txt", "/new-name.txt");
      memfs.rm("/dir", { recursive: true });

      await new Promise((resolve) => setTimeout(resolve, 260));

      expect(tree.has("delete-me.txt")).toBe(false);
      expect(tree.has("old-name.txt")).toBe(false);
      expect(new TextDecoder().decode(tree.get("new-name.txt"))).toBe("moved");
      expect(tree.has("dir/a.txt")).toBe(false);
      expect(new TextDecoder().decode(tree.get("untouched.txt"))).toBe(
        "v2-from-host",
      );

      bridge.dispose();
    });
  });

  describe("X11 vsock bridge integration", () => {
    it("attaches X11 vsock bridge on port 6000, sets up /tmp/x11-up, and disposes on destroy", async () => {
      let resolveAccept: ((c: null) => void) | null = null;
      const listenerClose = jest.fn(() => {
        resolveAccept?.(null);
      });
      const listen = jest.fn((_port: number) => ({
        accept: () =>
          new Promise<null>((resolve) => {
            resolveAccept = resolve;
          }),
        close: listenerClose,
      }));
      const execCalls: Array<{ file: string; args?: readonly string[] }> = [];

      const vm = await createUnkernelVM({
        assetBaseUrl: "http://localhost:8888",
        x11Enabled: true,
        onX11Connection: jest.fn(),
        loadDistro: async () => new Uint8Array([1, 2, 3]),
        loadSdk: async () => ({
          MemoryFs: FakeMemoryFs as any,
          createKernel: async () => ({
            exited: new Promise(() => {}),
            vsock: { listen },
            exec: async (file, args) => {
              execCalls.push({ file, args });
              return { stdout: "", stderr: "", exitCode: 0, signal: null };
            },
            spawn: async () => ({
              output: new ReadableStream(),
              write: async () => {},
              resize: () => {},
              kill: () => {},
              close: async () => {},
              ended: Promise.resolve(0),
            }),
            stop: () => {},
          }),
        }),
      });

      expect(listen).toHaveBeenCalledWith(6000);
      expect(
        execCalls.some(
          (c) =>
            c.file === "/bin/sh" &&
            Array.isArray(c.args) &&
            c.args.join(" ").includes("/tmp/x11-up"),
        ),
      ).toBe(true);

      await vm.destroy();
      expect(listenerClose).toHaveBeenCalledTimes(1);
    });

    it("does not attach X11 bridge when x11Enabled is false", async () => {
      const listen = jest.fn((_port: number) => ({
        accept: () => new Promise<null>(() => {}),
        close: jest.fn(),
      }));

      const vm = await createUnkernelVM({
        assetBaseUrl: "http://localhost:8888",
        x11Enabled: false,
        onX11Connection: jest.fn(),
        loadDistro: async () => new Uint8Array([1, 2, 3]),
        loadSdk: async () => ({
          MemoryFs: FakeMemoryFs as any,
          createKernel: async () => ({
            exited: new Promise(() => {}),
            vsock: { listen },
            exec: async () => ({
              stdout: "",
              stderr: "",
              exitCode: 0,
              signal: null,
            }),
            spawn: async () => ({
              output: new ReadableStream(),
              write: async () => {},
              resize: () => {},
              kill: () => {},
              close: async () => {},
              ended: Promise.resolve(0),
            }),
            stop: () => {},
          }),
        }),
      });

      expect(listen).not.toHaveBeenCalled();
      await vm.destroy();
    });

    it("auto-exports DISPLAY=127.0.0.1:0 in tcp mode (default) and DISPLAY=:0 in unix mode", async () => {
      const execEnvsTcp: Array<{
        args?: readonly string[];
        env?: Record<string, string>;
      }> = [];
      const spawnEnvsTcp: Array<Record<string, string> | undefined> = [];

      const vmTcp = await createUnkernelVM({
        assetBaseUrl: "http://localhost:8888",
        x11Enabled: true,
        onX11Connection: jest.fn(),
        loadDistro: async () => new Uint8Array([1, 2, 3]),
        loadSdk: async () => ({
          MemoryFs: FakeMemoryFs as any,
          createKernel: async () => ({
            exited: new Promise(() => {}),
            vsock: {
              listen: () => ({
                accept: () => new Promise<null>(() => {}),
                close: jest.fn(),
              }),
            },
            exec: async (_file, args, opts) => {
              execEnvsTcp.push({ args, env: opts?.env });
              return { stdout: "", stderr: "", exitCode: 0, signal: null };
            },
            spawn: async (_file, _args, opts) => {
              spawnEnvsTcp.push(opts?.env);
              return {
                output: new ReadableStream(),
                write: async () => {},
                resize: () => {},
                kill: () => {},
                close: async () => {},
                ended: Promise.resolve(0),
              };
            },
            stop: () => {},
          }),
        }),
      });

      const bootSetupTcp = execEnvsTcp.find((c) =>
        c.args?.join(" ").includes("/tmp/x11-up"),
      );
      expect(bootSetupTcp).toBeDefined();
      expect(bootSetupTcp?.args?.join(" ")).not.toContain("command -v socat");

      await vmTcp.execute("echo hi", 5);
      const tcpSession = vmTcp.createTerminalSession?.(() => {});
      expect(execEnvsTcp[execEnvsTcp.length - 1]?.env?.DISPLAY).toBe(
        "127.0.0.1:0",
      );
      expect(execEnvsTcp[execEnvsTcp.length - 1]?.env?.GSK_RENDERER).toBe(
        "cairo",
      );
      expect(
        execEnvsTcp[execEnvsTcp.length - 1]?.env?.GDK_CORE_DEVICE_EVENTS,
      ).toBe("1");
      expect(execEnvsTcp[execEnvsTcp.length - 1]?.env?.NO_AT_BRIDGE).toBe("1");
      expect(spawnEnvsTcp[0]?.DISPLAY).toBe("127.0.0.1:0");
      expect(spawnEnvsTcp[0]?.GSK_RENDERER).toBe("cairo");
      expect(spawnEnvsTcp[0]?.GDK_CORE_DEVICE_EVENTS).toBe("1");
      expect(spawnEnvsTcp[0]?.NO_AT_BRIDGE).toBe("1");
      tcpSession?.close();
      await vmTcp.destroy();

      const execEnvsUnix: Array<{
        args?: readonly string[];
        env?: Record<string, string>;
      }> = [];
      const spawnEnvsUnix: Array<Record<string, string> | undefined> = [];

      const vmUnix = await createUnkernelVM({
        assetBaseUrl: "http://localhost:8888",
        x11Enabled: true,
        x11Transport: "unix",
        onX11Connection: jest.fn(),
        loadDistro: async () => new Uint8Array([1, 2, 3]),
        loadSdk: async () => ({
          MemoryFs: FakeMemoryFs as any,
          createKernel: async () => ({
            exited: new Promise(() => {}),
            vsock: {
              listen: () => ({
                accept: () => new Promise<null>(() => {}),
                close: jest.fn(),
              }),
            },
            exec: async (_file, args, opts) => {
              execEnvsUnix.push({ args, env: opts?.env });
              return { stdout: "", stderr: "", exitCode: 0, signal: null };
            },
            spawn: async (_file, _args, opts) => {
              spawnEnvsUnix.push(opts?.env);
              return {
                output: new ReadableStream(),
                write: async () => {},
                resize: () => {},
                kill: () => {},
                close: async () => {},
                ended: Promise.resolve(0),
              };
            },
            stop: () => {},
          }),
        }),
      });

      const bootSetupUnix = execEnvsUnix.find((c) =>
        c.args?.join(" ").includes("/tmp/x11-up"),
      );
      expect(bootSetupUnix?.args?.join(" ")).toContain("command -v socat");
      await vmUnix.execute("echo hi", 5);
      const unixSession = vmUnix.createTerminalSession?.(() => {});
      expect(execEnvsUnix[execEnvsUnix.length - 1]?.env?.DISPLAY).toBe(":0");
      expect(execEnvsUnix[execEnvsUnix.length - 1]?.env?.GSK_RENDERER).toBe(
        "cairo",
      );
      expect(
        execEnvsUnix[execEnvsUnix.length - 1]?.env?.GDK_CORE_DEVICE_EVENTS,
      ).toBe("1");
      expect(spawnEnvsUnix[0]?.DISPLAY).toBe(":0");
      expect(spawnEnvsUnix[0]?.GSK_RENDERER).toBe("cairo");
      expect(spawnEnvsUnix[0]?.GDK_CORE_DEVICE_EVENTS).toBe("1");
      unixSession?.close();
      await vmUnix.destroy();
    });

    it("does not export DISPLAY when x11Enabled is false", async () => {
      const execEnvs: Array<Record<string, string> | undefined> = [];
      const spawnEnvs: Array<Record<string, string> | undefined> = [];

      const vm = await createUnkernelVM({
        assetBaseUrl: "http://localhost:8888",
        x11Enabled: false,
        onX11Connection: jest.fn(),
        loadDistro: async () => new Uint8Array([1, 2, 3]),
        loadSdk: async () => ({
          MemoryFs: FakeMemoryFs as any,
          createKernel: async () => ({
            exited: new Promise(() => {}),
            vsock: {
              listen: () => ({
                accept: () => new Promise<null>(() => {}),
                close: jest.fn(),
              }),
            },
            exec: async (_file, _args, opts) => {
              execEnvs.push(opts?.env);
              return { stdout: "", stderr: "", exitCode: 0, signal: null };
            },
            spawn: async (_file, _args, opts) => {
              spawnEnvs.push(opts?.env);
              return {
                output: new ReadableStream(),
                write: async () => {},
                resize: () => {},
                kill: () => {},
                close: async () => {},
                ended: Promise.resolve(0),
              };
            },
            stop: () => {},
          }),
        }),
      });

      await vm.execute("echo hi", 5);
      const session = vm.createTerminalSession?.(() => {});
      expect(execEnvs[execEnvs.length - 1]?.DISPLAY).toBeUndefined();
      expect(execEnvs[execEnvs.length - 1]?.GSK_RENDERER).toBeUndefined();
      expect(execEnvs[execEnvs.length - 1]?.NO_AT_BRIDGE).toBeUndefined();
      expect(spawnEnvs[0]?.DISPLAY).toBeUndefined();
      expect(spawnEnvs[0]?.GSK_RENDERER).toBeUndefined();
      expect(spawnEnvs[0]?.NO_AT_BRIDGE).toBeUndefined();
      session?.close();
      await vm.destroy();
    });

    it("loads cached kernel Response and distro from CacheStorage with zero fetch calls and supports loadKernel override", async () => {
      const originalCaches = (globalThis as any).caches;
      const originalFetch = globalThis.fetch;
      const { UNKERNEL_ASSET_CACHE_NAME } =
        await import("./unkernel-asset-cache.js");
      const { UNKERNEL_RELEASE_TAG } = await import("./unkernel-assets.js");

      const cachedMap = new Map<string, any>();
      const makeCachedResponse = (bytes: Uint8Array) => ({
        ok: true,
        status: 200,
        headers: { get: () => String(bytes.length) },
        clone() {
          return makeCachedResponse(bytes);
        },
        async arrayBuffer() {
          return bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
          );
        },
        async text() {
          return new TextDecoder().decode(bytes);
        },
      });

      const base = `https://static.example/unkernel/assets/${UNKERNEL_RELEASE_TAG}/`;
      const kernelBytes = new Uint8Array([0, 97, 115, 109]);
      const distroBytes = new Uint8Array([10, 20, 30, 40]);
      cachedMap.set(`${base}unkernel.wasm`, makeCachedResponse(kernelBytes));
      cachedMap.set(`${base}alpine.erofs`, makeCachedResponse(distroBytes));

      (globalThis as any).caches = {
        async open(name: string) {
          expect(name).toBe(UNKERNEL_ASSET_CACHE_NAME);
          return {
            async match(req: string) {
              const found = cachedMap.get(String(req));
              return found ? found.clone() : undefined;
            },
            async put() {},
            async keys() {
              return [];
            },
            async delete() {
              return true;
            },
          };
        },
      };

      const fetchSpy = jest.fn(async () => {
        throw new Error("Should not hit network when cached");
      });
      globalThis.fetch = fetchSpy as any;

      try {
        const capturedKernelArgs: any[] = [];
        const capturedDistros: any[] = [];
        const vm = await createUnkernelVM({
          assetBaseUrl: "https://static.example/unkernel/",
          loadSdk: async () => ({
            MemoryFs: FakeMemoryFs as any,
            createKernel: async (opts: any) => {
              capturedKernelArgs.push(opts.kernel);
              capturedDistros.push(opts.distro);
              return {
                exited: new Promise(() => {}),
                exec: async () => ({
                  stdout: "",
                  stderr: "",
                  exitCode: 0,
                  signal: null,
                }),
                spawn: jest.fn(),
                stop: jest.fn(),
              };
            },
          }),
        });

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(capturedKernelArgs[0]).toBeDefined();
        expect(typeof capturedKernelArgs[0]).not.toBe("string");
        expect(
          new Uint8Array(await capturedKernelArgs[0].arrayBuffer()),
        ).toEqual(kernelBytes);
        expect(capturedDistros[0].size).toBe(4);
        await vm.destroy();

        // Explicit loadKernel override takes precedence
        const customModule = { customWasmModule: true } as any;
        const vmOverride = await (createUnkernelVM as any)({
          assetBaseUrl: "https://static.example/unkernel/",
          loadKernel: async () => customModule,
          loadDistro: async () => new Uint8Array([1, 2]),
          loadSdk: async () => ({
            MemoryFs: FakeMemoryFs as any,
            createKernel: async (opts: any) => {
              capturedKernelArgs.push(opts.kernel);
              return {
                exited: new Promise(() => {}),
                exec: async () => ({
                  stdout: "",
                  stderr: "",
                  exitCode: 0,
                  signal: null,
                }),
                spawn: jest.fn(),
                stop: jest.fn(),
              };
            },
          }),
        });
        expect(capturedKernelArgs[1]).toBe(customModule);
        await vmOverride.destroy();
      } finally {
        (globalThis as any).caches = originalCaches;
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe("createUnkernelBootOutputForwarder", () => {
    it("line-buffers boot output across chunks and suppresses hvc0 console prompts", () => {
      const chunks: string[] = [];
      const forwarder = createUnkernelBootOutputForwarder((chunk) =>
        chunks.push(chunk),
      );
      const enc = new TextEncoder();

      forwarder.push(enc.encode("[    0.330700] erofs: mounted\r\n"));
      forwarder.push(enc.encode("Welcome to Alpine Linux v3.24 "));
      expect(chunks).toEqual(["[    0.330700] erofs: mounted\r\n"]);

      forwarder.push(
        enc.encode(
          "on unkernel (aarch64)\r\n\x1b[36m~\x1b[0m \x1b[35m⇒\x1b[0m ",
        ),
      );
      expect(chunks).toEqual([
        "[    0.330700] erofs: mounted\r\n",
        "Welcome to Alpine Linux v3.24 on unkernel (aarch64)\r\n",
      ]);

      // Subsequent hvc0 output after the hvc0 prompt is ignored
      forwarder.push(enc.encode("late console noise\n"));
      expect(chunks).toEqual([
        "[    0.330700] erofs: mounted\r\n",
        "Welcome to Alpine Linux v3.24 on unkernel (aarch64)\r\n",
      ]);
    });

    it("suppresses plain or split hvc0 prompts and stops after prompt", () => {
      const chunks: string[] = [];
      const forwarder = createUnkernelBootOutputForwarder((chunk) =>
        chunks.push(chunk),
      );
      const enc = new TextEncoder();

      forwarder.push(enc.encode("Booting...\n~ "));
      expect(chunks).toEqual(["Booting...\n"]);

      forwarder.push(enc.encode("⇒ "));
      expect(chunks).toEqual(["Booting...\n"]);

      forwarder.push(enc.encode("should not forward\n"));
      expect(chunks).toEqual(["Booting...\n"]);
    });

    it("discards buffered unterminated partial lines on close and ignores later pushes", () => {
      const chunks: string[] = [];
      const forwarder = createUnkernelBootOutputForwarder((chunk) =>
        chunks.push(chunk),
      );
      const enc = new TextEncoder();

      forwarder.push(enc.encode("Boot line\n/ # "));
      expect(chunks).toEqual(["Boot line\n"]);

      forwarder.close();
      forwarder.push(enc.encode("after close\n"));
      expect(chunks).toEqual(["Boot line\n"]);
    });

    it("filters hvc0 prompt and post-boot hvc0 output in createUnkernelVM", async () => {
      const originalSuspending = (WebAssembly as any).Suspending;
      const originalPromising = (WebAssembly as any).promising;
      (WebAssembly as any).Suspending = function () {};
      (WebAssembly as any).promising = function () {};

      let emitKernelOutput: ((chunk: Uint8Array) => void) | undefined;
      const enc = new TextEncoder();
      const bootChunks: string[] = [];

      try {
        const vm = await createUnkernelVM({
          onBootOutput: (chunk) => bootChunks.push(chunk),
          loadDistro: async () => new Uint8Array(64),
          loadKernel: async () => "https://static.example/unkernel.wasm",
          loadSdk: async () => ({
            checkSupport: async () => ({
              ok: true,
              wasm: true,
              bigint: true,
              jspi: true,
              problems: [],
            }),
            MemoryFs: FakeMemoryFs as any,
            createKernel: async (opts: any) => {
              emitKernelOutput = opts.onOutput;
              opts.onOutput?.(enc.encode("[    0.100000] kernel init\r\n"));
              opts.onOutput?.(
                enc.encode(
                  "Welcome to Alpine Linux v3.24 on unkernel (aarch64)\r\n\x1b[36m~\x1b[0m \x1b[35m⇒\x1b[0m ",
                ),
              );
              return {
                exited: new Promise(() => {}),
                distro: { name: "alpine" },
                exec: async () => ({
                  stdout: "",
                  stderr: "",
                  exitCode: 0,
                  signal: null,
                }),
                spawn: jest.fn(),
                stop: jest.fn(),
              };
            },
          }),
        });

        emitKernelOutput?.(enc.encode("post-boot hvc0 output\r\n"));

        expect(bootChunks.join("")).toBe(
          "[    0.100000] kernel init\r\nWelcome to Alpine Linux v3.24 on unkernel (aarch64)\r\n",
        );

        await vm.destroy();
      } finally {
        (WebAssembly as any).Suspending = originalSuspending;
        (WebAssembly as any).promising = originalPromising;
      }
    });

    it("passes sound sink to createKernel when soundEnabled and onAudioConnection are set, and omits when disabled", async () => {
      const originalSuspending = (WebAssembly as any).Suspending;
      const originalPromising = (WebAssembly as any).promising;
      const originalMessageChannel = (globalThis as any).MessageChannel;
      (WebAssembly as any).Suspending = function () {};
      (WebAssembly as any).promising = function () {};
      const fakePort1: any = {
        onmessage: null,
        postMessage: jest.fn(),
        close: jest.fn(),
        start: jest.fn(),
      };
      const fakePort2: any = {
        postMessage: jest.fn(),
        close: jest.fn(),
      };
      (globalThis as any).MessageChannel = class {
        port1 = fakePort1;
        port2 = fakePort2;
      };

      try {
        const capturedCreateKernelOpts: any[] = [];
        const audioPorts: Array<{ port: MessagePort; meta: any }> = [];

        const vm = await createUnkernelVM({
          soundEnabled: true,
          onAudioConnection: (port, meta) => audioPorts.push({ port, meta }),
          loadDistro: async () => new Uint8Array(64),
          loadKernel: async () => "https://static.example/unkernel.wasm",
          loadSdk: async () => ({
            MemoryFs: FakeMemoryFs as any,
            createKernel: async (opts: any) => {
              capturedCreateKernelOpts.push(opts);
              return {
                exited: new Promise(() => {}),
                exec: async () => ({
                  stdout: "",
                  stderr: "",
                  exitCode: 0,
                  signal: null,
                }),
                spawn: jest.fn(),
                stop: jest.fn(),
              };
            },
          }),
        });

        expect(capturedCreateKernelOpts[0].sound).toBeDefined();
        expect(typeof capturedCreateKernelOpts[0].sound.onChunk).toBe(
          "function",
        );
        expect(audioPorts).toHaveLength(1);
        expect(audioPorts[0]!.meta.engine).toBe("unkernel");
        await vm.destroy();
        expect(fakePort1.postMessage).toHaveBeenCalledWith({
          type: "audio-end",
        });
        expect(fakePort1.close).toHaveBeenCalled();

        const vmDisabled = await createUnkernelVM({
          soundEnabled: false,
          onAudioConnection: () => {
            throw new Error("Should not emit audio connection when disabled");
          },
          loadDistro: async () => new Uint8Array(64),
          loadKernel: async () => "https://static.example/unkernel.wasm",
          loadSdk: async () => ({
            MemoryFs: FakeMemoryFs as any,
            createKernel: async (opts: any) => {
              capturedCreateKernelOpts.push(opts);
              return {
                exited: new Promise(() => {}),
                exec: async () => ({
                  stdout: "",
                  stderr: "",
                  exitCode: 0,
                  signal: null,
                }),
                spawn: jest.fn(),
                stop: jest.fn(),
              };
            },
          }),
        });

        expect(capturedCreateKernelOpts[1].sound).toBeUndefined();
        await vmDisabled.destroy();
      } finally {
        (globalThis as any).MessageChannel = originalMessageChannel;
        (WebAssembly as any).Suspending = originalSuspending;
        (WebAssembly as any).promising = originalPromising;
      }
    });

    it("exposes syncDataDisk() for persistent disks and supports custom diskNamespace", async () => {
      const originalSuspending = (WebAssembly as any).Suspending;
      const originalPromising = (WebAssembly as any).promising;
      (WebAssembly as any).Suspending = function Suspending(fn: unknown) {
        return fn;
      };
      (WebAssembly as any).promising = function promising(fn: unknown) {
        return fn;
      };

      const acquiredLockNames: string[] = [];
      const kernelSync = jest.fn(async () => {});
      const capturedOpts: any[] = [];

      try {
        const spec = await resolveUnkernelDataDiskSpec({
          mode: "persistent",
          diskNamespace: "xeyes-kiosk",
          acquireDiskLock: async (name) => {
            acquiredLockNames.push(String(name));
            return { held: true, release: () => {} };
          },
          estimateStorageQuota: async () => undefined,
        });

        expect(acquiredLockNames).toEqual(["kwdata-xeyes-kiosk"]);
        expect((spec.disks as any)[0].name).toBe("kwdata-xeyes-kiosk");

        const vm = await createUnkernelVM({
          dataDiskMode: "persistent",
          diskNamespace: "xeyes-kiosk",
          acquireDiskLock: async (name) => {
            acquiredLockNames.push(String(name));
            return { held: true, release: () => {} };
          },
          loadDistro: async () => new Uint8Array(64),
          loadKernel: async () => "https://static.example/unkernel.wasm",
          loadSdk: async () => ({
            MemoryFs: FakeMemoryFs as any,
            createKernel: async (opts: any) => {
              capturedOpts.push(opts);
              return {
                exited: new Promise(() => {}),
                exec: async () => ({
                  stdout: "",
                  stderr: "",
                  exitCode: 0,
                  signal: null,
                }),
                spawn: jest.fn(),
                sync: kernelSync,
                stop: jest.fn(),
              };
            },
          }),
        });

        expect(capturedOpts[0].disks[0].name).toBe("kwdata-xeyes-kiosk");
        await vm.syncDataDisk?.();
        expect(kernelSync).toHaveBeenCalledTimes(1);
        await vm.destroy();
      } finally {
        (WebAssembly as any).Suspending = originalSuspending;
        (WebAssembly as any).promising = originalPromising;
      }
    });

    it("stages files into MemoryFs in RAM-only mode without OPFS writes when persistToWorkspace is false", async () => {
      const memFs = new FakeMemoryFs();
      const bridge = new UnkernelWorkspaceBridge(memFs as any);
      const groupId = "stage-ram-only";
      groupTrees.delete(groupId);

      const staged = await bridge.stageFiles(
        [
          {
            name: "../../nested/my photo.png",
            bytes: new TextEncoder().encode("png-1"),
          },
          {
            name: "my photo.png",
            bytes: new TextEncoder().encode("png-2"),
          },
        ],
        {
          persistToWorkspace: false,
          stagingDir: "/home/user/drops",
          groupId,
          db: {} as any,
        },
      );

      expect(staged).toEqual([
        {
          originalName: "../../nested/my photo.png",
          name: "my-photo.png",
          guestPath: "/home/user/drops/my-photo.png",
          uri: "file:///home/user/drops/my-photo.png",
          bytes: 5,
        },
        {
          originalName: "my photo.png",
          name: "my-photo-2.png",
          guestPath: "/home/user/drops/my-photo-2.png",
          uri: "file:///home/user/drops/my-photo-2.png",
          bytes: 5,
        },
      ]);
      expect(
        new TextDecoder().decode(memFs.readFile("/drops/my-photo.png")),
      ).toBe("png-1");
      expect(
        new TextDecoder().decode(memFs.readFile("/drops/my-photo-2.png")),
      ).toBe("png-2");
      expect(groupTrees.get(groupId)).toBeUndefined();
    });

    it("persists staged files to OPFS + MemoryFs and prevents syncHostToGuest from clobbering them", async () => {
      const memFs = new FakeMemoryFs();
      const bridge = new UnkernelWorkspaceBridge(memFs as any);
      const groupId = "stage-persist";
      groupTrees.delete(groupId);

      const staged = await bridge.stageFiles(
        [{ name: "diagram.svg", bytes: new TextEncoder().encode("<svg/>") }],
        {
          persistToWorkspace: true,
          stagingDir: "/home/user/drops",
          groupId,
          db: {} as any,
        },
      );

      expect(staged[0]?.guestPath).toBe("/home/user/drops/diagram.svg");
      const tree = getOrCreateGroupTree(groupId);
      expect(new TextDecoder().decode(tree.get("drops/diagram.svg")!)).toBe(
        "<svg/>",
      );
      expect(
        new TextDecoder().decode(memFs.readFile("/drops/diagram.svg")),
      ).toBe("<svg/>");

      await bridge.syncHostToGuest({ db: {} as any, groupId });
      expect(
        new TextDecoder().decode(memFs.readFile("/drops/diagram.svg")),
      ).toBe("<svg/>");
    });
  });

  describe("releaseTag and distro options", () => {
    it("resolves debian.erofs for selected releaseTag, skips Alpine apk repo rewrite, and runs Debian http repo rewrite", async () => {
      let debianRewriteOut = "";
      const sync = jest.fn(async () => true);
      const exec = jest.fn<any>(async (_f: string, args: string[]) => {
        if (args[1] === DEBIAN_PACKAGES_HTTP_REWRITE_CMD) {
          return {
            stdout: debianRewriteOut,
            stderr: "",
            exitCode: 0,
            signal: null,
          };
        }
        return {
          stdout: "",
          stderr: "",
          exitCode: 0,
          signal: null,
        };
      });
      const loadDistro = jest.fn(async () => new Uint8Array(64));
      const createKernel = jest.fn<any>(async () => ({
        exited: new Promise(() => {}),
        distro: { name: "debian" },
        exec,
        sync,
        spawn: jest.fn(),
        stop: jest.fn(),
      }));

      const vm = await createUnkernelVM({
        assetBaseUrl: "https://xt-ml.github.io/unkernel/",
        releaseTag: "v0.3.0-261211-8c60aa6",
        distro: "debian",
        allowFullInternetAccess: true,
        netMode: "packages",
        dataDiskMode: "persistent",
        loadDistro,
        loadSdk: async () => ({
          MemoryFs: FakeMemoryFs as any,
          fetchRoutes: jest.fn((_inner: any, routes: any) => routes),
          createKernel,
        }),
      });

      expect(loadDistro).toHaveBeenCalledWith(
        "https://xt-ml.github.io/unkernel/assets/v0.3.0-261211-8c60aa6/debian.erofs",
      );
      expect(createKernel).toHaveBeenCalledWith(
        expect.objectContaining({
          kernel:
            "https://xt-ml.github.io/unkernel/assets/v0.3.0-261211-8c60aa6/unkernel.wasm",
        }),
      );
      const ranApkRewrite = exec.mock.calls.some((call) =>
        String(call[1]?.[1] ?? "").includes("/etc/apk/repositories"),
      );
      const ranAptRewrite = exec.mock.calls.some(
        (call) => call[1]?.[1] === DEBIAN_PACKAGES_HTTP_REWRITE_CMD,
      );
      expect(ranApkRewrite).toBe(false);
      expect(ranAptRewrite).toBe(true);
      expect(sync).not.toHaveBeenCalled();
      await vm.destroy();

      debianRewriteOut = "changed\n";
      sync.mockClear();
      const vmChanged = await createUnkernelVM({
        assetBaseUrl: "https://xt-ml.github.io/unkernel/",
        releaseTag: "v0.3.0-261211-8c60aa6",
        distro: "debian",
        allowFullInternetAccess: true,
        netMode: "packages",
        dataDiskMode: "persistent",
        loadDistro,
        loadSdk: async () => ({
          MemoryFs: FakeMemoryFs as any,
          fetchRoutes: jest.fn((_inner: any, routes: any) => routes),
          createKernel,
        }),
      });
      expect(sync).toHaveBeenCalledTimes(1);
      await vmChanged.destroy();
    });

    it("spawns /bin/bash -l for Debian interactive terminals and /bin/sh -l for Alpine", async () => {
      const makeVm = async (distro: "alpine" | "debian") => {
        const spawn = jest.fn<any>(async () => ({
          output: new ReadableStream({
            start(controller) {
              controller.close();
            },
          }),
          write: jest.fn(async () => {}),
          resize: jest.fn(),
          close: jest.fn(async () => {}),
        }));
        const vm = await createUnkernelVM({
          distro,
          loadDistro: async () => new Uint8Array(64),
          loadSdk: async () => ({
            MemoryFs: FakeMemoryFs as any,
            createKernel: async () => ({
              exited: new Promise(() => {}),
              exec: async () => ({
                stdout: "",
                stderr: "",
                exitCode: 0,
                signal: null,
              }),
              spawn,
              stop: jest.fn(),
            }),
          }),
        });
        return { vm, spawn };
      };

      const debian = await makeVm("debian");
      const debianSession = debian.vm.createTerminalSession!(
        jest.fn(),
        jest.fn(),
      );
      await new Promise((r) => setTimeout(r, 10));
      expect(debian.spawn).toHaveBeenCalledWith(
        "/bin/bash",
        ["-l"],
        expect.any(Object),
      );
      debianSession.close();
      await debian.vm.destroy();

      const alpine = await makeVm("alpine");
      const alpineSession = alpine.vm.createTerminalSession!(
        jest.fn(),
        jest.fn(),
      );
      await new Promise((r) => setTimeout(r, 10));
      expect(alpine.spawn).toHaveBeenCalledWith(
        "/bin/sh",
        ["-l"],
        expect.any(Object),
      );
      alpineSession.close();
      await alpine.vm.destroy();
    });

    it("Phase 4: honors minMemoryMiB floor on auto without overriding explicit settings, parallelizes post-readiness boot setup, and skips unchanged files via metadata fast path", async () => {
      // 1. minMemoryMiB floor
      const sdkMem = { autoMemoryMiB: () => ({ mib: 512, why: "default" }) };
      expect(
        (resolveUnkernelMemoryMiB as any)("auto", sdkMem, {
          minMemoryMiB: 1024,
        }),
      ).toBe(1024);
      expect(
        (resolveUnkernelMemoryMiB as any)("auto", sdkMem, {
          minMemoryMiB: 4096,
        }),
      ).toBe(2048);
      expect(
        (resolveUnkernelMemoryMiB as any)(512, sdkMem, { minMemoryMiB: 1024 }),
      ).toBe(512);
      expect(
        (resolveUnkernelMemoryMiB as any)(2048, sdkMem, { minMemoryMiB: 1024 }),
      ).toBe(2048);

      // 2. Parallel post-readiness boot setup (X11 + packages rewrite overlap)
      let capturedMem: number | undefined;
      let releaseX11!: () => void;
      let rewriteStartedWhileX11Pending = false;
      let x11Pending = false;

      const parallelVm = await (createUnkernelVM as any)({
        memoryMiB: "auto",
        minMemoryMiB: 1024,
        allowFullInternetAccess: true,
        netMode: "packages",
        x11Enabled: true,
        onX11Connection: jest.fn(),
        loadDistro: async () => new Uint8Array(64),
        loadSdk: async () => ({
          MemoryFs: FakeMemoryFs as any,
          autoMemoryMiB: () => ({ mib: 512, why: "default" }),
          fetchRoutes: jest.fn(() => ({ kind: "fetchRoutes" })),
          createKernel: async (opts: any) => {
            capturedMem = opts.memoryMiB;
            return {
              exited: new Promise(() => {}),
              exec: async (_file: string, args: string[]) => {
                const cmd = args[1] ?? "";
                if (cmd === "true") {
                  return { stdout: "", stderr: "", exitCode: 0, signal: null };
                }
                if (cmd.includes("/tmp/x11-up")) {
                  x11Pending = true;
                  await new Promise<void>((resolve) => {
                    releaseX11 = resolve;
                  });
                  x11Pending = false;
                  return { stdout: "", stderr: "", exitCode: 0, signal: null };
                }
                if (cmd === ALPINE_PACKAGES_HTTP_REWRITE_CMD) {
                  if (x11Pending) {
                    rewriteStartedWhileX11Pending = true;
                    releaseX11?.();
                  }
                  return { stdout: "", stderr: "", exitCode: 0, signal: null };
                }
                return { stdout: "", stderr: "", exitCode: 0, signal: null };
              },
              spawn: jest.fn(),
              stop: jest.fn(),
            };
          },
        }),
      });
      expect(capturedMem).toBe(1024);
      expect(rewriteStartedWhileX11Pending).toBe(true);
      await parallelVm.destroy();

      // 3. UnkernelWorkspaceBridge metadata fast path
      const origGetGroupDir = (await import("../storage/get-group-dir.js"))
        .getGroupDir as jest.Mock;
      let mtime = 1700000000000;
      let content = new Uint8Array([1, 2, 3, 4]);
      const arrayBufferSpy = jest.fn(async () => content.slice().buffer);
      const customDir = {
        kind: "directory",
        name: "meta-group",
        async *entries() {
          yield ["doc.txt", { kind: "file", name: "doc.txt" }];
        },
        async getDirectoryHandle() {
          throw new Error("unexpected");
        },
        async getFileHandle() {
          return {
            kind: "file",
            name: "doc.txt",
            async getFile() {
              return {
                lastModified: mtime,
                size: content.byteLength,
                arrayBuffer: arrayBufferSpy,
              };
            },
          };
        },
      };
      origGetGroupDir.mockResolvedValueOnce(customDir);
      origGetGroupDir.mockResolvedValueOnce(customDir);
      origGetGroupDir.mockResolvedValueOnce(customDir);

      const memFs = new FakeMemoryFs();
      const readFileSpy = jest.spyOn(memFs, "readFile");
      const bridge = new UnkernelWorkspaceBridge(memFs as any);
      const ctx = { db: {} as any, groupId: "meta-group" };

      await bridge.syncHostToGuest(ctx);
      expect(arrayBufferSpy).toHaveBeenCalledTimes(1);

      arrayBufferSpy.mockClear();
      readFileSpy.mockClear();
      // Second sync with identical (lastModified, size) must skip full byte read
      await bridge.syncHostToGuest(ctx);
      expect(arrayBufferSpy).not.toHaveBeenCalled();
      expect(readFileSpy).not.toHaveBeenCalled();

      // Changing lastModified triggers full re-sync
      mtime += 1000;
      content = new Uint8Array([9, 8, 7, 6]);
      await bridge.syncHostToGuest(ctx);
      expect(arrayBufferSpy).toHaveBeenCalledTimes(1);
      expect(Array.from(memFs.readFile("/doc.txt"))).toEqual([9, 8, 7, 6]);
      bridge.dispose();
    });
  });
});

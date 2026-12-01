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
  UnkernelWorkspaceBridge,
  checkUnkernelRuntimeSupport,
  createMemoryBlockDevice,
  createUnkernelVM,
  fetchDistroBlockDevice,
  isPrivateOrLoopbackHost,
  normalizeWorkspaceRelPath,
  resolveUnkernelNetOption,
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
      return;
    }
    if (!opts.force) throw new Error(`ENOENT: ${norm}`);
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
  });

  describe("boot, execution, and teardown", () => {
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
        "http://localhost:8888/assets/v0.3.0-261130-3ef745b/alpine.erofs",
      );
      expect(createKernel).toHaveBeenCalledWith(
        expect.objectContaining({
          kernel:
            "http://localhost:8888/assets/v0.3.0-261130-3ef745b/unkernel.wasm",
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
  });
});

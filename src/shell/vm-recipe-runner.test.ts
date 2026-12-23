import { jest } from "@jest/globals";
import { CONFIG_KEYS } from "../config/config.js";
import { normalizeSiteConfigWebVM } from "../utils/webvm-config.js";
import {
  buildConfigureApkRepositoriesCommand,
  runWebVMKioskPipeline,
  type VMKioskStagePayload,
  type WebVMKioskRunnerDeps,
} from "./vm-recipe-runner.js";

function makeKioskConfig(overrides: Record<string, any> = {}) {
  return normalizeSiteConfigWebVM({
    webvm: {
      enabled: true,
      mode: "kiosk",
      runtime: {
        engine: "unkernel",
        bootMode: "eager",
        commandTimeoutSec: 300,
      },
      storage: { dataDiskMode: "persistent", diskNamespace: "test-kiosk" },
      network: {
        provision: { internetAccess: true, netMode: "packages" },
        runtime: { internetAccess: false, netMode: "off" },
      },
      recipes: [
        {
          id: "xeyes-demo",
          name: "Xeyes",
          packages: { apk: ["xeyes"] },
          files: [
            {
              content: "#!/bin/sh\necho ready\n",
              dest: "/usr/local/bin/kiosk-prep",
              mode: "0755",
            },
          ],
          setup: ["sh /usr/local/bin/kiosk-prep"],
          check: "command -v xeyes >/dev/null 2>&1",
          entrypoint: ["xeyes"],
        },
      ],
      ...overrides,
    },
  })!;
}

function makeFakeDeps(
  options: {
    storedState?: string | null;
    checkPasses?: () => boolean;
    diskMode?: "persistent" | "ephemeral" | "tmpfs";
    fetchMap?: Record<string, Uint8Array>;
  } = {},
) {
  const executed: Array<{ cmd: string; netOverride: any }> = [];
  const bootCalls: Array<any> = [];
  let currentNetOverride: any = null;
  const distroOverrides: Array<string | null> = [];
  let stored = new Map<string, string>();
  if (typeof options.storedState === "string") {
    stored.set(CONFIG_KEYS.VM_RECIPE_STATE, options.storedState);
  }
  let ready = false;
  let bootMode: "disabled" | "auto" | "9p" | "ext2" = "auto";
  let installed = false;

  const deps: WebVMKioskRunnerDeps = {
    getBootMode: () => bootMode,
    setBootMode: (m) => {
      bootMode = m;
    },
    setDistroOverride: (d) => {
      distroOverrides.push(d);
    },
    setProvisionNetworkOverride: (ov) => {
      currentNetOverride = ov ? { ...ov } : null;
    },
    bootVM: jest.fn(async () => {
      bootCalls.push(currentNetOverride);
      ready = true;
    }),
    shutdownVM: jest.fn(async () => {
      ready = false;
    }),
    syncVMDataDisk: jest.fn(async () => {}),
    getVMStatus: () => ({
      ready,
      booting: false,
      bootAttempted: true,
      error: null,
      engine: "unkernel",
      mode: "9p",
      netMode: currentNetOverride?.netMode ?? "off",
      diskMode: options.diskMode ?? "persistent",
    }),
    execute: jest.fn(async (cmd: string) => {
      executed.push({ cmd, netOverride: currentNetOverride });
      if (cmd.includes("command -v xeyes")) {
        const ok = options.checkPasses ? options.checkPasses() : installed;
        return {
          stdout: "",
          stderr: ok ? "" : "not found",
          exitCode: ok ? 0 : 1,
          timedOut: false,
        };
      }
      if (cmd.includes("apk add")) {
        installed = true;
      }
      if (cmd.includes("uname -m")) {
        return {
          stdout: "aarch64\n",
          stderr: "",
          exitCode: 0,
          timedOut: false,
        };
      }
      if (cmd.includes("echo $!")) {
        return { stdout: "42\n", stderr: "", exitCode: 0, timedOut: false };
      }
      return { stdout: "", stderr: "", exitCode: 0, timedOut: false };
    }),
    getConfig: async (key) => stored.get(key) ?? null,
    setConfig: async (key, value) => {
      stored.set(key, value);
    },
    fetchBytes: async (url) => {
      if (options.fetchMap && options.fetchMap[url]) {
        return options.fetchMap[url]!;
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
    computeSha256: async (bytes) => {
      const { createHash } = await import("node:crypto");
      return createHash("sha256").update(bytes).digest("hex");
    },
    computeRecipeHash: async () => "recipe-hash-v1",
  };

  return { deps, executed, bootCalls, stored, distroOverrides };
}

describe("vm-recipe-runner", () => {
  it("reports the longest resolved recipe healthcheck timeout, or the kiosk fallback", async () => {
    const config = makeKioskConfig({
      recipes: [
        { id: "local", healthcheck: { type: "x11-window", timeoutMs: 30_000 } },
        "./remote.json",
      ],
    });
    const { deps } = makeFakeDeps({
      fetchMap: {
        "./remote.json": new TextEncoder().encode(
          JSON.stringify({
            id: "remote",
            healthcheck: { type: "x11-window", timeoutMs: 60_000 },
          }),
        ),
      },
    });
    const stages: VMKioskStagePayload[] = [];
    expect(
      (
        await runWebVMKioskPipeline({
          config,
          deps,
          onStage: (s) => stages.push(s),
        })
      ).ok,
    ).toBe(true);
    expect(stages.find((s) => s.exitDelayMs !== undefined)?.exitDelayMs).toBe(
      60_000,
    );

    const fallback = makeKioskConfig({ recipes: [] });
    const fallbackStages: VMKioskStagePayload[] = [];
    const fallbackDeps = makeFakeDeps();
    await runWebVMKioskPipeline({
      config: fallback,
      deps: fallbackDeps.deps,
      onStage: (s) => fallbackStages.push(s),
    });
    expect(
      fallbackStages.find((s) => s.exitDelayMs !== undefined)?.exitDelayMs,
    ).toBe(fallback.kiosk.readyTimeoutMs);
  });

  it("provisions directly on first boot, syncs disk, locks runtime network off, and launches detached", async () => {
    const config = makeKioskConfig({
      network: {
        provision: {
          internetAccess: true,
          netMode: "packages",
          alpineCacheMirror: "https://xt-ml.github.io/xeyes-assets/",
        },
        runtime: { internetAccess: false, netMode: "off" },
      },
    });
    const { deps, executed, bootCalls, stored } = makeFakeDeps();
    const stages: VMKioskStagePayload[] = [];

    const result = await runWebVMKioskPipeline({
      config,
      onStage: (s) => stages.push(s),
      deps,
    });

    expect(result.ok).toBe(true);
    expect(result.provisioned).toBe(true);
    expect(result.selfHealed).toBe(false);
    expect(bootCalls).toEqual([
      {
        allowFullInternetAccess: true,
        netMode: "packages",
        alpineCacheMirror: "https://xt-ml.github.io/xeyes-assets/",
      },
      null,
    ]);
    expect(deps.syncVMDataDisk).toHaveBeenCalledTimes(1);
    expect(
      executed.some((e) => e.cmd.includes("apk add --no-cache xeyes")),
    ).toBe(true);
    expect(
      executed.some((e) => e.cmd.includes("/usr/local/bin/kiosk-prep")),
    ).toBe(true);
    expect(
      executed.some(
        (e) =>
          e.cmd.includes("</dev/null") &&
          e.cmd.includes("xeyes") &&
          e.cmd.includes("echo $!"),
      ),
    ).toBe(true);

    const savedState = JSON.parse(stored.get(CONFIG_KEYS.VM_RECIPE_STATE)!);
    expect(savedState.hash).toBe("recipe-hash-v1");
    expect(savedState.recipeIds).toEqual(["xeyes-demo"]);
    expect(stages.map((s) => s.stage)).toContain("provisioning");
    expect(stages.map((s) => s.message)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Downloading and installing packages"),
        "Running setup for Xeyes...",
      ]),
    );
    expect(stages.map((s) => s.stage)).toContain("syncing");
    expect(stages[stages.length - 1]?.stage).toBe("ready");
  });

  it("reports package command output and a meaningful timeout error", async () => {
    const config = makeKioskConfig();
    const { deps } = makeFakeDeps();
    const execute = deps.execute;
    deps.execute = async (command, timeout, signal) =>
      command.includes("apk add")
        ? {
            stdout: "(1/2) Installing xeyes",
            stderr: "",
            exitCode: 1,
            timedOut: true,
          }
        : execute(command, timeout, signal);
    const stages: VMKioskStagePayload[] = [];
    const result = await runWebVMKioskPipeline({
      config,
      deps,
      onStage: (stage) => stages.push(stage),
    });
    expect(
      stages.some((stage) => stage.log?.includes("Installing xeyes")),
    ).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("command timed out after 300s");
  });

  it("forwards command output before provisioning finishes without replaying it", async () => {
    const config = makeKioskConfig();
    const { deps } = makeFakeDeps();
    const execute = deps.execute;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let outputStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      outputStarted = resolve;
    });
    deps.execute = async (command, timeout, signal, onOutput) => {
      if (command.includes("apk add")) {
        onOutput?.("(1/2) Installing ");
        outputStarted();
        await blocked;
        onOutput?.("xeyes\n");
      }
      return execute(command, timeout, signal);
    };
    const stages: VMKioskStagePayload[] = [];
    const run = runWebVMKioskPipeline({
      config,
      deps,
      onStage: (stage) => stages.push(stage),
    });
    await started;
    expect(stages.some((stage) => stage.log?.includes("$ apk add"))).toBe(true);
    expect(stages.map((stage) => stage.logChunk).join("")).toContain(
      "(1/2) Installing ",
    );
    release();
    expect((await run).ok).toBe(true);
    expect(stages.map((stage) => stage.logChunk).join("")).toContain(
      "(1/2) Installing xeyes\n",
    );
  });

  it("boots fast path offline on subsequent boots when state matches and check passes", async () => {
    const config = makeKioskConfig();
    const { deps, executed, bootCalls } = makeFakeDeps({
      storedState: JSON.stringify({
        hash: "recipe-hash-v1",
        appliedAt: "2026-12-11T00:00:00.000Z",
        recipeIds: ["xeyes-demo"],
        engine: "unkernel",
      }),
      checkPasses: () => true,
    });

    const result = await runWebVMKioskPipeline({ config, deps });

    expect(result.ok).toBe(true);
    expect(result.provisioned).toBe(false);
    expect(result.selfHealed).toBe(false);
    expect(bootCalls).toEqual([null]);
    expect(executed.some((e) => e.cmd.includes("apk add"))).toBe(false);
    expect(
      executed.some(
        (e) => e.cmd.includes("</dev/null") && e.cmd.includes("xeyes"),
      ),
    ).toBe(true);
  });

  it("self-heals exactly once when offline check fails, then locks runtime network back down", async () => {
    const config = makeKioskConfig();
    let binaryExists = false;
    const { deps, bootCalls, executed } = makeFakeDeps({
      storedState: JSON.stringify({
        hash: "recipe-hash-v1",
        appliedAt: "2026-12-11T00:00:00.000Z",
        recipeIds: ["xeyes-demo"],
        engine: "unkernel",
      }),
      checkPasses: () => binaryExists,
    });

    const origExec = deps.execute;
    deps.execute = jest.fn(async (cmd, timeout, sig) => {
      if (cmd.includes("apk add")) {
        binaryExists = true;
      }
      return origExec(cmd, timeout, sig);
    });

    const result = await runWebVMKioskPipeline({ config, deps });

    expect(result.ok).toBe(true);
    expect(result.provisioned).toBe(true);
    expect(result.selfHealed).toBe(true);
    expect(bootCalls).toEqual([
      null,
      { allowFullInternetAccess: true, netMode: "packages" },
      null,
    ]);
    expect(executed.some((e) => e.cmd.includes("apk add"))).toBe(true);
    expect(deps.syncVMDataDisk).toHaveBeenCalledTimes(1);
  });

  it("does not reboot after self-heal on ephemeral disk so provisioned binaries are preserved (multi-tab kiosk)", async () => {
    const config = makeKioskConfig();
    let binaryExists = false;
    let bootCount = 0;
    const { deps, bootCalls, executed } = makeFakeDeps({
      diskMode: "ephemeral",
      storedState: JSON.stringify({
        hash: "recipe-hash-v1",
        appliedAt: "2026-12-11T00:00:00.000Z",
        recipeIds: ["xeyes-demo"],
        engine: "unkernel",
      }),
      checkPasses: () => binaryExists,
    });

    const origBoot = deps.bootVM;
    deps.bootVM = jest.fn(async () => {
      bootCount += 1;
      if (bootCount > 1) {
        // Rebooting an ephemeral VM wipes its snapshot disk back to the base image
        binaryExists = false;
      }
      await origBoot();
    });
    const origExec = deps.execute;
    deps.execute = jest.fn(async (cmd, timeout, sig) => {
      if (cmd.includes("apk add")) {
        binaryExists = true;
      }
      return origExec(cmd, timeout, sig);
    });

    const result = await runWebVMKioskPipeline({ config, deps });

    expect(result.ok).toBe(true);
    expect(result.provisioned).toBe(true);
    expect(result.selfHealed).toBe(true);
    expect(result.activeDiskMode).toBe("ephemeral");
    expect(binaryExists).toBe(true);
    expect(bootCalls).toEqual([
      null,
      { allowFullInternetAccess: true, netMode: "packages" },
    ]);
    expect(deps.syncVMDataDisk).not.toHaveBeenCalled();
    expect(
      executed.some(
        (e) => e.cmd.includes("</dev/null") && e.cmd.includes("xeyes"),
      ),
    ).toBe(true);
  });

  it("does not reboot after initial provision on ephemeral disk", async () => {
    const config = makeKioskConfig();
    let binaryExists = false;
    const { deps, bootCalls } = makeFakeDeps({
      diskMode: "ephemeral",
      checkPasses: () => binaryExists,
    });
    const origBoot = deps.bootVM;
    let bootCount = 0;
    deps.bootVM = jest.fn(async () => {
      bootCount += 1;
      if (bootCount > 1) {
        binaryExists = false;
      }
      await origBoot();
    });
    const origExec = deps.execute;
    deps.execute = jest.fn(async (cmd, timeout, sig) => {
      if (cmd.includes("apk add")) {
        binaryExists = true;
      }
      return origExec(cmd, timeout, sig);
    });

    const result = await runWebVMKioskPipeline({ config, deps });

    expect(result.ok).toBe(true);
    expect(result.provisioned).toBe(true);
    expect(result.activeDiskMode).toBe("ephemeral");
    expect(binaryExists).toBe(true);
    expect(bootCalls).toEqual([
      { allowFullInternetAccess: true, netMode: "packages" },
    ]);
    expect(deps.syncVMDataDisk).not.toHaveBeenCalled();
  });

  it("fails gracefully without infinite loop if check still fails after provisioning", async () => {
    const config = makeKioskConfig();
    const { deps, bootCalls } = makeFakeDeps({
      checkPasses: () => false,
    });
    const stages: VMKioskStagePayload[] = [];

    const result = await runWebVMKioskPipeline({
      config,
      onStage: (s) => stages.push(s),
      deps,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/check failed/i);
    expect(bootCalls).toHaveLength(1);
    expect(stages[stages.length - 1]?.stage).toBe("error");
  });

  it("does not persist VM_RECIPE_STATE when disk is downgraded to ephemeral", async () => {
    const config = makeKioskConfig();
    const { deps, stored } = makeFakeDeps({ diskMode: "ephemeral" });

    const result = await runWebVMKioskPipeline({ config, deps });

    expect(result.ok).toBe(true);
    expect(stored.has(CONFIG_KEYS.VM_RECIPE_STATE)).toBe(false);
    expect(deps.syncVMDataDisk).not.toHaveBeenCalled();
  });

  it("verifies sha256 when fetching external recipe files and rejects tampering", async () => {
    const badBytes = new TextEncoder().encode("tampered!");
    const config = makeKioskConfig({
      recipes: [
        {
          id: "fetch-test",
          name: "Fetch Test",
          files: [
            {
              src: "webvm-recipes/fetch-test/run.sh",
              dest: "/usr/local/bin/run.sh",
              sha256: "0".repeat(64),
            },
          ],
          entrypoint: ["run.sh"],
        },
      ],
    });
    const { deps } = makeFakeDeps({
      fetchMap: { "webvm-recipes/fetch-test/run.sh": badBytes },
    });

    const result = await runWebVMKioskPipeline({ config, deps });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/sha-256|sha256|mismatch/i);
  });

  it("skips detached GUI spawn when surface is terminal", async () => {
    const config = makeKioskConfig({
      kiosk: { surface: "terminal" },
      recipes: [
        {
          id: "term-demo",
          name: "Terminal Demo",
          packages: { apk: ["htop"] },
          check: "command -v htop >/dev/null 2>&1",
          entrypoint: ["htop"],
        },
      ],
    });
    const { deps, executed } = makeFakeDeps({ checkPasses: () => true });

    const result = await runWebVMKioskPipeline({ config, deps });
    expect(result.ok).toBe(true);
    expect(executed.some((e) => e.cmd.includes("</dev/null"))).toBe(false);
  });

  it("buildConfigureApkRepositoriesCommand reconciles versioned, tagged, and personal repos via /bin/sh", async () => {
    const { execFileSync } = await import("node:child_process");
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sc-repo-cfg-"));
    try {
      const binDir = path.join(tmpDir, "bin");
      fs.mkdirSync(binDir);
      const fakeSudo = path.join(binDir, "sudo");
      fs.writeFileSync(
        fakeSudo,
        '#!/bin/sh\n[ "$1" = "-n" ] && shift\nexec "$@"\n',
        { mode: 0o755 },
      );

      const reposFile = path.join(tmpDir, "repositories");
      const relFile = path.join(tmpDir, "alpine-release");
      const testEnv = {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH || "/usr/bin:/bin"}`,
        ALPINE_REPOS_FILE: reposFile,
        ALPINE_RELEASE_FILE: relFile,
      };
      fs.writeFileSync(relFile, "3.24.4\n");
      fs.writeFileSync(
        reposFile,
        "http://dl-cdn.alpinelinux.org/alpine/v3.24/main\nhttp://dl-cdn.alpinelinux.org/alpine/v3.24/community\n",
      );

      // 1. Replace mode with versioned + @testing + @personal in packages mode
      const replacePackagesCmd = buildConfigureApkRepositoriesCommand(
        [
          "https://dl-cdn.alpinelinux.org/alpine/v3.25/main",
          "https://dl-cdn.alpinelinux.org/alpine/v3.25/community",
          "@testing https://dl-cdn.alpinelinux.org/alpine/edge/testing",
          "@personal https://apk.example.com/alpine/personal",
        ],
        { rewriteDlCdnToHttp: true },
      );
      execFileSync("/bin/sh", ["-c", replacePackagesCmd], {
        env: testEnv,
      });
      const expectedPackages = [
        "http://dl-cdn.alpinelinux.org/alpine/v3.25/main",
        "http://dl-cdn.alpinelinux.org/alpine/v3.25/community",
        "@testing http://dl-cdn.alpinelinux.org/alpine/edge/testing",
        "@personal https://apk.example.com/alpine/personal",
        "",
      ].join("\n");
      expect(fs.readFileSync(reposFile, "utf8")).toBe(expectedPackages);

      // 2. Replace mode with rewriteDlCdnToHttp=false keeps https:// URLs verbatim
      const replaceHttpsCmd = buildConfigureApkRepositoriesCommand(
        [
          "https://dl-cdn.alpinelinux.org/alpine/v3.25/main",
          "https://dl-cdn.alpinelinux.org/alpine/v3.25/community",
          "@testing https://dl-cdn.alpinelinux.org/alpine/edge/testing",
        ],
        { rewriteDlCdnToHttp: false },
      );
      execFileSync("/bin/sh", ["-c", replaceHttpsCmd], {
        env: testEnv,
      });
      expect(fs.readFileSync(reposFile, "utf8")).toBe(
        [
          "https://dl-cdn.alpinelinux.org/alpine/v3.25/main",
          "https://dl-cdn.alpinelinux.org/alpine/v3.25/community",
          "@testing https://dl-cdn.alpinelinux.org/alpine/edge/testing",
          "",
        ].join("\n"),
      );

      // 3. Additive mode merges shorthands + @personal idempotently
      fs.writeFileSync(
        reposFile,
        "https://dl-cdn.alpinelinux.org/alpine/v3.24/main\n",
      );
      const mergeCmd = buildConfigureApkRepositoriesCommand(
        [
          "main",
          "community",
          "@testing",
          "@personal https://apk.example.com/alpine/personal",
        ],
        { rewriteDlCdnToHttp: true },
      );
      const runMerge = () =>
        execFileSync("/bin/sh", ["-c", mergeCmd], {
          env: testEnv,
        });
      runMerge();
      const expectedMerged = [
        "http://dl-cdn.alpinelinux.org/alpine/v3.24/main",
        "http://dl-cdn.alpinelinux.org/alpine/v3.24/community",
        "@testing http://dl-cdn.alpinelinux.org/alpine/edge/testing",
        "@personal https://apk.example.com/alpine/personal",
        "",
      ].join("\n");
      expect(fs.readFileSync(reposFile, "utf8")).toBe(expectedMerged);

      // Second run is idempotent
      runMerge();
      expect(fs.readFileSync(reposFile, "utf8")).toBe(expectedMerged);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("stages /etc/apk/keys/* before repository setup and apk add without duplicating non-key files", async () => {
    const config = makeKioskConfig({
      network: {
        provision: { internetAccess: true, netMode: "wisp" },
        runtime: { internetAccess: false, netMode: "off" },
      },
      recipes: [
        {
          id: "personal-repo-app",
          name: "Personal Repo App",
          repositories: [
            "main",
            "community",
            "@testing https://dl-cdn.alpinelinux.org/alpine/edge/testing",
            "@personal https://apk.example.com/alpine/personal",
          ],
          packages: { apk: ["curl", "foo@testing", "bar@personal"] },
          files: [
            {
              content:
                "-----BEGIN PUBLIC KEY-----\nABC\n-----END PUBLIC KEY-----\n",
              dest: "/etc/apk/keys/personal.rsa.pub",
              mode: "0644",
            },
            {
              content: "#!/bin/sh\necho ok\n",
              dest: "/usr/local/bin/prep.sh",
              mode: "0755",
            },
          ],
          check: "command -v bar >/dev/null 2>&1",
          entrypoint: ["bar"],
        },
      ],
    });
    const { deps, executed } = makeFakeDeps({ checkPasses: () => false });
    const origExec = deps.execute;
    let barInstalled = false;
    deps.execute = jest.fn(async (cmd, t, s) => {
      if (cmd.includes("apk add")) {
        barInstalled = true;
      }
      if (cmd.includes("command -v bar")) {
        return {
          stdout: "",
          stderr: barInstalled ? "" : "missing",
          exitCode: barInstalled ? 0 : 1,
          timedOut: false,
        };
      }
      return origExec(cmd, t, s);
    });

    const result = await runWebVMKioskPipeline({ config, deps });
    expect(result.ok).toBe(true);

    const keyWriteIdx = executed.findIndex((e) =>
      e.cmd.includes("/etc/apk/keys/personal.rsa.pub"),
    );
    const repoCfgIdx = executed.findIndex((e) =>
      e.cmd.includes("@personal https://apk.example.com/alpine/personal"),
    );
    const apkAddIdx = executed.findIndex((e) =>
      e.cmd.includes("apk add --no-cache"),
    );
    const nonKeyFinalizes = executed
      .map((e, i) =>
        e.cmd.includes("mv -f") && e.cmd.includes("/usr/local/bin/prep.sh")
          ? i
          : -1,
      )
      .filter((i) => i >= 0);

    expect(keyWriteIdx).toBeGreaterThanOrEqual(0);
    expect(repoCfgIdx).toBeGreaterThan(keyWriteIdx);
    expect(apkAddIdx).toBeGreaterThan(repoCfgIdx);
    expect(executed[repoCfgIdx]!.cmd).toContain(
      "@testing https://dl-cdn.alpinelinux.org/alpine/edge/testing",
    );
    expect(executed[apkAddIdx]!.cmd).toContain("'foo@testing'");
    expect(executed[apkAddIdx]!.cmd).toContain("'bar@personal'");
    // Non-key file should only be staged once (not duplicated by Pass 1 + Pass 2)
    expect(nonKeyFinalizes).toHaveLength(1);
    expect(nonKeyFinalizes[0]!).toBeGreaterThan(apkAddIdx);
  });

  it("enforces recipe target.distro (debian or alpine) and defaults to alpine when omitted", async () => {
    const debianConfig = makeKioskConfig({
      recipes: [
        {
          id: "debian-app",
          name: "Debian App",
          target: { os: "linux", distro: "debian", arch: ["aarch64"] },
          packages: { apt: ["x11-apps"] },
          check: "command -v xeyes >/dev/null 2>&1",
          entrypoint: ["xeyes"],
        },
      ],
    });
    const debFake = makeFakeDeps({ checkPasses: () => false });
    const origDebExec = debFake.deps.execute;
    let aptInstalled = false;
    debFake.deps.execute = jest.fn(async (cmd, t, s) => {
      if (cmd.includes("apt-get install")) {
        aptInstalled = true;
      }
      if (cmd.includes("command -v xeyes")) {
        return {
          stdout: "",
          stderr: aptInstalled ? "" : "missing",
          exitCode: aptInstalled ? 0 : 1,
          timedOut: false,
        };
      }
      return origDebExec(cmd, t, s);
    });
    const debRes = await runWebVMKioskPipeline({
      config: debianConfig,
      deps: debFake.deps,
    });
    expect(debRes.ok).toBe(true);
    expect(debFake.distroOverrides[0]).toBe("debian");
    expect(
      debFake.executed.some((e) =>
        e.cmd.includes("apt-get install -y --no-install-recommends x11-apps"),
      ),
    ).toBe(true);
    expect(
      debFake.executed.some((e) => e.cmd.includes("/etc/apk/repositories")),
    ).toBe(false);

    const omittedConfig = makeKioskConfig({
      recipes: [
        {
          id: "default-distro-app",
          name: "Default Distro App",
          packages: { apk: ["xeyes"] },
          check: "command -v xeyes >/dev/null 2>&1",
          entrypoint: ["xeyes"],
        },
      ],
    });
    const alpFake = makeFakeDeps();
    const alpRes = await runWebVMKioskPipeline({
      config: omittedConfig,
      deps: alpFake.deps,
    });
    expect(alpRes.ok).toBe(true);
    expect(alpFake.distroOverrides[0]).toBe("alpine");
  });

  it("threads recipe requires.minMemoryMiB to setMinMemoryMiBOverride", async () => {
    const config = makeKioskConfig({
      recipes: [
        {
          id: "heavy-app",
          name: "Heavy App",
          requires: { minMemoryMiB: 1024 },
          packages: { apk: ["xeyes"] },
          check: "command -v xeyes >/dev/null 2>&1",
          entrypoint: ["xeyes"],
        },
      ],
    });
    const fake = makeFakeDeps();
    const minMemSpy = jest.fn();
    (fake.deps as any).setMinMemoryMiBOverride = minMemSpy;
    const res = await runWebVMKioskPipeline({ config, deps: fake.deps });
    expect(res.ok).toBe(true);
    expect(minMemSpy).toHaveBeenCalledWith(1024);
  });
});

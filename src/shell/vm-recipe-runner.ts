import { CONFIG_KEYS } from "../config/config.js";
import type { ShadowClawDatabase } from "../db/db.js";
import { getConfig as _defaultGetConfig } from "../db/get-config.js";
import { setConfig as _defaultSetConfig } from "../db/set-config.js";
import { base64ToBytes, bytesToBase64 } from "../utils/base64.js";
import { computeSha256 } from "../utils/crypto.js";
import {
  computeWebVMRecipeHash,
  hasCustomApkRepositories,
  normalizeWebVMRecipe,
  resolveWebVMRecipesDistro,
  resolveWebVMRecipesMinMemoryMiB,
  type NormalizedSiteConfigWebVM,
  type NormalizedWebVMRecipe,
  type WebVMNetMode,
  type WebVMRecipe,
  type WebVMRecipeFile,
  type WebVMRecipeStateRecord,
} from "../utils/webvm-config.js";
import type { UnkernelDistro } from "./unkernel-assets.js";
import { ALPINE_PACKAGES_HTTP_REWRITE_CMD } from "./unkernel-vm.js";
import {
  bootVM as _defaultBootVM,
  executeInVMRaw as _defaultExecuteInVMRaw,
  getVMBootModePreference as _defaultGetBootMode,
  getVMStatus as _defaultGetVMStatus,
  setVMBootModePreference as _defaultSetBootMode,
  setVMProvisionDistroOverride as _defaultSetProvisionDistroOverride,
  setVMProvisionMinMemoryMiB as _defaultSetProvisionMinMemoryMiB,
  setVMProvisionNetworkOverride as _defaultSetProvisionNetworkOverride,
  shutdownVM as _defaultShutdownVM,
  syncVMDataDisk as _defaultSyncVMDataDisk,
  type VMBootMode,
  type VMResult,
  type VMStatus,
} from "./vm.js";

export type VMKioskStage =
  | "checking"
  | "downloading"
  | "booting"
  | "provisioning"
  | "syncing"
  | "restarting"
  | "launching"
  | "ready"
  | "exited"
  | "error";

export interface VMKioskStagePayload {
  stage: VMKioskStage;
  message: string;
  recipeId?: string;
  detail?: string;
  activeDiskMode?: string;
  exitDelayMs?: number;
  log?: string;
  logChunk?: string;
}

export interface WebVMKioskRunnerDeps {
  getBootMode: () => VMBootMode;
  setBootMode: (mode: VMBootMode) => void;
  setDistroOverride?: (distro: UnkernelDistro | null) => void;
  setMinMemoryMiBOverride?: (minMiB: number | null) => void;
  setProvisionNetworkOverride: (
    override: {
      allowFullInternetAccess?: boolean;
      netMode?: WebVMNetMode;
      alpineCacheMirror?: string;
    } | null,
  ) => void;
  bootVM: () => Promise<void>;
  shutdownVM: () => Promise<void>;
  syncVMDataDisk: () => Promise<void>;
  getVMStatus: () => VMStatus;
  execute: (
    command: string,
    timeoutSec: number,
    signal?: AbortSignal,
    onOutput?: (chunk: string) => void,
  ) => Promise<VMResult>;
  getConfig: (key: string) => Promise<string | null | undefined>;
  setConfig: (key: string, value: string) => Promise<void>;
  fetchBytes: (url: string, signal?: AbortSignal) => Promise<Uint8Array>;
  computeSha256: (bytes: Uint8Array) => Promise<string>;
  computeRecipeHash: (recipes: NormalizedWebVMRecipe[]) => Promise<string>;
}

export interface RunWebVMKioskOptions {
  config: NormalizedSiteConfigWebVM;
  db?: ShadowClawDatabase;
  forceReprovision?: boolean;
  launchOnly?: boolean;
  signal?: AbortSignal;
  onStage?: (event: VMKioskStagePayload) => void;
  deps?: Partial<WebVMKioskRunnerDeps>;
}

export interface RunWebVMKioskResult {
  ok: boolean;
  hash?: string;
  provisioned: boolean;
  selfHealed: boolean;
  activeDiskMode?: string | null;
  launchedPids: Array<{ recipeId: string; pid?: number }>;
  error?: string;
}

const FILE_WRITE_CHUNK_CHARS = 16_384;

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function normalizeArchAlias(arch: string): string {
  const lower = arch.trim().toLowerCase();
  if (lower === "arm64") return "aarch64";
  if (lower === "amd64") return "x86_64";
  return lower;
}

function doesArchMatch(
  declared: string[] | undefined,
  guestArch: string,
): boolean {
  if (!declared || declared.length === 0) {
    return true;
  }
  const normalizedGuest = normalizeArchAlias(guestArch);
  return declared.some((a) => normalizeArchAlias(a) === normalizedGuest);
}

function rewriteRepoLineForPackages(line: string, rewrite: boolean): string {
  if (!rewrite) {
    return line;
  }
  return line.replace(
    /^(@[A-Za-z0-9._-]+\s+)?https:\/\/dl-cdn\.alpinelinux\.org\/alpine\//i,
    (_m, tag: string | undefined) =>
      `${tag ?? ""}http://dl-cdn.alpinelinux.org/alpine/`,
  );
}

/**
 * Build an idempotent POSIX `/bin/sh` script that reconciles declarative
 * `recipe.repositories` into `$ALPINE_REPOS_FILE` (`/etc/apk/repositories`).
 */
export function buildConfigureApkRepositoriesCommand(
  repositories: string[],
  options: { rewriteDlCdnToHttp?: boolean } = {},
): string {
  const rewriteDlCdnToHttp = options.rewriteDlCdnToHttp ?? true;
  const cleaned: string[] = [];
  for (const raw of repositories) {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed) {
      continue;
    }
    if (/[\r\n\0]/.test(trimmed)) {
      throw new Error("Invalid repository entry containing control chars.");
    }
    cleaned.push(trimmed);
  }

  const effective = cleaned.length > 0 ? cleaned : ["main", "community"];
  const hasExplicitMain = effective.some((entry) =>
    /(?:^|\s)https?:\/\/\S+\/main\/?$/i.test(entry),
  );
  const needsCommunity = effective.some((entry) => entry === "community");
  const baseUrl = rewriteDlCdnToHttp
    ? "http://dl-cdn.alpinelinux.org/alpine"
    : "https://dl-cdn.alpinelinux.org/alpine";

  const explicitVerEntry = effective.find((entry) =>
    /\/v\d+\.\d+\/(?:main|community)\/?$/i.test(entry),
  );
  const explicitVer = explicitVerEntry
    ? (/\/(v\d+\.\d+)\/(?:main|community)\/?$/i.exec(explicitVerEntry)?.[1] ??
      null)
    : null;

  const lines: string[] = [
    "set -e",
    'repos="${ALPINE_REPOS_FILE:-/etc/apk/repositories}"',
    'rel="${ALPINE_RELEASE_FILE:-/etc/alpine-release}"',
    buildRootRunHelper(),
    "resolve_target() {",
    '  readlink -f "$1" 2>/dev/null || printf "%s" "$1"',
    "}",
    "write_atomic() {",
    '  dst="$1"',
    '  content="$2"',
    '  tmp="${dst}.sc-tmp.$$"',
    '  dir=$(dirname "$dst")',
    '  [ -d "$dir" ] || sc_run_root mkdir -p "$dir"',
    '  printf "%s\\n" "$content" | sc_run_root tee "$tmp" >/dev/null',
    '  sc_run_root chmod 644 "$tmp" 2>/dev/null || true',
    "  sc_run_root sync 2>/dev/null || sync 2>/dev/null || true",
    '  sc_run_root mv -f "$tmp" "$dst"',
    "}",
    "detect_ver() {",
    '  t=$(resolve_target "$repos")',
    '  if [ -f "$t" ]; then',
    "    v=$(sed -n 's|^\\(@[A-Za-z0-9._-]*[[:space:]]*\\)\\{0,1\\}https\\{0,1\\}://dl-cdn\\.alpinelinux\\.org/alpine/\\(v[0-9.]*\\)/.*|\\2|p' \"$t\" 2>/dev/null | head -n 1)",
    '    if [ -n "$v" ]; then printf "%s" "$v"; return 0; fi',
    "  fi",
    '  if [ -f "$rel" ]; then',
    "    v=$(sed -n 's|^\\([0-9][0-9]*\\.[0-9][0-9]*\\).*|v\\1|p' \"$rel\" 2>/dev/null | head -n 1)",
    '    if [ -n "$v" ]; then printf "%s" "$v"; return 0; fi',
    "  fi",
    '  printf "v3.24"',
    "}",
    "append_line_unique() {",
    '  existing="$1"',
    '  candidate="$2"',
    '  if [ -z "$existing" ]; then',
    '    printf "%s" "$candidate"',
    "    return 0",
    "  fi",
    '  if ! printf "%s\\n" "$existing" | grep -qxF "$candidate" 2>/dev/null; then',
    '    printf "%s\\n%s" "$existing" "$candidate"',
    "    return 0",
    "  fi",
    '  printf "%s" "$existing"',
    "}",
  ];

  if (!hasExplicitMain) {
    if (needsCommunity) {
      lines.push(
        "([ -x /etc/kw-apk-enable ] && sc_run_root /etc/kw-apk-enable >/dev/null 2>&1 || true)",
      );
    }
    if (rewriteDlCdnToHttp) {
      lines.push(
        `(\n${ALPINE_PACKAGES_HTTP_REWRITE_CMD}\n) >/dev/null || true`,
      );
    }
  }

  lines.push('target=$(resolve_target "$repos")');
  lines.push(
    explicitVer ? `ver=${shellQuote(explicitVer)}` : "ver=$(detect_ver)",
  );
  lines.push(
    hasExplicitMain
      ? 'prev_content=$(cat "$target" 2>/dev/null || true)\nnext_content=""'
      : 'prev_content=$(cat "$target" 2>/dev/null || true)\nnext_content="$prev_content"',
  );

  for (const entry of effective) {
    if (entry === "main") {
      if (hasExplicitMain) {
        lines.push(
          `next_content=$(append_line_unique "$next_content" ${shellQuote(baseUrl)}/"$ver"/main)`,
        );
      } else {
        lines.push(
          `if ! printf "%s\\n" "$next_content" | grep -qE '^https?://[^[:space:]]+/v[0-9.]+/main/?$' 2>/dev/null; then`,
          `  next_content=$(append_line_unique "$next_content" ${shellQuote(baseUrl)}/"$ver"/main)`,
          "fi",
        );
      }
    } else if (entry === "community") {
      if (hasExplicitMain) {
        lines.push(
          `next_content=$(append_line_unique "$next_content" ${shellQuote(baseUrl)}/"$ver"/community)`,
        );
      } else {
        lines.push(
          `if ! printf "%s\\n" "$next_content" | grep -qE '^https?://[^[:space:]]+/v[0-9.]+/community/?$' 2>/dev/null; then`,
          `  next_content=$(append_line_unique "$next_content" ${shellQuote(baseUrl)}/"$ver"/community)`,
          "fi",
        );
      }
    } else if (entry === "testing") {
      const testingUrl = `${baseUrl}/edge/testing`;
      lines.push(
        `if ! printf "%s\\n" "$next_content" | grep -qE '^https?://dl-cdn\\.alpinelinux\\.org/alpine/edge/testing/?$' 2>/dev/null; then`,
        `  next_content=$(append_line_unique "$next_content" ${shellQuote(testingUrl)})`,
        "fi",
      );
    } else if (entry === "@testing") {
      const taggedTesting = `@testing ${baseUrl}/edge/testing`;
      lines.push(
        `if ! printf "%s\\n" "$next_content" | grep -qE '^@testing[[:space:]]+https?://' 2>/dev/null; then`,
        `  next_content=$(append_line_unique "$next_content" ${shellQuote(taggedTesting)})`,
        "fi",
      );
    } else {
      const resolvedLine = rewriteRepoLineForPackages(
        entry,
        rewriteDlCdnToHttp,
      );
      lines.push(
        `next_content=$(append_line_unique "$next_content" ${shellQuote(resolvedLine)})`,
      );
    }
  }

  lines.push(
    'if [ -n "$next_content" ] && { [ ! -f "$target" ] || [ "$prev_content" != "$next_content" ]; }; then',
    '  write_atomic "$target" "$next_content"',
    "fi",
  );

  return lines.join("\n");
}

function buildRootRunHelper(): string {
  return `sc_run_root() {
  if [ "$(id -u)" = 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo -n "$@"
  else
    "$@"
  fi
}`;
}

function buildEnvPrefix(recipe: NormalizedWebVMRecipe): string {
  const exports = Object.entries(recipe.env || {}).map(
    ([k, v]) => `export ${k}=${shellQuote(v)}`,
  );
  const workdir = recipe.workdir
    ? `cd ${shellQuote(recipe.workdir)} 2>/dev/null || true`
    : "";
  return [...exports, workdir].filter(Boolean).join("\n");
}

function isRuntimeStricterThanProvision(
  config: NormalizedSiteConfigWebVM,
): boolean {
  const prov = config.network.provision;
  const rt = config.network.runtime;
  return (
    prov.internetAccess !== rt.internetAccess || prov.netMode !== rt.netMode
  );
}

function parseStoredRecipeState(
  raw: string | null | undefined,
): WebVMRecipeStateRecord | null {
  if (!raw || typeof raw !== "string") {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof parsed.hash === "string"
    ) {
      return parsed as WebVMRecipeStateRecord;
    }
  } catch {
    /* ignore corrupt state */
  }
  return null;
}

function createDefaultDeps(db?: ShadowClawDatabase): WebVMKioskRunnerDeps {
  return {
    getBootMode: _defaultGetBootMode,
    setBootMode: _defaultSetBootMode,
    setDistroOverride: (distro) => _defaultSetProvisionDistroOverride(distro),
    setMinMemoryMiBOverride: (minMiB) =>
      _defaultSetProvisionMinMemoryMiB(minMiB),
    setProvisionNetworkOverride: (ov) =>
      _defaultSetProvisionNetworkOverride(ov),
    bootVM: _defaultBootVM,
    shutdownVM: _defaultShutdownVM,
    syncVMDataDisk: _defaultSyncVMDataDisk,
    getVMStatus: _defaultGetVMStatus,
    execute: (command, timeoutSec, signal, onOutput) =>
      _defaultExecuteInVMRaw(command, timeoutSec, signal, onOutput),
    getConfig: async (key) => (db ? _defaultGetConfig(db, key) : null),
    setConfig: async (key, value) => {
      if (db) {
        await _defaultSetConfig(db, key, value);
      }
    },
    fetchBytes: async (url, signal) => {
      const resp = await fetch(url, { signal });
      if (!resp.ok) {
        throw new Error(`Failed to fetch "${url}": HTTP ${resp.status}`);
      }
      return new Uint8Array(await resp.arrayBuffer());
    },
    computeSha256: (bytes) => computeSha256(bytes),
    computeRecipeHash: (recipes) => computeWebVMRecipeHash(recipes),
  };
}

async function resolveRemoteRecipes(
  config: NormalizedSiteConfigWebVM,
  deps: WebVMKioskRunnerDeps,
  signal?: AbortSignal,
): Promise<NormalizedWebVMRecipe[]> {
  const resolved: NormalizedWebVMRecipe[] = [...config.recipes];
  for (let i = 0; i < config.unresolvedRecipeRefs.length; i++) {
    const ref = config.unresolvedRecipeRefs[i]!;
    if (
      !/^https?:\/\//iu.test(ref) &&
      !ref.startsWith("/") &&
      !ref.startsWith("./")
    ) {
      throw new Error(`Unresolved local recipe reference "${ref}".`);
    }
    const bytes = await deps.fetchBytes(ref, signal);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as WebVMRecipe;
    resolved.push(normalizeWebVMRecipe(parsed, resolved.length));
  }
  return resolved;
}

async function resolveFileBytes(
  file: WebVMRecipeFile,
  deps: WebVMKioskRunnerDeps,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  let bytes: Uint8Array;
  if (typeof file.contentBase64 === "string") {
    bytes = base64ToBytes(file.contentBase64);
  } else if (typeof file.content === "string") {
    bytes = new TextEncoder().encode(file.content);
  } else if (typeof file.src === "string" && file.src.trim()) {
    bytes = await deps.fetchBytes(file.src.trim(), signal);
  } else {
    throw new Error(`Recipe file "${file.dest}" has no content or src.`);
  }

  if (file.sha256) {
    const actual = (await deps.computeSha256(bytes)).toLowerCase();
    if (actual !== file.sha256.toLowerCase()) {
      throw new Error(
        `SHA-256 mismatch for "${file.dest}": expected ${file.sha256}, got ${actual}.`,
      );
    }
  }
  return bytes;
}

async function writeGuestFile(
  file: WebVMRecipeFile,
  bytes: Uint8Array,
  deps: WebVMKioskRunnerDeps,
  timeoutSec: number,
  signal?: AbortSignal,
): Promise<void> {
  const b64 = bytesToBase64(bytes);
  const destQ = shellQuote(file.dest);
  const tmpPath = `${file.dest}.sc-tmp`;
  const tmpQ = shellQuote(tmpPath);
  const b64TmpQ = shellQuote(`${file.dest}.sc-b64`);
  const dirCmd = `sc_run_root mkdir -p "$(dirname ${destQ})"`;

  const chunks: string[] = [];
  for (let i = 0; i < b64.length; i += FILE_WRITE_CHUNK_CHARS) {
    chunks.push(b64.slice(i, i + FILE_WRITE_CHUNK_CHARS));
  }
  if (chunks.length === 0) {
    chunks.push("");
  }

  for (let i = 0; i < chunks.length; i++) {
    const op = i === 0 ? ">" : ">>";
    const writeCmd = `${buildRootRunHelper()}
${dirCmd}
printf '%s' ${shellQuote(chunks[i]!)} | sc_run_root tee ${op === ">" ? "" : "-a "}${b64TmpQ} >/dev/null`;
    const res = await deps.execute(writeCmd, timeoutSec, signal);
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed staging file "${file.dest}": ${(res.stderr || res.stdout).trim()}`,
      );
    }
  }

  const chmodLine = file.mode
    ? `sc_run_root chmod ${shellQuote(file.mode)} ${tmpQ}`
    : "";
  const finalizeCmd = `${buildRootRunHelper()}
sc_run_root sh -c "base64 -d ${b64TmpQ} > ${tmpQ} && rm -f ${b64TmpQ}"
${chmodLine}
sc_run_root mv -f ${tmpQ} ${destQ}`;

  const finRes = await deps.execute(finalizeCmd, timeoutSec, signal);
  if (finRes.exitCode !== 0) {
    throw new Error(
      `Failed writing file "${file.dest}": ${(finRes.stderr || finRes.stdout).trim()}`,
    );
  }
}

async function runChecks(
  recipes: NormalizedWebVMRecipe[],
  deps: WebVMKioskRunnerDeps,
  timeoutSec: number,
  signal?: AbortSignal,
): Promise<{
  ok: boolean;
  failedRecipe?: NormalizedWebVMRecipe;
  detail?: string;
}> {
  for (const recipe of recipes) {
    if (!recipe.check) {
      continue;
    }
    const envPrefix = buildEnvPrefix(recipe);
    const cmd = envPrefix ? `${envPrefix}\n${recipe.check}` : recipe.check;
    const res = await deps.execute(cmd, Math.min(timeoutSec, 30), signal);
    if (res.exitCode !== 0) {
      return {
        ok: false,
        failedRecipe: recipe,
        detail: (
          res.stderr ||
          res.stdout ||
          `exit code ${res.exitCode}`
        ).trim(),
      };
    }
  }
  return { ok: true };
}

async function provisionRecipes(
  recipes: NormalizedWebVMRecipe[],
  deps: WebVMKioskRunnerDeps,
  timeoutSec: number,
  onStage: (event: VMKioskStagePayload) => void,
  signal?: AbortSignal,
  recipeDistro: UnkernelDistro = "alpine",
): Promise<void> {
  let guestArch = "aarch64";
  try {
    const archRes = await deps.execute("uname -m", 10, signal);
    if (archRes.exitCode === 0 && archRes.stdout.trim()) {
      guestArch = archRes.stdout.trim();
    }
  } catch {
    /* keep default guestArch */
  }

  for (const recipe of recipes) {
    if (signal?.aborted) {
      throw new Error("Kiosk provisioning cancelled.");
    }
    if (!doesArchMatch(recipe.target.arch, guestArch)) {
      throw new Error(
        `Recipe "${recipe.id}" targets [${recipe.target.arch.join(", ")}] but guest architecture is "${guestArch}".`,
      );
    }

    onStage({
      stage: "provisioning",
      recipeId: recipe.id,
      message: `Provisioning ${recipe.name}...`,
    });

    const executeWithLog = async (command: string, displayCommand: string) => {
      const message = `Provisioning ${recipe.name}...`;
      onStage({
        stage: "provisioning",
        recipeId: recipe.id,
        message,
        log: `$ ${displayCommand}`,
      });
      let streamed = false;
      const result = await deps.execute(
        command,
        timeoutSec,
        signal,
        (chunk) => {
          streamed = true;
          onStage({
            stage: "provisioning",
            recipeId: recipe.id,
            message,
            logChunk: chunk,
          });
        },
      );
      if (!streamed) {
        const output = [result.stdout, result.stderr]
          .filter(Boolean)
          .join("\n");
        if (output) {
          onStage({
            stage: "provisioning",
            recipeId: recipe.id,
            message,
            log: output.slice(-32_768),
          });
        }
      }
      return result;
    };

    for (const file of recipe.files) {
      if (
        !file.dest.startsWith("/etc/apk/keys/") ||
        !doesArchMatch(file.arch, guestArch)
      ) {
        continue;
      }
      onStage({
        stage: "provisioning",
        recipeId: recipe.id,
        message: `Preparing signing key for ${recipe.name}...`,
      });
      const bytes = await resolveFileBytes(file, deps, signal);
      await writeGuestFile(file, bytes, deps, timeoutSec, signal);
    }

    const hasCustomRepos = hasCustomApkRepositories(recipe.repositories);
    if (
      recipe.packages.apk.length > 0 ||
      (recipeDistro === "alpine" && hasCustomRepos)
    ) {
      const activeNetMode = deps.getVMStatus().netMode;
      const rewriteDlCdnToHttp = !activeNetMode || activeNetMode === "packages";
      const prepRepoCmd = buildConfigureApkRepositoriesCommand(
        recipe.repositories,
        { rewriteDlCdnToHttp },
      );
      const prepRes = await deps
        .execute(prepRepoCmd, timeoutSec, signal)
        .catch((err) => ({
          stdout: "",
          stderr: err instanceof Error ? err.message : String(err),
          exitCode: 1,
          timedOut: false,
        }));
      if (prepRes.exitCode !== 0 && hasCustomRepos) {
        throw new Error(
          `Failed configuring Alpine repositories in "${recipe.id}": ${(prepRes.stderr || prepRes.stdout).trim()}`,
        );
      }
    }

    if (recipe.packages.apk.length > 0) {
      onStage({
        stage: "provisioning",
        recipeId: recipe.id,
        message: `Downloading and installing packages for ${recipe.name}... This may take several minutes on first start.`,
      });
      const pkgList = recipe.packages.apk.map(shellQuote).join(" ");
      const apkCmd = `${buildRootRunHelper()}
sc_run_root apk add --no-cache ${pkgList}`;
      const apkRes = await executeWithLog(
        apkCmd,
        `apk add --no-cache ${pkgList}`,
      );
      if (apkRes.exitCode !== 0) {
        throw new Error(
          `Failed installing Alpine packages (${recipe.packages.apk.join(", ")}): ${apkRes.timedOut ? `command timed out after ${timeoutSec}s` : (apkRes.stderr || apkRes.stdout).trim() || `exit code ${apkRes.exitCode}`}`,
        );
      }
    }

    if (recipe.packages.apt.length > 0) {
      onStage({
        stage: "provisioning",
        recipeId: recipe.id,
        message: `Downloading and installing Debian packages for ${recipe.name}... This may take several minutes on first start.`,
      });
      const pkgList = recipe.packages.apt.map(shellQuote).join(" ");
      const aptCmd = `${buildRootRunHelper()}
DEBIAN_FRONTEND=noninteractive sc_run_root apt-get update && DEBIAN_FRONTEND=noninteractive sc_run_root apt-get install -y --no-install-recommends ${pkgList}`;
      const aptRes = await executeWithLog(
        aptCmd,
        `apt-get update && apt-get install -y --no-install-recommends ${pkgList}`,
      );
      if (aptRes.exitCode !== 0) {
        throw new Error(
          `Failed installing Debian packages (${recipe.packages.apt.join(", ")}): ${aptRes.timedOut ? `command timed out after ${timeoutSec}s` : (aptRes.stderr || aptRes.stdout).trim() || `exit code ${aptRes.exitCode}`}`,
        );
      }
    }

    for (const file of recipe.files) {
      if (
        file.dest.startsWith("/etc/apk/keys/") ||
        !doesArchMatch(file.arch, guestArch)
      ) {
        continue;
      }
      onStage({
        stage: "provisioning",
        recipeId: recipe.id,
        message: `Preparing ${file.dest} for ${recipe.name}...`,
      });
      const bytes = await resolveFileBytes(file, deps, signal);
      await writeGuestFile(file, bytes, deps, timeoutSec, signal);
    }

    for (const step of recipe.setup) {
      onStage({
        stage: "provisioning",
        recipeId: recipe.id,
        message: `Running setup for ${recipe.name}...`,
      });
      const envPrefix = buildEnvPrefix(recipe);
      const cmd = envPrefix ? `${envPrefix}\n${step}` : step;
      const res = await executeWithLog(cmd, step);
      if (res.exitCode !== 0) {
        throw new Error(
          `Setup command failed in "${recipe.id}": ${res.timedOut ? `command timed out after ${timeoutSec}s` : (res.stderr || res.stdout || step).trim()}`,
        );
      }
    }
  }
}

async function launchEntrypoints(
  config: NormalizedSiteConfigWebVM,
  recipes: NormalizedWebVMRecipe[],
  deps: WebVMKioskRunnerDeps,
  timeoutSec: number,
  onStage: (event: VMKioskStagePayload) => void,
  signal?: AbortSignal,
): Promise<Array<{ recipeId: string; pid?: number }>> {
  const launchedPids: Array<{ recipeId: string; pid?: number }> = [];
  if (config.kiosk.surface === "terminal") {
    return launchedPids;
  }

  for (const recipe of recipes) {
    if (recipe.entrypoint.length === 0) {
      continue;
    }
    onStage({
      stage: "launching",
      recipeId: recipe.id,
      message: `Launching ${recipe.name}...`,
    });

    const envPrefix = buildEnvPrefix(recipe);
    const cmdLine =
      recipe.entrypoint.length === 1
        ? recipe.entrypoint[0]!
        : recipe.entrypoint.map(shellQuote).join(" ");
    const logPath = shellQuote(`/tmp/sc-kiosk-${recipe.id}.log`);
    const launchCmd = `${envPrefix ? `${envPrefix}\n` : ""}${cmdLine} </dev/null >${logPath} 2>&1 &
echo $!`;
    const res = await deps.execute(launchCmd, Math.min(timeoutSec, 30), signal);
    if (res.exitCode !== 0) {
      throw new Error(
        `Failed launching "${recipe.id}": ${(res.stderr || res.stdout).trim()}`,
      );
    }
    const parsedPid = Number.parseInt(
      res.stdout.trim().split(/\s+/).pop() || "",
      10,
    );
    launchedPids.push({
      recipeId: recipe.id,
      ...(Number.isFinite(parsedPid) && parsedPid > 0
        ? { pid: parsedPid }
        : {}),
    });
  }

  return launchedPids;
}

export async function runWebVMKioskPipeline(
  options: RunWebVMKioskOptions,
): Promise<RunWebVMKioskResult> {
  const deps: WebVMKioskRunnerDeps = {
    ...createDefaultDeps(options.db),
    ...options.deps,
  };
  const emitStage = (event: VMKioskStagePayload) => {
    options.onStage?.(event);
  };
  const timeoutSec = options.config.runtime.commandTimeoutSec || 900;
  let provisioned = false;
  let selfHealed = false;

  try {
    if (options.signal?.aborted) {
      throw new Error("Kiosk startup aborted.");
    }

    emitStage({
      stage: "checking",
      message: "Checking WebVM recipes and state...",
    });

    const recipes = await resolveRemoteRecipes(
      options.config,
      deps,
      options.signal,
    );
    const recipeDistro = resolveWebVMRecipesDistro(recipes);
    const distroLabel =
      recipeDistro === "debian" ? "Debian Linux" : "Alpine Linux";
    deps.setDistroOverride?.(recipeDistro);
    deps.setMinMemoryMiBOverride?.(
      resolveWebVMRecipesMinMemoryMiB(recipes) ?? null,
    );

    const healthcheckTimeouts = recipes
      .map((recipe) => recipe.healthcheck?.timeoutMs)
      .filter(
        (timeout): timeout is number =>
          typeof timeout === "number" &&
          Number.isFinite(timeout) &&
          timeout >= 500,
      );
    emitStage({
      stage: "checking",
      message: "Checking WebVM recipes and state...",
      exitDelayMs:
        healthcheckTimeouts.length > 0
          ? Math.max(...healthcheckTimeouts)
          : options.config.kiosk.readyTimeoutMs,
    });
    const recipeHash = await deps.computeRecipeHash(recipes);

    if (deps.getBootMode() === "disabled") {
      deps.setBootMode(options.config.runtime.engine === "v86" ? "9p" : "auto");
    }

    if (options.launchOnly) {
      const status = deps.getVMStatus();
      if (!status.ready) {
        deps.setProvisionNetworkOverride(null);
        emitStage({
          stage: "booting",
          message: `Booting ${distroLabel} WebVM...`,
        });
        await deps.bootVM();
      }
      const afterBoot = deps.getVMStatus();
      if (!afterBoot.ready) {
        throw new Error(afterBoot.error || "WebVM failed to boot.");
      }
      const launchedPids = await launchEntrypoints(
        options.config,
        recipes,
        deps,
        timeoutSec,
        emitStage,
        options.signal,
      );
      emitStage({
        stage: "ready",
        message: "WebVM kiosk ready.",
        activeDiskMode: afterBoot.diskMode ?? undefined,
      });
      return {
        ok: true,
        hash: recipeHash,
        provisioned: false,
        selfHealed: false,
        activeDiskMode: afterBoot.diskMode ?? null,
        launchedPids,
      };
    }

    const storedState = parseStoredRecipeState(
      await deps.getConfig(CONFIG_KEYS.VM_RECIPE_STATE),
    );
    const hasProvisionWork = recipes.some(
      (r) =>
        r.packages.apk.length > 0 ||
        r.packages.apt.length > 0 ||
        r.files.length > 0 ||
        r.setup.length > 0,
    );
    const needsInitialProvision =
      Boolean(options.forceReprovision) ||
      (hasProvisionWork &&
        (!storedState ||
          storedState.hash !== recipeHash ||
          storedState.engine !== options.config.runtime.engine ||
          (storedState.distro !== undefined &&
            storedState.distro !== recipeDistro)));

    const bootWithNetwork = async (useProvisionNet: boolean, label: string) => {
      if (useProvisionNet) {
        deps.setProvisionNetworkOverride({
          allowFullInternetAccess:
            options.config.network.provision.internetAccess,
          netMode: options.config.network.provision.netMode,
          ...(options.config.network.provision.alpineCacheMirror
            ? {
                alpineCacheMirror:
                  options.config.network.provision.alpineCacheMirror,
              }
            : {}),
        });
      } else {
        deps.setProvisionNetworkOverride(null);
      }

      const currentStatus = deps.getVMStatus();
      if (currentStatus.ready || currentStatus.booting) {
        emitStage({
          stage: "restarting",
          message: label,
        });
        await deps.shutdownVM();
      } else {
        emitStage({
          stage: "booting",
          message: label,
        });
      }

      await deps.bootVM();
      const postBootStatus = deps.getVMStatus();
      if (!postBootStatus.ready) {
        throw new Error(postBootStatus.error || "WebVM failed to boot.");
      }
      return postBootStatus;
    };

    let status = await bootWithNetwork(
      needsInitialProvision,
      needsInitialProvision
        ? `Booting ${distroLabel} for initial provisioning...`
        : `Booting ${distroLabel} WebVM...`,
    );

    if (needsInitialProvision) {
      await provisionRecipes(
        recipes,
        deps,
        timeoutSec,
        emitStage,
        options.signal,
        recipeDistro,
      );
      provisioned = true;

      const verify = await runChecks(recipes, deps, timeoutSec, options.signal);
      if (!verify.ok) {
        throw new Error(
          `Recipe check failed after provisioning "${verify.failedRecipe?.id}": ${verify.detail || "check returned non-zero"}`,
        );
      }

      if (status.diskMode === "persistent") {
        emitStage({
          stage: "syncing",
          message: "Saving provisioned disk state...",
          activeDiskMode: status.diskMode,
        });
        await deps.syncVMDataDisk();
        const stateRecord: WebVMRecipeStateRecord = {
          hash: recipeHash,
          appliedAt: new Date().toISOString(),
          recipeIds: recipes.map((r) => r.id),
          engine: options.config.runtime.engine,
          distro: recipeDistro,
          ...(options.config.storage.diskNamespace
            ? { diskNamespace: options.config.storage.diskNamespace }
            : {}),
        };
        await deps.setConfig(
          CONFIG_KEYS.VM_RECIPE_STATE,
          JSON.stringify(stateRecord),
        );
      }

      if (
        status.diskMode === "persistent" &&
        isRuntimeStricterThanProvision(options.config)
      ) {
        status = await bootWithNetwork(
          false,
          "Locking down runtime network policy...",
        );
      } else {
        deps.setProvisionNetworkOverride(null);
      }
    } else {
      const fastCheck = await runChecks(
        recipes,
        deps,
        timeoutSec,
        options.signal,
      );
      if (!fastCheck.ok) {
        selfHealed = true;
        status = await bootWithNetwork(
          true,
          "Binary missing — switching to provisioning network to self-heal...",
        );

        await provisionRecipes(
          recipes,
          deps,
          timeoutSec,
          emitStage,
          options.signal,
          recipeDistro,
        );
        provisioned = true;

        const postHealCheck = await runChecks(
          recipes,
          deps,
          timeoutSec,
          options.signal,
        );
        if (!postHealCheck.ok) {
          throw new Error(
            `Recipe check failed after self-heal "${postHealCheck.failedRecipe?.id}": ${postHealCheck.detail || "check returned non-zero"}`,
          );
        }

        if (status.diskMode === "persistent") {
          emitStage({
            stage: "syncing",
            message: "Saving self-healed disk state...",
            activeDiskMode: status.diskMode,
          });
          await deps.syncVMDataDisk();
          const stateRecord: WebVMRecipeStateRecord = {
            hash: recipeHash,
            appliedAt: new Date().toISOString(),
            recipeIds: recipes.map((r) => r.id),
            engine: options.config.runtime.engine,
            distro: recipeDistro,
            ...(options.config.storage.diskNamespace
              ? { diskNamespace: options.config.storage.diskNamespace }
              : {}),
          };
          await deps.setConfig(
            CONFIG_KEYS.VM_RECIPE_STATE,
            JSON.stringify(stateRecord),
          );
        }

        if (
          status.diskMode === "persistent" &&
          isRuntimeStricterThanProvision(options.config)
        ) {
          status = await bootWithNetwork(
            false,
            "Restoring offline runtime policy...",
          );
        } else {
          deps.setProvisionNetworkOverride(null);
        }
      }
    }

    const launchedPids = await launchEntrypoints(
      options.config,
      recipes,
      deps,
      timeoutSec,
      emitStage,
      options.signal,
    );

    emitStage({
      stage: "ready",
      message: "WebVM kiosk ready.",
      activeDiskMode: status.diskMode ?? undefined,
    });

    return {
      ok: true,
      hash: recipeHash,
      provisioned,
      selfHealed,
      activeDiskMode: status.diskMode ?? null,
      launchedPids,
    };
  } catch (err) {
    deps.setProvisionNetworkOverride(null);
    const msg = err instanceof Error ? err.message : String(err);
    emitStage({
      stage: "error",
      message: msg,
      detail: msg,
    });
    return {
      ok: false,
      provisioned,
      selfHealed,
      launchedPids: [],
      error: msg,
    };
  }
}

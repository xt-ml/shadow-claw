import { computeSha256 } from "./crypto.js";
import { hasPathTraversal } from "./has-path-traversal.js";

export type WebVMMode = "standard" | "kiosk";
export type WebVMPolicy = "default" | "enforce";
export type WebVMBootPreference = "disabled" | "auto" | "eager" | "9p" | "ext2";
export type WebVMOfflineCacheMode = "auto" | "eager" | "off";
export type WebVMNetMode = "auto" | "gateway" | "wisp" | "packages" | "off";
export type WebVMWorkspaceSyncMode = "bidirectional" | "host-to-vm" | "off";
export type WebVMKioskSurface = "x11" | "terminal" | "web";
export type WebVMKioskChrome = "window" | "frameless";
export type WebVMKioskTitlebarMode = "visible" | "hidden" | "auto-hide";
export type WebVMKioskTitlebarRevealMode = "edge" | "click";
export type WebVMKioskHandleStyle = "notch" | "floating" | "pill";
export type WebVMKioskHandleEdge = "top" | "bottom" | "left" | "right";
export type WebVMKioskTitlebarButton =
  | "audio"
  | "usb"
  | "bluetooth"
  | "serial"
  | "minimize"
  | "maximize"
  | "fullscreen"
  | "close"
  | "exit"
  | "keyboard"
  | "import"
  | "apps";

export type WebVMDragAndDropMode = "xdnd" | "stage-only" | "off";
export type WebVMControlVisibilityMode = "auto" | "always" | "never";
export type WebVMVirtualKeyboardMode = "auto" | "system" | "builtin" | "off";

export interface SiteConfigWebVMDragAndDrop {
  enabled?: boolean;
  mode?: WebVMDragAndDropMode;
  stagingDir?: string;
  persistToWorkspace?: "auto" | boolean;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxFilesPerDrop?: number;
  allowTextDrop?: boolean;
  showImportButton?: WebVMControlVisibilityMode;
}

export interface NormalizedWebVMDragAndDrop {
  enabled: boolean;
  mode: WebVMDragAndDropMode;
  stagingDir: string;
  persistToWorkspace: boolean;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxFilesPerDrop: number;
  allowTextDrop: boolean;
  showImportButton: WebVMControlVisibilityMode;
}

export interface SiteConfigWebVMKeyboard {
  virtualKeyboard?: WebVMVirtualKeyboardMode;
  showToolbar?: WebVMControlVisibilityMode;
  showToggleButton?: WebVMControlVisibilityMode;
  unicodeKeymap?: boolean;
  captureShortcuts?: boolean;
  layout?: string;
}

export interface NormalizedWebVMKeyboard {
  virtualKeyboard: WebVMVirtualKeyboardMode;
  showToolbar: WebVMControlVisibilityMode;
  showToggleButton: WebVMControlVisibilityMode;
  unicodeKeymap: boolean;
  captureShortcuts: boolean;
  layout: string;
}

export interface SiteConfigWebVMLauncher {
  /**
   * Only these `.desktop` paths / Exec programs / directory prefixes (ending in
   * `/`) are shown and launchable. Empty (default) allows everything.
   */
  allowList?: string[];
  showIcons?: boolean;
}

export interface NormalizedWebVMLauncher {
  allowList: string[];
  showIcons: boolean;
}

export function normalizeDisplayLauncher(
  raw: SiteConfigWebVMLauncher | undefined | null,
): NormalizedWebVMLauncher {
  const allowList: string[] = [];
  if (Array.isArray(raw?.allowList)) {
    for (const item of raw.allowList) {
      if (typeof item !== "string") {
        continue;
      }
      const trimmed = item.trim();
      if (trimmed && !allowList.includes(trimmed)) {
        allowList.push(trimmed);
      }
    }
  }
  return { allowList, showIcons: raw?.showIcons !== false };
}

export interface X11KeyboardRuntimeOverrides {
  virtualKeyboard?: string | null;
  showToolbar?: string | null;
  showToggleButton?: string | null;
  layout?: string | null;
}

function parseControlVisibilityOverride(
  value: unknown,
): WebVMControlVisibilityMode | undefined {
  return value === "auto" || value === "always" || value === "never"
    ? value
    : undefined;
}

function parseVirtualKeyboardOverride(
  value: unknown,
): WebVMVirtualKeyboardMode | undefined {
  return value === "auto" ||
    value === "system" ||
    value === "builtin" ||
    value === "off"
    ? value
    : undefined;
}

/**
 * Merges persisted runtime X11 keyboard overrides (from ShadowClaw Settings)
 * on top of the active site's normalized `webvm.display.keyboard` config.
 * Empty/unset overrides inherit the site/default configuration.
 */
export function resolveEffectiveX11KeyboardConfig(
  siteConfig?: Partial<NormalizedWebVMKeyboard> | null,
  overrides?: X11KeyboardRuntimeOverrides | null,
): NormalizedWebVMKeyboard {
  const base = normalizeDisplayKeyboard(siteConfig ?? undefined);
  if (!overrides) {
    return base;
  }
  const vk = parseVirtualKeyboardOverride(overrides.virtualKeyboard);
  const showToolbar = parseControlVisibilityOverride(overrides.showToolbar);
  const showToggleButton = parseControlVisibilityOverride(
    overrides.showToggleButton,
  );
  const layout =
    typeof overrides.layout === "string" && overrides.layout.trim().length > 0
      ? overrides.layout.trim()
      : undefined;

  return {
    ...base,
    ...(vk !== undefined ? { virtualKeyboard: vk } : {}),
    ...(showToolbar !== undefined ? { showToolbar } : {}),
    ...(showToggleButton !== undefined ? { showToggleButton } : {}),
    ...(layout !== undefined ? { layout } : {}),
  };
}

export interface WebVMKioskTitlebarButtonsConfig {
  audio?: boolean;
  usb?: boolean;
  bluetooth?: boolean;
  serial?: boolean;
  minimize?: boolean;
  maximize?: boolean;
  fullscreen?: boolean;
  close?: boolean;
  exit?: boolean;
  keyboard?: boolean;
  import?: boolean;
  apps?: boolean;
}

export interface SiteConfigWebVMKioskTitlebar {
  mode?: WebVMKioskTitlebarMode;
  autoHide?: boolean;
  autoHideDelayMs?: number;
  revealOn?: WebVMKioskTitlebarRevealMode;
  revealOnEdge?: boolean;
  handle?: WebVMKioskHandleStyle;
  handleEdge?: WebVMKioskHandleEdge;
  title?: string;
  buttons?: WebVMKioskTitlebarButton[] | WebVMKioskTitlebarButtonsConfig;
}

export interface NormalizedWebVMKioskTitlebarButtons {
  audio: boolean;
  usb?: boolean;
  bluetooth?: boolean;
  serial?: boolean;
  minimize: boolean;
  maximize: boolean;
  fullscreen: boolean;
  close: boolean;
  exit: boolean;
  keyboard?: boolean;
  import?: boolean;
  apps?: boolean;
}

export interface NormalizedWebVMKioskTitlebar {
  mode: WebVMKioskTitlebarMode;
  autoHide: boolean;
  autoHideDelayMs: number;
  revealOn: WebVMKioskTitlebarRevealMode;
  revealOnEdge: boolean;
  handle?: WebVMKioskHandleStyle;
  handleEdge?: WebVMKioskHandleEdge;
  title?: string;
  buttons: NormalizedWebVMKioskTitlebarButtons;
}
export type WebVMKioskReadyWhen =
  "x11-window" | "terminal" | "vm-ready" | "http-port";
export type WebVMKioskOnExit =
  "restart" | "terminal" | "message" | "exit-kiosk";

export interface WebVMRecipeFile {
  src?: string;
  content?: string;
  contentBase64?: string;
  dest: string;
  mode?: string;
  sha256?: string;
  arch?: string[];
}

export interface WebVMRecipeRequires {
  display?: "x11" | "wayland" | "tty" | "http" | "none";
  audio?: boolean;
  network?: {
    provision?: "none" | "packages" | "internet";
    runtime?: "none" | "packages" | "internet";
  };
  minMemoryMiB?: number;
  minDiskMiB?: number;
}

export interface WebVMRecipeHealthcheck {
  type: "x11-window" | "terminal" | "http-port" | "command" | "vm-ready";
  port?: number;
  path?: string;
  command?: string;
  timeoutMs?: number;
}

export interface WebVMRecipe {
  $schema?: string;
  schemaVersion?: string;
  id?: string;
  version?: string;
  name?: string;
  description?: string;
  license?: string;
  homepage?: string;
  extends?: string[];
  target?: {
    os?: "linux";
    distro?: "alpine" | "debian" | "ubuntu" | "any";
    distroVersion?: string;
    arch?: string[];
  };
  requires?: WebVMRecipeRequires;
  repositories?: string[];
  packages?: string[] | { apk?: string[]; apt?: string[] };
  files?: WebVMRecipeFile[];
  env?: Record<string, string>;
  workdir?: string;
  user?: string;
  check?: string;
  setup?: string[];
  boot?: string[];
  entrypoint?: string | string[];
  healthcheck?: WebVMRecipeHealthcheck;
}

export interface NormalizedWebVMRecipe {
  schemaVersion: "1.0";
  id: string;
  version?: string;
  name: string;
  description?: string;
  license?: string;
  homepage?: string;
  extends: string[];
  target: {
    os: "linux";
    distro: "alpine" | "debian" | "ubuntu" | "any";
    distroVersion?: string;
    arch: string[];
  };
  requires: {
    display: "x11" | "wayland" | "tty" | "http" | "none";
    audio: boolean;
    network: {
      provision: "none" | "packages" | "internet";
      runtime: "none" | "packages" | "internet";
    };
    minMemoryMiB?: number;
    minDiskMiB?: number;
  };
  repositories: string[];
  packages: {
    apk: string[];
    apt: string[];
  };
  files: WebVMRecipeFile[];
  env: Record<string, string>;
  workdir: string;
  user?: string;
  check?: string;
  setup: string[];
  entrypoint: string[];
  healthcheck?: WebVMRecipeHealthcheck;
}

export interface SiteConfigWebVMNetworkPhase {
  internetAccess?: boolean;
  netMode?: WebVMNetMode;
}

export interface SiteConfigWebVMProvisionNetworkPhase extends SiteConfigWebVMNetworkPhase {
  alpineCacheMirror?: string;
}

export interface SiteConfigWebVM {
  enabled?: boolean;
  mode?: WebVMMode;
  policy?: WebVMPolicy;
  engine?: "unkernel" | "v86";
  x11?: boolean;
  runtime?: {
    engine?: "unkernel" | "v86";
    bootMode?: WebVMBootPreference;
    memoryMiB?: "auto" | number;
    assetBaseUrl?: string;
    bootHost?: string;
    offlineCache?: WebVMOfflineCacheMode;
    commandTimeoutSec?: number;
  };
  storage?: {
    dataDiskMode?: "persistent" | "ephemeral" | "off";
    dataDiskSizeGiB?: number;
    diskNamespace?: string;
    workspaceSync?: WebVMWorkspaceSyncMode;
  };
  network?: {
    internetAccess?: boolean;
    netMode?: WebVMNetMode;
    provision?: SiteConfigWebVMProvisionNetworkPhase;
    runtime?: SiteConfigWebVMNetworkPhase;
    wispUrl?: string;
    gatewayUrl?: string;
    relayUrl?: string;
  };
  display?: {
    x11?: boolean;
    x11Transport?: "tcp" | "unix";
    x11Backdrop?: boolean;
    dragAndDrop?: SiteConfigWebVMDragAndDrop;
    keyboard?: SiteConfigWebVMKeyboard;
    launcher?: SiteConfigWebVMLauncher;
  };
  audio?: {
    enabled?: boolean;
  };
  usb?: {
    enabled?: boolean;
  };
  bluetooth?: {
    enabled?: boolean;
    services?: string[];
  };
  serial?: {
    enabled?: boolean;
  };
  kiosk?: {
    surface?: WebVMKioskSurface;
    chrome?: WebVMKioskChrome;
    titlebar?: boolean | WebVMKioskTitlebarMode | SiteConfigWebVMKioskTitlebar;
    readyWhen?: WebVMKioskReadyWhen;
    readyTimeoutMs?: number;
    loadingTitle?: string;
    loadingSubtitle?: string;
    showBootLogs?: boolean;
    onExit?: WebVMKioskOnExit;
    allowExit?: boolean;
    allowFullscreen?: boolean;
    windowMatch?: string;
    previewPort?: number;
    exposeWebMcp?: boolean;
  };
  recipes?: Array<string | WebVMRecipe>;
}

export interface NormalizedSiteConfigWebVM {
  enabled: boolean;
  mode: WebVMMode;
  policy: WebVMPolicy;
  runtime: {
    engine: "unkernel" | "v86";
    bootMode: WebVMBootPreference;
    memoryMiB: "auto" | number;
    assetBaseUrl?: string;
    bootHost?: string;
    offlineCache: WebVMOfflineCacheMode;
    commandTimeoutSec: number;
  };
  storage: {
    dataDiskMode: "persistent" | "ephemeral" | "off";
    dataDiskSizeGiB: number;
    diskNamespace?: string;
    workspaceSync: WebVMWorkspaceSyncMode;
  };
  network: {
    provision: {
      internetAccess: boolean;
      netMode: WebVMNetMode;
      alpineCacheMirror?: string;
    };
    runtime: {
      internetAccess: boolean;
      netMode: WebVMNetMode;
    };
    wispUrl?: string;
    gatewayUrl?: string;
    relayUrl?: string;
    legacyDeclaredInternetAccess?: boolean;
  };
  display: {
    x11: boolean;
    x11Transport: "tcp" | "unix";
    x11Backdrop: boolean;
    dragAndDrop: NormalizedWebVMDragAndDrop;
    keyboard: NormalizedWebVMKeyboard;
    launcher: NormalizedWebVMLauncher;
  };
  audio: {
    enabled: boolean;
  };
  usb: {
    enabled: boolean;
  };
  bluetooth: {
    enabled: boolean;
    services: string[];
  };
  serial: {
    enabled: boolean;
  };
  kiosk: {
    surface: WebVMKioskSurface;
    chrome: WebVMKioskChrome;
    titlebar: NormalizedWebVMKioskTitlebar;
    readyWhen: WebVMKioskReadyWhen;
    readyTimeoutMs: number;
    loadingTitle: string;
    loadingSubtitle?: string;
    showBootLogs: boolean;
    onExit: WebVMKioskOnExit;
    allowExit: boolean;
    allowFullscreen: boolean;
    windowMatch?: string;
    previewPort?: number;
    exposeWebMcp: boolean;
  };
  recipes: NormalizedWebVMRecipe[];
  unresolvedRecipeRefs: string[];
}

export interface WebVMRecipeStateRecord {
  hash: string;
  appliedAt: string;
  recipeIds: string[];
  engine: "unkernel" | "v86";
  distro?: "alpine" | "debian";
  diskNamespace?: string;
}

/**
 * Resolve the effective Unkernel distro (`"alpine"` | `"debian"`) required by a
 * normalized recipe list. Recipes without an explicit `debian` target distro
 * default to ShadowClaw's default (`"alpine"`). Conflicting explicit distros
 * across recipes in the same site throw an error.
 */
export function resolveWebVMRecipesDistro(
  recipes: ReadonlyArray<NormalizedWebVMRecipe>,
): "alpine" | "debian" {
  let resolved: "alpine" | "debian" | null = null;
  for (const recipe of recipes) {
    const raw = recipe.target?.distro;
    const candidate: "alpine" | "debian" | null =
      raw === "debian" ? "debian" : raw === "alpine" ? "alpine" : null;
    if (!candidate) {
      continue;
    }
    if (resolved && resolved !== candidate) {
      throw new Error(
        `Conflicting recipe target distros: "${resolved}" and "${candidate}".`,
      );
    }
    resolved = candidate;
  }
  return resolved ?? "alpine";
}

export function resolveWebVMRecipesMinMemoryMiB(
  recipes: ReadonlyArray<NormalizedWebVMRecipe>,
): number | undefined {
  let maxMin: number | undefined;
  for (const recipe of recipes) {
    const val = recipe.requires?.minMemoryMiB;
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      const floored = Math.floor(val);
      if (maxMin === undefined || floored > maxMin) {
        maxMin = floored;
      }
    }
  }
  return maxMin;
}

const VALID_ARCHES = new Set(["aarch64", "arm64", "x86_64", "amd64", "x86"]);
const VALID_DISPLAYS = new Set(["x11", "wayland", "tty", "http", "none"]);
const VALID_NET_POLICIES = new Set(["none", "packages", "internet"]);
const VALID_HEALTHCHECK_TYPES = new Set([
  "x11-window",
  "terminal",
  "http-port",
  "command",
  "vm-ready",
]);
const VALID_NET_MODES = new Set<WebVMNetMode>([
  "auto",
  "gateway",
  "wisp",
  "packages",
  "off",
]);

function sanitizeRecipeId(raw: unknown, fallback = "kiosk-recipe"): string {
  if (typeof raw === "string" && raw.trim()) {
    const cleaned = raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64);
    if (cleaned) {
      return cleaned;
    }
  }
  return fallback;
}

export function sanitizeDiskNamespace(raw: unknown): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || undefined;
}

function normalizeFileMode(mode: unknown): string | undefined {
  if (typeof mode !== "string" && typeof mode !== "number") {
    return undefined;
  }
  const str = String(mode).trim();
  if (!/^[0-7]{3,4}$/.test(str)) {
    return undefined;
  }
  return str.length === 3 ? `0${str}` : str;
}

function normalizeEntrypoint(entrypoint: unknown): string[] {
  if (Array.isArray(entrypoint)) {
    return entrypoint
      .filter((part): part is string => typeof part === "string")
      .map((part) => part.trim())
      .filter(Boolean);
  }
  if (typeof entrypoint === "string" && entrypoint.trim()) {
    return [entrypoint.trim()];
  }
  return [];
}

function inferBinaryFromEntrypoint(entrypoint: string[]): string | null {
  if (entrypoint.length === 0) {
    return null;
  }
  const first = entrypoint[0]!.trim();
  if (!first) {
    return null;
  }
  const token = first.split(/\s+/)[0]?.trim() || "";
  if (!token || /[;&|<>$`()]/u.test(token)) {
    return null;
  }
  return token;
}

function shellEscapeToken(token: string): string {
  if (/^[A-Za-z0-9_./:-]+$/.test(token)) {
    return token;
  }
  return `'${token.replace(/'/g, `'\\''`)}'`;
}

const APK_REPO_SHORTHANDS = new Set([
  "main",
  "community",
  "testing",
  "@testing",
]);

/** Returns true if `entry` is a valid shorthand or Alpine `/etc/apk/repositories` line. */
export function isValidApkRepositoryEntry(entry: string): boolean {
  if (typeof entry !== "string" || /[\r\n\0]/.test(entry)) {
    return false;
  }
  const trimmed = entry.trim();
  if (!trimmed) {
    return false;
  }
  if (APK_REPO_SHORTHANDS.has(trimmed)) {
    return true;
  }
  const match = /^(?:@[A-Za-z0-9._-]+\s+)?(.*)$/.exec(trimmed);
  const location = match?.[1]?.trim() ?? "";
  if (!location || /\s/.test(location)) {
    return false;
  }
  if (/^https?:\/\/\S+$/i.test(location)) {
    try {
      const parsed = new URL(location);
      return (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        Boolean(parsed.hostname)
      );
    } catch {
      return false;
    }
  }
  return location.startsWith("/") && !hasPathTraversal(location);
}

/** Returns true when `repositories` includes anything beyond default `main` / `community`. */
export function hasCustomApkRepositories(repositories: string[]): boolean {
  return repositories.some((repo) => {
    const trimmed = repo.trim();
    return Boolean(trimmed) && trimmed !== "main" && trimmed !== "community";
  });
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

function normalizeNetMode(
  value: unknown,
  fallback: WebVMNetMode,
): WebVMNetMode {
  if (typeof value === "string" && VALID_NET_MODES.has(value as WebVMNetMode)) {
    return value as WebVMNetMode;
  }
  return fallback;
}

export function normalizeWebVMRecipe(
  raw: WebVMRecipe | null | undefined,
  index = 0,
): NormalizedWebVMRecipe {
  const input = raw && typeof raw === "object" ? raw : ({} as WebVMRecipe);
  const name =
    typeof input.name === "string" && input.name.trim()
      ? input.name.trim()
      : typeof input.id === "string" && input.id.trim()
        ? input.id.trim()
        : `Recipe ${index + 1}`;
  const id = sanitizeRecipeId(input.id ?? name, `recipe-${index + 1}`);

  let apk: string[] = [];
  let apt: string[] = [];
  if (Array.isArray(input.packages)) {
    apk = normalizeStringArray(input.packages);
  } else if (input.packages && typeof input.packages === "object") {
    apk = normalizeStringArray(input.packages.apk);
    apt = normalizeStringArray(input.packages.apt);
  }

  let entrypoint = normalizeEntrypoint(input.entrypoint);
  const setup: string[] = normalizeStringArray(input.setup);
  const legacyBoot = normalizeStringArray(input.boot);

  if (legacyBoot.length > 0) {
    for (let i = 0; i < legacyBoot.length; i++) {
      const cmd = legacyBoot[i]!;
      const isLast = i === legacyBoot.length - 1;
      if (isLast && entrypoint.length === 0 && /\s*&\s*$/.test(cmd)) {
        const stripped = cmd.replace(/\s*&\s*$/, "").trim();
        if (stripped) {
          entrypoint = [stripped];
          continue;
        }
      }
      setup.push(cmd);
    }
  }

  const files: WebVMRecipeFile[] = Array.isArray(input.files)
    ? input.files
        .filter(
          (f): f is WebVMRecipeFile =>
            Boolean(f) &&
            typeof f === "object" &&
            typeof f.dest === "string" &&
            f.dest.trim().length > 0,
        )
        .map((f) => {
          const normalizedMode = normalizeFileMode(f.mode);
          const arch = normalizeStringArray(f.arch);
          return {
            ...(typeof f.src === "string" && f.src.trim()
              ? { src: f.src.trim() }
              : {}),
            ...(typeof f.content === "string" ? { content: f.content } : {}),
            ...(typeof f.contentBase64 === "string"
              ? { contentBase64: f.contentBase64 }
              : {}),
            dest: f.dest.trim(),
            ...(normalizedMode ? { mode: normalizedMode } : {}),
            ...(typeof f.sha256 === "string" && f.sha256.trim()
              ? { sha256: f.sha256.trim().toLowerCase() }
              : {}),
            ...(arch.length > 0 ? { arch } : {}),
          };
        })
    : [];

  const env: Record<string, string> = {};
  if (input.env && typeof input.env === "object") {
    for (const [k, v] of Object.entries(input.env)) {
      if (typeof v === "string") {
        env[k] = v;
      } else if (v !== undefined && v !== null) {
        env[k] = String(v);
      }
    }
  }

  const rawCheck =
    typeof input.check === "string" && input.check.trim()
      ? input.check.trim()
      : undefined;
  const inferredBinary = !rawCheck
    ? inferBinaryFromEntrypoint(entrypoint)
    : null;
  const check =
    rawCheck ??
    (inferredBinary
      ? `command -v ${shellEscapeToken(inferredBinary)} >/dev/null 2>&1`
      : undefined);

  const repositories = normalizeStringArray(input.repositories);
  const targetArch = normalizeStringArray(input.target?.arch);
  const display =
    input.requires?.display && VALID_DISPLAYS.has(input.requires.display)
      ? input.requires.display
      : "none";
  const provNet =
    input.requires?.network?.provision &&
    VALID_NET_POLICIES.has(input.requires.network.provision)
      ? input.requires.network.provision
      : apk.length > 0
        ? "packages"
        : "none";
  const rtNet =
    input.requires?.network?.runtime &&
    VALID_NET_POLICIES.has(input.requires.network.runtime)
      ? input.requires.network.runtime
      : "none";

  return {
    schemaVersion: "1.0",
    id,
    ...(typeof input.version === "string" && input.version.trim()
      ? { version: input.version.trim() }
      : {}),
    name,
    ...(typeof input.description === "string" && input.description.trim()
      ? { description: input.description.trim() }
      : {}),
    ...(typeof input.license === "string" && input.license.trim()
      ? { license: input.license.trim() }
      : {}),
    ...(typeof input.homepage === "string" && input.homepage.trim()
      ? { homepage: input.homepage.trim() }
      : {}),
    extends: normalizeStringArray(input.extends),
    target: {
      os: "linux",
      distro:
        input.target?.distro === "alpine" ||
        input.target?.distro === "debian" ||
        input.target?.distro === "ubuntu" ||
        input.target?.distro === "any"
          ? input.target.distro
          : "alpine",
      ...(typeof input.target?.distroVersion === "string" &&
      input.target.distroVersion.trim()
        ? { distroVersion: input.target.distroVersion.trim() }
        : {}),
      arch: targetArch.length > 0 ? targetArch : ["aarch64"],
    },
    requires: {
      display,
      audio: Boolean(input.requires?.audio),
      network: {
        provision: provNet,
        runtime: rtNet,
      },
      ...(typeof input.requires?.minMemoryMiB === "number" &&
      Number.isFinite(input.requires.minMemoryMiB)
        ? {
            minMemoryMiB: Math.max(64, Math.floor(input.requires.minMemoryMiB)),
          }
        : {}),
      ...(typeof input.requires?.minDiskMiB === "number" &&
      Number.isFinite(input.requires.minDiskMiB)
        ? { minDiskMiB: Math.max(16, Math.floor(input.requires.minDiskMiB)) }
        : {}),
    },
    repositories:
      repositories.length > 0 ? repositories : ["main", "community"],
    packages: { apk, apt },
    files,
    env,
    workdir:
      typeof input.workdir === "string" && input.workdir.startsWith("/")
        ? input.workdir.trim()
        : "/home/user",
    ...(typeof input.user === "string" && input.user.trim()
      ? { user: input.user.trim() }
      : {}),
    ...(check ? { check } : {}),
    setup,
    entrypoint,
    ...(input.healthcheck &&
    typeof input.healthcheck === "object" &&
    VALID_HEALTHCHECK_TYPES.has(input.healthcheck.type)
      ? { healthcheck: { ...input.healthcheck } }
      : {}),
  };
}

export function validateWebVMRecipe(raw: unknown): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, errors: ["Recipe must be a JSON object."] };
  }

  const r = raw as Record<string, any>;
  if (r.schemaVersion !== undefined && r.schemaVersion !== "1.0") {
    errors.push(`Unsupported schemaVersion "${String(r.schemaVersion)}".`);
  }
  if (r.id !== undefined) {
    if (
      typeof r.id !== "string" ||
      !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(r.id.trim())
    ) {
      errors.push(
        `Invalid recipe id "${String(r.id)}": must match /^[a-z0-9][a-z0-9._-]{0,63}$/.`,
      );
    }
  }
  if (typeof r.name !== "string" || !r.name.trim()) {
    errors.push("Recipe must declare a non-empty string `name`.");
  }

  if (r.target !== undefined) {
    if (!r.target || typeof r.target !== "object") {
      errors.push("`target` must be an object.");
    } else {
      if (r.target.os !== undefined && r.target.os !== "linux") {
        errors.push(`Unsupported target.os "${String(r.target.os)}".`);
      }
      if (Array.isArray(r.target.arch)) {
        for (const a of r.target.arch) {
          if (!VALID_ARCHES.has(a)) {
            errors.push(`Unsupported target.arch "${String(a)}".`);
          }
        }
      }
    }
  }

  if (
    r.requires?.display !== undefined &&
    !VALID_DISPLAYS.has(r.requires.display)
  ) {
    errors.push(
      `Unsupported requires.display "${String(r.requires.display)}".`,
    );
  }

  if (
    r.requires?.network?.provision !== undefined &&
    !VALID_NET_POLICIES.has(r.requires.network.provision)
  ) {
    errors.push(
      `Unsupported requires.network.provision "${String(r.requires.network.provision)}".`,
    );
  }
  if (
    r.requires?.network?.runtime !== undefined &&
    !VALID_NET_POLICIES.has(r.requires.network.runtime)
  ) {
    errors.push(
      `Unsupported requires.network.runtime "${String(r.requires.network.runtime)}".`,
    );
  }

  if (r.workdir !== undefined) {
    if (typeof r.workdir !== "string" || !r.workdir.startsWith("/")) {
      errors.push(
        "`workdir` must be an absolute guest path starting with '/'.",
      );
    }
  }

  if (r.files !== undefined) {
    if (!Array.isArray(r.files)) {
      errors.push("`files` must be an array.");
    } else {
      r.files.forEach((f: any, idx: number) => {
        if (!f || typeof f !== "object") {
          errors.push(`files[${idx}] must be an object.`);
          return;
        }
        if (typeof f.dest !== "string" || !f.dest.startsWith("/")) {
          errors.push(
            `files[${idx}].dest must be an absolute guest path starting with '/'.`,
          );
        } else if (hasPathTraversal(f.dest)) {
          errors.push(`files[${idx}].dest must not contain '..' traversal.`);
        }
        if (typeof f.src === "string") {
          const isHttp = /^https?:\/\//i.test(f.src.trim());
          if (!isHttp && hasPathTraversal(f.src)) {
            errors.push(
              `files[${idx}].src contains disallowed '..' path traversal: "${f.src}".`,
            );
          }
        }
        if (
          f.src === undefined &&
          f.content === undefined &&
          f.contentBase64 === undefined
        ) {
          errors.push(
            `files[${idx}] must provide one of src, content, or contentBase64.`,
          );
        }
        if (f.mode !== undefined && !normalizeFileMode(f.mode)) {
          errors.push(
            `files[${idx}].mode "${String(f.mode)}" must be a 3 or 4 digit octal string (e.g. "0755").`,
          );
        }
        if (
          f.sha256 !== undefined &&
          (typeof f.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(f.sha256))
        ) {
          errors.push(
            `files[${idx}].sha256 must be a 64-character hex SHA-256 digest.`,
          );
        }
      });
    }
  }

  if (r.repositories !== undefined) {
    if (!Array.isArray(r.repositories)) {
      errors.push("`repositories` must be an array of strings.");
    } else {
      r.repositories.forEach((repo: unknown, idx: number) => {
        if (typeof repo !== "string" || !isValidApkRepositoryEntry(repo)) {
          errors.push(
            `repositories[${idx}] ("${String(repo)}") is not a valid Alpine repository specifier or URL.`,
          );
        }
      });
    }
  }

  if (r.healthcheck !== undefined) {
    if (
      !r.healthcheck ||
      typeof r.healthcheck !== "object" ||
      !VALID_HEALTHCHECK_TYPES.has(r.healthcheck.type)
    ) {
      errors.push("`healthcheck.type` is invalid.");
    }
  }

  return { valid: errors.length === 0, errors };
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(",")}}`;
}

export async function computeWebVMRecipeHash(
  recipes: NormalizedWebVMRecipe[],
): Promise<string> {
  return computeSha256(stableStringify(recipes));
}

const DEFAULT_TITLEBAR_AUTO_HIDE_DELAY_MS = 3000;
const DEFAULT_DND_STAGING_DIR = "/home/user/drops";
const DEFAULT_DND_MAX_FILE_BYTES = 100 * 1024 * 1024;
const MIN_DND_MAX_FILE_BYTES = 1024;
const MAX_DND_MAX_FILE_BYTES = 512 * 1024 * 1024;
const DEFAULT_DND_MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const MAX_DND_MAX_TOTAL_BYTES = 1024 * 1024 * 1024;
const DEFAULT_DND_MAX_FILES = 50;

function sanitizeDragAndDropStagingDir(rawDir: unknown): string {
  if (typeof rawDir !== "string") {
    return DEFAULT_DND_STAGING_DIR;
  }
  const trimmed = rawDir.trim().replace(/\0/g, "").replace(/\\/g, "/");
  if (!trimmed.startsWith("/") || hasPathTraversal(trimmed)) {
    return DEFAULT_DND_STAGING_DIR;
  }
  const normalized = trimmed.replace(/\/+/g, "/").replace(/\/+$/, "") || "/";
  return normalized === "/" ? DEFAULT_DND_STAGING_DIR : normalized;
}

function normalizeControlVisibilityMode(
  raw: unknown,
  fallback: WebVMControlVisibilityMode = "auto",
): WebVMControlVisibilityMode {
  return raw === "auto" || raw === "always" || raw === "never" ? raw : fallback;
}

function normalizeDisplayDragAndDrop(
  raw: SiteConfigWebVMDragAndDrop | undefined,
  workspaceSync: WebVMWorkspaceSyncMode,
): NormalizedWebVMDragAndDrop {
  const rawMode = raw?.mode;
  const parsedMode: WebVMDragAndDropMode =
    rawMode === "xdnd" || rawMode === "stage-only" || rawMode === "off"
      ? rawMode
      : "xdnd";
  const enabled =
    typeof raw?.enabled === "boolean" ? raw.enabled : parsedMode !== "off";
  const mode: WebVMDragAndDropMode = !enabled ? "off" : parsedMode;

  const maxFileBytes =
    typeof raw?.maxFileBytes === "number" && Number.isFinite(raw.maxFileBytes)
      ? Math.max(
          MIN_DND_MAX_FILE_BYTES,
          Math.min(MAX_DND_MAX_FILE_BYTES, Math.round(raw.maxFileBytes)),
        )
      : DEFAULT_DND_MAX_FILE_BYTES;

  const rawMaxTotal =
    typeof raw?.maxTotalBytes === "number" && Number.isFinite(raw.maxTotalBytes)
      ? Math.round(raw.maxTotalBytes)
      : Math.max(DEFAULT_DND_MAX_TOTAL_BYTES, maxFileBytes);
  const maxTotalBytes = Math.max(
    maxFileBytes,
    Math.min(MAX_DND_MAX_TOTAL_BYTES, rawMaxTotal),
  );

  const maxFilesPerDrop =
    typeof raw?.maxFilesPerDrop === "number" &&
    Number.isFinite(raw.maxFilesPerDrop)
      ? Math.max(1, Math.min(200, Math.round(raw.maxFilesPerDrop)))
      : DEFAULT_DND_MAX_FILES;

  const persistToWorkspace =
    typeof raw?.persistToWorkspace === "boolean"
      ? raw.persistToWorkspace
      : workspaceSync !== "off";

  return {
    enabled,
    mode,
    stagingDir: sanitizeDragAndDropStagingDir(raw?.stagingDir),
    persistToWorkspace,
    maxFileBytes,
    maxTotalBytes,
    maxFilesPerDrop,
    allowTextDrop: raw?.allowTextDrop !== false,
    showImportButton: normalizeControlVisibilityMode(raw?.showImportButton),
  };
}

function normalizeDisplayKeyboard(
  raw: SiteConfigWebVMKeyboard | undefined,
): NormalizedWebVMKeyboard {
  const vk = raw?.virtualKeyboard;
  const virtualKeyboard: WebVMVirtualKeyboardMode =
    vk === "auto" || vk === "system" || vk === "builtin" || vk === "off"
      ? vk
      : "auto";
  const rawLayout =
    typeof raw?.layout === "string" && raw.layout.trim().length > 0
      ? raw.layout.trim()
      : "en";
  return {
    virtualKeyboard,
    showToolbar: normalizeControlVisibilityMode(raw?.showToolbar),
    showToggleButton: normalizeControlVisibilityMode(raw?.showToggleButton),
    unicodeKeymap: raw?.unicodeKeymap !== false,
    captureShortcuts: raw?.captureShortcuts !== false,
    layout: rawLayout,
  };
}

function normalizeKioskTitlebar(options: {
  rawTitlebar:
    boolean | WebVMKioskTitlebarMode | SiteConfigWebVMKioskTitlebar | undefined;
  legacyChrome: WebVMKioskChrome;
  surface: WebVMKioskSurface;
  audioEnabled: boolean;
  allowFullscreen: boolean;
  allowExit: boolean;
}): NormalizedWebVMKioskTitlebar {
  const {
    rawTitlebar,
    legacyChrome,
    surface,
    audioEnabled,
    allowFullscreen,
    allowExit,
  } = options;
  const fallbackMode: WebVMKioskTitlebarMode =
    legacyChrome === "frameless" ? "hidden" : "visible";

  let mode: WebVMKioskTitlebarMode = fallbackMode;
  let rawObj: SiteConfigWebVMKioskTitlebar | undefined;
  if (typeof rawTitlebar === "boolean") {
    mode = rawTitlebar ? "visible" : "hidden";
  } else if (
    rawTitlebar === "visible" ||
    rawTitlebar === "hidden" ||
    rawTitlebar === "auto-hide"
  ) {
    mode = rawTitlebar;
  } else if (rawTitlebar && typeof rawTitlebar === "object") {
    rawObj = rawTitlebar;
    if (
      rawObj.mode === "visible" ||
      rawObj.mode === "hidden" ||
      rawObj.mode === "auto-hide"
    ) {
      mode = rawObj.mode;
    }
  }

  const autoHide =
    typeof rawObj?.autoHide === "boolean"
      ? rawObj.autoHide
      : mode === "auto-hide";
  const autoHideDelayMs =
    typeof rawObj?.autoHideDelayMs === "number" &&
    Number.isFinite(rawObj.autoHideDelayMs)
      ? Math.min(60_000, Math.max(250, Math.round(rawObj.autoHideDelayMs)))
      : DEFAULT_TITLEBAR_AUTO_HIDE_DELAY_MS;
  const revealOn: WebVMKioskTitlebarRevealMode =
    rawObj?.revealOn === "click" || rawObj?.revealOn === "edge"
      ? rawObj.revealOn
      : rawObj?.revealOnEdge === false
        ? "click"
        : "edge";
  const revealOnEdge = revealOn === "edge";
  const title =
    typeof rawObj?.title === "string" && rawObj.title.trim()
      ? rawObj.title.trim()
      : undefined;
  const handle: WebVMKioskHandleStyle | undefined =
    rawObj?.handle === "notch" ||
    rawObj?.handle === "floating" ||
    rawObj?.handle === "pill"
      ? rawObj.handle
      : undefined;
  const handleEdge: WebVMKioskHandleEdge | undefined =
    rawObj?.handleEdge === "top" ||
    rawObj?.handleEdge === "bottom" ||
    rawObj?.handleEdge === "left" ||
    rawObj?.handleEdge === "right"
      ? rawObj.handleEdge
      : undefined;

  let buttons: NormalizedWebVMKioskTitlebarButtons;
  let explicitFullscreenTrue = false;
  const rawButtons = rawObj?.buttons;
  if (Array.isArray(rawButtons)) {
    const selected = new Set(
      rawButtons
        .filter((b): b is WebVMKioskTitlebarButton => typeof b === "string")
        .map((b) => b.trim()),
    );
    explicitFullscreenTrue = selected.has("fullscreen");
    buttons = {
      audio: selected.has("audio"),
      minimize: selected.has("minimize"),
      maximize: selected.has("maximize"),
      fullscreen: selected.has("fullscreen"),
      close: selected.has("close"),
      exit: selected.has("exit"),
      ...(selected.has("keyboard") ? { keyboard: true } : {}),
      ...(selected.has("import") ? { import: true } : {}),
      ...(selected.has("apps") ? { apps: true } : {}),
      ...(selected.has("usb") ? { usb: true } : {}),
      ...(selected.has("bluetooth") ? { bluetooth: true } : {}),
      ...(selected.has("serial") ? { serial: true } : {}),
    };
  } else if (rawButtons && typeof rawButtons === "object") {
    explicitFullscreenTrue = rawButtons.fullscreen === true;
    buttons = {
      audio:
        typeof rawButtons.audio === "boolean"
          ? rawButtons.audio
          : surface === "terminal" && audioEnabled,
      minimize:
        typeof rawButtons.minimize === "boolean" ? rawButtons.minimize : false,
      maximize:
        typeof rawButtons.maximize === "boolean" ? rawButtons.maximize : false,
      fullscreen:
        typeof rawButtons.fullscreen === "boolean"
          ? rawButtons.fullscreen
          : allowFullscreen,
      close: typeof rawButtons.close === "boolean" ? rawButtons.close : false,
      exit:
        typeof rawButtons.exit === "boolean"
          ? rawButtons.exit
          : mode === "hidden"
            ? allowExit
            : false,
      ...(typeof rawButtons.keyboard === "boolean"
        ? { keyboard: rawButtons.keyboard }
        : {}),
      ...(typeof rawButtons.import === "boolean"
        ? { import: rawButtons.import }
        : {}),
      ...(typeof rawButtons.apps === "boolean"
        ? { apps: rawButtons.apps }
        : {}),
      ...(typeof rawButtons.usb === "boolean" ? { usb: rawButtons.usb } : {}),
      ...(typeof rawButtons.bluetooth === "boolean"
        ? { bluetooth: rawButtons.bluetooth }
        : {}),
      ...(typeof rawButtons.serial === "boolean"
        ? { serial: rawButtons.serial }
        : {}),
    };
  } else {
    buttons = {
      audio: surface === "terminal" && audioEnabled,
      minimize: false,
      maximize: false,
      fullscreen: allowFullscreen,
      close: false,
      exit: mode === "hidden" ? allowExit : false,
    };
  }

  if (!allowExit) {
    buttons.exit = false;
  }
  if (!allowFullscreen && !explicitFullscreenTrue) {
    buttons.fullscreen = false;
  }

  return {
    mode,
    autoHide,
    autoHideDelayMs,
    revealOn,
    revealOnEdge,
    ...(handle ? { handle } : {}),
    ...(handleEdge ? { handleEdge } : {}),
    ...(title ? { title } : {}),
    buttons,
  };
}

export function normalizeSiteConfigWebVM(
  rawSiteConfig: Record<string, any> | null | undefined,
): NormalizedSiteConfigWebVM | null {
  if (!rawSiteConfig || typeof rawSiteConfig !== "object") {
    return null;
  }

  const legacyDeclaredInternetAccess =
    rawSiteConfig.settings?.internetAccess ??
    rawSiteConfig.settings?.vm_bash_full_internet_access ??
    rawSiteConfig.settings?.fullInternetAccess ??
    rawSiteConfig.internetAccess;

  const rawWebVM = rawSiteConfig.webvm as SiteConfigWebVM | undefined;
  if (!rawWebVM || typeof rawWebVM !== "object") {
    if (typeof legacyDeclaredInternetAccess === "boolean") {
      return {
        enabled: false,
        mode: "standard",
        policy: "default",
        runtime: {
          engine: "unkernel",
          bootMode: "disabled",
          memoryMiB: "auto",
          offlineCache: "auto",
          commandTimeoutSec: 900,
        },
        storage: {
          dataDiskMode: "persistent",
          dataDiskSizeGiB: 4,
          workspaceSync: "bidirectional",
        },
        network: {
          provision: {
            internetAccess: legacyDeclaredInternetAccess,
            netMode: legacyDeclaredInternetAccess ? "auto" : "off",
          },
          runtime: {
            internetAccess: legacyDeclaredInternetAccess,
            netMode: legacyDeclaredInternetAccess ? "auto" : "off",
          },
          legacyDeclaredInternetAccess,
        },
        display: {
          x11: true,
          x11Transport: "tcp",
          x11Backdrop: false,
          dragAndDrop: normalizeDisplayDragAndDrop(undefined, "bidirectional"),
          keyboard: normalizeDisplayKeyboard(undefined),
          launcher: normalizeDisplayLauncher(undefined),
        },
        audio: { enabled: true },
        usb: { enabled: true },
        bluetooth: { enabled: true, services: [] },
        serial: { enabled: true },
        kiosk: {
          surface: "x11",
          chrome: "window",
          titlebar: normalizeKioskTitlebar({
            rawTitlebar: undefined,
            legacyChrome: "window",
            surface: "x11",
            audioEnabled: true,
            allowFullscreen: true,
            allowExit: true,
          }),
          readyWhen: "x11-window",
          readyTimeoutMs: 120_000,
          loadingTitle: "Starting WebVM",
          showBootLogs: true,
          onExit: "restart",
          allowExit: true,
          allowFullscreen: true,
          exposeWebMcp: true,
        },
        recipes: [],
        unresolvedRecipeRefs: [],
      };
    }
    return null;
  }

  const mode: WebVMMode = rawWebVM.mode === "kiosk" ? "kiosk" : "standard";
  const enabled =
    typeof rawWebVM.enabled === "boolean" ? rawWebVM.enabled : mode === "kiosk";
  const policy: WebVMPolicy =
    rawWebVM.policy === "default" || rawWebVM.policy === "enforce"
      ? rawWebVM.policy
      : mode === "kiosk"
        ? "enforce"
        : "default";

  const engine =
    (rawWebVM.runtime?.engine ?? rawWebVM.engine) === "v86"
      ? "v86"
      : "unkernel";

  const rawBootMode = rawWebVM.runtime?.bootMode;
  const bootMode: WebVMBootPreference =
    rawBootMode === "disabled" ||
    rawBootMode === "auto" ||
    rawBootMode === "eager" ||
    rawBootMode === "9p" ||
    rawBootMode === "ext2"
      ? rawBootMode
      : enabled
        ? mode === "kiosk"
          ? "eager"
          : "auto"
        : "disabled";

  const rawMem = rawWebVM.runtime?.memoryMiB;
  const memoryMiB: "auto" | number =
    typeof rawMem === "number" && Number.isFinite(rawMem)
      ? Math.max(256, Math.min(2048, Math.round(rawMem)))
      : "auto";

  const offlineCache: WebVMOfflineCacheMode =
    rawWebVM.runtime?.offlineCache === "eager" ||
    rawWebVM.runtime?.offlineCache === "off"
      ? rawWebVM.runtime.offlineCache
      : "auto";

  const commandTimeoutSec =
    typeof rawWebVM.runtime?.commandTimeoutSec === "number" &&
    Number.isFinite(rawWebVM.runtime.commandTimeoutSec)
      ? Math.max(
          1,
          Math.min(1800, Math.round(rawWebVM.runtime.commandTimeoutSec)),
        )
      : 900;

  const dataDiskMode =
    rawWebVM.storage?.dataDiskMode === "ephemeral" ||
    rawWebVM.storage?.dataDiskMode === "off"
      ? rawWebVM.storage.dataDiskMode
      : "persistent";

  const dataDiskSizeGiB =
    typeof rawWebVM.storage?.dataDiskSizeGiB === "number" &&
    Number.isFinite(rawWebVM.storage.dataDiskSizeGiB)
      ? Math.max(4, Math.min(32, Math.round(rawWebVM.storage.dataDiskSizeGiB)))
      : 4;

  const workspaceSync: WebVMWorkspaceSyncMode =
    rawWebVM.storage?.workspaceSync === "host-to-vm" ||
    rawWebVM.storage?.workspaceSync === "off"
      ? rawWebVM.storage.workspaceSync
      : mode === "kiosk"
        ? "off"
        : "bidirectional";

  const recipes: NormalizedWebVMRecipe[] = [];
  const unresolvedRecipeRefs: string[] = [];
  if (Array.isArray(rawWebVM.recipes)) {
    rawWebVM.recipes.forEach((entry, idx) => {
      if (typeof entry === "string") {
        if (entry.trim()) {
          unresolvedRecipeRefs.push(entry.trim());
        }
      } else if (entry && typeof entry === "object") {
        recipes.push(normalizeWebVMRecipe(entry, idx));
      }
    });
  }

  const anyRecipeUsesApk = recipes.some(
    (r) => r.packages.apk.length > 0 || r.packages.apt.length > 0,
  );
  const anyRecipeRequestsNetProvision = recipes.some(
    (r) => r.requires.network.provision !== "none",
  );
  const anyRecipeRequestsNetRuntime = recipes.some(
    (r) => r.requires.network.runtime !== "none",
  );

  const flatRuntimeNetAccess =
    typeof rawWebVM.network?.internetAccess === "boolean"
      ? rawWebVM.network.internetAccess
      : typeof legacyDeclaredInternetAccess === "boolean"
        ? legacyDeclaredInternetAccess
        : undefined;

  const flatRuntimeNetMode = rawWebVM.network?.netMode;

  const runtimeInternetAccess =
    typeof rawWebVM.network?.runtime?.internetAccess === "boolean"
      ? rawWebVM.network.runtime.internetAccess
      : typeof flatRuntimeNetAccess === "boolean"
        ? flatRuntimeNetAccess
        : anyRecipeRequestsNetRuntime;

  const runtimeNetMode = normalizeNetMode(
    rawWebVM.network?.runtime?.netMode ?? flatRuntimeNetMode,
    runtimeInternetAccess ? "auto" : "off",
  );

  const provisionInternetAccess =
    typeof rawWebVM.network?.provision?.internetAccess === "boolean"
      ? rawWebVM.network.provision.internetAccess
      : typeof rawWebVM.network?.provision?.netMode === "string"
        ? rawWebVM.network.provision.netMode !== "off"
        : runtimeInternetAccess ||
          anyRecipeUsesApk ||
          anyRecipeRequestsNetProvision;

  const provisionNetMode = normalizeNetMode(
    rawWebVM.network?.provision?.netMode,
    provisionInternetAccess
      ? anyRecipeUsesApk || mode === "kiosk"
        ? "packages"
        : runtimeNetMode
      : "off",
  );

  const x11Enabled =
    typeof rawWebVM.display?.x11 === "boolean"
      ? rawWebVM.display.x11
      : typeof rawWebVM.x11 === "boolean"
        ? rawWebVM.x11
        : true;

  const surface: WebVMKioskSurface =
    rawWebVM.kiosk?.surface === "terminal" || rawWebVM.kiosk?.surface === "web"
      ? rawWebVM.kiosk.surface
      : "x11";

  const defaultReadyWhen: WebVMKioskReadyWhen =
    surface === "terminal"
      ? "terminal"
      : surface === "web"
        ? "http-port"
        : x11Enabled
          ? "x11-window"
          : "vm-ready";

  const readyWhen: WebVMKioskReadyWhen =
    rawWebVM.kiosk?.readyWhen === "x11-window" ||
    rawWebVM.kiosk?.readyWhen === "terminal" ||
    rawWebVM.kiosk?.readyWhen === "vm-ready" ||
    rawWebVM.kiosk?.readyWhen === "http-port"
      ? rawWebVM.kiosk.readyWhen
      : defaultReadyWhen;

  const onExit: WebVMKioskOnExit =
    rawWebVM.kiosk?.onExit === "terminal" ||
    rawWebVM.kiosk?.onExit === "message" ||
    rawWebVM.kiosk?.onExit === "exit-kiosk"
      ? rawWebVM.kiosk.onExit
      : "restart";

  const diskNamespace = sanitizeDiskNamespace(rawWebVM.storage?.diskNamespace);
  const legacyChrome: WebVMKioskChrome =
    rawWebVM.kiosk?.chrome === "frameless" ? "frameless" : "window";
  const audioEnabled = rawWebVM.audio?.enabled !== false;
  const allowExit = rawWebVM.kiosk?.allowExit !== false;
  const allowFullscreen = rawWebVM.kiosk?.allowFullscreen !== false;
  const titlebar = normalizeKioskTitlebar({
    rawTitlebar: rawWebVM.kiosk?.titlebar,
    legacyChrome,
    surface,
    audioEnabled,
    allowFullscreen,
    allowExit,
  });
  const syncedChrome: WebVMKioskChrome =
    titlebar.mode === "hidden" ? "frameless" : "window";

  return {
    enabled,
    mode,
    policy,
    runtime: {
      engine,
      bootMode,
      memoryMiB,
      ...(typeof rawWebVM.runtime?.assetBaseUrl === "string" &&
      rawWebVM.runtime.assetBaseUrl.trim()
        ? { assetBaseUrl: rawWebVM.runtime.assetBaseUrl.trim() }
        : {}),
      ...(typeof rawWebVM.runtime?.bootHost === "string" &&
      rawWebVM.runtime.bootHost.trim()
        ? { bootHost: rawWebVM.runtime.bootHost.trim() }
        : {}),
      offlineCache,
      commandTimeoutSec,
    },
    storage: {
      dataDiskMode,
      dataDiskSizeGiB,
      ...(diskNamespace ? { diskNamespace } : {}),
      workspaceSync,
    },
    network: {
      provision: {
        internetAccess: provisionInternetAccess,
        netMode: provisionNetMode,
        ...(typeof rawWebVM.network?.provision?.alpineCacheMirror ===
          "string" && rawWebVM.network.provision.alpineCacheMirror.trim()
          ? {
              alpineCacheMirror:
                rawWebVM.network.provision.alpineCacheMirror.trim(),
            }
          : {}),
      },
      runtime: {
        internetAccess: runtimeInternetAccess,
        netMode: runtimeNetMode,
      },
      ...(typeof rawWebVM.network?.wispUrl === "string" &&
      rawWebVM.network.wispUrl.trim()
        ? { wispUrl: rawWebVM.network.wispUrl.trim() }
        : {}),
      ...(typeof rawWebVM.network?.gatewayUrl === "string" &&
      rawWebVM.network.gatewayUrl.trim()
        ? { gatewayUrl: rawWebVM.network.gatewayUrl.trim() }
        : {}),
      ...(typeof rawWebVM.network?.relayUrl === "string" &&
      rawWebVM.network.relayUrl.trim()
        ? { relayUrl: rawWebVM.network.relayUrl.trim() }
        : {}),
      ...(typeof legacyDeclaredInternetAccess === "boolean"
        ? { legacyDeclaredInternetAccess }
        : {}),
    },
    display: {
      x11: x11Enabled,
      x11Transport: rawWebVM.display?.x11Transport === "unix" ? "unix" : "tcp",
      x11Backdrop: Boolean(rawWebVM.display?.x11Backdrop),
      dragAndDrop: normalizeDisplayDragAndDrop(
        rawWebVM.display?.dragAndDrop,
        workspaceSync,
      ),
      keyboard: normalizeDisplayKeyboard(rawWebVM.display?.keyboard),
      launcher: normalizeDisplayLauncher(rawWebVM.display?.launcher),
    },
    audio: {
      enabled: audioEnabled,
    },
    usb: {
      enabled: rawWebVM.usb?.enabled !== false,
    },
    bluetooth: {
      enabled: rawWebVM.bluetooth?.enabled !== false,
      services: Array.isArray(rawWebVM.bluetooth?.services)
        ? rawWebVM.bluetooth.services.filter(
            (s): s is string => typeof s === "string" && s.trim().length > 0,
          )
        : [],
    },
    serial: {
      enabled: rawWebVM.serial?.enabled !== false,
    },
    kiosk: {
      surface,
      chrome: syncedChrome,
      titlebar,
      readyWhen,
      readyTimeoutMs:
        typeof rawWebVM.kiosk?.readyTimeoutMs === "number" &&
        Number.isFinite(rawWebVM.kiosk.readyTimeoutMs)
          ? Math.max(5_000, Math.round(rawWebVM.kiosk.readyTimeoutMs))
          : 120_000,
      loadingTitle:
        typeof rawWebVM.kiosk?.loadingTitle === "string" &&
        rawWebVM.kiosk.loadingTitle.trim()
          ? rawWebVM.kiosk.loadingTitle.trim()
          : recipes[0]?.name
            ? `Starting ${recipes[0].name}`
            : typeof rawSiteConfig.site?.title === "string" &&
                rawSiteConfig.site.title.trim()
              ? `Starting ${rawSiteConfig.site.title.trim()}`
              : "Starting WebVM",
      ...(typeof rawWebVM.kiosk?.loadingSubtitle === "string" &&
      rawWebVM.kiosk.loadingSubtitle.trim()
        ? { loadingSubtitle: rawWebVM.kiosk.loadingSubtitle.trim() }
        : {}),
      showBootLogs: rawWebVM.kiosk?.showBootLogs !== false,
      onExit,
      allowExit,
      allowFullscreen,
      ...(typeof rawWebVM.kiosk?.windowMatch === "string" &&
      rawWebVM.kiosk.windowMatch.trim()
        ? { windowMatch: rawWebVM.kiosk.windowMatch.trim() }
        : {}),
      ...(typeof rawWebVM.kiosk?.previewPort === "number" &&
      Number.isFinite(rawWebVM.kiosk.previewPort)
        ? { previewPort: Math.round(rawWebVM.kiosk.previewPort) }
        : {}),
      exposeWebMcp: rawWebVM.kiosk?.exposeWebMcp !== false,
    },
    recipes,
    unresolvedRecipeRefs,
  };
}

export function isKioskModeBypassedByUrl(
  search: string | undefined | null,
  allowExit = true,
): boolean {
  if (!allowExit || !search) {
    return false;
  }
  try {
    const params = new URLSearchParams(search);
    const val = params.get("kiosk");
    if (val === null) {
      return false;
    }
    const normalized = val.trim().toLowerCase();
    return normalized === "0" || normalized === "false" || normalized === "off";
  } catch {
    return false;
  }
}

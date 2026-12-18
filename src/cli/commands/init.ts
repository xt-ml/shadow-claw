import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { getProjectRoot } from "../utils/resolve-project-root.js";
import type {
  SiteConfigWebVM,
  WebVMKioskTitlebarButton,
  WebVMKioskTitlebarMode,
  WebVMNetMode,
  WebVMRecipe,
  WebVMRecipeFile,
} from "../../utils/webvm-config.js";

export interface InitCommandOptions {
  preset?: string;
  kiosk?: boolean;
  kioskSurface?: string;
  kioskChrome?: string;
  kioskTitlebar?: string;
  kioskTitlebarDelay?: string | number;
  kioskButtons?: string;
  allowExit?: boolean;
  recipe?: string[];
  apk?: string;
  entrypoint?: string;
  check?: string;
  includeFile?: string[];
  vmEngine?: string;
  vmNetProvision?: string;
  vmNetRuntime?: string;
  vmDisk?: string;
  vmDiskSize?: string | number;
  vmMemory?: string | number;
  vmAssetBase?: string;
  vmPrecache?: boolean;
  x11Transport?: string;
  audio?: boolean;
  title?: string;
  description?: string;
  siteUrl?: string;
  singleFile?: boolean;
  yes?: boolean;
  quiet?: boolean;
}

const BUILTIN_XEYES_RECIPE: WebVMRecipe = {
  $schema:
    "https://xt-ml.github.io/shadow-claw/.well-known/schemas/webvm-recipe.v1.schema.json",
  schemaVersion: "1.0",
  id: "xeyes-demo",
  version: "1.0.0",
  name: "Xeyes Kiosk",
  description: "Minimal X11 xeyes GUI appliance on Alpine Linux",
  target: {
    os: "linux",
    distro: "alpine",
    arch: ["aarch64", "x86_64"],
  },
  requires: {
    display: "x11",
    audio: false,
    network: {
      provision: "packages",
      runtime: "none",
    },
    minMemoryMiB: 256,
  },
  repositories: ["main", "community"],
  packages: {
    apk: ["xeyes"],
  },
  workdir: "/home/user",
  check: "command -v xeyes >/dev/null 2>&1",
  entrypoint: ["xeyes"],
  healthcheck: {
    type: "x11-window",
    timeoutMs: 30000,
  },
};

async function pathExists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

function slugifyId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "kiosk-app";
}

function parseIncludeFileSpec(spec: string): {
  src: string;
  dest: string;
  mode?: string;
} {
  const parts = spec.split(":");
  if (parts.length < 2) {
    throw new Error(
      `Invalid --include-file "${spec}". Expected <src>:<dest>[:<mode>].`,
    );
  }
  const src = parts[0]!.trim();
  const dest = parts[1]!.trim();
  const mode = parts[2]?.trim();
  if (!src || !dest.startsWith("/")) {
    throw new Error(
      `Invalid --include-file "${spec}". <dest> must be an absolute guest path.`,
    );
  }
  return { src, dest, ...(mode ? { mode } : {}) };
}

function parseKioskButtonsFlag(
  raw: string | undefined,
): WebVMKioskTitlebarButton[] | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed === "none") {
    return [];
  }
  const allowed = new Set([
    "audio",
    "minimize",
    "maximize",
    "fullscreen",
    "close",
    "exit",
    "apps",
  ]);
  return trimmed
    .split(",")
    .map((item) => item.trim())
    .filter((item): item is any => allowed.has(item));
}

function normalizeNetModeFlag(
  raw: string | undefined,
  fallback: WebVMNetMode,
): WebVMNetMode {
  if (
    raw === "auto" ||
    raw === "gateway" ||
    raw === "wisp" ||
    raw === "packages" ||
    raw === "off"
  ) {
    return raw;
  }
  return fallback;
}

async function loadBuiltinRecipe(name: string): Promise<WebVMRecipe | null> {
  if (name === "xeyes" || name === "xeyes-demo") {
    try {
      const root = getProjectRoot(import.meta.url);
      const raw = await readFile(
        path.join(root, ".well-known/recipes/xeyes.recipe.json"),
        "utf8",
      );
      return JSON.parse(raw) as WebVMRecipe;
    } catch {
      return BUILTIN_XEYES_RECIPE;
    }
  }
  return null;
}

export async function runInitCommand(
  dirArg: string | undefined,
  options: InitCommandOptions = {},
): Promise<void> {
  const targetDir = path.resolve(dirArg || process.cwd());
  const log = (...args: unknown[]) => {
    if (!options.quiet) {
      console.log(...args);
    }
  };

  const presetRaw = options.preset?.trim().toLowerCase();
  const isKioskRequested = Boolean(
    options.kiosk ||
    presetRaw === "kiosk-x11" ||
    presetRaw === "kiosk-terminal" ||
    presetRaw === "kiosk-web" ||
    options.kioskSurface ||
    options.apk ||
    options.entrypoint ||
    (Array.isArray(options.recipe) && options.recipe.length > 0),
  );

  await mkdir(path.join(targetDir, "pages/main"), { recursive: true });

  const modernConfigPath = path.join(targetDir, "shadow-claw.config.json");
  const legacyConfigPath1 = path.join(targetDir, "shadow-claw-config.json");
  const legacyConfigPath2 = path.join(targetDir, "site-config.json");
  const configPath = isKioskRequested ? modernConfigPath : legacyConfigPath1;

  const hasExistingConfig =
    (await pathExists(modernConfigPath)) ||
    (await pathExists(legacyConfigPath1)) ||
    (await pathExists(legacyConfigPath2));

  const siteTitle =
    options.title?.trim() || (isKioskRequested ? "" : "My ShadowClaw Site");
  const siteDescription =
    options.description?.trim() ||
    (isKioskRequested
      ? ""
      : "Personal AI assistant and knowledge hub powered by ShadowClaw.");

  const resolvedRecipeRefs: string[] = [];
  if (isKioskRequested) {
    const recipesDir = path.join(targetDir, ".well-known/recipes");
    await mkdir(recipesDir, { recursive: true });

    const recipeArgs = Array.isArray(options.recipe) ? options.recipe : [];
    for (const ref of recipeArgs) {
      const trimmed = ref.trim();
      if (!trimmed) continue;
      if (/^https?:\/\//i.test(trimmed)) {
        resolvedRecipeRefs.push(trimmed);
        continue;
      }

      const builtin = await loadBuiltinRecipe(trimmed);
      if (builtin) {
        const destFile = path.join(recipesDir, `${trimmed}.recipe.json`);
        await writeFile(
          destFile,
          JSON.stringify(builtin, null, 2) + "\n",
          "utf8",
        );
        resolvedRecipeRefs.push(`./.well-known/recipes/${trimmed}.recipe.json`);
        log(`Created ${destFile}`);
        continue;
      }

      const resolvedLocal = path.resolve(trimmed);
      if (await pathExists(resolvedLocal)) {
        const baseName = path.basename(resolvedLocal);
        const destFile = path.join(recipesDir, baseName);
        if (resolvedLocal !== destFile) {
          await copyFile(resolvedLocal, destFile);
        }
        resolvedRecipeRefs.push(`./.well-known/recipes/${baseName}`);
        log(`Copied recipe ${destFile}`);
      } else {
        resolvedRecipeRefs.push(trimmed);
      }
    }

    const apkList = (options.apk || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const includeSpecs = (options.includeFile || []).map(parseIncludeFileSpec);

    if (
      apkList.length > 0 ||
      options.entrypoint ||
      options.check ||
      includeSpecs.length > 0 ||
      resolvedRecipeRefs.length === 0
    ) {
      const recipeId = slugifyId(path.basename(targetDir));
      const files: WebVMRecipeFile[] = [];
      if (includeSpecs.length > 0) {
        const filesDir = path.join(recipesDir, "files");
        await mkdir(filesDir, { recursive: true });
        for (const item of includeSpecs) {
          const absSrc = path.resolve(item.src);
          const fileName = path.basename(absSrc);
          const destInTemplate = path.join(filesDir, fileName);
          if (await pathExists(absSrc)) {
            if (absSrc !== destInTemplate) {
              await copyFile(absSrc, destInTemplate);
            }
          }
          files.push({
            src: `./files/${fileName}`,
            dest: item.dest,
            ...(item.mode ? { mode: item.mode } : {}),
          });
        }
      }

      const surface =
        options.kioskSurface ||
        (presetRaw === "kiosk-terminal"
          ? "terminal"
          : presetRaw === "kiosk-web"
            ? "web"
            : "x11");

      const effectiveApk =
        apkList.length > 0
          ? apkList
          : surface === "x11" && !options.entrypoint
            ? ["xeyes"]
            : [];
      const effectiveEntrypoint = options.entrypoint?.trim()
        ? [options.entrypoint.trim()]
        : surface === "x11" && effectiveApk.includes("xeyes")
          ? ["xeyes"]
          : [];
      const firstToken = effectiveEntrypoint[0]?.split(/\s+/)[0];
      const effectiveCheck =
        options.check?.trim() ||
        (firstToken ? `command -v ${firstToken} >/dev/null 2>&1` : undefined);

      const generatedRecipe: WebVMRecipe = {
        $schema:
          "https://xt-ml.github.io/shadow-claw/.well-known/schemas/webvm-recipe.v1.schema.json",
        schemaVersion: "1.0",
        id: recipeId,
        version: "1.0.0",
        name: siteTitle,
        target: {
          os: "linux",
          distro: "alpine",
          arch: options.vmEngine === "v86" ? ["x86_64"] : ["aarch64"],
        },
        requires: {
          display:
            surface === "x11" ? "x11" : surface === "terminal" ? "tty" : "http",
          audio: options.audio !== false,
          network: {
            provision: effectiveApk.length > 0 ? "packages" : "none",
            runtime: "none",
          },
        },
        repositories: ["main", "community"],
        ...(effectiveApk.length > 0 ? { packages: { apk: effectiveApk } } : {}),
        ...(files.length > 0 ? { files } : {}),
        workdir: "/home/user",
        ...(effectiveCheck ? { check: effectiveCheck } : {}),
        ...(effectiveEntrypoint.length > 0
          ? { entrypoint: effectiveEntrypoint }
          : {}),
      };

      const recipeFile = path.join(recipesDir, `${recipeId}.recipe.json`);
      await writeFile(
        recipeFile,
        JSON.stringify(generatedRecipe, null, 2) + "\n",
        "utf8",
      );
      resolvedRecipeRefs.push(`./.well-known/recipes/${recipeId}.recipe.json`);
      log(`Created ${recipeFile}`);
    }
  }

  if (!hasExistingConfig) {
    const surface =
      options.kioskSurface === "terminal" || presetRaw === "kiosk-terminal"
        ? "terminal"
        : options.kioskSurface === "web" || presetRaw === "kiosk-web"
          ? "web"
          : "x11";

    const netProvMode = normalizeNetModeFlag(
      options.vmNetProvision,
      "packages",
    );
    const netRtMode = normalizeNetModeFlag(options.vmNetRuntime, "off");
    const diskMode =
      options.vmDisk === "ephemeral" || options.vmDisk === "off"
        ? options.vmDisk
        : "persistent";
    const diskSizeNum = Number(options.vmDiskSize);
    const memNum = Number(options.vmMemory);
    const diskNamespace = slugifyId(path.basename(targetDir));

    const titlebarMode: WebVMKioskTitlebarMode | undefined =
      options.kioskTitlebar === "visible" ||
      options.kioskTitlebar === "hidden" ||
      options.kioskTitlebar === "auto-hide"
        ? options.kioskTitlebar
        : undefined;
    const titlebarDelayNum = Number(options.kioskTitlebarDelay);
    const titlebarButtons = parseKioskButtonsFlag(options.kioskButtons);
    const titlebarSection =
      titlebarMode ||
      (Number.isFinite(titlebarDelayNum) && titlebarDelayNum > 0) ||
      titlebarButtons !== undefined
        ? {
            ...(titlebarMode ? { mode: titlebarMode } : {}),
            ...(Number.isFinite(titlebarDelayNum) && titlebarDelayNum > 0
              ? { autoHideDelayMs: Math.round(titlebarDelayNum) }
              : {}),
            ...(titlebarButtons !== undefined
              ? { buttons: titlebarButtons }
              : {}),
          }
        : undefined;
    const effectiveChrome =
      titlebarMode === "hidden" ||
      (!titlebarMode && options.kioskChrome === "frameless")
        ? "frameless"
        : "window";

    const webvmSection: SiteConfigWebVM | undefined = isKioskRequested
      ? {
          enabled: true,
          mode: "kiosk",
          policy: "enforce",
          runtime: {
            engine: options.vmEngine === "v86" ? "v86" : "unkernel",
            bootMode: "eager",
            memoryMiB:
              options.vmMemory === "auto" || !Number.isFinite(memNum)
                ? "auto"
                : memNum,
            ...(options.vmAssetBase?.trim()
              ? { assetBaseUrl: options.vmAssetBase.trim() }
              : {}),
            offlineCache: options.vmPrecache ? "eager" : "auto",
          },
          storage: {
            dataDiskMode: diskMode,
            ...(Number.isFinite(diskSizeNum) && diskSizeNum >= 4
              ? { dataDiskSizeGiB: Math.round(diskSizeNum) }
              : {}),
            diskNamespace,
            workspaceSync: "off",
          },
          network: {
            provision: {
              internetAccess: netProvMode !== "off",
              netMode: netProvMode,
            },
            runtime: {
              internetAccess: netRtMode !== "off",
              netMode: netRtMode,
            },
          },
          display: {
            x11: surface === "x11",
            x11Transport: options.x11Transport === "unix" ? "unix" : "tcp",
            x11Backdrop: false,
            launcher: { allowList: [], showIcons: true },
          },
          audio: {
            enabled: options.audio !== false,
          },
          kiosk: {
            surface,
            chrome: effectiveChrome,
            ...(titlebarSection ? { titlebar: titlebarSection } : {}),
            readyWhen:
              surface === "terminal"
                ? "terminal"
                : surface === "web"
                  ? "http-port"
                  : "x11-window",
            loadingTitle: `Starting ${siteTitle}`,
            allowExit: options.allowExit !== false,
            exposeWebMcp: true,
          },
          recipes: resolvedRecipeRefs,
        }
      : undefined;

    const defaultSiteConfig = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      site: {
        title: siteTitle,
        description: siteDescription,
      },
      branding: {
        titleText: siteTitle,
        ...(options.siteUrl?.trim() ? { siteUrl: options.siteUrl.trim() } : {}),
        faviconPath: "assets/icons/favicon.svg",
        appleTouchIconPath: "assets/icons/180.png",
      },
      pages: {
        sortOrder: "asc",
        defaultPinnedPage: "/pages/main/index.html",
      },
      ...(webvmSection
        ? {
            security: {
              workerScriptSrc: ["'wasm-unsafe-eval'", "blob:"],
            },
            webvm: webvmSection,
          }
        : {}),
    };

    await writeFile(
      configPath,
      JSON.stringify(defaultSiteConfig, null, 2) + "\n",
      "utf8",
    );
    log(`Created ${configPath}`);
  }

  const indexPath = path.join(targetDir, "pages/main/index.html");
  if (!(await pathExists(indexPath))) {
    const pageTitle = options.title?.trim()
      ? siteTitle
      : isKioskRequested
        ? siteTitle
        : "Welcome to ShadowClaw";
    const pageDescription = options.description?.trim()
      ? siteDescription
      : isKioskRequested
        ? siteDescription
        : "Your multi-runtime AI assistant and static site publisher.";
    const defaultIndexHtml = `---
title: "${pageTitle}"
created: "${new Date().toISOString()}"
updated: "${new Date().toISOString()}"
slug: "home"
---

<article>
  <h1>${pageTitle}</h1>
  <p>${pageDescription}</p>
</article>
`;
    await writeFile(indexPath, defaultIndexHtml, "utf8");
    log(`Created ${indexPath}`);
  }

  const gitignorePath = path.join(targetDir, ".gitignore");
  if (!(await pathExists(gitignorePath))) {
    await writeFile(gitignorePath, "dist/\n.cache/\nnode_modules/\n", "utf8");
    log(`Created ${gitignorePath}`);
  }

  if (options.singleFile) {
    const pkgPath = path.join(targetDir, "package.json");
    if (!(await pathExists(pkgPath))) {
      const pkg = {
        name: slugifyId(path.basename(targetDir)),
        version: "0.1.0",
        private: true,
        type: "module",
        scripts: {
          dev: "shadow-claw dev",
          build: "shadow-claw build --prod --single-file --service-worker",
          serve: "shadow-claw serve",
        },
        dependencies: {
          "shadow-claw": "latest",
        },
      };
      await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + "\n", "utf8");
      log(`Created ${pkgPath}`);
    }
  }

  log(`\nShadowClaw template successfully initialized in ${targetDir}`);
  log(`To start developing, run:`);
  log(`  npx shadow-claw dev\n`);
}

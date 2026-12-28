import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  buildArdManifest,
  isArdEnabled,
  isValidArdManifest,
  type ArdManifest,
  type SiteConfigArd,
} from "../../../utils/ard-manifest.js";

export interface EmitArdManifestOptions {
  origin?: string;
  preserveExistingCustomArdPath?: string;
  singleFile?: boolean;
  okfBundleIndexUrl?: string;
  logger?: (message: string) => void;
}

export interface EmitArdManifestResult {
  emitted: boolean;
  disabled?: boolean;
  existingCustom?: boolean;
  filePath?: string;
  manifest?: ArdManifest;
}

export async function emitArdManifest(
  config: {
    site?: { title?: string; description?: string };
    branding?: { siteUrl?: string; titleText?: string };
    ard?: boolean | SiteConfigArd;
  },
  distPublicDir: string,
  options: EmitArdManifestOptions = {},
): Promise<EmitArdManifestResult> {
  const log = options.logger || console.log;
  const enabled = isArdEnabled(config?.ard);

  if (options.singleFile || !enabled) {
    return {
      emitted: false,
      disabled: !enabled,
    };
  }

  const filePath = path.join(distPublicDir, ".well-known", "ard.json");

  if (options.preserveExistingCustomArdPath) {
    try {
      const raw = await readFile(options.preserveExistingCustomArdPath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (isValidArdManifest(parsed)) {
        await mkdir(path.dirname(filePath), { recursive: true });
        await writeFile(
          filePath,
          raw.endsWith("\n") ? raw : `${raw}\n`,
          "utf8",
        );
        log("  Using existing custom .well-known/ard.json");
        return {
          emitted: false,
          existingCustom: true,
          filePath,
          manifest: parsed,
        };
      }
    } catch {
      // Missing or invalid custom ard.json; fall through to regenerate
    }
  }

  const manifest = buildArdManifest({
    origin: options.origin || config?.branding?.siteUrl,
    siteTitle: config?.site?.title || config?.branding?.titleText,
    siteDescription: config?.site?.description,
    config: config?.ard,
    okfBundleIndexUrl: options.okfBundleIndexUrl,
  });

  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  log(
    `  Emitted .well-known/ard.json (${manifest.entries[0]?.identifier || "empty"})`,
  );

  return {
    emitted: true,
    filePath,
    manifest,
  };
}

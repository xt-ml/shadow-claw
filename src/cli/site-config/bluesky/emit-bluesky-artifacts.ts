import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  isValidAtprotoDid,
  normalizeBlueskySiteConfig,
  type NormalizedSiteConfigBluesky,
  type SiteConfigBluesky,
} from "../../../utils/bluesky-config.js";

export interface EmitBlueskyArtifactsOptions {
  env?: Record<string, string | undefined>;
  singleFile?: boolean;
  logger?: (message: string) => void;
}

export interface EmitBlueskyArtifactsResult {
  emitted: boolean;
  didSkipped?: boolean;
  existingDid?: boolean;
  didFilePath?: string;
  normalized: NormalizedSiteConfigBluesky;
}

/**
 * Reads an existing `<distPublicDir>/.well-known/atproto-did` file if present
 * and returns its trimmed contents when it is a valid AT Protocol DID.
 */
export async function readExistingAtprotoDid(
  distPublicDir: string,
): Promise<string | null> {
  try {
    const didFilePath = path.join(distPublicDir, ".well-known", "atproto-did");
    const raw = (await readFile(didFilePath, "utf8")).trim();
    return isValidAtprotoDid(raw) ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Emits static AT Protocol verification artifacts (currently `/.well-known/atproto-did`)
 * when a site explicitly opts into Bluesky in `shadow-claw.config.json`.
 */
export async function emitBlueskyArtifacts(
  config: { bluesky?: boolean | SiteConfigBluesky },
  distPublicDir: string,
  options: EmitBlueskyArtifactsOptions = {},
): Promise<EmitBlueskyArtifactsResult> {
  const env = options.env || {};
  const log = options.logger || console.log;

  const envOpts = {
    envDid: env.BLUESKY_DID,
    envHandle: env.BLUESKY_HANDLE,
    envPdsUrl: env.BLUESKY_PDS_URL,
    envAppViewUrl: env.BLUESKY_APPVIEW_URL,
  };

  const normalized = normalizeBlueskySiteConfig(config?.bluesky, envOpts);

  if (!normalized.enabled) {
    return { emitted: false, normalized };
  }

  if (!normalized.emitAtprotoDid) {
    return { emitted: false, normalized };
  }

  const didFilePath = path.join(distPublicDir, ".well-known", "atproto-did");

  if (!normalized.did) {
    const existingDid = await readExistingAtprotoDid(distPublicDir);
    if (existingDid) {
      log(`  Using existing .well-known/atproto-did (${existingDid})`);
      return {
        emitted: false,
        existingDid: true,
        didFilePath,
        normalized: normalizeBlueskySiteConfig(config?.bluesky, {
          ...envOpts,
          envDid: existingDid,
        }),
      };
    }

    log(
      "  Bluesky enabled without DID; skipping /.well-known/atproto-did emission. Set bluesky.did or BLUESKY_DID to emit.",
    );
    return { emitted: false, didSkipped: true, normalized };
  }

  if (!isValidAtprotoDid(normalized.did)) {
    throw new Error(
      `Invalid Bluesky DID "${normalized.did}". Expected format did:plc:<24-base32-chars> or did:web:<domain>.`,
    );
  }

  if (options.singleFile) {
    return { emitted: false, normalized };
  }

  await mkdir(path.dirname(didFilePath), { recursive: true });
  await writeFile(didFilePath, normalized.did.trim(), "utf8");
  log(`  Emitted .well-known/atproto-did (${normalized.did.trim()})`);

  return {
    emitted: true,
    didFilePath,
    normalized,
  };
}

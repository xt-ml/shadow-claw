/**
 * ShadowClaw — Content-Addressed Package Cache Mirror (`/pkg-cache/*`)
 *
 * Clones `model-cache.ts` path-containment safeguards for Alpine/Debian package
 * artifacts:
 *   GET /pkg-cache/alpine/:sha256
 *   GET /pkg-cache/debian/:sha256
 *
 * Mandatory SHA-256 verification before serving or caching, with three-tier
 * fallback: local disk -> ContentResolver peers -> optional allowlisted upstream.
 */

import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import type { Express, Request, Response } from "express";
import type { ContentResolver } from "../../subsystems/channels/content-resolver.js";

const VALID_SHA256_RE = /^[0-9a-f]{64}$/;
const VALID_DISTROS = new Set(["alpine", "debian"]);

export interface PkgCacheRouteOptions {
  cacheDir: string;
  resolver?: ContentResolver;
  allowUpstreamFetch?: boolean;
  upstreamBaseUrls?: Partial<Record<"alpine" | "debian", string>>;
  fetchFn?: typeof fetch;
}

function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function resolveCacheFile(
  rootDir: string,
  distro: string,
  sha256: string,
): string | null {
  if (!VALID_DISTROS.has(distro) || !VALID_SHA256_RE.test(sha256)) {
    return null;
  }
  const root = path.resolve(rootDir);
  const candidate = path.resolve(root, distro, sha256);
  const rel = path.relative(root, candidate);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    return null;
  }
  return candidate;
}

/**
 * Announce local model weights or portable WebVM recipe artifacts on a
 * `ContentResolver` so peer nodes and local servers can discover them.
 */
export async function seedArtifactsWithContentResolver(
  resolver: ContentResolver,
  entries: Array<{
    sha256: string;
    size?: number;
    mime?: string;
    url?: string;
  }>,
): Promise<number> {
  let seeded = 0;
  for (const entry of entries) {
    const hash = entry.sha256.trim().toLowerCase();
    if (!VALID_SHA256_RE.test(hash)) {
      continue;
    }
    await resolver.provide(hash, {
      size: entry.size,
      mime: entry.mime,
      url: entry.url,
    });
    seeded += 1;
  }
  return seeded;
}

export function registerPkgCacheRoutes(
  app: Express,
  options: PkgCacheRouteOptions,
): void {
  const pkgRoot = path.resolve(options.cacheDir, "pkg-cache");
  const fetchFn = options.fetchFn ?? fetch;

  app.get("/pkg-cache/:distro/:sha256", async (req: Request, res: Response) => {
    const distro = String(req.params.distro || "").toLowerCase();
    const sha256 = String(req.params.sha256 || "").toLowerCase();

    const filePath = resolveCacheFile(pkgRoot, distro, sha256);
    if (!filePath) {
      res.status(400).json({ error: "Invalid distro or SHA-256 hash" });
      return;
    }

    // Tier 1: Local disk cache (verify digest before serving)
    try {
      const diskBytes = await fsp.readFile(filePath);
      if (sha256Hex(diskBytes) !== sha256) {
        res
          .status(502)
          .json({ error: "Local cached artifact failed SHA-256 verification" });
        return;
      }
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("X-ShadowClaw-Cache-Tier", "disk");
      res.status(200).send(diskBytes);
      return;
    } catch {
      // Cache miss -> try peers
    }

    // Tier 2: Connected peers via ContentResolver
    if (options.resolver) {
      try {
        const peerBytes = await options.resolver.fetch(sha256, {
          verify: true,
        });
        if (peerBytes) {
          if (sha256Hex(peerBytes) !== sha256) {
            res
              .status(502)
              .json({ error: "Peer artifact failed SHA-256 verification" });
            return;
          }
          await fsp.mkdir(path.dirname(filePath), { recursive: true });
          await fsp.writeFile(filePath, peerBytes);
          res.setHeader("Content-Type", "application/octet-stream");
          res.setHeader("X-ShadowClaw-Cache-Tier", "peer");
          res.status(200).send(Buffer.from(peerBytes));
          return;
        }
      } catch {
        res
          .status(502)
          .json({ error: "Peer artifact failed SHA-256 verification" });
        return;
      }
    }

    // Tier 3: Optional allowlisted upstream mirror
    const upstreamBase =
      options.upstreamBaseUrls?.[distro as "alpine" | "debian"];
    if (options.allowUpstreamFetch && upstreamBase) {
      try {
        const url = `${upstreamBase.replace(/\/+$/, "")}/${sha256}`;
        const upstreamRes = await fetchFn(url);
        if (upstreamRes.ok) {
          const buf = new Uint8Array(await upstreamRes.arrayBuffer());
          if (sha256Hex(buf) !== sha256) {
            res
              .status(502)
              .json({ error: "Upstream artifact failed SHA-256 verification" });
            return;
          }
          await fsp.mkdir(path.dirname(filePath), { recursive: true });
          await fsp.writeFile(filePath, buf);
          await options.resolver?.provide(sha256, { size: buf.byteLength });
          res.setHeader("Content-Type", "application/octet-stream");
          res.setHeader("X-ShadowClaw-Cache-Tier", "upstream");
          res.status(200).send(Buffer.from(buf));
          return;
        }
      } catch {
        // Fall through to 404
      }
    }

    res.status(404).json({ error: "Package artifact not found" });
  });
}

import crypto from "node:crypto";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { jest } from "@jest/globals";
import {
  registerPkgCacheRoutes,
  seedArtifactsWithContentResolver,
} from "./pkg-cache.js";

function sha256(bytes: Uint8Array): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function httpGet(url: string): Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}> {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.from(c)));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      })
      .on("error", reject);
  });
}

async function withTestServer(
  opts: Parameters<typeof registerPkgCacheRoutes>[1],
  fn: (baseUrl: string) => Promise<void>,
) {
  const app = express();
  registerPkgCacheRoutes(app, opts);
  const server = app.listen(0);
  const addr = server.address() as { port: number };
  try {
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

describe("pkg-cache routes", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "sc-pkg-cache-"));
  });

  afterEach(async () => {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  });

  it("rejects invalid distros and non-SHA256 paths", async () => {
    await withTestServer({ cacheDir: tmpDir }, async (baseUrl) => {
      const r1 = await httpGet(`${baseUrl}/pkg-cache/ubuntu/${"a".repeat(64)}`);
      expect(r1.status).toBe(400);
      const r2 = await httpGet(`${baseUrl}/pkg-cache/alpine/not-a-hash`);
      expect(r2.status).toBe(400);
    });
  });

  it("serves verified artifacts across peer -> disk cache tiers and rejects tampered bytes", async () => {
    const goodBytes = Buffer.from("alpine-pkg-content-v1");
    const goodHash = sha256(goodBytes);
    const badHash = "c".repeat(64);

    const resolver = {
      provide: jest.fn(async () => {}),
      findProviders: jest.fn(async () => []),
      fetch: jest.fn(async (hash: string) => {
        if (hash === goodHash) return new Uint8Array(goodBytes);
        if (hash === badHash) return new Uint8Array(Buffer.from("corrupted"));
        return null;
      }),
    };

    const seeded = await seedArtifactsWithContentResolver(resolver, [
      { sha256: goodHash, size: goodBytes.length },
      { sha256: "invalid-hash" },
    ]);
    expect(seeded).toBe(1);
    expect(resolver.provide).toHaveBeenCalledWith(goodHash, {
      size: goodBytes.length,
    });

    await withTestServer({ cacheDir: tmpDir, resolver }, async (baseUrl) => {
      // First fetch hits peer tier and caches to disk
      const r1 = await httpGet(`${baseUrl}/pkg-cache/alpine/${goodHash}`);
      expect(r1.status).toBe(200);
      expect(r1.headers["x-shadowclaw-cache-tier"]).toBe("peer");
      expect(r1.body.toString()).toBe("alpine-pkg-content-v1");

      // Second fetch hits disk tier directly
      const r2 = await httpGet(`${baseUrl}/pkg-cache/alpine/${goodHash}`);
      expect(r2.status).toBe(200);
      expect(r2.headers["x-shadowclaw-cache-tier"]).toBe("disk");

      // Tampered peer artifact fails SHA-256 verification
      const rBad = await httpGet(`${baseUrl}/pkg-cache/alpine/${badHash}`);
      expect(rBad.status).toBe(502);
    });
  });

  it("falls back to allowlisted upstream mirror when disk and peers miss", async () => {
    const pkgBytes = Buffer.from("debian-deb-payload");
    const hash = sha256(pkgBytes);

    await withTestServer(
      {
        cacheDir: tmpDir,
        allowUpstreamFetch: true,
        upstreamBaseUrls: { debian: "https://mirror.example.org/deb" },
        fetchFn: jest.fn(async () => ({
          ok: true,
          arrayBuffer: async () =>
            pkgBytes.buffer.slice(
              pkgBytes.byteOffset,
              pkgBytes.byteOffset + pkgBytes.byteLength,
            ),
        })) as any,
      },
      async (baseUrl) => {
        const res = await httpGet(`${baseUrl}/pkg-cache/debian/${hash}`);
        expect(res.status).toBe(200);
        expect(res.headers["x-shadowclaw-cache-tier"]).toBe("upstream");
        expect(res.body.toString()).toBe("debian-deb-payload");
      },
    );
  });
});

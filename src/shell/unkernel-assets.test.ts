import { jest } from "@jest/globals";
import {
  DEFAULT_UNKERNEL_DISTRO,
  DEFAULT_UNKERNEL_GITHUB_RELEASES_API_URL,
  UNKERNEL_RELEASE_TAG,
  compareUnkernelReleaseTags,
  deriveGitHubAssetsContentsUrl,
  fetchAvailableDistrosForKernel,
  fetchPublishedUnkernelReleases,
  normalizeUnkernelDistro,
  normalizeUnkernelReleaseTag,
  resolveUnkernelAssetUrls,
} from "./unkernel-assets.js";

describe("resolveUnkernelAssetUrls", () => {
  it("defaults to https://xt-ml.github.io/unkernel/ with the pinned release subpath and alpine distro", () => {
    expect(resolveUnkernelAssetUrls()).toEqual({
      sdk: `https://xt-ml.github.io/unkernel/assets/${UNKERNEL_RELEASE_TAG}/web.mjs`,
      kernel: `https://xt-ml.github.io/unkernel/assets/${UNKERNEL_RELEASE_TAG}/unkernel.wasm`,
      distro: `https://xt-ml.github.io/unkernel/assets/${UNKERNEL_RELEASE_TAG}/alpine.erofs`,
    });
  });

  it("appends the release subpath for custom hosts without double-appending", () => {
    expect(
      resolveUnkernelAssetUrls("https://xt-ml.github.io/unkernel/"),
    ).toEqual({
      sdk: `https://xt-ml.github.io/unkernel/assets/${UNKERNEL_RELEASE_TAG}/web.mjs`,
      kernel: `https://xt-ml.github.io/unkernel/assets/${UNKERNEL_RELEASE_TAG}/unkernel.wasm`,
      distro: `https://xt-ml.github.io/unkernel/assets/${UNKERNEL_RELEASE_TAG}/alpine.erofs`,
    });

    expect(
      resolveUnkernelAssetUrls("https://xt-ml.github.io/unkernel"),
    ).toEqual({
      sdk: `https://xt-ml.github.io/unkernel/assets/${UNKERNEL_RELEASE_TAG}/web.mjs`,
      kernel: `https://xt-ml.github.io/unkernel/assets/${UNKERNEL_RELEASE_TAG}/unkernel.wasm`,
      distro: `https://xt-ml.github.io/unkernel/assets/${UNKERNEL_RELEASE_TAG}/alpine.erofs`,
    });

    expect(
      resolveUnkernelAssetUrls(
        "http://localhost:9000/runtime/assets/v0.3.0-261130-3ef745b/",
      ),
    ).toEqual({
      sdk: "http://localhost:9000/runtime/assets/v0.3.0-261130-3ef745b/web.mjs",
      kernel:
        "http://localhost:9000/runtime/assets/v0.3.0-261130-3ef745b/unkernel.wasm",
      distro:
        "http://localhost:9000/runtime/assets/v0.3.0-261130-3ef745b/alpine.erofs",
    });

    expect(resolveUnkernelAssetUrls("http://localhost:9000/assets/")).toEqual({
      sdk: `http://localhost:9000/assets/${UNKERNEL_RELEASE_TAG}/web.mjs`,
      kernel: `http://localhost:9000/assets/${UNKERNEL_RELEASE_TAG}/unkernel.wasm`,
      distro: `http://localhost:9000/assets/${UNKERNEL_RELEASE_TAG}/alpine.erofs`,
    });
  });

  it("supports explicit releaseTag and distro overrides", () => {
    expect(
      resolveUnkernelAssetUrls("https://xt-ml.github.io/unkernel/", {
        releaseTag: "v0.3.0-261211-8c60aa6",
        distro: "debian",
      }),
    ).toEqual({
      sdk: "https://xt-ml.github.io/unkernel/assets/v0.3.0-261211-8c60aa6/web.mjs",
      kernel:
        "https://xt-ml.github.io/unkernel/assets/v0.3.0-261211-8c60aa6/unkernel.wasm",
      distro:
        "https://xt-ml.github.io/unkernel/assets/v0.3.0-261211-8c60aa6/debian.erofs",
    });

    expect(
      resolveUnkernelAssetUrls(
        "http://localhost:9000/runtime/assets/v0.3.0-261130-3ef745b/",
        {
          releaseTag: "v0.3.0-261211-8c60aa6",
          distro: "debian",
        },
      ),
    ).toEqual({
      sdk: "http://localhost:9000/runtime/assets/v0.3.0-261211-8c60aa6/web.mjs",
      kernel:
        "http://localhost:9000/runtime/assets/v0.3.0-261211-8c60aa6/unkernel.wasm",
      distro:
        "http://localhost:9000/runtime/assets/v0.3.0-261211-8c60aa6/debian.erofs",
    });
  });

  it("normalizes distro and releaseTag safely", () => {
    expect(normalizeUnkernelDistro("debian")).toBe("debian");
    expect(normalizeUnkernelDistro("DEBIAN")).toBe("debian");
    expect(normalizeUnkernelDistro("ubuntu")).toBe(DEFAULT_UNKERNEL_DISTRO);
    expect(normalizeUnkernelDistro(undefined)).toBe(DEFAULT_UNKERNEL_DISTRO);

    expect(normalizeUnkernelReleaseTag("v0.3.0-261130-3ef745b")).toBe(
      "v0.3.0-261130-3ef745b",
    );
    expect(normalizeUnkernelReleaseTag("../bad/tag")).toBe(
      UNKERNEL_RELEASE_TAG,
    );
    expect(
      compareUnkernelReleaseTags(
        "v0.3.0-261211-8c60aa6",
        "v0.3.0-261130-3ef745b",
      ),
    ).toBeGreaterThan(0);
  });

  it("derives GitHub API contents URLs and discovers releases/distros", async () => {
    expect(
      deriveGitHubAssetsContentsUrl("https://xt-ml.github.io/unkernel/"),
    ).toBe(DEFAULT_UNKERNEL_GITHUB_RELEASES_API_URL);
    expect(deriveGitHubAssetsContentsUrl("http://localhost:9000/")).toBe(
      DEFAULT_UNKERNEL_GITHUB_RELEASES_API_URL,
    );

    const fetchImpl = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/contents/assets?")) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            {
              type: "dir",
              name: "v0.3.0-261130-3ef745b",
              url: "https://api.github.com/repos/xt-ml/unkernel/contents/assets/v0.3.0-261130-3ef745b?ref=gh-pages",
            },
            {
              type: "dir",
              name: "v0.3.0-261211-8c60aa6",
              url: "https://api.github.com/repos/xt-ml/unkernel/contents/assets/v0.3.0-261211-8c60aa6?ref=gh-pages",
            },
            { type: "file", name: "README.md" },
          ],
        } as unknown as Response;
      }
      if (url.includes("/contents/assets/v0.3.0-261130-3ef745b?")) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { type: "file", name: "alpine.erofs" },
            { type: "file", name: "distros.json" },
            { type: "file", name: "unkernel.wasm" },
          ],
        } as unknown as Response;
      }
      if (url.includes("/contents/assets/v0.3.0-261211-8c60aa6?")) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { type: "file", name: "alpine.erofs" },
            { type: "file", name: "debian.erofs" },
            { type: "file", name: "distros.json" },
          ],
        } as unknown as Response;
      }
      return { ok: false, status: 404 } as unknown as Response;
    });

    const releases = await fetchPublishedUnkernelReleases({
      fetchImpl: fetchImpl as any,
    });
    expect(releases.map((r) => r.tag)).toEqual([
      "v0.3.0-261211-8c60aa6",
      "v0.3.0-261130-3ef745b",
    ]);

    expect(
      await fetchAvailableDistrosForKernel("v0.3.0-261130-3ef745b", {
        fetchImpl: fetchImpl as any,
      }),
    ).toEqual(["alpine"]);
    expect(
      await fetchAvailableDistrosForKernel("v0.3.0-261211-8c60aa6", {
        fetchImpl: fetchImpl as any,
      }),
    ).toEqual(["alpine", "debian"]);
  });

  it("falls back to HEAD probes when GitHub contents API fails", async () => {
    const fetchImpl = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === "HEAD") {
          if (url.endsWith("/alpine.erofs") || url.endsWith("/debian.erofs")) {
            return { ok: true, status: 200 } as Response;
          }
          return { ok: false, status: 404 } as Response;
        }
        return { ok: false, status: 403 } as Response;
      },
    );

    const distros = await fetchAvailableDistrosForKernel(
      "v0.3.0-261211-8c60aa6",
      {
        assetBaseUrl: "https://xt-ml.github.io/unkernel/",
        fetchImpl: fetchImpl as any,
      },
    );
    expect(distros).toEqual(["alpine", "debian"]);
  });

  it("uses fallbackDistros when offline and ignores them when live probing finds distros", async () => {
    const offlineFetch = jest.fn(async () => {
      throw new Error("Network offline");
    });
    expect(
      await fetchAvailableDistrosForKernel("v0.3.0-261211-8c60aa6", {
        fetchImpl: offlineFetch as any,
        fallbackDistros: ["alpine", "debian"],
      }),
    ).toEqual(["alpine", "debian"]);

    const alpineOnlyHeadFetch = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (
          init?.method === "HEAD" &&
          String(input).endsWith("/alpine.erofs")
        ) {
          return { ok: true, status: 200 } as Response;
        }
        return { ok: false, status: 404 } as Response;
      },
    );
    expect(
      await fetchAvailableDistrosForKernel("v0.3.0-261130-3ef745b", {
        fetchImpl: alpineOnlyHeadFetch as any,
        fallbackDistros: ["alpine", "debian"],
      }),
    ).toEqual(["alpine"]);
  });

  it("rejects non-HTTP asset hosts", () => {
    expect(() => resolveUnkernelAssetUrls("file:///tmp/unkernel/")).toThrow(
      "Unkernel assets must use HTTP or HTTPS",
    );
  });
});

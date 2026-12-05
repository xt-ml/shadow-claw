import { resolveUnkernelAssetUrls } from "./unkernel-assets.js";

describe("resolveUnkernelAssetUrls", () => {
  it("defaults to https://xt-ml.github.io/unkernel/ with the pinned release subpath", () => {
    expect(resolveUnkernelAssetUrls()).toEqual({
      sdk: "https://xt-ml.github.io/unkernel/assets/v0.3.0-261130-3ef745b/web.mjs",
      kernel:
        "https://xt-ml.github.io/unkernel/assets/v0.3.0-261130-3ef745b/unkernel.wasm",
      distro:
        "https://xt-ml.github.io/unkernel/assets/v0.3.0-261130-3ef745b/alpine.erofs",
    });
  });

  it("appends the release subpath for custom hosts without double-appending", () => {
    expect(
      resolveUnkernelAssetUrls("https://xt-ml.github.io/unkernel/"),
    ).toEqual({
      sdk: "https://xt-ml.github.io/unkernel/assets/v0.3.0-261130-3ef745b/web.mjs",
      kernel:
        "https://xt-ml.github.io/unkernel/assets/v0.3.0-261130-3ef745b/unkernel.wasm",
      distro:
        "https://xt-ml.github.io/unkernel/assets/v0.3.0-261130-3ef745b/alpine.erofs",
    });

    expect(
      resolveUnkernelAssetUrls("https://xt-ml.github.io/unkernel"),
    ).toEqual({
      sdk: "https://xt-ml.github.io/unkernel/assets/v0.3.0-261130-3ef745b/web.mjs",
      kernel:
        "https://xt-ml.github.io/unkernel/assets/v0.3.0-261130-3ef745b/unkernel.wasm",
      distro:
        "https://xt-ml.github.io/unkernel/assets/v0.3.0-261130-3ef745b/alpine.erofs",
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
      sdk: "http://localhost:9000/assets/v0.3.0-261130-3ef745b/web.mjs",
      kernel:
        "http://localhost:9000/assets/v0.3.0-261130-3ef745b/unkernel.wasm",
      distro: "http://localhost:9000/assets/v0.3.0-261130-3ef745b/alpine.erofs",
    });
  });

  it("rejects non-HTTP asset hosts", () => {
    expect(() => resolveUnkernelAssetUrls("file:///tmp/unkernel/")).toThrow(
      "Unkernel assets must use HTTP or HTTPS",
    );
  });
});

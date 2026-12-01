// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { DEFAULT_VM_BOOT_HOST } from "../config/config.js";

export const UNKERNEL_RELEASE_TAG = "v0.3.0-261130-3ef745b";
export const UNKERNEL_ASSETS_SUBPATH = `/assets/${UNKERNEL_RELEASE_TAG}/`;

export const DEFAULT_UNKERNEL_ASSET_BASE_URL = DEFAULT_VM_BOOT_HOST;

export interface UnkernelAssetUrls {
  sdk: string;
  kernel: string;
  distro: string;
}

export function resolveUnkernelAssetUrls(
  assetBaseUrl: string = DEFAULT_UNKERNEL_ASSET_BASE_URL,
): UnkernelAssetUrls {
  let base: URL;
  try {
    base = new URL(assetBaseUrl);
  } catch {
    throw new Error("Unkernel asset host must be a valid HTTP(S) URL");
  }

  if (base.protocol !== "https:" && base.protocol !== "http:") {
    throw new Error("Unkernel assets must use HTTP or HTTPS");
  }

  const normalizedPath = base.pathname.replace(/\/+$/, "");
  const releaseSuffix = `/assets/${UNKERNEL_RELEASE_TAG}`;
  if (normalizedPath.endsWith(releaseSuffix)) {
    base.pathname = `${normalizedPath}/`;
  } else if (normalizedPath.endsWith("/assets")) {
    base.pathname = `${normalizedPath}/${UNKERNEL_RELEASE_TAG}/`;
  } else {
    base.pathname = `${normalizedPath}${releaseSuffix}/`;
  }

  return {
    sdk: new URL("web.mjs", base).href,
    kernel: new URL("unkernel.wasm", base).href,
    distro: new URL("alpine.erofs", base).href,
  };
}

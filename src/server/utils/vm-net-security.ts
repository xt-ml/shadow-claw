// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { lookup } from "node:dns/promises";
import type http from "node:http";
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";

import { getOrCreateControlToken } from "../client-registry.js";

/** CIDR blocks that must never be reached without explicit private-proxy opt-in. */
const NON_PUBLIC_CIDRS: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // RFC1918
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local / cloud metadata
  ["172.16.0.0", 12], // RFC1918
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.168.0.0", 16], // RFC1918
  ["198.18.0.0", 15], // benchmarking
  ["224.0.0.0", 3], // multicast + reserved
];

function ipv4ToInt(address: string): number {
  return address.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
}

/**
 * Returns true if `address` is a valid public unicast IPv4 address.
 */
export function isPublicIPv4(address: string): boolean {
  if (!isIPv4(address)) {
    return false;
  }
  const value = ipv4ToInt(address);
  return NON_PUBLIC_CIDRS.every(([network, bits]) => {
    const size = 2 ** (32 - bits);
    return Math.floor(value / size) !== Math.floor(ipv4ToInt(network) / size);
  });
}

/**
 * Returns true if `address` matches one of the host's own network interface IPs.
 */
export function isOwnHostAddress(address: string): boolean {
  return Object.values(networkInterfaces()).some((entries) =>
    entries?.some((entry) => entry.address === address),
  );
}

export interface DestinationCheckOptions {
  allowPrivateProxy?: boolean;
  ownPort?: number;
  port?: number;
  isOwnAddress?: (address: string) => boolean;
}

/**
 * Validate a target IPv4 address for outbound guest TCP/ping requests.
 * Returns null if allowed, or a human-readable refusal string if blocked.
 */
export function checkDestinationIPv4(
  address: string,
  options: DestinationCheckOptions = {},
): string | null {
  if (!isIPv4(address)) {
    return `${address} is not an IPv4 address.`;
  }

  const isOwn = options.isOwnAddress ?? isOwnHostAddress;
  const ownPort = options.ownPort;
  const targetPort = options.port;
  if (
    typeof ownPort === "number" &&
    ownPort > 0 &&
    targetPort === ownPort &&
    (isOwn(address) || !isPublicIPv4(address))
  ) {
    return `${address}:${targetPort} targets the local server port.`;
  }

  if (options.allowPrivateProxy) {
    return null;
  }

  if (!isPublicIPv4(address) || isOwn(address)) {
    return `${address} is on a private, loopback, or host-local network.`;
  }

  return null;
}

export interface ResolveAndValidateOptions extends DestinationCheckOptions {
  lookupFn?: (
    hostname: string,
    opts: { family: 4; all: true },
  ) => Promise<Array<{ address: string }>>;
}

export class VmNetSecurityError extends Error {
  readonly code: "ENOTFOUND" | "EBLOCKED" | "EHOSTUNREACH";

  constructor(
    message: string,
    code: "ENOTFOUND" | "EBLOCKED" | "EHOSTUNREACH",
  ) {
    super(message);
    this.name = "VmNetSecurityError";
    this.code = code;
  }
}

/**
 * Resolve `hostname` (or validate an IPv4 literal) and enforce SSRF rules on
 * every resolved IPv4 address so DNS rebinding cannot reach private networks.
 */
export async function resolveAndValidateHost(
  hostname: string,
  options: ResolveAndValidateOptions = {},
): Promise<{ address: string; addresses: string[] }> {
  const cleanHost = hostname.trim();
  if (!cleanHost) {
    throw new VmNetSecurityError("Empty destination hostname.", "ENOTFOUND");
  }

  let addresses: string[];
  if (isIPv4(cleanHost)) {
    addresses = [cleanHost];
  } else {
    const doLookup =
      options.lookupFn ??
      ((host: string, opts: { family: 4; all: true }) => lookup(host, opts));
    try {
      const results = await doLookup(cleanHost, { family: 4, all: true });
      addresses = results.map((r) => r.address).filter(Boolean);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOTFOUND" || code === "EAI_NONAME") {
        throw new VmNetSecurityError(
          `Host not found: ${cleanHost}`,
          "ENOTFOUND",
        );
      }
      throw new VmNetSecurityError(
        `DNS lookup failed for ${cleanHost}: ${code || (err instanceof Error ? err.message : String(err))}`,
        "EHOSTUNREACH",
      );
    }
  }

  if (addresses.length === 0) {
    throw new VmNetSecurityError(`Host not found: ${cleanHost}`, "ENOTFOUND");
  }

  for (const addr of addresses) {
    const refusal = checkDestinationIPv4(addr, options);
    if (refusal !== null) {
      throw new VmNetSecurityError(refusal, "EBLOCKED");
    }
  }

  return {
    address: addresses[0]!,
    addresses,
  };
}

export interface VmWsAuthOptions {
  token?: string;
  cacheDir?: string;
  allowedOrigins?: Set<string>;
  corsMode?: "localhost" | "private" | "all";
}

function validateControlToken(
  providedToken: string | null | undefined,
  options: VmWsAuthOptions,
): boolean {
  if (!providedToken) {
    return false;
  }
  if (options.token && providedToken === options.token) {
    return true;
  }
  try {
    const currentToken = getOrCreateControlToken(undefined, options.cacheDir);
    if (currentToken && providedToken === currentToken) {
      return true;
    }
  } catch {
    /* ignore token file read errors */
  }
  return false;
}

function extractToken(
  req: http.IncomingMessage,
  parsedUrl: URL,
): string | null {
  const queryToken = parsedUrl.searchParams.get("token");
  if (queryToken) {
    return queryToken;
  }

  const headerToken = req.headers["x-control-token"];
  if (typeof headerToken === "string") {
    return headerToken;
  }

  const authHeader = req.headers["authorization"];
  if (authHeader && authHeader.startsWith("Bearer ")) {
    return authHeader.slice(7).trim();
  }

  return null;
}

function isTrustedBrowserRequest(
  req: http.IncomingMessage,
  options: VmWsAuthOptions,
): boolean {
  const host = req.headers.host || "127.0.0.1";
  const origin = req.headers.origin;
  const referer = req.headers.referer;

  const isTrustedUrl = (urlStr: string): boolean => {
    try {
      const parsed = new URL(urlStr);
      if (parsed.host === host) {
        return true;
      }

      const hostname = parsed.hostname.toLowerCase();
      if (
        hostname === "127.0.0.1" ||
        hostname === "localhost" ||
        hostname === "::1" ||
        hostname === "[::1]"
      ) {
        return true;
      }

      if (
        hostname === "github.com" ||
        hostname.endsWith(".github.io") ||
        hostname.endsWith(".pages.dev")
      ) {
        return true;
      }

      if (options.corsMode === "all") {
        return true;
      }

      if (options.allowedOrigins && options.allowedOrigins.has(parsed.origin)) {
        return true;
      }

      if (
        options.corsMode === "private" &&
        /^(127\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(hostname)
      ) {
        return true;
      }
    } catch {
      /* ignore invalid URLs */
    }
    return false;
  };

  if (origin) {
    return isTrustedUrl(origin);
  }

  if (referer) {
    return isTrustedUrl(referer);
  }

  const secFetchSite = req.headers["sec-fetch-site"];
  if (secFetchSite === "same-origin" || secFetchSite === "same-site") {
    return true;
  }

  return false;
}

/**
 * Authorize a WebSocket upgrade for `/ws/wisp` or `/ws/gateway` using the
 * same token and trusted-origin policy as `/ws/control`.
 */
export function isAuthorizedVmWsRequest(
  req: http.IncomingMessage,
  parsedUrl: URL,
  options: VmWsAuthOptions = {},
): boolean {
  const providedToken = extractToken(req, parsedUrl);
  if (providedToken) {
    return validateControlToken(providedToken, options);
  }
  return isTrustedBrowserRequest(req, options);
}

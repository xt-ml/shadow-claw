/**
 * ShadowClaw CLI — `doctor` command
 *
 * Reports runtime P2P, NAT/STUN, mDNS, and post-quantum crypto readiness:
 * - Node.js & OpenSSL versions
 * - WebRTC (`node-datachannel`) availability
 * - CLI Peer ID (`.cache/cli-peer-id`)
 * - UDP multicast (mDNS) availability
 * - STUN reflexive address / reachability probe (RFC 5389 Binding Request)
 * - Post-quantum crypto readiness (`probePostQuantumSupport`) and classical-only KEX warning
 */

import dgram from "node:dgram";
import crypto from "node:crypto";
import path from "node:path";
import process from "node:process";
import {
  probePostQuantumSupport,
  type PostQuantumCapabilities,
} from "../../security/peer-identity.js";
import { isWebRtcAvailable } from "../../server/webrtc.js";
import { getOrCreateCliPeerId } from "../utils/webrtc-control-client.js";

export interface StunProbeResult {
  status: "ok" | "timeout" | "error" | "skipped";
  server: string;
  reflexiveAddress?: string;
  latencyMs?: number;
  error?: string;
}

export interface DoctorReport {
  nodeVersion: string;
  opensslVersion: string;
  webrtcAvailable: boolean;
  cliPeerId: string;
  mdnsAvailable: boolean;
  stun: StunProbeResult;
  postQuantum: PostQuantumCapabilities & {
    activeIdentityScheme: "ecdsa-p384";
    classicalFallbackWarning: boolean;
  };
}

export interface RunDoctorCommandOptions {
  cacheDir?: string;
  stun?: string;
  skipNetwork?: boolean;
  json?: boolean;
  quiet?: boolean;
  stunProbe?: (server: string) => Promise<StunProbeResult>;
  [key: string]: unknown;
}

const DEFAULT_STUN_SERVER = "stun.l.google.com:19302";
const STUN_MAGIC_COOKIE = 0x2112a442;

function parseXorMappedAddress(buf: Buffer): string | undefined {
  if (buf.length < 20) {
    return undefined;
  }
  const msgLen = buf.readUInt16BE(2);
  let offset = 20;
  const end = Math.min(buf.length, 20 + msgLen);

  while (offset + 4 <= end) {
    const attrType = buf.readUInt16BE(offset);
    const attrLen = buf.readUInt16BE(offset + 2);
    offset += 4;
    if (offset + attrLen > end) {
      break;
    }
    // XOR-MAPPED-ADDRESS (0x0020) IPv4
    if (attrType === 0x0020 && attrLen >= 8 && buf[offset + 1] === 0x01) {
      const port = buf.readUInt16BE(offset + 2) ^ (STUN_MAGIC_COOKIE >>> 16);
      const cookieBytes = Buffer.alloc(4);
      cookieBytes.writeUInt32BE(STUN_MAGIC_COOKIE, 0);
      const ip = [
        buf[offset + 4] ^ cookieBytes[0],
        buf[offset + 5] ^ cookieBytes[1],
        buf[offset + 6] ^ cookieBytes[2],
        buf[offset + 7] ^ cookieBytes[3],
      ].join(".");
      return `${ip}:${port}`;
    }
    offset += (attrLen + 3) & ~3;
  }
  return undefined;
}

export function probeStunServer(
  server = DEFAULT_STUN_SERVER,
  timeoutMs = 1_500,
): Promise<StunProbeResult> {
  const [host, portStr] = server.split(":");
  const port = parseInt(portStr || "3478", 10) || 3478;
  const startedAt = Date.now();

  return new Promise<StunProbeResult>((resolve) => {
    const socket = dgram.createSocket("udp4");
    let settled = false;
    const finish = (result: StunProbeResult) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({ status: "timeout", server });
    }, timeoutMs);

    socket.on("error", (err) => {
      finish({ status: "error", server, error: err.message });
    });

    socket.on("message", (msg) => {
      const reflexiveAddress = parseXorMappedAddress(msg);
      finish({
        status: "ok",
        server,
        latencyMs: Date.now() - startedAt,
        ...(reflexiveAddress ? { reflexiveAddress } : {}),
      });
    });

    const req = Buffer.alloc(20);
    req.writeUInt16BE(0x0001, 0); // Binding Request
    req.writeUInt16BE(0, 2);
    req.writeUInt32BE(STUN_MAGIC_COOKIE, 4);
    crypto.randomBytes(12).copy(req, 8);
    socket.send(req, port, host);
  });
}

export async function runDoctorCommand(
  options: RunDoctorCommandOptions = {},
): Promise<DoctorReport> {
  const cacheDir = options.cacheDir || path.resolve(process.cwd(), ".cache");
  const cliPeerId = getOrCreateCliPeerId(undefined, cacheDir);
  const stunServer = (options.stun || DEFAULT_STUN_SERVER).trim();

  const pqCaps = await probePostQuantumSupport();
  const stun: StunProbeResult = options.skipNetwork
    ? { status: "skipped", server: stunServer }
    : options.stunProbe
      ? await options.stunProbe(stunServer)
      : await probeStunServer(stunServer);

  const report: DoctorReport = {
    nodeVersion: process.version,
    opensslVersion: process.versions.openssl,
    webrtcAvailable: isWebRtcAvailable(),
    cliPeerId,
    mdnsAvailable: typeof dgram.createSocket === "function",
    stun,
    postQuantum: {
      ...pqCaps,
      activeIdentityScheme: "ecdsa-p384",
      classicalFallbackWarning: !pqCaps.nativeMlKem768,
    },
  };

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else if (!options.quiet) {
    console.log("ShadowClaw P2P & Crypto Diagnostics");
    console.log(
      `  Node / OpenSSL : ${report.nodeVersion} / ${report.opensslVersion}`,
    );
    console.log(`  CLI Peer ID    : ${report.cliPeerId}`);
    console.log(
      `  WebRTC loaded  : ${report.webrtcAvailable ? "yes" : "no (lazy polyfill loaded on demand)"}`,
    );
    console.log(`  LAN mDNS ready : ${report.mdnsAvailable ? "yes" : "no"}`);
    console.log(
      `  STUN (${report.stun.server}): ${report.stun.status}${
        report.stun.reflexiveAddress
          ? ` (reflexive ${report.stun.reflexiveAddress}, ${report.stun.latencyMs}ms)`
          : ""
      }`,
    );
    console.log(
      `  Identity       : ${report.postQuantum.activeIdentityScheme} (WebCrypto P-384=${report.postQuantum.webCryptoEcdsaP384}, Ed25519=${report.postQuantum.webCryptoEd25519})`,
    );
    console.log(
      `  Native PQ KEM  : ML-KEM-768=${report.postQuantum.nativeMlKem768}, ML-DSA-44=${report.postQuantum.nativeMlDsa44}, ML-DSA-65=${report.postQuantum.nativeMlDsa65}`,
    );
    if (report.postQuantum.classicalFallbackWarning) {
      console.log(
        "  ⚠ Warning      : Native ML-KEM-768 unavailable in this OpenSSL build; asymmetric envelopes fall back to classical ecdh-p384 (256-bit ?join= secret k remains PQ-safe).",
      );
    }
  }

  return report;
}

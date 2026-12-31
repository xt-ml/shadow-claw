/**
 * ShadowClaw — Serverless SDP Handshake, Multi-Frame QR Packing & Channel Helper
 *
 * Enables zero-signaling-server, air-gapped or LAN WebRTC pairing via:
 * - SDP minification & bounded ICE gathering
 * - Compact `?join=` `type: "sdp"` packing (with optional PQ-safe `psk-256`
 *   encryption using a 32-byte invite secret `k`)
 * - Multi-frame animated QR chunking/reassembly (`SCQR1:<idx>/<total>:<id>:<chunk>`)
 * - Channel-agnostic text markers (`SC-SDP-INVITE:<encoded>`) for `tg:`, `im:`,
 *   Bluesky, email, or clipboard exchange
 *
 * Zero static Node imports — safe for browser, worker, and Node bundles.
 */

import {
  decryptWithInviteSecret,
  encryptWithInviteSecret,
  type EncryptedPeerEnvelope,
} from "../../security/peer-kex.js";
import {
  decodePeerInvite,
  encodePeerInvite,
  type PeerInviteBundle,
} from "../../utils/peer-invite.js";
import { ulid } from "../../utils/ulid.js";

const KEEP_SDP_PREFIXES = [
  "v=",
  "o=",
  "s=",
  "t=",
  "m=",
  "c=",
  "a=group:",
  "a=msid-semantic:",
  "a=ice-ufrag:",
  "a=ice-pwd:",
  "a=fingerprint:",
  "a=setup:",
  "a=mid:",
  "a=sctp-port:",
  "a=sctpmap:",
  "a=max-message-size:",
  "a=candidate:",
];

const QR_FRAME_PREFIX = "SCQR1:";
const CHANNEL_INVITE_MARKER = "SC-SDP-INVITE:";
const DEFAULT_QR_CHUNK_CHARS = 1_100;

export interface IceGatheringPeerLike {
  iceGatheringState: string;
  addEventListener: (event: string, listener: () => void) => void;
  removeEventListener: (event: string, listener: () => void) => void;
}

export interface ServerlessSdpInput {
  role: "offer" | "answer";
  id: string;
  sdp: string;
  secretK?: string;
}

export interface ServerlessSdpResult {
  role: "offer" | "answer";
  id: string;
  sdp: string;
  encrypted: boolean;
}

export interface QrAssemblyStatus {
  complete: boolean;
  received: number;
  total: number;
  data?: string;
}

/**
 * Strip non-essential SDP lines while keeping required WebRTC DataChannel fields.
 */
export function minifySdp(sdp: string): string {
  return sdp
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) =>
      KEEP_SDP_PREFIXES.some((prefix) => line.startsWith(prefix)),
    )
    .join("\r\n");
}

/**
 * Wait until ICE gathering completes or `timeoutMs` elapses (whichever is first).
 * Resolves `true` if gathering completed, `false` if bounded timeout fired.
 */
export function waitForIceGatheringComplete(
  pc: IceGatheringPeerLike,
  timeoutMs = 3_000,
): Promise<boolean> {
  if (pc.iceGatheringState === "complete") {
    return Promise.resolve(true);
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (completed: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", onStateChange);
      resolve(completed);
    };

    const onStateChange = () => {
      if (pc.iceGatheringState === "complete") {
        finish(true);
      }
    };

    const timer = setTimeout(() => finish(false), Math.max(0, timeoutMs));
    pc.addEventListener("icegatheringstatechange", onStateChange);
  });
}

/**
 * Pack a minified WebRTC SDP offer/answer into a compact `?join=` bundle string.
 * When a 32-byte `secretK` is supplied, the SDP payload is encrypted with
 * PQ-safe `psk-256` (`HKDF-SHA-256` + `AES-256-GCM`).
 */
export async function packServerlessSdp(
  input: ServerlessSdpInput,
): Promise<string> {
  const minified = minifySdp(input.sdp);
  const innerJson = JSON.stringify({ role: input.role, sdp: minified });

  let sdpField: string;
  let suite: string | undefined;
  if (input.secretK) {
    const aad = new TextEncoder().encode(`shadowclaw-sdp-v1:${input.id}`);
    const env = await encryptWithInviteSecret(
      new TextEncoder().encode(innerJson),
      input.secretK,
      aad,
    );
    sdpField = `enc.${JSON.stringify(env)}`;
    suite = env.kex;
  } else {
    sdpField = innerJson;
  }

  const bundle: PeerInviteBundle = {
    v: 1,
    type: "sdp",
    id: input.id,
    sdp: sdpField,
    ...(suite ? { suite } : {}),
  };

  return encodePeerInvite(bundle);
}

/**
 * Unpack a compact serverless SDP bundle created by {@link packServerlessSdp}.
 */
export async function unpackServerlessSdp(
  encoded: string,
  secretK?: string,
): Promise<ServerlessSdpResult> {
  const bundle = await decodePeerInvite(encoded);
  if (bundle.type !== "sdp" || !bundle.sdp) {
    throw new Error("Invite bundle is not a serverless SDP payload");
  }

  let rawInner: string;
  let encrypted = false;
  if (bundle.sdp.startsWith("enc.")) {
    if (!secretK) {
      throw new Error("Invite secret is required to decrypt SDP payload");
    }
    encrypted = true;
    const env = JSON.parse(bundle.sdp.slice(4)) as EncryptedPeerEnvelope;
    const aad = new TextEncoder().encode(`shadowclaw-sdp-v1:${bundle.id}`);
    const decrypted = await decryptWithInviteSecret(env, secretK, aad);
    rawInner = new TextDecoder().decode(decrypted);
  } else {
    rawInner = bundle.sdp;
  }

  const parsed = JSON.parse(rawInner) as { role?: unknown; sdp?: unknown };
  if (
    (parsed.role !== "offer" && parsed.role !== "answer") ||
    typeof parsed.sdp !== "string" ||
    !parsed.sdp
  ) {
    throw new Error("Invalid inner SDP payload");
  }

  return {
    role: parsed.role,
    id: bundle.id,
    sdp: parsed.sdp,
    encrypted,
  };
}

/**
 * Split a string payload into QR-friendly frames. Small payloads stay as a
 * single raw frame; larger payloads use `SCQR1:<idx>/<total>:<id>:<chunk>`.
 */
export function splitIntoQrFrames(
  data: string,
  maxChunkChars = DEFAULT_QR_CHUNK_CHARS,
): string[] {
  if (data.length <= maxChunkChars) {
    return [data];
  }
  const chunkSize = Math.max(100, Math.floor(maxChunkChars));
  const total = Math.ceil(data.length / chunkSize);
  const frameId = ulid().slice(-6).toLowerCase();
  const frames: string[] = [];

  for (let i = 0; i < total; i++) {
    const chunk = data.slice(i * chunkSize, (i + 1) * chunkSize);
    frames.push(`${QR_FRAME_PREFIX}${i + 1}/${total}:${frameId}:${chunk}`);
  }
  return frames;
}

/**
 * Stateful reassembler for single-frame or multi-frame `SCQR1:` QR scans.
 */
export class QrFrameAssembler {
  private _frameId: string | null = null;
  private _total = 0;
  private _chunks = new Map<number, string>();

  reset(): void {
    this._frameId = null;
    this._total = 0;
    this._chunks.clear();
  }

  addFrame(rawFrame: string): QrAssemblyStatus {
    const trimmed = (rawFrame || "").trim();
    if (!trimmed) {
      throw new Error("Empty QR frame");
    }

    if (!trimmed.startsWith(QR_FRAME_PREFIX)) {
      return {
        complete: true,
        received: 1,
        total: 1,
        data: trimmed,
      };
    }

    const match = trimmed.match(/^SCQR1:(\d+)\/(\d+):([^:]+):([\s\S]*)$/);
    if (!match) {
      throw new Error("Malformed SCQR1 frame format");
    }

    const idx = parseInt(match[1], 10);
    const total = parseInt(match[2], 10);
    const frameId = match[3];
    const chunk = match[4];

    if (total < 1 || idx < 1 || idx > total) {
      throw new Error("Invalid SCQR1 frame index/total");
    }

    if (this._frameId === null) {
      this._frameId = frameId;
      this._total = total;
    } else if (this._frameId !== frameId || this._total !== total) {
      throw new Error("SCQR1 frame ID mismatch");
    }

    this._chunks.set(idx, chunk);

    if (this._chunks.size === this._total) {
      const parts: string[] = [];
      for (let i = 1; i <= this._total; i++) {
        parts.push(this._chunks.get(i) ?? "");
      }
      return {
        complete: true,
        received: this._chunks.size,
        total: this._total,
        data: parts.join(""),
      };
    }

    return {
      complete: false,
      received: this._chunks.size,
      total: this._total,
    };
  }
}

/**
 * Format a compact serverless SDP invite for pasting over `tg:`, `im:`,
 * Bluesky, email, or clipboard.
 */
export function formatChannelSdpInvite(
  encoded: string,
  label = "ShadowClaw P2P Invite",
): string {
  return `${label}\n${CHANNEL_INVITE_MARKER}${encoded.trim()}`;
}

/**
 * Extract a serverless SDP invite bundle from arbitrary text messages.
 */
export function extractChannelSdpInvite(text: string): string | null {
  if (!text) {
    return null;
  }
  const match = text.match(/SC-SDP-INVITE:([A-Za-z0-9._-]+)/);
  return match ? match[1] : null;
}

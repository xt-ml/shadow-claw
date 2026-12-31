/**
 * ShadowClaw — Mutual-Acceptance Peer Invite Tokens
 *
 * Allows a host with a non-empty `trustedPeerIds` allowlist to issue
 * scoped, time-limited, single- or multi-use tokens embedded in `?join=` links
 * so invited peers are admitted symmetrically without manual pre-allowlisting.
 */

import { bytesToBase64Url } from "../../utils/url-file-param.js";

export type InviteTokenScope = "peer" | "room" | "folder" | "call";

export interface InviteTokenRecord {
  token: string;
  scope: InviteTokenScope;
  targetId: string;
  maxUses: number;
  uses: number;
  createdAt: number;
  expiresAt: number;
  redeemedBy: string[];
}

export interface IssueTokenOptions {
  scope: InviteTokenScope;
  targetId: string;
  maxUses?: number;
  ttlMs?: number;
}

export type RedeemTokenResult =
  | { ok: true; record: InviteTokenRecord }
  | {
      ok: false;
      reason: "not_found" | "expired" | "exhausted" | "scope_mismatch";
    };

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const TOKEN_BYTES = 18; // 144-bit random token -> 24 base64url chars

function generateTokenString(): string {
  const bytes = new Uint8Array(TOKEN_BYTES);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
    return bytesToBase64Url(bytes);
  }
  const nodeCrypto =
    typeof process !== "undefined" &&
    typeof (process as any).getBuiltinModule === "function"
      ? (process as any).getBuiltinModule("node:crypto")
      : undefined;
  if (nodeCrypto?.randomBytes) {
    bytes.set(nodeCrypto.randomBytes(TOKEN_BYTES));
    return bytesToBase64Url(bytes);
  }
  throw new Error("Secure random generator is not available");
}

export class PeerInviteTokenStore {
  private readonly _tokens = new Map<string, InviteTokenRecord>();
  private readonly _now: () => number;

  constructor(nowFn: () => number = () => Date.now()) {
    this._now = nowFn;
  }

  issueToken(options: IssueTokenOptions): InviteTokenRecord {
    const now = this._now();
    const maxUses =
      typeof options.maxUses === "number" && options.maxUses > 0
        ? Math.floor(options.maxUses)
        : 1;
    const ttlMs =
      typeof options.ttlMs === "number" && options.ttlMs > 0
        ? options.ttlMs
        : DEFAULT_TTL_MS;

    const record: InviteTokenRecord = {
      token: generateTokenString(),
      scope: options.scope,
      targetId: options.targetId,
      maxUses,
      uses: 0,
      createdAt: now,
      expiresAt: now + ttlMs,
      redeemedBy: [],
    };
    this._tokens.set(record.token, record);
    return { ...record, redeemedBy: [...record.redeemedBy] };
  }

  redeemToken(
    token: string,
    remotePeerId: string,
    expectedScope?: InviteTokenScope,
    expectedTargetId?: string,
  ): RedeemTokenResult {
    if (!token) {
      return { ok: false, reason: "not_found" };
    }
    const record = this._tokens.get(token);
    if (!record) {
      return { ok: false, reason: "not_found" };
    }
    if (this._now() >= record.expiresAt) {
      return { ok: false, reason: "expired" };
    }
    if (
      (expectedScope && record.scope !== expectedScope) ||
      (expectedTargetId && record.targetId !== expectedTargetId)
    ) {
      return { ok: false, reason: "scope_mismatch" };
    }
    if (record.uses >= record.maxUses) {
      return { ok: false, reason: "exhausted" };
    }

    record.uses += 1;
    if (!record.redeemedBy.includes(remotePeerId)) {
      record.redeemedBy.push(remotePeerId);
    }
    return {
      ok: true,
      record: { ...record, redeemedBy: [...record.redeemedBy] },
    };
  }

  revokeToken(token: string): boolean {
    return this._tokens.delete(token);
  }

  listActiveTokens(): InviteTokenRecord[] {
    const now = this._now();
    const out: InviteTokenRecord[] = [];
    for (const record of this._tokens.values()) {
      if (record.expiresAt > now && record.uses < record.maxUses) {
        out.push({ ...record, redeemedBy: [...record.redeemedBy] });
      }
    }
    return out;
  }

  serialize(): string {
    return JSON.stringify(Array.from(this._tokens.values()));
  }

  hydrate(raw: string | undefined | null): void {
    this._tokens.clear();
    if (!raw) {
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        return;
      }
      for (const item of parsed) {
        if (
          item &&
          typeof item === "object" &&
          typeof item.token === "string" &&
          typeof item.scope === "string" &&
          typeof item.targetId === "string"
        ) {
          this._tokens.set(item.token, {
            token: item.token,
            scope: item.scope as InviteTokenScope,
            targetId: item.targetId,
            maxUses: typeof item.maxUses === "number" ? item.maxUses : 1,
            uses: typeof item.uses === "number" ? item.uses : 0,
            createdAt:
              typeof item.createdAt === "number" ? item.createdAt : this._now(),
            expiresAt:
              typeof item.expiresAt === "number" ? item.expiresAt : this._now(),
            redeemedBy: Array.isArray(item.redeemedBy)
              ? item.redeemedBy.filter((x: unknown) => typeof x === "string")
              : [],
          });
        }
      }
    } catch {
      // ignore malformed serialized state
    }
  }
}

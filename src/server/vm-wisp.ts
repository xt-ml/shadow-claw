// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { connect as tcpConnect, type Socket } from "node:net";
import type http from "node:http";
import { WebSocketServer, type RawData, type WebSocket } from "ws";

import {
  resolveAndValidateHost,
  VmNetSecurityError,
} from "./utils/vm-net-security.js";

const WISP_CONNECT = 0x01;
const WISP_DATA = 0x02;
const WISP_CONTINUE = 0x03;
const WISP_CLOSE = 0x04;

const WISP_STREAM_TCP = 0x01;

const WISP_CLOSE_UNSPECIFIED = 0x01;
const WISP_CLOSE_VOLUNTARY = 0x02;
const WISP_CLOSE_NET_ERROR = 0x03;
const WISP_CLOSE_INVALID_INFO = 0x41;
const WISP_CLOSE_HOST_UNREACHABLE = 0x42;
const WISP_CLOSE_CONNECT_TIMEOUT = 0x43;
const WISP_CLOSE_CONN_REFUSED = 0x44;
const WISP_CLOSE_BLOCKED = 0x48;
const WISP_CLOSE_THROTTLED = 0x49;

const INITIAL_STREAM_CREDIT = 128;
const CREDIT_REPLENISH_THRESHOLD = 32;
const MAX_STREAMS_PER_CLIENT = 64;
const CONNECT_TIMEOUT_MS = 20_000;
const WS_HIGH_WATERMARK = 1 << 20;

export interface WispServerOptions {
  allowPrivateProxy?: boolean;
  ownPort?: () => number;
  verbose?: boolean;
  lookupFn?: (
    hostname: string,
    opts: { family: 4; all: true },
  ) => Promise<Array<{ address: string }>>;
}

function toUint8Array(raw: RawData): Uint8Array {
  if (Array.isArray(raw)) {
    return Buffer.concat(raw);
  }
  if (raw instanceof ArrayBuffer) {
    return new Uint8Array(raw);
  }
  return raw;
}

function encodeWispPacket(
  type: number,
  streamId: number,
  payload?: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(5 + (payload?.length ?? 0));
  out[0] = type;
  new DataView(out.buffer).setUint32(1, streamId, true);
  if (payload && payload.length > 0) {
    out.set(payload, 5);
  }
  return out;
}

function encodeContinue(streamId: number, credit: number): Uint8Array {
  const payload = new Uint8Array(4);
  new DataView(payload.buffer).setUint32(0, credit >>> 0, true);
  return encodeWispPacket(WISP_CONTINUE, streamId, payload);
}

function encodeClose(streamId: number, reason: number): Uint8Array {
  return encodeWispPacket(WISP_CLOSE, streamId, new Uint8Array([reason]));
}

function mapConnectErrorToWispReason(err: unknown): number {
  if (err instanceof VmNetSecurityError) {
    if (err.code === "EBLOCKED") {
      return WISP_CLOSE_BLOCKED;
    }
    return WISP_CLOSE_HOST_UNREACHABLE;
  }

  const code = (err as NodeJS.ErrnoException)?.code;
  if (code === "ECONNREFUSED") {
    return WISP_CLOSE_CONN_REFUSED;
  }
  if (code === "ETIMEDOUT") {
    return WISP_CLOSE_CONNECT_TIMEOUT;
  }
  if (
    code === "EHOSTUNREACH" ||
    code === "ENETUNREACH" ||
    code === "ENOTFOUND"
  ) {
    return WISP_CLOSE_HOST_UNREACHABLE;
  }
  return WISP_CLOSE_NET_ERROR;
}

interface ActiveWispStream {
  socket: Socket | null;
  closed: boolean;
  connected: boolean;
  pendingWrites: Uint8Array[];
  consumedPackets: number;
  creditRemaining: number;
}

/**
 * Create a Wisp v1 WebSocket server (`noServer: true`) bridging guest TCP
 * streams from `unkernel`'s `wispBackend()`.
 */
export function createWispWebSocketServer(options: WispServerOptions = {}) {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 1 << 20,
  });

  const log = (msg: string) => {
    if (options.verbose) {
      console.log(`[vm-wisp] ${msg}`);
    }
  };

  wss.on("connection", (ws: WebSocket, _req: http.IncomingMessage) => {
    const streams = new Map<number, ActiveWispStream>();
    let wsClosed = false;

    const sendFrame = (frame: Uint8Array) => {
      if (wsClosed || ws.readyState !== ws.OPEN) {
        return;
      }
      ws.send(frame);
    };

    const closeStream = (
      streamId: number,
      reason: number,
      notifyClient: boolean,
    ) => {
      const entry = streams.get(streamId);
      if (!entry || entry.closed) {
        return;
      }
      entry.closed = true;
      entry.pendingWrites = [];
      streams.delete(streamId);
      try {
        entry.socket?.destroy();
      } catch {
        /* ignore socket destroy errors */
      }
      if (notifyClient) {
        sendFrame(encodeClose(streamId, reason));
      }
    };

    const drainInterval = setInterval(() => {
      if (wsClosed) {
        return;
      }
      if (ws.bufferedAmount <= WS_HIGH_WATERMARK) {
        for (const entry of streams.values()) {
          if (!entry.closed && entry.socket?.isPaused()) {
            entry.socket.resume();
          }
        }
      }
    }, 20);
    if (typeof drainInterval.unref === "function") {
      drainInterval.unref();
    }

    // Wisp v1 handshake: send initial per-stream packet credit on stream 0.
    sendFrame(encodeContinue(0, INITIAL_STREAM_CREDIT));

    const handleConnect = async (streamId: number, payload: Uint8Array) => {
      if (streamId === 0 || streams.has(streamId)) {
        sendFrame(encodeClose(streamId, WISP_CLOSE_INVALID_INFO));
        return;
      }
      if (streams.size >= MAX_STREAMS_PER_CLIENT) {
        sendFrame(encodeClose(streamId, WISP_CLOSE_THROTTLED));
        return;
      }
      if (payload.length < 4) {
        sendFrame(encodeClose(streamId, WISP_CLOSE_INVALID_INFO));
        return;
      }

      const streamType = payload[0]!;
      const port = new DataView(
        payload.buffer,
        payload.byteOffset,
        payload.byteLength,
      ).getUint16(1, true);
      const hostname = new TextDecoder().decode(payload.subarray(3)).trim();

      if (streamType !== WISP_STREAM_TCP) {
        // UDP flows are intentionally rejected unless explicitly implemented.
        sendFrame(encodeClose(streamId, WISP_CLOSE_INVALID_INFO));
        return;
      }
      if (!hostname || port < 1 || port > 65535) {
        sendFrame(encodeClose(streamId, WISP_CLOSE_INVALID_INFO));
        return;
      }

      const entry: ActiveWispStream = {
        socket: null,
        closed: false,
        connected: false,
        pendingWrites: [],
        consumedPackets: 0,
        creditRemaining: INITIAL_STREAM_CREDIT,
      };
      streams.set(streamId, entry);

      let resolvedAddress: string;
      try {
        const resolved = await resolveAndValidateHost(hostname, {
          allowPrivateProxy: options.allowPrivateProxy,
          ownPort: options.ownPort?.(),
          port,
          lookupFn: options.lookupFn,
        });
        resolvedAddress = resolved.address;
      } catch (err) {
        if (!entry.closed && !wsClosed) {
          log(`Blocked/failed Wisp lookup ${hostname}:${port}: ${String(err)}`);
          closeStream(streamId, mapConnectErrorToWispReason(err), true);
        }
        return;
      }

      if (entry.closed || wsClosed) {
        return;
      }

      const socket = tcpConnect({
        host: resolvedAddress,
        port,
        noDelay: true,
      });
      entry.socket = socket;

      socket.setTimeout(CONNECT_TIMEOUT_MS, () => {
        socket.destroy(
          Object.assign(new Error("Connect timeout"), { code: "ETIMEDOUT" }),
        );
      });

      socket.once("connect", () => {
        socket.setTimeout(0);
        if (entry.closed || wsClosed) {
          socket.destroy();
          return;
        }
        entry.connected = true;
        log(`Wisp TCP connected ${hostname} (${resolvedAddress}:${port})`);

        while (entry.pendingWrites.length > 0) {
          const chunk = entry.pendingWrites.shift()!;
          socket.write(chunk);
        }
      });

      socket.on("data", (chunk: Buffer) => {
        if (entry.closed || wsClosed) {
          return;
        }
        sendFrame(encodeWispPacket(WISP_DATA, streamId, chunk));
        if (ws.bufferedAmount > WS_HIGH_WATERMARK) {
          socket.pause();
        }
      });

      socket.on("end", () => {
        closeStream(streamId, WISP_CLOSE_VOLUNTARY, true);
      });

      socket.on("error", (err: Error) => {
        closeStream(
          streamId,
          entry.connected
            ? WISP_CLOSE_NET_ERROR
            : mapConnectErrorToWispReason(err),
          true,
        );
      });

      socket.on("close", () => {
        closeStream(streamId, WISP_CLOSE_UNSPECIFIED, true);
      });
    };

    const handleData = (streamId: number, payload: Uint8Array) => {
      const entry = streams.get(streamId);
      if (!entry || entry.closed) {
        return;
      }

      if (entry.connected && entry.socket) {
        if (payload.length > 0) {
          entry.socket.write(payload);
        }
      } else {
        entry.pendingWrites.push(payload.slice());
      }

      entry.consumedPackets += 1;
      entry.creditRemaining = Math.max(0, entry.creditRemaining - 1);
      if (entry.consumedPackets >= CREDIT_REPLENISH_THRESHOLD) {
        entry.creditRemaining += entry.consumedPackets;
        entry.consumedPackets = 0;
        sendFrame(encodeContinue(streamId, entry.creditRemaining));
      }
    };

    ws.on("message", (raw: RawData) => {
      if (wsClosed) {
        return;
      }
      const msg = toUint8Array(raw);
      if (msg.length < 5) {
        return;
      }
      const type = msg[0]!;
      const streamId = new DataView(
        msg.buffer,
        msg.byteOffset,
        msg.byteLength,
      ).getUint32(1, true);
      const payload = msg.subarray(5);

      switch (type) {
        case WISP_CONNECT:
          void handleConnect(streamId, payload);
          break;
        case WISP_DATA:
          handleData(streamId, payload);
          break;
        case WISP_CLOSE:
          closeStream(streamId, WISP_CLOSE_VOLUNTARY, false);
          break;
        default:
          break;
      }
    });

    ws.on("close", () => {
      wsClosed = true;
      clearInterval(drainInterval);
      for (const streamId of [...streams.keys()]) {
        closeStream(streamId, WISP_CLOSE_VOLUNTARY, false);
      }
    });

    ws.on("error", () => {
      wsClosed = true;
      clearInterval(drainInterval);
      for (const streamId of [...streams.keys()]) {
        closeStream(streamId, WISP_CLOSE_NET_ERROR, false);
      }
    });
  });

  return wss;
}

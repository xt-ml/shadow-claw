// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { execFile } from "node:child_process";
import { connect as tcpConnect, type Socket } from "node:net";
import type http from "node:http";
import { WebSocketServer, type RawData, type WebSocket } from "ws";

import {
  type GatewayStreamRequest,
  type MuxAsked,
  type MuxStream,
  NO_SUCH_NAME,
  STREAM_MUX_WINDOW,
  StreamMux,
} from "../utils/stream-mux.js";
import {
  checkDestinationIPv4,
  resolveAndValidateHost,
  VmNetSecurityError,
} from "./utils/vm-net-security.js";

const CONNECT_TIMEOUT_MS = 20_000;
const PING_TIMEOUT_SEC = 2;
const MAX_STREAMS_PER_CLIENT = 64;

export interface GatewayServerOptions {
  allowPrivateProxy?: boolean;
  ownPort?: () => number;
  verbose?: boolean;
  lookupFn?: (
    hostname: string,
    opts: { family: 4; all: true },
  ) => Promise<Array<{ address: string }>>;
  pingFn?: (address: string) => Promise<boolean>;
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

function defaultPingOnce(address: string): Promise<boolean> {
  const waitFlag =
    process.platform === "darwin"
      ? ["-t", String(PING_TIMEOUT_SEC)]
      : ["-W", String(PING_TIMEOUT_SEC)];
  return new Promise((resolve) => {
    execFile(
      "ping",
      ["-n", "-c", "1", ...waitFlag, address],
      { timeout: (PING_TIMEOUT_SEC + 2) * 1000 },
      (error, stdout) => {
        resolve(!error && /ttl=\d+/i.test(stdout));
      },
    );
  });
}

function joinSocketAndStream(socket: Socket, stream: MuxStream): void {
  let closed = false;

  stream.listen({
    data: (bytes) => {
      socket.write(bytes, () => {
        stream.consumed(bytes.length);
      });
    },
    end: () => {
      socket.end();
    },
    drain: () => {
      socket.resume();
    },
    close: (error) => {
      if (closed) {
        return;
      }
      closed = true;
      if (error) {
        socket.destroy();
      }
    },
  });

  socket.on("data", (chunk: Buffer) => {
    stream.write(chunk);
    if (stream.buffered > STREAM_MUX_WINDOW) {
      socket.pause();
    }
  });

  socket.on("end", () => {
    stream.end();
  });

  socket.on("error", () => {
    stream.reset();
  });

  socket.on("close", () => {
    if (!closed && !socket.readableEnded) {
      stream.reset();
    }
  });
}

/**
 * Create a multiplexed Gateway WebSocket server (`noServer: true`) handling
 * `lookup`, `tcp` (with connect ACK + half-close), and `ping` streams.
 */
export function createGatewayWebSocketServer(
  options: GatewayServerOptions = {},
) {
  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 1 << 22,
  });

  const log = (msg: string) => {
    if (options.verbose) {
      console.log(`[vm-gateway] ${msg}`);
    }
  };

  wss.on("connection", (ws: WebSocket, _req: http.IncomingMessage) => {
    const mux = new StreamMux({
      dialled: false,
      send: (frame) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(frame);
        }
      },
      asked: (asked) => {
        void handleAsked(asked);
      },
    });

    const handleAsked = async (asked: MuxAsked) => {
      if (mux.activeStreamCount > MAX_STREAMS_PER_CLIENT) {
        asked.refuse("Too many open streams.");
        return;
      }

      const req = asked.to as Partial<GatewayStreamRequest> | null;
      if (!req || typeof req !== "object" || typeof req.kind !== "string") {
        asked.refuse("Invalid gateway stream request.");
        return;
      }

      if (req.kind === "lookup") {
        const name = typeof req.name === "string" ? req.name.trim() : "";
        if (!name) {
          asked.refuse(NO_SUCH_NAME);
          return;
        }
        try {
          const { addresses } = await resolveAndValidateHost(name, {
            allowPrivateProxy: options.allowPrivateProxy,
            ownPort: options.ownPort?.(),
            lookupFn: options.lookupFn,
          });
          asked.accept(addresses);
        } catch (err) {
          if (err instanceof VmNetSecurityError && err.code === "ENOTFOUND") {
            asked.refuse(NO_SUCH_NAME);
          } else {
            asked.refuse(err instanceof Error ? err.message : String(err));
          }
        }
        return;
      }

      if (req.kind === "ping") {
        const address =
          typeof req.address === "string" ? req.address.trim() : "";
        const refusal = checkDestinationIPv4(address, {
          allowPrivateProxy: options.allowPrivateProxy,
          ownPort: options.ownPort?.(),
        });
        if (refusal !== null) {
          asked.refuse(refusal);
          return;
        }
        const ok = await (options.pingFn ?? defaultPingOnce)(address);
        if (!ok) {
          asked.refuse("no reply");
          return;
        }
        asked.accept({ ok: true }).reset();
        return;
      }

      if (req.kind === "tcp") {
        const host = typeof req.host === "string" ? req.host.trim() : "";
        const port = Number(req.port);
        if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
          asked.refuse("Invalid TCP destination.");
          return;
        }

        const refusal = checkDestinationIPv4(host, {
          allowPrivateProxy: options.allowPrivateProxy,
          ownPort: options.ownPort?.(),
          port,
        });
        if (refusal !== null) {
          asked.refuse(refusal);
          return;
        }

        const socket = tcpConnect({
          host,
          port,
          allowHalfOpen: true,
          noDelay: true,
        });

        let settled = false;
        socket.setTimeout(CONNECT_TIMEOUT_MS, () => {
          socket.destroy(
            Object.assign(new Error("Connect timeout"), { code: "ETIMEDOUT" }),
          );
        });

        const onConnectError = (err: Error) => {
          if (settled) {
            return;
          }
          settled = true;
          asked.refuse(err.message);
        };

        socket.once("error", onConnectError);
        socket.once("connect", () => {
          if (settled) {
            socket.destroy();
            return;
          }
          settled = true;
          socket.setTimeout(0);
          socket.off("error", onConnectError);
          log(`Gateway TCP connected ${host}:${port}`);
          const stream = asked.accept({ ok: true });
          joinSocketAndStream(socket, stream);
        });
        return;
      }

      asked.refuse("Unsupported gateway request kind.");
    };

    ws.on("message", (raw: RawData) => {
      mux.receive(toUint8Array(raw));
    });

    ws.on("close", () => {
      mux.close();
    });

    ws.on("error", () => {
      mux.close();
    });
  });

  return wss;
}

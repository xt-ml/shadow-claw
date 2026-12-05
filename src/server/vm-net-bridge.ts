// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import type http from "node:http";
import type https from "node:https";
import type { Express, Request, Response } from "express";

import { isAuthorizedVmWsRequest } from "./utils/vm-net-security.js";
import { createGatewayWebSocketServer } from "./vm-gateway.js";
import { createWispWebSocketServer } from "./vm-wisp.js";

export const VM_WISP_WS_PATH = "/ws/wisp";
export const VM_GATEWAY_WS_PATH = "/ws/gateway";
export const VM_NET_CAPABILITIES_PATH = "/api/vm/net-capabilities";

export interface VmNetCapabilities {
  wisp: boolean;
  gateway: boolean;
  wispPath: string;
  gatewayPath: string;
}

export interface VmNetBridgeOptions {
  httpServer: http.Server | https.Server;
  app?: Express;
  token?: string;
  cacheDir?: string;
  allowedOrigins?: Set<string>;
  corsMode?: "localhost" | "private" | "all";
  allowPrivateProxy?: boolean;
  ownPort?: () => number;
  verbose?: boolean;
  lookupFn?: (
    hostname: string,
    opts: { family: 4; all: true },
  ) => Promise<Array<{ address: string }>>;
  pingFn?: (address: string) => Promise<boolean>;
}

export interface VmNetBridgeHandle {
  close: () => void;
}

/**
 * Register the HTTP capability discovery endpoint (`/api/vm/net-capabilities`)
 * so browser clients can detect whether local `/ws/wisp` and `/ws/gateway`
 * bridges are available on the asset/control server.
 */
export function registerVmNetRoutes(app: Express): void {
  if (!app || typeof (app as { get?: unknown }).get !== "function") {
    return;
  }

  app.get(VM_NET_CAPABILITIES_PATH, (_req: Request, res: Response) => {
    const payload: VmNetCapabilities = {
      wisp: true,
      gateway: true,
      wispPath: VM_WISP_WS_PATH,
      gatewayPath: VM_GATEWAY_WS_PATH,
    };
    res.json(payload);
  });
}

/**
 * Attach WebSocket upgrade handlers for `/ws/wisp` (Wisp v1) and
 * `/ws/gateway` (multiplexed TCP/DNS/ping gateway) to `httpServer`.
 */
export function attachVmNetBridge(
  options: VmNetBridgeOptions,
): VmNetBridgeHandle {
  const { httpServer, app } = options;

  if (app) {
    registerVmNetRoutes(app);
  }

  const wispServer = createWispWebSocketServer({
    allowPrivateProxy: options.allowPrivateProxy,
    ownPort: options.ownPort,
    verbose: options.verbose,
    lookupFn: options.lookupFn,
  });

  const gatewayServer = createGatewayWebSocketServer({
    allowPrivateProxy: options.allowPrivateProxy,
    ownPort: options.ownPort,
    verbose: options.verbose,
    lookupFn: options.lookupFn,
    pingFn: options.pingFn,
  });

  const upgradeHandler = (
    req: http.IncomingMessage,
    socket: any,
    head: Buffer,
  ) => {
    const host = req.headers.host || "127.0.0.1";
    const parsedUrl = new URL(req.url || "/", `http://${host}`);

    const target =
      parsedUrl.pathname === VM_WISP_WS_PATH
        ? wispServer
        : parsedUrl.pathname === VM_GATEWAY_WS_PATH
          ? gatewayServer
          : null;

    if (!target) {
      return;
    }

    const authorized = isAuthorizedVmWsRequest(req, parsedUrl, {
      token: options.token,
      cacheDir: options.cacheDir,
      allowedOrigins: options.allowedOrigins,
      corsMode: options.corsMode,
    });

    if (!authorized) {
      target.handleUpgrade(req, socket, head, (ws) => {
        ws.close(4001, "Unauthorized");
      });
      return;
    }

    target.handleUpgrade(req, socket, head, (ws) => {
      target.emit("connection", ws, req);
    });
  };

  if (typeof (httpServer as { on?: unknown }).on === "function") {
    httpServer.on("upgrade", upgradeHandler);
  }

  const close = () => {
    if (typeof (httpServer as { off?: unknown }).off === "function") {
      httpServer.off("upgrade", upgradeHandler);
    } else if (
      typeof (httpServer as { removeListener?: unknown }).removeListener ===
      "function"
    ) {
      httpServer.removeListener("upgrade", upgradeHandler);
    }

    for (const client of wispServer.clients) {
      try {
        client.terminate();
      } catch {
        /* ignore terminate failures */
      }
    }
    for (const client of gatewayServer.clients) {
      try {
        client.terminate();
      } catch {
        /* ignore terminate failures */
      }
    }

    try {
      wispServer.close();
    } catch {
      /* ignore close errors */
    }
    try {
      gatewayServer.close();
    } catch {
      /* ignore close errors */
    }
  };

  return { close };
}

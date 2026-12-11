import http from "node:http";
import https from "node:https";
import type { Duplex } from "node:stream";
import { ExpressPeerServer } from "peer";
import type { Express } from "express";
import { WebSocketServer, type ServerOptions } from "ws";

/**
 * Attach a PeerJS signaling server to the given HTTP server and Express app.
 *
 * The PeerJS client constructs URLs as `{path}{key}` (default key is "peerjs"),
 * so with the default client path "/" the WebSocket connects at "/peerjs".
 * We mount the middleware at "/" and set internal path to "/" so routes land
 * at /peerjs/* as expected.
 *
 * Uses `noServer: true` via `createWebSocketServer` so non-PeerJS WebSocket
 * upgrade requests (e.g. `/ws/control`, `/ws/wisp`, `/ws/gateway`) are ignored
 * instead of aborted by `ws` with `400 Bad Request`.
 *
 * @param httpServer - The underlying http.Server or https.Server (needed for WebSocket upgrade).
 * @param app - The Express app to mount the PeerJS REST routes on.
 */
export function attachPeerServer(
  httpServer: http.Server | https.Server,
  app: Express,
): void {
  const peerServer = ExpressPeerServer(httpServer, {
    path: "/",
    allow_discovery: false,
    createWebSocketServer: (options: ServerOptions) => {
      const { server: targetServer, port: _port, ...wsOptions } = options;
      const wss = new WebSocketServer({
        ...wsOptions,
        noServer: true,
      });

      const upgradeTarget = (targetServer ?? httpServer) as
        http.Server | https.Server;

      const upgradeHandler = (
        req: http.IncomingMessage,
        socket: Duplex,
        head: Buffer,
      ) => {
        if (!req.url || !wss.shouldHandle(req)) {
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          wss.emit("connection", ws, req);
        });
      };

      if (typeof (upgradeTarget as { on?: unknown })?.on === "function") {
        upgradeTarget.on("upgrade", upgradeHandler);
      }

      if (typeof (upgradeTarget as { once?: unknown })?.once === "function") {
        upgradeTarget.once("close", () => {
          if (typeof (upgradeTarget as { off?: unknown })?.off === "function") {
            upgradeTarget.off("upgrade", upgradeHandler);
          } else if (
            typeof (upgradeTarget as { removeListener?: unknown })
              ?.removeListener === "function"
          ) {
            upgradeTarget.removeListener("upgrade", upgradeHandler);
          }
          for (const client of wss.clients) {
            try {
              client.terminate();
            } catch {
              /* ignore terminate errors */
            }
          }
          try {
            wss.close();
          } catch {
            /* ignore close errors */
          }
        });
      }

      return wss;
    },
  });

  app.use(peerServer);

  peerServer.on("connection", (client) => {
    console.log(`PeerJS: client connected — ${client.getId()}`);
  });

  peerServer.on("disconnect", (client) => {
    console.log(`PeerJS: client disconnected — ${client.getId()}`);
  });
}

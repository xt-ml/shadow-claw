import http from "node:http";
import net from "node:net";
import express from "express";
import { WebSocket } from "ws";

import {
  attachVmNetBridge,
  VM_GATEWAY_WS_PATH,
  VM_NET_CAPABILITIES_PATH,
  VM_WISP_WS_PATH,
} from "./vm-net-bridge.js";

async function listenHttp(server: http.Server): Promise<number> {
  return await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as net.AddressInfo;
      resolve(addr.port);
    });
  });
}

describe("vm-net-bridge", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("exposes /api/vm/net-capabilities and authenticates /ws/wisp and /ws/gateway upgrades", async () => {
    const app = express();
    const httpServer = http.createServer(app);
    const bridge = attachVmNetBridge({
      httpServer,
      app,
      token: "bridge-secret",
      corsMode: "localhost",
      allowPrivateProxy: false,
    });
    const port = await listenHttp(httpServer);
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          bridge.close();
          httpServer.close(() => resolve());
        }),
    );

    const res = await new Promise<{ status: number; body: any }>(
      (resolve, reject) => {
        http
          .get(
            `http://127.0.0.1:${port}${VM_NET_CAPABILITIES_PATH}`,
            (response) => {
              let raw = "";
              response.setEncoding("utf8");
              response.on("data", (chunk) => {
                raw += chunk;
              });
              response.on("end", () => {
                resolve({
                  status: response.statusCode ?? 0,
                  body: JSON.parse(raw),
                });
              });
            },
          )
          .on("error", reject);
      },
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      wisp: true,
      gateway: true,
      wispPath: VM_WISP_WS_PATH,
      gatewayPath: VM_GATEWAY_WS_PATH,
    });

    // Untrusted origin without token gets closed with 4001
    const unauthCode = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}${VM_WISP_WS_PATH}`, {
        headers: { Origin: "https://untrusted.example" },
      });
      ws.on("close", (code) => resolve(code));
      ws.on("error", reject);
    });
    expect(unauthCode).toBe(4001);

    // Valid token allows /ws/wisp handshake (CONTINUE packet on stream 0)
    const firstPacket = await new Promise<Uint8Array>((resolve, reject) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${port}${VM_WISP_WS_PATH}?token=bridge-secret`,
      );
      ws.binaryType = "arraybuffer";
      ws.on("message", (data: ArrayBuffer) => {
        ws.close();
        resolve(new Uint8Array(data));
      });
      ws.on("error", reject);
    });
    expect(firstPacket[0]).toBe(0x03);

    // Valid token allows /ws/gateway connection
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${port}${VM_GATEWAY_WS_PATH}?token=bridge-secret`,
      );
      ws.on("open", () => {
        ws.close();
        resolve();
      });
      ws.on("error", reject);
    });
  });

  it("ignores unrelated upgrade paths such as /ws/control", async () => {
    const httpServer = http.createServer();
    const bridge = attachVmNetBridge({
      httpServer,
      token: "bridge-secret",
    });

    let otherHandled = false;
    httpServer.on("upgrade", (req, socket) => {
      if (req.url === "/ws/control") {
        otherHandled = true;
        socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      }
    });

    const port = await listenHttp(httpServer);
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          bridge.close();
          httpServer.close(() => resolve());
        }),
    );

    await new Promise<void>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/control`);
      ws.on("error", () => resolve());
      ws.on("close", () => resolve());
    });
    expect(otherHandled).toBe(true);
  });
});

import http from "node:http";
import net from "node:net";
import { WebSocket } from "ws";

import { createWispWebSocketServer } from "./vm-wisp.js";

function wispPacket(
  type: number,
  streamId: number,
  payload?: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(5 + (payload?.length ?? 0));
  out[0] = type;
  new DataView(out.buffer).setUint32(1, streamId, true);
  if (payload) {
    out.set(payload, 5);
  }
  return out;
}

function connectPayload(
  streamType: number,
  port: number,
  host: string,
): Uint8Array {
  const hostBytes = new TextEncoder().encode(host);
  const out = new Uint8Array(3 + hostBytes.length);
  out[0] = streamType;
  new DataView(out.buffer).setUint16(1, port, true);
  out.set(hostBytes, 3);
  return out;
}

async function listenServer(server: http.Server | net.Server): Promise<number> {
  return await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as net.AddressInfo;
      resolve(addr.port);
    });
  });
}

describe("vm-wisp", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("sends initial CONTINUE credit, proxies TCP DATA, and blocks private IPs when disabled", async () => {
    // Ephemeral TCP echo server
    const echoServer = net.createServer((socket) => {
      socket.on("data", (chunk) => socket.write(chunk));
    });
    const echoPort = await listenServer(echoServer);
    cleanups.push(() => new Promise<void>((r) => echoServer.close(() => r())));

    let allowPrivateProxy = true;
    const wss = createWispWebSocketServer({
      allowPrivateProxy: false,
      lookupFn: async (hostname) => {
        if (hostname === "private.example") {
          return [{ address: "10.0.0.1" }];
        }
        return [{ address: "127.0.0.1" }];
      },
    });
    // Also test an allowPrivateProxy=true instance for echo roundtrip
    const wssAllowed = createWispWebSocketServer({
      allowPrivateProxy,
    });

    const httpServer = http.createServer();
    httpServer.on("upgrade", (req, socket, head) => {
      if (req.url === "/blocked") {
        wss.handleUpgrade(req, socket, head, (ws) =>
          wss.emit("connection", ws, req),
        );
      } else {
        wssAllowed.handleUpgrade(req, socket, head, (ws) =>
          wssAllowed.emit("connection", ws, req),
        );
      }
    });
    const wsPort = await listenServer(httpServer);
    cleanups.push(
      () =>
        new Promise<void>((r) => {
          wss.close();
          wssAllowed.close();
          httpServer.close(() => r());
        }),
    );

    // 1. Blocked private IP / DNS rebind receives CLOSE 0x48
    const blockedPackets: Uint8Array[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${wsPort}/blocked`);
      ws.binaryType = "arraybuffer";
      ws.on("error", reject);
      ws.on("message", (data: ArrayBuffer) => {
        const pkt = new Uint8Array(data);
        blockedPackets.push(pkt);
        if (pkt[0] === 0x03) {
          ws.send(
            wispPacket(0x01, 1, connectPayload(1, 80, "private.example")),
          );
        } else if (pkt[0] === 0x04) {
          ws.close();
          resolve();
        }
      });
    });

    expect(blockedPackets[0]![0]).toBe(0x03);
    expect(new DataView(blockedPackets[0]!.buffer).getUint32(1, true)).toBe(0);
    expect(
      new DataView(blockedPackets[0]!.buffer).getUint32(5, true),
    ).toBeGreaterThan(0);
    expect(blockedPackets[1]![0]).toBe(0x04);
    expect(blockedPackets[1]![5]).toBe(0x48); // blocked by proxy

    // 2. TCP echo roundtrip when allowed
    const echoed: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${wsPort}/allowed`);
      ws.binaryType = "arraybuffer";
      ws.on("error", reject);
      ws.on("message", (data: ArrayBuffer) => {
        const pkt = new Uint8Array(data);
        if (pkt[0] === 0x03) {
          ws.send(
            wispPacket(0x01, 1, connectPayload(1, echoPort, "127.0.0.1")),
          );
          ws.send(wispPacket(0x02, 1, new TextEncoder().encode("hello-wisp")));
        } else if (pkt[0] === 0x02) {
          echoed.push(new TextDecoder().decode(pkt.subarray(5)));
          ws.send(wispPacket(0x04, 1, new Uint8Array([0x02])));
          ws.close();
          resolve();
        } else if (pkt[0] === 0x04) {
          reject(new Error(`Unexpected CLOSE reason ${pkt[5]}`));
        }
      });
    });

    expect(echoed.join("")).toBe("hello-wisp");
  });
});

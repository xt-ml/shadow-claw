import http from "node:http";
import net from "node:net";
import { WebSocket } from "ws";

import {
  NO_SUCH_NAME,
  StreamMux,
  StreamMuxRefusedError,
} from "../utils/stream-mux.js";
import { createGatewayWebSocketServer } from "./vm-gateway.js";

async function listenServer(server: http.Server | net.Server): Promise<number> {
  return await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as net.AddressInfo;
      resolve(addr.port);
    });
  });
}

describe("vm-gateway", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("handles lookup, ping, SSRF refusal, and TCP echo with half-close", async () => {
    const echoServer = net.createServer((socket) => {
      socket.on("data", (chunk) => socket.write(chunk));
      socket.on("end", () => socket.end());
    });
    const echoPort = await listenServer(echoServer);
    cleanups.push(() => new Promise<void>((r) => echoServer.close(() => r())));

    const wssBlocked = createGatewayWebSocketServer({
      allowPrivateProxy: false,
      lookupFn: async (name) => {
        if (name === "missing.invalid") {
          throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
        }
        if (name === "rebind.invalid") {
          return [{ address: "127.0.0.1" }];
        }
        return [{ address: "93.184.216.34" }];
      },
      pingFn: async (ip) => ip === "93.184.216.34",
    });

    const wssAllowed = createGatewayWebSocketServer({
      allowPrivateProxy: true,
    });

    const httpServer = http.createServer();
    httpServer.on("upgrade", (req, socket, head) => {
      const target = req.url === "/blocked" ? wssBlocked : wssAllowed;
      target.handleUpgrade(req, socket, head, (ws) =>
        target.emit("connection", ws, req),
      );
    });
    const wsPort = await listenServer(httpServer);
    cleanups.push(
      () =>
        new Promise<void>((r) => {
          wssBlocked.close();
          wssAllowed.close();
          httpServer.close(() => r());
        }),
    );

    const connectClient = async (path: string) => {
      const ws = new WebSocket(`ws://127.0.0.1:${wsPort}${path}`);
      ws.binaryType = "arraybuffer";
      const mux = new StreamMux({
        dialled: true,
        send: (msg) => ws.send(msg),
        asked: (a) => a.refuse("unsupported"),
      });
      ws.on("message", (data: ArrayBuffer) =>
        mux.receive(new Uint8Array(data)),
      );
      ws.on("close", () => mux.close());
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
      return { ws, mux };
    };

    // 1. Lookup, ping, and SSRF checks on strict server
    const strict = await connectClient("/blocked");
    cleanups.push(() => strict.ws.close());

    const lookupStream = await strict.mux.open({
      kind: "lookup",
      name: "example.com",
    });
    expect(lookupStream.answer).toEqual(["93.184.216.34"]);
    lookupStream.reset();

    await expect(
      strict.mux.open({ kind: "lookup", name: "missing.invalid" }),
    ).rejects.toMatchObject({
      name: "StreamMuxRefusedError",
      message: NO_SUCH_NAME,
    });

    await expect(
      strict.mux.open({ kind: "lookup", name: "rebind.invalid" }),
    ).rejects.toBeInstanceOf(StreamMuxRefusedError);

    await expect(
      strict.mux.open({ kind: "tcp", host: "127.0.0.1", port: echoPort }),
    ).rejects.toBeInstanceOf(StreamMuxRefusedError);

    const pingStream = await strict.mux.open({
      kind: "ping",
      address: "93.184.216.34",
    });
    expect(pingStream.answer).toEqual({ ok: true });
    pingStream.reset();

    // 2. TCP roundtrip + half-close on allowed server
    const allowed = await connectClient("/allowed");
    cleanups.push(() => allowed.ws.close());

    const tcpStream = await allowed.mux.open({
      kind: "tcp",
      host: "127.0.0.1",
      port: echoPort,
    });
    const received: Buffer[] = [];
    await new Promise<void>((resolve) => {
      tcpStream.listen({
        data: (b) => {
          received.push(Buffer.from(b));
          tcpStream.consumed(b.length);
        },
        end: () => {},
        drain: () => {},
        close: () => resolve(),
      });
      tcpStream.write(new TextEncoder().encode("gateway-echo"));
      tcpStream.end();
    });

    expect(Buffer.concat(received).toString("utf8")).toBe("gateway-echo");
  });
});

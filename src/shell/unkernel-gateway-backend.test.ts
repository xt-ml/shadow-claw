import { jest } from "@jest/globals";
import { NO_SUCH_NAME, StreamMux } from "../utils/stream-mux.js";
import { createUnkernelGatewayBackend } from "./unkernel-gateway-backend.js";

class FakeWebSocket {
  binaryType = "blob";
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  peerMux!: StreamMux;

  constructor(_url: string) {
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }

  send(data: Uint8Array) {
    this.peerMux.receive(data);
  }

  deliver(data: Uint8Array) {
    const ab = data.buffer.slice(
      data.byteOffset,
      data.byteOffset + data.byteLength,
    );
    this.onmessage?.({ data: ab });
  }

  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}

describe("unkernel-gateway-backend", () => {
  it("proxies lookup (with ENOTFOUND), ping, and TCP connect/data/half-close over StreamMux", async () => {
    let lastSocket: FakeWebSocket | null = null;
    const serverMux = new StreamMux({
      dialled: false,
      send: (frame) => lastSocket?.deliver(frame),
      asked: (asked) => {
        const req = asked.to as any;
        if (req.kind === "lookup") {
          if (req.name === "missing.invalid") {
            asked.refuse(NO_SUCH_NAME);
          } else {
            asked.accept(["93.184.216.34"]);
          }
          return;
        }
        if (req.kind === "ping") {
          if (req.address === "93.184.216.34") {
            asked.accept({ ok: true }).reset();
          } else {
            asked.refuse("no reply");
          }
          return;
        }
        if (req.kind === "tcp") {
          const stream = asked.accept({ ok: true });
          stream.listen({
            data: (bytes) => {
              stream.write(bytes);
              stream.consumed(bytes.length);
            },
            end: () => stream.end(),
            drain: () => {},
            close: () => {},
          });
        }
      },
    });

    const WebSocketImpl = jest.fn((url: string) => {
      const ws = new FakeWebSocket(url);
      ws.peerMux = serverMux;
      lastSocket = ws;
      return ws;
    }) as unknown as typeof WebSocket;

    const backend = createUnkernelGatewayBackend(
      "ws://localhost:8888/ws/gateway",
      {
        WebSocketImpl,
      },
    );

    await expect(backend.lookup("example.com")).resolves.toEqual([
      "93.184.216.34",
    ]);
    await expect(backend.lookup("missing.invalid")).rejects.toMatchObject({
      code: "ENOTFOUND",
    });

    await expect(backend.ping?.("93.184.216.34", 1000)).resolves.toBe(true);
    await expect(backend.ping?.("192.0.2.1", 1000)).resolves.toBe(false);

    const received: Uint8Array[] = [];
    let connected = false;
    let ended = false;
    let closedErr: Error | null | undefined;

    await new Promise<void>((resolve) => {
      const conn = backend.connect(
        { host: "93.184.216.34", port: 80 },
        {
          onConnect: () => {
            connected = true;
          },
          onData: (data) => received.push(data),
          onEnd: () => {
            ended = true;
          },
          onDrain: () => {},
          onClose: (err) => {
            closedErr = err;
            resolve();
          },
        },
      );
      conn.write(new TextEncoder().encode("GET / HTTP/1.0\r\n\r\n"));
      conn.end();
    });

    expect(connected).toBe(true);
    expect(ended).toBe(true);
    expect(closedErr).toBeNull();
    expect(new TextDecoder().decode(Buffer.concat(received))).toBe(
      "GET / HTTP/1.0\r\n\r\n",
    );

    backend.close?.();
  });
});

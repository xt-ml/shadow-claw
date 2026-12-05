import {
  STREAM_MUX_WINDOW,
  StreamMux,
  StreamMuxRefusedError,
} from "./stream-mux.js";

function createMuxPair() {
  let client!: StreamMux;
  let server!: StreamMux;
  const serverAsked: Array<
    Parameters<ConstructorParameters<typeof StreamMux>[0]["asked"]>[0]
  > = [];

  client = new StreamMux({
    dialled: true,
    send: (msg) => server.receive(msg),
    asked: (asked) => asked.refuse("unexpected"),
  });

  server = new StreamMux({
    dialled: false,
    send: (msg) => client.receive(msg),
    asked: (asked) => {
      serverAsked.push(asked);
    },
  });

  return { client, server, serverAsked };
}

describe("StreamMux", () => {
  it("supports bidirectional data, half-close, and clean termination", async () => {
    const { client, serverAsked } = createMuxPair();

    const openPromise = client.open({ kind: "tcp", host: "1.2.3.4", port: 80 });
    expect(serverAsked).toHaveLength(1);
    expect(serverAsked[0]!.to).toEqual({
      kind: "tcp",
      host: "1.2.3.4",
      port: 80,
    });

    const serverStream = serverAsked[0]!.accept({ ok: true });
    const clientStream = await openPromise;
    expect(clientStream.answer).toEqual({ ok: true });

    const serverData: Uint8Array[] = [];
    let serverEnded = false;
    let serverClosed: Error | null | undefined;
    serverStream.listen({
      data: (b) => {
        serverData.push(b);
        serverStream.consumed(b.length);
      },
      end: () => {
        serverEnded = true;
        serverStream.write(new TextEncoder().encode("pong"));
        serverStream.end();
      },
      drain: () => {},
      close: (err) => {
        serverClosed = err;
      },
    });

    const clientData: Uint8Array[] = [];
    let clientEnded = false;
    let clientClosed: Error | null | undefined;
    clientStream.listen({
      data: (b) => {
        clientData.push(b);
        clientStream.consumed(b.length);
      },
      end: () => {
        clientEnded = true;
      },
      drain: () => {},
      close: (err) => {
        clientClosed = err;
      },
    });

    clientStream.write(new TextEncoder().encode("ping"));
    clientStream.end();

    expect(new TextDecoder().decode(Buffer.concat(serverData))).toBe("ping");
    expect(serverEnded).toBe(true);
    expect(new TextDecoder().decode(Buffer.concat(clientData))).toBe("pong");
    expect(clientEnded).toBe(true);
    expect(serverClosed).toBeNull();
    expect(clientClosed).toBeNull();
  });

  it("handles flow-control window exhaustion and CREDIT replenishment", async () => {
    const { client, serverAsked } = createMuxPair();
    const openPromise = client.open({ kind: "tcp", host: "1.2.3.4", port: 80 });
    const serverStream = serverAsked[0]!.accept();
    const clientStream = await openPromise;

    const received: Uint8Array[] = [];
    serverStream.listen({
      data: (b) => received.push(b),
      end: () => {},
      drain: () => {},
      close: () => {},
    });

    const oversized = new Uint8Array(STREAM_MUX_WINDOW + 1024);
    oversized.fill(7);
    clientStream.write(oversized);

    expect(received.reduce((sum, c) => sum + c.length, 0)).toBe(
      STREAM_MUX_WINDOW,
    );
    expect(clientStream.buffered).toBe(1024);

    serverStream.consumed(STREAM_MUX_WINDOW);
    expect(received.reduce((sum, c) => sum + c.length, 0)).toBe(
      STREAM_MUX_WINDOW + 1024,
    );
    expect(clientStream.buffered).toBe(0);
  });

  it("rejects with StreamMuxRefusedError when refused", async () => {
    const { client, serverAsked } = createMuxPair();
    const openPromise = client.open({ kind: "lookup", name: "bad.invalid" });
    serverAsked[0]!.refuse("ENOTFOUND");

    await expect(openPromise).rejects.toBeInstanceOf(StreamMuxRefusedError);
    await expect(openPromise).rejects.toThrow("ENOTFOUND");
  });

  it("supports aborting before OPENED and rejecting pending opens on close", async () => {
    const { client, server } = createMuxPair();
    const ac = new AbortController();
    const aborted = client.open(
      { kind: "ping", address: "1.1.1.1" },
      ac.signal,
    );
    ac.abort(new Error("cancelled"));
    await expect(aborted).rejects.toThrow("cancelled");

    const pending = client.open({ kind: "tcp", host: "1.1.1.1", port: 443 });
    client.close();
    server.close();
    await expect(pending).rejects.toThrow(/closed/);
  });
});

import { jest } from "@jest/globals";
import {
  DEFAULT_X11_VSOCK_PORT,
  attachUnkernelX11Bridge,
  type UnkernelVsockConnection,
  type UnkernelVsockHost,
  type UnkernelVsockListener,
  type VMX11ConnectionMeta,
} from "./unkernel-x11-bridge.js";

function createFakePortPair() {
  let onMsg1: ((ev: { data: any }) => void) | null = null;
  let onMsg2: ((ev: { data: any }) => void) | null = null;
  const closed = { port1: false, port2: false };
  const transferred: unknown[][] = [];

  const port1 = {
    set onmessage(fn: ((ev: { data: any }) => void) | null) {
      onMsg1 = fn;
    },
    get onmessage() {
      return onMsg1;
    },
    postMessage(data: unknown, transfer?: Transferable[]) {
      if (closed.port1) return;
      if (transfer) transferred.push(transfer);
      queueMicrotask(() => {
        if (!closed.port2) onMsg2?.({ data });
      });
    },
    start: jest.fn(),
    close: jest.fn(() => {
      closed.port1 = true;
    }),
  } as unknown as MessagePort;

  const port2 = {
    set onmessage(fn: ((ev: { data: any }) => void) | null) {
      onMsg2 = fn;
    },
    get onmessage() {
      return onMsg2;
    },
    postMessage(data: unknown, transfer?: Transferable[]) {
      if (closed.port2) return;
      if (transfer) transferred.push(transfer);
      queueMicrotask(() => {
        if (!closed.port1) onMsg1?.({ data });
      });
    },
    start: jest.fn(),
    close: jest.fn(() => {
      closed.port2 = true;
    }),
  } as unknown as MessagePort;

  return { port1, port2, closed, transferred };
}

function createFakeVsockConnection(options?: {
  onWrite?: (chunk: Uint8Array) => void | Promise<void>;
  writeError?: Error;
  readError?: Error;
}): {
  conn: UnkernelVsockConnection;
  pushFromGuest: (chunk: Uint8Array) => void;
  closeGuestReadable: () => void;
  writtenToGuest: Uint8Array[];
  closeSpy: jest.Mock;
} {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const readable = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      if (options?.readError) {
        c.error(options.readError);
      }
    },
  });

  const writtenToGuest: Uint8Array[] = [];
  const writable = new WritableStream<Uint8Array>({
    async write(chunk) {
      if (options?.writeError) {
        throw options.writeError;
      }
      writtenToGuest.push(new Uint8Array(chunk));
      await options?.onWrite?.(chunk);
    },
  });

  const closeSpy = jest.fn();
  const conn: UnkernelVsockConnection = {
    readable,
    writable,
    close: closeSpy,
  };

  return {
    conn,
    pushFromGuest: (chunk) => controller.enqueue(chunk),
    closeGuestReadable: () => controller.close(),
    writtenToGuest,
    closeSpy,
  };
}

function createFakeVsockHost() {
  const queue: Array<UnkernelVsockConnection | null> = [];
  const waiters: Array<(c: UnkernelVsockConnection | null) => void> = [];
  let listenerClosed = false;
  let listenedPort: number | null = null;

  const listener: UnkernelVsockListener = {
    async accept() {
      if (queue.length > 0) {
        return queue.shift()!;
      }
      if (listenerClosed) {
        return null;
      }
      return new Promise((resolve) => waiters.push(resolve));
    },
    close: jest.fn(() => {
      listenerClosed = true;
      while (waiters.length > 0) {
        waiters.shift()!(null);
      }
    }),
  };

  const vsock: UnkernelVsockHost = {
    listen: jest.fn((port: number) => {
      listenedPort = port;
      return listener;
    }),
  };

  return {
    vsock,
    listener,
    getListenedPort: () => listenedPort,
    emitConnection(conn: UnkernelVsockConnection) {
      const waiter = waiters.shift();
      if (waiter) {
        waiter(conn);
      } else {
        queue.push(conn);
      }
    },
  };
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve();
  }
}

describe("unkernel-x11-bridge", () => {
  it("exports DEFAULT_X11_VSOCK_PORT = 6000 and returns null if kernel.vsock is absent", () => {
    expect(DEFAULT_X11_VSOCK_PORT).toBe(6000);
    const bridge = attachUnkernelX11Bridge({}, jest.fn());
    expect(bridge).toBeNull();
  });

  it("listens on default vsock port 6000 and custom ports, forwarding connections via MessageChannel", async () => {
    const host = createFakeVsockHost();
    const received: Array<{ port: MessagePort; meta: VMX11ConnectionMeta }> =
      [];
    const pairs: ReturnType<typeof createFakePortPair>[] = [];

    const bridge = attachUnkernelX11Bridge(
      { vsock: host.vsock },
      (port, meta) => {
        received.push({ port, meta });
      },
      {
        port: 6001,
        createMessageChannel: () => {
          const p = createFakePortPair();
          pairs.push(p);
          return { port1: p.port1, port2: p.port2 };
        },
      },
    );

    expect(bridge).not.toBeNull();
    expect(host.getListenedPort()).toBe(6001);

    const fakeConn = createFakeVsockConnection();
    host.emitConnection(fakeConn.conn);
    await flushMicrotasks();

    expect(received).toHaveLength(1);
    expect(received[0].port).toBe(pairs[0].port2);
    expect(received[0].meta).toEqual({
      connectionId: expect.any(String),
      display: 0,
      vsockPort: 6001,
    });

    await bridge!.dispose();
  });

  it("slices pooled Uint8Array chunks before transferring to port and writes port messages to vsock", async () => {
    const host = createFakeVsockHost();
    const pairs: ReturnType<typeof createFakePortPair>[] = [];
    const receivedOnPort2: any[] = [];

    const bridge = attachUnkernelX11Bridge(
      { vsock: host.vsock },
      (port) => {
        port.onmessage = (ev) => receivedOnPort2.push(ev.data);
      },
      {
        createMessageChannel: () => {
          const p = createFakePortPair();
          pairs.push(p);
          return { port1: p.port1, port2: p.port2 };
        },
      },
    );

    const fakeConn = createFakeVsockConnection();
    host.emitConnection(fakeConn.conn);
    await flushMicrotasks();

    // Create a shared backing buffer and pass a small subarray view
    const shared = new Uint8Array([99, 99, 1, 2, 3, 4, 88, 88]);
    const view = shared.subarray(2, 6);
    fakeConn.pushFromGuest(view);
    await flushMicrotasks(10);

    expect(receivedOnPort2).toHaveLength(1);
    expect(receivedOnPort2[0].type).toBe("x11-data");
    expect(receivedOnPort2[0].data).toBeInstanceOf(ArrayBuffer);
    expect(Array.from(new Uint8Array(receivedOnPort2[0].data))).toEqual([
      1, 2, 3, 4,
    ]);
    // Original shared buffer must remain intact (sliced copy transferred)
    expect(shared.byteLength).toBe(8);
    expect(pairs[0].transferred).toHaveLength(1);
    expect(pairs[0].transferred[0][0]).toBe(receivedOnPort2[0].data);

    // Now send data from port2 -> port1 -> vsock writable
    const replyBuf = new Uint8Array([10, 20, 30]).buffer;
    pairs[0].port2.postMessage({ type: "x11-data", data: replyBuf }, [
      replyBuf,
    ]);
    await flushMicrotasks(10);

    expect(fakeConn.writtenToGuest).toHaveLength(1);
    expect(Array.from(fakeConn.writtenToGuest[0])).toEqual([10, 20, 30]);

    await bridge!.dispose();
  });

  it("sends x11-end on guest EOF and closes vsock connection on port x11-end", async () => {
    const host = createFakeVsockHost();
    const pairs: ReturnType<typeof createFakePortPair>[] = [];
    const receivedOnPort2: any[] = [];

    const bridge = attachUnkernelX11Bridge(
      { vsock: host.vsock },
      (port) => {
        port.onmessage = (ev) => receivedOnPort2.push(ev.data);
      },
      {
        createMessageChannel: () => {
          const p = createFakePortPair();
          pairs.push(p);
          return { port1: p.port1, port2: p.port2 };
        },
      },
    );

    const conn1 = createFakeVsockConnection();
    host.emitConnection(conn1.conn);
    await flushMicrotasks();

    conn1.closeGuestReadable();
    await flushMicrotasks(10);

    expect(receivedOnPort2).toContainEqual({ type: "x11-end" });
    expect(pairs[0].port1.close).toHaveBeenCalled();

    const conn2 = createFakeVsockConnection();
    host.emitConnection(conn2.conn);
    await flushMicrotasks();

    pairs[1].port2.postMessage({ type: "x11-end" });
    await flushMicrotasks(10);

    expect(conn2.closeSpy).toHaveBeenCalled();

    await bridge!.dispose();
  });

  it("handles stream read/write errors gracefully and dispose() is idempotent", async () => {
    const host = createFakeVsockHost();
    const pairs: ReturnType<typeof createFakePortPair>[] = [];
    const receivedOnPort2: any[] = [];

    const bridge = attachUnkernelX11Bridge(
      { vsock: host.vsock },
      (port) => {
        port.onmessage = (ev) => receivedOnPort2.push(ev.data);
      },
      {
        createMessageChannel: () => {
          const p = createFakePortPair();
          pairs.push(p);
          return { port1: p.port1, port2: p.port2 };
        },
      },
    );

    const brokenConn = createFakeVsockConnection({
      readError: new Error("vsock reset"),
      writeError: new Error("write broken"),
    });
    host.emitConnection(brokenConn.conn);
    await flushMicrotasks(10);

    expect(receivedOnPort2).toContainEqual({ type: "x11-end" });

    // Posting after read failure or write failure must not throw
    pairs[0].port2.postMessage({
      type: "x11-data",
      data: new Uint8Array([1]).buffer,
    });
    await flushMicrotasks(10);

    await bridge!.dispose();
    await bridge!.dispose();
    expect(host.listener.close).toHaveBeenCalledTimes(1);
  });

  it("coalesces multiple queued outbound x11-data writes into a single concatenated write and preserves x11-end ordering", async () => {
    const host = createFakeVsockHost();
    const pairs: ReturnType<typeof createFakePortPair>[] = [];
    let releaseFirstWrite!: () => void;
    let writeCount = 0;

    const bridge = attachUnkernelX11Bridge({ vsock: host.vsock }, () => {}, {
      createMessageChannel: () => {
        const p = createFakePortPair();
        pairs.push(p);
        return { port1: p.port1, port2: p.port2 };
      },
    });

    const conn = createFakeVsockConnection({
      onWrite: async () => {
        writeCount += 1;
        if (writeCount === 1) {
          await new Promise<void>((resolve) => {
            releaseFirstWrite = resolve;
          });
        }
      },
    });
    host.emitConnection(conn.conn);
    await flushMicrotasks();

    // First write starts and blocks; next 3 messages queue while in flight
    const p1 = new Uint8Array([1, 2]).buffer;
    const p2 = new Uint8Array([3, 4]).buffer;
    const p3 = new Uint8Array([5]).buffer;
    const p4 = new Uint8Array([6, 7, 8]).buffer;
    pairs[0].port2.postMessage({ type: "x11-data", data: p1 }, [p1]);
    await flushMicrotasks(4);
    pairs[0].port2.postMessage({ type: "x11-data", data: p2 }, [p2]);
    pairs[0].port2.postMessage({ type: "x11-data", data: p3 }, [p3]);
    pairs[0].port2.postMessage({ type: "x11-data", data: p4 }, [p4]);
    pairs[0].port2.postMessage({ type: "x11-end" });
    await flushMicrotasks(8);

    // Must not have closed the vsock connection before queued writes flush
    expect(conn.closeSpy).not.toHaveBeenCalled();

    releaseFirstWrite();
    await flushMicrotasks(20);

    // 1st write = [1,2], 2nd write = concatenated [3,4,5,6,7,8]
    expect(conn.writtenToGuest).toHaveLength(2);
    expect(Array.from(conn.writtenToGuest[0]!)).toEqual([1, 2]);
    expect(Array.from(conn.writtenToGuest[1]!)).toEqual([3, 4, 5, 6, 7, 8]);
    expect(conn.closeSpy).toHaveBeenCalledTimes(1);

    await bridge!.dispose();
  });
});

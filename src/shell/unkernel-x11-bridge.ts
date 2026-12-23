// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

export const DEFAULT_X11_VSOCK_PORT = 6000;

export interface UnkernelVsockConnection {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  close(): void;
  reset?(): void;
}

export interface UnkernelVsockListener {
  accept(): Promise<UnkernelVsockConnection | null>;
  close(): void;
}

export interface UnkernelVsockHost {
  listen(port: number): UnkernelVsockListener;
}

export interface VMX11ConnectionMeta {
  connectionId: string;
  display: number;
  vsockPort: number;
}

export interface UnkernelX11BridgeOptions {
  port?: number;
  display?: number;
  createMessageChannel?: () => { port1: MessagePort; port2: MessagePort };
}

export interface UnkernelX11BridgeHandle {
  readonly port: number;
  dispose(): Promise<void>;
}

function toArrayBufferSlice(chunk: Uint8Array): ArrayBuffer {
  const buf = chunk.buffer;
  if (buf instanceof ArrayBuffer) {
    return buf.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength);
  }
  const copy = new Uint8Array(chunk.byteLength);
  copy.set(chunk);
  return copy.buffer;
}

function normalizeInboundBytes(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

/**
 * Bridges guest AF_VSOCK X11 connections from an Unkernel kernel instance to
 * main-thread MessagePorts compatible with node-x11's MessagePortStream.
 */
export function attachUnkernelX11Bridge(
  kernel: { vsock?: UnkernelVsockHost },
  onConnection: (port: MessagePort, meta: VMX11ConnectionMeta) => void,
  options: UnkernelX11BridgeOptions = {},
): UnkernelX11BridgeHandle | null {
  if (!kernel?.vsock || typeof kernel.vsock.listen !== "function") {
    return null;
  }

  const vsockPort = options.port ?? DEFAULT_X11_VSOCK_PORT;
  const display = options.display ?? 0;
  const createChannel =
    options.createMessageChannel ?? (() => new MessageChannel());

  const listener = kernel.vsock.listen(vsockPort);
  let disposed = false;
  let nextConnSeq = 1;
  const activeCleanups = new Set<() => void>();

  const handleConnection = (conn: UnkernelVsockConnection): void => {
    if (disposed) {
      try {
        conn.close();
      } catch {
        /* ignore close errors */
      }
      return;
    }

    const { port1, port2 } = createChannel();
    const connectionId = `x11-${vsockPort}-${nextConnSeq++}`;
    let closed = false;
    let endRequested = false;
    let flushing = false;
    const pendingWrites: Uint8Array[] = [];
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let writer: WritableStreamDefaultWriter<Uint8Array> | null = null;

    const cleanup = (notifyPortEnd: boolean) => {
      if (closed) {
        return;
      }
      closed = true;
      pendingWrites.length = 0;
      activeCleanups.delete(disposeConn);

      if (notifyPortEnd) {
        try {
          port1.postMessage({ type: "x11-end" });
        } catch {
          /* ignore postMessage errors on closed port */
        }
      }

      try {
        port1.onmessage = null;
        port1.close?.();
      } catch {
        /* ignore port close errors */
      }

      try {
        reader?.cancel().catch(() => {});
      } catch {
        /* ignore reader cancel errors */
      }
      try {
        reader?.releaseLock();
      } catch {
        /* ignore release errors */
      }

      try {
        writer?.close().catch(() => {});
      } catch {
        /* ignore writer close errors */
      }
      try {
        writer?.releaseLock();
      } catch {
        /* ignore release errors */
      }

      try {
        conn.close();
      } catch {
        /* ignore vsock close errors */
      }
    };

    const flushWrites = () => {
      if (flushing || closed || !writer) {
        return;
      }
      flushing = true;
      const activeWriter = writer;
      void (async () => {
        try {
          while (!closed && pendingWrites.length > 0) {
            let chunk: Uint8Array;
            if (pendingWrites.length === 1) {
              chunk = pendingWrites.shift()!;
            } else {
              let total = 0;
              for (const part of pendingWrites) {
                total += part.byteLength;
              }
              chunk = new Uint8Array(total);
              let off = 0;
              while (pendingWrites.length > 0) {
                const part = pendingWrites.shift()!;
                chunk.set(part, off);
                off += part.byteLength;
              }
            }
            await activeWriter.write(chunk);
          }
          if (!closed && endRequested) {
            cleanup(false);
          }
        } catch {
          cleanup(true);
        } finally {
          flushing = false;
        }
      })();
    };

    const disposeConn = () => cleanup(true);
    activeCleanups.add(disposeConn);

    try {
      writer = conn.writable.getWriter();
    } catch {
      cleanup(true);
      return;
    }

    port1.onmessage = (ev: MessageEvent) => {
      const msg = ev?.data;
      if (!msg || closed) {
        return;
      }
      if (msg.type === "x11-end") {
        endRequested = true;
        if (!flushing && pendingWrites.length === 0) {
          cleanup(false);
        }
        return;
      }
      if (msg.type === "x11-data") {
        const bytes = normalizeInboundBytes(msg.data);
        if (!bytes || bytes.byteLength === 0 || !writer) {
          return;
        }
        pendingWrites.push(bytes.slice());
        flushWrites();
      }
    };
    port1.start?.();

    try {
      onConnection(port2, { connectionId, display, vsockPort });
    } catch {
      cleanup(true);
      return;
    }

    // Pump guest -> browser MessagePort
    void (async () => {
      try {
        reader = conn.readable.getReader();
        while (!closed && !disposed) {
          const { value, done } = await reader.read();
          if (done) {
            break;
          }
          if (value && value.byteLength > 0) {
            const ab = toArrayBufferSlice(value);
            port1.postMessage({ type: "x11-data", data: ab }, [ab]);
          }
        }
      } catch {
        /* connection aborted or reset */
      } finally {
        cleanup(true);
      }
    })();
  };

  let resolveDisposeSignal: (() => void) | null = null;
  const disposeSignal = new Promise<null>((resolve) => {
    resolveDisposeSignal = () => resolve(null);
  });

  const acceptLoopPromise = (async () => {
    try {
      while (!disposed) {
        const conn = await Promise.race([listener.accept(), disposeSignal]);
        if (!conn || disposed) {
          if (conn) {
            try {
              conn.close();
            } catch {
              /* ignore */
            }
          }
          break;
        }
        handleConnection(conn);
      }
    } catch {
      /* listener closed or errored */
    }
  })();

  return {
    port: vsockPort,
    async dispose(): Promise<void> {
      if (disposed) {
        return;
      }
      disposed = true;
      resolveDisposeSignal?.();
      try {
        listener.close();
      } catch {
        /* ignore listener close errors */
      }
      for (const cleanup of [...activeCleanups]) {
        cleanup();
      }
      activeCleanups.clear();
      await acceptLoopPromise.catch(() => {});
    },
  };
}

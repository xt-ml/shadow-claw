// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import {
  NO_SUCH_NAME,
  StreamMux,
  StreamMuxRefusedError,
  type MuxStream,
} from "../utils/stream-mux.js";

export interface UnkernelNetConnectionEvents {
  onConnect(): void;
  onData(data: Uint8Array): void;
  onEnd(): void;
  onDrain(): void;
  onClose(error: Error | null): void;
}

export interface UnkernelNetConnection {
  write(data: Uint8Array): void;
  end(): void;
  destroy(): void;
  pause(): void;
  resume(): void;
  readonly buffered: number;
}

export interface UnkernelNetBackend {
  connect(
    addr: { host: string; port: number },
    ev: UnkernelNetConnectionEvents,
  ): UnkernelNetConnection;
  lookup(name: string): Promise<string[]>;
  ping?(host: string, timeoutMs: number): Promise<boolean>;
  close?(): void;
}

export interface GatewayBackendOptions {
  log?: (msg: string) => void;
  WebSocketImpl?: typeof WebSocket;
}

const RETRY_MS = 5_000;
const HANDSHAKE_TIMEOUT_MS = 10_000;

class GatewayTcpConnection implements UnkernelNetConnection {
  readonly #abort = new AbortController();
  readonly #ev: UnkernelNetConnectionEvents;
  #early: Uint8Array[] = [];
  #earlyBytes = 0;
  #ended = false;
  #stream: MuxStream | undefined;
  #paused = false;
  #held: Uint8Array[] = [];
  #heldEnd = false;
  #closed: { readonly error: Error | null } | undefined;
  #over = false;

  constructor(
    muxPromise: Promise<StreamMux>,
    to: { host: string; port: number },
    ev: UnkernelNetConnectionEvents,
  ) {
    this.#ev = ev;
    muxPromise
      .then((mux) => mux.open({ kind: "tcp", ...to }, this.#abort.signal))
      .then(
        (stream) => this.#opened(stream),
        (err: unknown) =>
          this.#finish(err instanceof Error ? err : new Error(String(err))),
      );
  }

  #opened(stream: MuxStream): void {
    if (this.#over) {
      stream.reset();
      return;
    }
    this.#stream = stream;
    this.#ev.onConnect();

    stream.listen({
      data: (bytes) => {
        this.#held.push(bytes);
        this.#deliver();
      },
      end: () => {
        this.#heldEnd = true;
        this.#deliver();
      },
      drain: () => {
        this.#ev.onDrain();
      },
      close: (error) => {
        this.#closed = { error };
        if (error) {
          this.#finish(error);
        } else {
          this.#deliver();
        }
      },
    });

    for (const chunk of this.#early.splice(0)) {
      stream.write(chunk);
    }
    const drained = this.#earlyBytes;
    this.#earlyBytes = 0;
    if (this.#ended) {
      stream.end();
    }
    if (drained > 0) {
      this.#ev.onDrain();
    }
  }

  #deliver(): void {
    while (!this.#paused && !this.#over) {
      const chunk = this.#held.shift();
      if (!chunk) {
        break;
      }
      this.#ev.onData(chunk);
      this.#stream?.consumed(chunk.length);
    }
    if (this.#paused || this.#over || this.#held.length > 0) {
      return;
    }
    if (this.#heldEnd) {
      this.#heldEnd = false;
      this.#ev.onEnd();
    }
    if (this.#closed) {
      this.#finish(this.#closed.error);
    }
  }

  #finish(error: Error | null): void {
    if (this.#over) {
      return;
    }
    this.#over = true;
    this.#early = [];
    this.#held = [];
    this.#ev.onClose(error);
  }

  write(data: Uint8Array): void {
    if (this.#over || this.#ended) {
      return;
    }
    if (this.#stream) {
      this.#stream.write(data);
      return;
    }
    this.#early.push(data.slice());
    this.#earlyBytes += data.length;
  }

  end(): void {
    this.#ended = true;
    this.#stream?.end();
  }

  destroy(): void {
    if (this.#over) {
      return;
    }
    this.#over = true;
    this.#early = [];
    this.#held = [];
    this.#abort.abort(new Error("The guest closed the connection."));
    this.#stream?.reset();
  }

  pause(): void {
    this.#paused = true;
  }

  resume(): void {
    this.#paused = false;
    this.#deliver();
  }

  get buffered(): number {
    return this.#stream ? this.#stream.buffered : this.#earlyBytes;
  }
}

/**
 * Create an unkernel `NetBackend` backed by ShadowClaw's `/ws/gateway`
 * multiplexed WebSocket bridge (real DNS, connect ACK, half-close, and ping).
 */
export function createUnkernelGatewayBackend(
  url: string,
  opts: GatewayBackendOptions = {},
): UnkernelNetBackend {
  const WsCtor = opts.WebSocketImpl ?? globalThis.WebSocket;
  const log = opts.log ?? (() => {});

  let ws: WebSocket | null = null;
  let mux: StreamMux | null = null;
  let readyPromise: Promise<StreamMux> | null = null;
  let failedAt = -Infinity;
  let closedByCaller = false;
  let warned = false;

  const ensureMux = (): Promise<StreamMux> => {
    if (closedByCaller) {
      return Promise.reject(new Error("Gateway backend is closed"));
    }
    if (mux && ws && ws.readyState === 1) {
      return Promise.resolve(mux);
    }
    if (readyPromise) {
      return readyPromise;
    }
    if (performance.now() - failedAt < RETRY_MS) {
      return Promise.reject(new Error("Gateway server unavailable"));
    }

    readyPromise = new Promise<StreamMux>((resolve, reject) => {
      let settled = false;
      let socket: WebSocket;
      try {
        socket = new WsCtor(url);
      } catch (err) {
        failedAt = performance.now();
        readyPromise = null;
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      socket.binaryType = "arraybuffer";
      const channelMux = new StreamMux({
        dialled: true,
        send: (frame) => {
          if (socket.readyState === 1) {
            socket.send(frame);
          }
        },
        asked: (asked) => asked.refuse("Inbound streams are unsupported"),
      });

      const timer = setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        failedAt = performance.now();
        readyPromise = null;
        try {
          socket.close();
        } catch {
          /* ignore */
        }
        channelMux.close();
        if (!warned) {
          log(`[net] gateway ${url} handshake timed out`);
          warned = true;
        }
        reject(new Error("Gateway server unavailable"));
      }, HANDSHAKE_TIMEOUT_MS);

      socket.onopen = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        ws = socket;
        mux = channelMux;
        warned = false;
        resolve(channelMux);
      };

      socket.onmessage = (event: MessageEvent) => {
        if (event.data instanceof ArrayBuffer) {
          channelMux.receive(new Uint8Array(event.data));
        } else if (ArrayBuffer.isView(event.data)) {
          channelMux.receive(
            new Uint8Array(
              event.data.buffer,
              event.data.byteOffset,
              event.data.byteLength,
            ),
          );
        }
      };

      socket.onerror = () => {
        /* handled by onclose */
      };

      socket.onclose = () => {
        clearTimeout(timer);
        if (ws === socket) {
          ws = null;
        }
        if (mux === channelMux) {
          mux = null;
        }
        if (readyPromise) {
          readyPromise = null;
        }
        channelMux.close();
        if (!settled) {
          settled = true;
          failedAt = performance.now();
          if (!warned) {
            log(`[net] gateway ${url} unavailable; guest network offline`);
            warned = true;
          }
          reject(new Error("Gateway server unavailable"));
        }
      };
    });

    return readyPromise;
  };

  return {
    connect(to, ev) {
      return new GatewayTcpConnection(ensureMux(), to, ev);
    },

    async lookup(name: string): Promise<string[]> {
      const activeMux = await ensureMux();
      try {
        const stream = await activeMux.open({ kind: "lookup", name });
        stream.reset();
        return Array.isArray(stream.answer) ? (stream.answer as string[]) : [];
      } catch (err) {
        if (
          err instanceof StreamMuxRefusedError &&
          err.message === NO_SUCH_NAME
        ) {
          throw Object.assign(new Error(NO_SUCH_NAME), { code: "ENOTFOUND" });
        }
        throw err;
      }
    },

    async ping(host: string, timeoutMs: number): Promise<boolean> {
      const activeMux = await ensureMux();
      const ac = new AbortController();
      const timer =
        timeoutMs > 0
          ? setTimeout(() => ac.abort(new Error("Ping timeout")), timeoutMs)
          : null;
      try {
        const stream = await activeMux.open(
          { kind: "ping", address: host },
          ac.signal,
        );
        stream.reset();
        return true;
      } catch {
        return false;
      } finally {
        if (timer) {
          clearTimeout(timer);
        }
      }
    },

    close() {
      closedByCaller = true;
      readyPromise = null;
      mux?.close();
      mux = null;
      try {
        ws?.close();
      } catch {
        /* ignore close errors */
      }
      ws = null;
    },
  };
}

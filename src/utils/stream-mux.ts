// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

/**
 * Lightweight multiplexed byte-stream framing protocol over a single binary
 * message channel, with per-stream flow control and TCP-style half-close.
 *
 * Wire format: `[type: u8][streamId: u32 LE][payload: bytes]`.
 */

const MUX_OPEN = 1;
const MUX_OPENED = 2;
const MUX_REFUSED = 3;
const MUX_DATA = 4;
const MUX_CREDIT = 5;
const MUX_END = 6;
const MUX_RESET = 7;

const MUX_HEAD_BYTES = 5;

/** Default per-stream receive window (bytes) before backpressure pauses reads. */
export const STREAM_MUX_WINDOW = 512 * 1024;
/** Max payload bytes per DATA frame. */
export const STREAM_MUX_CHUNK = 64 * 1024;
/** Canonical refusal code for failed DNS lookups. */
export const NO_SUCH_NAME = "ENOTFOUND";

export type GatewayStreamRequest =
  | { kind: "tcp"; host: string; port: number }
  | { kind: "lookup"; name: string }
  | { kind: "ping"; address: string };

export class StreamMuxRefusedError extends Error {
  override readonly name = "StreamMuxRefusedError";
}

export interface MuxStreamEvents {
  /** Bytes from the far end. Call `consumed(n)` once processed to grant credit. */
  data(bytes: Uint8Array): void;
  /** Far end half-closed (no more data). */
  end(): void;
  /** Outbound buffer drained below prior level. */
  drain(): void;
  /** Terminal event; `error` is null when both sides closed cleanly. */
  close(error: Error | null): void;
}

export interface MuxStream {
  readonly answer: unknown;
  readonly buffered: number;
  listen(events: MuxStreamEvents): void;
  write(bytes: Uint8Array): void;
  end(): void;
  reset(): void;
  consumed(bytes: number): void;
}

export interface MuxAsked {
  readonly to: unknown;
  accept(answer?: unknown): MuxStream;
  refuse(reason: string): void;
}

export interface MuxOptions {
  readonly dialled: boolean;
  send(message: Uint8Array<ArrayBuffer>): void;
  asked(asked: MuxAsked): void;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const EMPTY_BYTES = new Uint8Array(0);

function encodeFrame(
  type: number,
  id: number,
  payload: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(MUX_HEAD_BYTES + payload.length);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, id, true);
  out.set(payload, MUX_HEAD_BYTES);
  return out;
}

function encodeJson(value: unknown): Uint8Array {
  return textEncoder.encode(JSON.stringify(value ?? null));
}

class MuxStreamImpl implements MuxStream {
  answer: unknown = null;
  readonly #post: (type: number, payload?: Uint8Array) => void;
  readonly #onDone: () => void;
  #events: MuxStreamEvents | undefined;
  #early: Array<(events: MuxStreamEvents) => void> = [];
  #out: Uint8Array[] = [];
  #buffered = 0;
  #credit = STREAM_MUX_WINDOW;
  #unsaid = 0;
  #ending = false;
  #ended = false;
  #farEnded = false;
  #over = false;

  constructor(
    post: (type: number, payload?: Uint8Array) => void,
    onDone: () => void,
  ) {
    this.#post = post;
    this.#onDone = onDone;
  }

  get buffered(): number {
    return this.#buffered;
  }

  listen(events: MuxStreamEvents): void {
    this.#events = events;
    for (const fire of this.#early.splice(0)) {
      fire(events);
    }
  }

  #fire(event: (events: MuxStreamEvents) => void): void {
    if (this.#events) {
      event(this.#events);
    } else {
      this.#early.push(event);
    }
  }

  write(bytes: Uint8Array): void {
    if (this.#over || this.#ending || bytes.length === 0) {
      return;
    }
    this.#out.push(bytes.slice());
    this.#buffered += bytes.length;
    this.#pump();
  }

  end(): void {
    if (this.#over || this.#ending) {
      return;
    }
    this.#ending = true;
    this.#pump();
  }

  reset(): void {
    if (this.#over) {
      return;
    }
    this.#post(MUX_RESET);
    this.#finish();
  }

  consumed(bytes: number): void {
    if (this.#over || this.#farEnded || bytes <= 0) {
      return;
    }
    this.#unsaid += bytes;
    if (this.#unsaid < STREAM_MUX_WINDOW / 4) {
      return;
    }
    const payload = new Uint8Array(4);
    new DataView(payload.buffer).setUint32(0, this.#unsaid, true);
    this.#unsaid = 0;
    this.#post(MUX_CREDIT, payload);
  }

  #pump(): void {
    const before = this.#buffered;
    for (
      let next = this.#out[0];
      next && this.#credit > 0;
      next = this.#out[0]
    ) {
      const n = Math.min(next.length, this.#credit, STREAM_MUX_CHUNK);
      this.#post(MUX_DATA, next.subarray(0, n));
      if (n === next.length) {
        this.#out.shift();
      } else {
        this.#out[0] = next.subarray(n);
      }
      this.#credit -= n;
      this.#buffered -= n;
    }

    if (this.#ending && !this.#ended && this.#buffered === 0) {
      this.#ended = true;
      this.#post(MUX_END);
      if (this.#farEnded) {
        this.close(null);
      }
      return;
    }

    if (this.#buffered < before) {
      this.#fire((on) => on.drain());
    }
  }

  receive(type: number, payload: Uint8Array): void {
    if (this.#over) {
      return;
    }
    switch (type) {
      case MUX_DATA: {
        const bytes = payload.slice();
        this.#fire((on) => on.data(bytes));
        return;
      }
      case MUX_CREDIT: {
        if (payload.length < 4) {
          return;
        }
        this.#credit += new DataView(
          payload.buffer,
          payload.byteOffset,
          4,
        ).getUint32(0, true);
        this.#pump();
        return;
      }
      case MUX_END: {
        if (this.#farEnded) {
          return;
        }
        this.#farEnded = true;
        this.#fire((on) => on.end());
        if (this.#ended) {
          this.close(null);
        }
        return;
      }
      case MUX_RESET: {
        this.close(new Error("The far end reset the stream."));
        return;
      }
      default:
        return;
    }
  }

  close(error: Error | null): void {
    if (this.#over) {
      return;
    }
    this.#finish();
    this.#fire((on) => on.close(error));
  }

  #finish(): void {
    this.#over = true;
    this.#out = [];
    this.#buffered = 0;
    this.#onDone();
  }
}

export class StreamMux {
  readonly #options: MuxOptions;
  readonly #streams = new Map<number, MuxStreamImpl>();
  readonly #opening = new Map<
    number,
    { resolve: (stream: MuxStream) => void; reject: (error: Error) => void }
  >();
  #nextId: number;
  #closed = false;

  constructor(options: MuxOptions) {
    this.#options = options;
    this.#nextId = options.dialled ? 1 : 2;
  }

  get activeStreamCount(): number {
    return this.#streams.size + this.#opening.size;
  }

  open(to: unknown, signal?: AbortSignal): Promise<MuxStream> {
    if (this.#closed) {
      return Promise.reject(new Error("The stream mux is closed."));
    }
    if (signal?.aborted) {
      return Promise.reject(
        signal.reason instanceof Error
          ? signal.reason
          : new Error(String(signal.reason || "Aborted")),
      );
    }

    const id = this.#nextId;
    this.#nextId += 2;

    return new Promise<MuxStream>((resolve, reject) => {
      const onAbort = () => {
        if (!this.#opening.delete(id)) {
          return;
        }
        this.#post(id, MUX_RESET);
        reject(
          signal?.reason instanceof Error
            ? signal.reason
            : new Error(String(signal?.reason || "Aborted")),
        );
      };

      const cleanup = () => signal?.removeEventListener("abort", onAbort);
      signal?.addEventListener("abort", onAbort, { once: true });

      this.#opening.set(id, {
        resolve: (stream) => {
          cleanup();
          resolve(stream);
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
      });

      this.#post(id, MUX_OPEN, encodeJson(to));
    });
  }

  receive(bytes: Uint8Array): void {
    if (this.#closed || bytes.length < MUX_HEAD_BYTES) {
      return;
    }
    const type = bytes[0]!;
    const id = new DataView(bytes.buffer, bytes.byteOffset).getUint32(1, true);
    const payload = bytes.subarray(MUX_HEAD_BYTES);

    if (type === MUX_OPEN) {
      this.#handleAsked(id, payload);
    } else if (type === MUX_OPENED) {
      this.#handleOpened(id, payload);
    } else if (type === MUX_REFUSED) {
      const opening = this.#opening.get(id);
      this.#opening.delete(id);
      opening?.reject(new StreamMuxRefusedError(textDecoder.decode(payload)));
    } else {
      this.#streams.get(id)?.receive(type, payload);
    }
  }

  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    const error = new Error("The stream mux closed.");
    for (const opening of this.#opening.values()) {
      opening.reject(error);
    }
    this.#opening.clear();
    for (const stream of [...this.#streams.values()]) {
      stream.close(error);
    }
  }

  #post(id: number, type: number, payload: Uint8Array = EMPTY_BYTES): void {
    if (!this.#closed) {
      this.#options.send(encodeFrame(type, id, payload));
    }
  }

  #addStream(id: number): MuxStreamImpl {
    const stream = new MuxStreamImpl(
      (type, payload) => this.#post(id, type, payload),
      () => {
        this.#streams.delete(id);
      },
    );
    this.#streams.set(id, stream);
    return stream;
  }

  #handleOpened(id: number, payload: Uint8Array): void {
    const opening = this.#opening.get(id);
    if (!opening) {
      return;
    }
    this.#opening.delete(id);

    let answer: unknown;
    try {
      answer = JSON.parse(textDecoder.decode(payload));
    } catch {
      this.#post(id, MUX_RESET);
      opening.reject(new Error("Malformed stream reply."));
      return;
    }

    const stream = this.#addStream(id);
    stream.answer = answer;
    opening.resolve(stream);
  }

  #handleAsked(id: number, payload: Uint8Array): void {
    let to: unknown;
    try {
      to = JSON.parse(textDecoder.decode(payload));
    } catch {
      this.#post(
        id,
        MUX_REFUSED,
        textEncoder.encode("Malformed stream request."),
      );
      return;
    }

    const stream = this.#addStream(id);
    let settled = false;
    this.#options.asked({
      to,
      accept: (answer?: unknown) => {
        if (settled) {
          return stream;
        }
        settled = true;
        stream.answer = answer ?? null;
        this.#post(id, MUX_OPENED, encodeJson(answer));
        return stream;
      },
      refuse: (reason: string) => {
        if (settled) {
          return;
        }
        settled = true;
        this.#streams.delete(id);
        this.#post(id, MUX_REFUSED, textEncoder.encode(reason));
      },
    });
  }
}

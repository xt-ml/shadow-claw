// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

export const SOUND_FORMAT_U8 = 1;
export const SOUND_FORMAT_S16_LE = 2;

export type VmAudioEngine = "unkernel" | "v86";

export type VmAudioStateEvent =
  "open" | "prepare" | "start" | "stop" | "drain" | "close";

export interface VmAudioConnectionMeta {
  connectionId: string;
  engine: VmAudioEngine;
  sampleRate?: number;
}

export type VmAudioPortMessage =
  | {
      type: "audio-state";
      event: VmAudioStateEvent;
      rate?: number;
      channels?: number;
    }
  | {
      type: "audio-capture-state";
      event: VmAudioStateEvent;
      rate?: number;
      channels?: number;
    }
  | {
      type: "audio-pcm";
      data: Float32Array;
      channels: number;
      rate: number;
      seq: number;
    }
  | {
      type: "audio-gain";
      left: number;
      right: number;
    }
  | {
      type: "audio-pcspeaker";
      enabled: boolean;
      frequency?: number;
    }
  | {
      type: "audio-end";
    };

export type VmAudioBackchannelMessage =
  | {
      type: "audio-queued";
      queuedFrames: number;
      sampleRate: number;
    }
  | {
      type: "audio-capture-pcm";
      data: Float32Array<ArrayBuffer>;
      rate: number;
      seq: number;
    };

export type AudioHostState =
  "idle" | "waiting" | "running" | "interrupted" | "unsupported" | "closed";

export type AudioCaptureState =
  | "idle"
  | "asking"
  | "waiting"
  | "running"
  | "denied"
  | "unavailable"
  | "closed";

export interface AudioBusLike {
  readonly name: string;
  getInputNode(): AudioNode | null;
}

export interface AudioHostLike {
  readonly state: { get(): AudioHostState };
  getContext(options?: { create?: boolean }): AudioContext | null;
  getBus(name: string): AudioBusLike;
  markWaiting(): void;
  mayStart(): boolean;
  resume(options?: { create?: boolean }): Promise<void> | void;
  subscribe(listener: (state: AudioHostState) => void): () => void;
}

export interface PcmAudioCaptureOptions {
  constraints?: MediaTrackConstraints | boolean;
  inputNode?: AudioNode | null;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  onChunk?: (data: Float32Array<ArrayBuffer>, rate: number) => void;
  onStateChange?: (state: AudioCaptureState) => void;
  log?: (msg: string) => void;
}

export interface PcmAudioStreamOptions {
  busName?: string;
  holdSeconds?: number;
  log?: (msg: string) => void;
  capture?: Omit<PcmAudioCaptureOptions, "onChunk" | "log">;
}

export interface PcmAudioStreamStats {
  mode: "worklet" | "buffers" | null;
  queuedSeconds: number;
  heldSeconds: number;
  underruns: number;
  dropped: number;
}

const TARGET_QUEUE_SECONDS = 0.06;
const MAX_QUEUE_SECONDS = 0.3;
const DEFAULT_HOLD_SECONDS = 10;
const QUIET_PAUSE_SECONDS = 0.5;
const DEFAULT_SAMPLE_RATE = 48000;
const PC_SPEAKER_GAIN = 0.15;
const CAPTURE_TARGET_SECONDS = 0.05;
const CAPTURE_MAX_SECONDS = 0.2;
const SCRIPT_CAPTURE_BUFFER_SIZE = 2048;

export const PCM_AUDIO_WORKLET_PROCESSOR_NAME = "shadow-claw-pcm";
export const PCM_CAPTURE_WORKLET_PROCESSOR_NAME = "shadow-claw-pcm-capture";

export const PCM_CAPTURE_WORKLET_SOURCE = `
class ShadowClawPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.want = 0;
    this.lastRate = 0;
    this.x = 0;
    this.prev = 0;
    this.batch = null;
    this.n = 0;
    this.mono = new Float32Array(128);
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m && m.t === "rate") {
        const next = typeof m.rate === "number" && m.rate > 0 ? m.rate : 0;
        if (next !== this.lastRate) {
          this.lastRate = next;
          this.x = 0;
          this.prev = 0;
          this.batch = null;
          this.n = 0;
        }
        this.want = next;
      }
    };
  }
  emit(v, rate) {
    const size = Math.max(32, Math.round(rate / 100));
    if (!this.batch || this.batch.length !== size) {
      this.batch = new Float32Array(size);
      this.n = 0;
    }
    this.batch[this.n++] = v;
    if (this.n === size) {
      this.port.postMessage({ d: this.batch, rate }, [this.batch.buffer]);
      this.batch = null;
      this.n = 0;
    }
  }
  process(inputs) {
    const rate = this.want;
    const inp = inputs[0];
    if (!rate || !inp || !inp.length) return true;
    const n = inp[0].length;
    const ch = inp.length;
    const m = this.mono.length === n ? this.mono : (this.mono = new Float32Array(n));
    for (let i = 0; i < n; i++) {
      let v = 0;
      for (let c = 0; c < ch; c++) v += inp[c][i];
      m[i] = v / ch;
    }
    const step = sampleRate / rate;
    let x = this.x;
    for (; x <= n - 1; x += step) {
      const f = Math.floor(x);
      const t = x - f;
      const a = f < 0 ? this.prev : m[f];
      const b = m[f + 1 < n ? f + 1 : n - 1];
      this.emit(f + 1 < n ? a + (b - a) * t : a, rate);
    }
    this.x = x - n;
    this.prev = m[n - 1];
    return true;
  }
}
registerProcessor("${PCM_CAPTURE_WORKLET_PROCESSOR_NAME}", ShadowClawPcmCaptureProcessor);
`;

export const PCM_AUDIO_WORKLET_SOURCE = `
const TARGET = ${TARGET_QUEUE_SECONDS}, MAX = ${MAX_QUEUE_SECONDS};
class ShadowClawPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.q = [];
    this.off = 0;
    this.sec = 0;
    this.avg = TARGET;
    this.playing = false;
    this.ending = false;
    this.underruns = 0;
    this.dropped = 0;
    this.report = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.t === "pcm") {
        const frames = m.d.length / m.ch;
        this.q.push({ d: m.d, ch: m.ch, rate: m.rate, frames, keep: Boolean(m.keep) });
        this.sec += frames / m.rate;
        this.ending = false;
        if (!m.keep && this.sec > MAX) {
          const cut = this.q[0].keep;
          if (cut) this.playing = false;
          while (this.q.length > 1 && (cut ? this.q[0].keep : this.sec > TARGET)) {
            const c = this.q.shift();
            this.sec -= (c.frames - this.off) / c.rate;
            this.off = 0;
            this.dropped++;
          }
        }
      } else if (m.t === "start") {
        this.ending = false;
      } else if (m.t === "end") {
        this.ending = true;
      }
    };
  }
  process(_inputs, outputs) {
    const out = outputs[0];
    const L = out[0];
    const R = out[1] || out[0];
    const n = L.length;
    let i = 0;
    if (!this.playing && this.q.length && (this.sec >= TARGET || this.ending)) {
      this.playing = true;
    }
    if (this.playing) {
      if (this.q.length && this.q[0].keep) {
        this.avg = TARGET;
      } else {
        this.avg += (this.sec - this.avg) * (n / sampleRate);
      }
      const steer = 1 + Math.max(-0.01, Math.min(0.01, (this.avg - TARGET) * 0.1));
      for (; i < n; i++) {
        const c = this.q[0];
        if (!c) {
          this.playing = false;
          if (!this.ending) this.underruns++;
          break;
        }
        const f = Math.floor(this.off);
        const t = this.off - f;
        const nx = f + 1 < c.frames ? c : this.q[1];
        const g = f + 1 < c.frames ? f + 1 : 0;
        const l0 = c.d[f * c.ch];
        const r0 = c.d[f * c.ch + c.ch - 1];
        const l1 = nx ? nx.d[g * nx.ch] : l0;
        const r1 = nx ? nx.d[g * nx.ch + nx.ch - 1] : r0;
        L[i] = l0 + (l1 - l0) * t;
        R[i] = r0 + (r1 - r0) * t;
        const step = (c.rate / sampleRate) * steer;
        this.off += step;
        this.sec -= step / c.rate;
        while (this.q.length && this.off >= this.q[0].frames) {
          this.off -= this.q[0].frames;
          this.q.shift();
        }
      }
      if (!this.q.length) this.sec = 0;
    }
    for (; i < n; i++) {
      L[i] = 0;
      R[i] = 0;
    }
    if ((this.report += n) >= sampleRate / 10) {
      this.report = 0;
      this.port.postMessage({ sec: this.sec, underruns: this.underruns, dropped: this.dropped });
    }
    return true;
  }
}
registerProcessor("${PCM_AUDIO_WORKLET_PROCESSOR_NAME}", ShadowClawPcmProcessor);
`;

const loadedWorkletContexts = new WeakMap<AudioContext, Promise<boolean>>();
const loadedCaptureWorkletContexts = new WeakMap<
  AudioContext,
  Promise<boolean>
>();

function loadWorkletSource(
  ctx: AudioContext,
  source: string,
  cache: WeakMap<AudioContext, Promise<boolean>>,
  logMessage: string,
  log: (msg: string) => void,
): Promise<boolean> {
  const existing = cache.get(ctx);
  if (existing) {
    return existing;
  }

  const canWorklet = Boolean(
    ctx.audioWorklet &&
    typeof ctx.audioWorklet.addModule === "function" &&
    globalThis.isSecureContext !== false &&
    typeof AudioWorkletNode === "function" &&
    typeof Blob === "function" &&
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function",
  );

  if (!canWorklet) {
    const p = Promise.resolve(false);
    cache.set(ctx, p);
    return p;
  }

  const blobUrl = URL.createObjectURL(
    new Blob([source], { type: "text/javascript" }),
  );
  const p = ctx.audioWorklet
    .addModule(blobUrl)
    .then(() => true)
    .catch((err) => {
      log(`${logMessage}: ${err}`);
      return false;
    })
    .finally(() => {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {
        /* ignore */
      }
    });
  cache.set(ctx, p);
  return p;
}

function ensureWorkletModuleLoaded(
  ctx: AudioContext,
  log: (msg: string) => void,
): Promise<boolean> {
  return loadWorkletSource(
    ctx,
    PCM_AUDIO_WORKLET_SOURCE,
    loadedWorkletContexts,
    "[audio] AudioWorklet load failed, falling back to buffers",
    log,
  );
}

function ensureCaptureWorkletModuleLoaded(
  ctx: AudioContext,
  log: (msg: string) => void,
): Promise<boolean> {
  return loadWorkletSource(
    ctx,
    PCM_CAPTURE_WORKLET_SOURCE,
    loadedCaptureWorkletContexts,
    "[audio-in] Capture AudioWorklet load failed, falling back to ScriptProcessor",
    log,
  );
}

/**
 * Bounded mono Float32 PCM capture queue drained by the guest ALSA capture
 * driver (`kwsnd` / `soundIn.read`), trimming excess latency beyond 200 ms.
 */
export class PcmCaptureQueue {
  #chunks: Float32Array[] = [];
  #off = 0;
  #queued = 0;
  #rate = 0;
  #dropped = 0;

  get rate(): number {
    return this.#rate;
  }

  get queued(): number {
    return this.#queued;
  }

  get dropped(): number {
    return this.#dropped;
  }

  start(rate: number): void {
    this.#chunks = [];
    this.#off = 0;
    this.#queued = 0;
    this.#rate =
      typeof rate === "number" && Number.isFinite(rate) && rate > 0
        ? Math.round(rate)
        : 0;
  }

  stop(): void {
    this.start(0);
  }

  push(samples: Float32Array, rate: number): void {
    if (!this.#rate || rate !== this.#rate || !samples.length) {
      return;
    }
    this.#chunks.push(samples);
    this.#queued += samples.length;

    const maxSamples = Math.ceil(CAPTURE_MAX_SECONDS * this.#rate);
    const targetSamples = Math.ceil(CAPTURE_TARGET_SECONDS * this.#rate);
    if (this.#queued > maxSamples) {
      const trim = Math.max(0, this.#queued - targetSamples);
      this.#dropped += this.#drop(trim);
    }
  }

  #drop(n: number): number {
    let dropped = 0;
    while (n > 0 && this.#chunks.length > 0) {
      const c = this.#chunks[0]!;
      const k = Math.min(n, c.length - this.#off);
      this.#off += k;
      this.#queued -= k;
      n -= k;
      dropped += k;
      if (this.#off >= c.length) {
        this.#chunks.shift();
        this.#off = 0;
      }
    }
    return dropped;
  }

  read(out: Float32Array, rate: number): number {
    if (!this.#rate || rate !== this.#rate || !out.length) {
      return 0;
    }
    const take = Math.min(this.#queued, out.length);
    let i = 0;
    while (i < take) {
      const c = this.#chunks[0]!;
      const k = Math.min(take - i, c.length - this.#off);
      out.set(c.subarray(this.#off, this.#off + k), i);
      i += k;
      this.#drop(k);
    }
    return take;
  }
}

/**
 * Converts unsigned 8-bit or signed 16-bit little-endian interleaved PCM bytes
 * into normalized Float32 samples in [-1, 1).
 */
export function pcmBytesToFloat32(
  data: Uint8Array,
  format: number,
): Float32Array<ArrayBuffer> {
  if (format === SOUND_FORMAT_U8) {
    const out = new Float32Array(data.length);
    for (let i = 0; i < data.length; i++) {
      out[i] = (data[i]! - 128) / 128;
    }
    return out;
  }

  const sampleCount = data.length >> 1;
  const out = new Float32Array(sampleCount);
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let i = 0; i < sampleCount; i++) {
    out[i] = dv.getInt16(i * 2, true) / 32768;
  }
  return out;
}

/**
 * Interleaves planar left and right channel Float32 buffers into a single
 * stereo Float32Array backed by an owned ArrayBuffer.
 */
export function interleavePlanarStereo(
  left: Float32Array,
  right: Float32Array,
): Float32Array<ArrayBuffer> {
  const frames = Math.max(left.length, right.length);
  const out = new Float32Array(frames * 2);
  for (let i = 0; i < frames; i++) {
    out[i * 2] = i < left.length ? left[i]! : 0;
    out[i * 2 + 1] = i < right.length ? right[i]! : 0;
  }
  return out;
}

/**
 * Returns true if every sample in the PCM buffer is exactly 0.
 */
export function isSilentPcm(samples: Float32Array): boolean {
  for (let i = 0; i < samples.length; i++) {
    if (samples[i] !== 0) {
      return false;
    }
  }
  return true;
}

interface HeldChunk {
  d: Float32Array<ArrayBuffer>;
  ch: number;
  rate: number;
  silent: boolean;
}

function secondsOf(chunk: HeldChunk): number {
  return chunk.d.length / Math.max(1, chunk.ch) / Math.max(1, chunk.rate);
}

function setNodeGain(
  node: GainNode | null,
  value: number,
  ctx: AudioContext | null,
): void {
  if (!node?.gain) return;
  const clamped = Math.max(0, Math.min(2, Number.isFinite(value) ? value : 1));
  if (typeof node.gain.setValueAtTime === "function" && ctx) {
    node.gain.setValueAtTime(clamped, ctx.currentTime);
  } else {
    node.gain.value = clamped;
  }
}

function stopMediaStreamTracks(stream: MediaStream | null): void {
  if (!stream) return;
  try {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
}

function isPermissionDeniedError(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name ?? "";
  return (
    name === "NotAllowedError" ||
    name === "SecurityError" ||
    name === "PermissionDeniedError"
  );
}

/**
 * Captures host microphone audio (or an optional `inputNode`) on the shared
 * `AudioHost` `AudioContext` and emits mono resampled `Float32Array` chunks
 * without requesting permissions until the guest starts capturing.
 */
export class PcmAudioCapture {
  readonly state: { get(): AudioCaptureState };
  #host: AudioHostLike;
  #options: PcmAudioCaptureOptions;
  #log: (msg: string) => void;
  #stateValue: AudioCaptureState = "idle";
  #disposed = false;
  #open = false;
  #capturing = false;
  #targetRate = 0;
  #asking = false;
  #refused = false;
  #epoch = 0;
  #stream: MediaStream | null = null;
  #ctx: AudioContext | null = null;
  #sourceNode: AudioNode | null = null;
  #ownsSourceNode = false;
  #workletNode: AudioWorkletNode | null = null;
  #scriptNode: ScriptProcessorNode | null = null;
  #silentGain: GainNode | null = null;
  #resamplePos = 0;
  #resamplePrev = 0;
  #unsubHost: (() => void) | null = null;

  constructor(host: AudioHostLike, options: PcmAudioCaptureOptions = {}) {
    this.#host = host;
    this.#options = options;
    this.#log = options.log ?? (() => {});
    this.state = {
      get: () => this.#stateValue,
    };
    this.#unsubHost = this.#host.subscribe((hostState) => {
      if (this.#disposed) return;
      if (
        hostState === "running" &&
        this.#capturing &&
        this.#targetRate > 0 &&
        !this.#asking &&
        !this.#refused
      ) {
        this.#startCapture(this.#targetRate);
      }
    });
  }

  #setState(next: AudioCaptureState): void {
    if (this.#stateValue === "closed" || this.#stateValue === next) {
      return;
    }
    this.#stateValue = next;
    try {
      this.#options.onStateChange?.(next);
    } catch (err) {
      this.#log(`[audio-in] onStateChange failed: ${err}`);
    }
  }

  #teardownPipeline(): void {
    if (this.#workletNode) {
      try {
        this.#workletNode.port.onmessage = null;
        this.#workletNode.port.close?.();
      } catch {
        /* ignore */
      }
      try {
        this.#workletNode.disconnect();
      } catch {
        /* ignore */
      }
      this.#workletNode = null;
    }
    if (this.#scriptNode) {
      try {
        this.#scriptNode.onaudioprocess = null;
        this.#scriptNode.disconnect();
      } catch {
        /* ignore */
      }
      this.#scriptNode = null;
    }
    if (this.#sourceNode) {
      try {
        if (this.#ownsSourceNode) {
          this.#sourceNode.disconnect();
        } else {
          // Disconnect only from our capture nodes if caller owns inputNode
          this.#sourceNode.disconnect();
        }
      } catch {
        /* ignore */
      }
      this.#sourceNode = null;
      this.#ownsSourceNode = false;
    }
    if (this.#silentGain) {
      try {
        this.#silentGain.disconnect();
      } catch {
        /* ignore */
      }
      this.#silentGain = null;
    }
    this.#ctx = null;
    this.#resamplePos = 0;
    this.#resamplePrev = 0;
  }

  #release(): void {
    this.#epoch++;
    this.#teardownPipeline();
    if (this.#stream) {
      stopMediaStreamTracks(this.#stream);
      this.#stream = null;
    }
    this.#asking = false;
    this.#refused = false;
    if (!this.#disposed) {
      this.#setState("idle");
    }
  }

  #updateWorkletRate(rate: number): void {
    if (this.#workletNode) {
      try {
        this.#workletNode.port.postMessage({ t: "rate", rate });
      } catch {
        /* ignore */
      }
    }
  }

  #handleScriptAudioProcess = (ev: AudioProcessingEvent): void => {
    if (this.#disposed || !this.#capturing || this.#targetRate <= 0) {
      return;
    }
    const ctx = this.#ctx;
    const input = ev.inputBuffer;
    if (!ctx || !input || input.numberOfChannels <= 0) {
      return;
    }
    const n = input.length;
    if (n <= 0) return;

    const ch = input.numberOfChannels;
    const mono = new Float32Array(n);
    for (let c = 0; c < ch; c++) {
      const plane = input.getChannelData(c);
      for (let i = 0; i < n; i++) {
        mono[i]! += plane[i]! / ch;
      }
    }

    const srcRate =
      typeof ctx.sampleRate === "number" && ctx.sampleRate > 0
        ? ctx.sampleRate
        : DEFAULT_SAMPLE_RATE;
    const dstRate = this.#targetRate;
    const step = srcRate / dstRate;

    const outSamples: number[] = [];
    let x = this.#resamplePos;
    for (; x <= n - 1; x += step) {
      const f = Math.floor(x);
      const t = x - f;
      const a = f < 0 ? this.#resamplePrev : mono[f]!;
      const b = mono[f + 1 < n ? f + 1 : n - 1]!;
      outSamples.push(f + 1 < n ? a + (b - a) * t : a);
    }
    this.#resamplePos = x - n;
    this.#resamplePrev = mono[n - 1]!;

    if (outSamples.length > 0) {
      this.#options.onChunk?.(new Float32Array(outSamples), dstRate);
    }
  };

  async #buildPipeline(
    ctx: AudioContext,
    stream: MediaStream | null,
    epoch: number,
  ): Promise<void> {
    const customInput = this.#options.inputNode ?? null;
    let sourceNode: AudioNode;
    let ownsSourceNode = false;

    if (customInput) {
      sourceNode = customInput;
    } else if (
      stream &&
      typeof (ctx as AudioContext & { createMediaStreamSource?: unknown })
        .createMediaStreamSource === "function"
    ) {
      sourceNode = ctx.createMediaStreamSource(stream);
      ownsSourceNode = true;
    } else {
      throw new Error("createMediaStreamSource is unavailable");
    }

    if (typeof ctx.createGain !== "function" || !ctx.destination) {
      throw new Error("AudioContext destination or GainNode is unavailable");
    }

    const useWorklet = await ensureCaptureWorkletModuleLoaded(ctx, this.#log);
    if (epoch !== this.#epoch || this.#disposed || !this.#open) {
      if (ownsSourceNode) {
        try {
          sourceNode.disconnect();
        } catch {
          /* ignore */
        }
      }
      return;
    }

    const silentGain = ctx.createGain();
    setNodeGain(silentGain, 0, ctx);

    if (useWorklet && typeof AudioWorkletNode === "function") {
      try {
        const workletNode = new AudioWorkletNode(
          ctx,
          PCM_CAPTURE_WORKLET_PROCESSOR_NAME,
          {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
          },
        );
        workletNode.port.onmessage = (
          ev: MessageEvent<{ d?: Float32Array<ArrayBuffer>; rate?: number }>,
        ) => {
          if (this.#disposed || !this.#capturing) return;
          const d = ev?.data?.d;
          const r = ev?.data?.rate;
          if (d && d.length > 0 && typeof r === "number" && r > 0) {
            this.#options.onChunk?.(d, r);
          }
        };
        if (this.#capturing && this.#targetRate > 0) {
          workletNode.port.postMessage({ t: "rate", rate: this.#targetRate });
        }
        sourceNode.connect(workletNode);
        workletNode.connect(silentGain);
        silentGain.connect(ctx.destination);

        this.#ctx = ctx;
        this.#sourceNode = sourceNode;
        this.#ownsSourceNode = ownsSourceNode;
        this.#workletNode = workletNode;
        this.#silentGain = silentGain;
        this.#setState("running");
        return;
      } catch (err) {
        this.#log(
          `[audio-in] AudioWorkletNode capture setup failed, falling back: ${err}`,
        );
      }
    }

    const createScript = (
      ctx as AudioContext & {
        createScriptProcessor?: (
          bufferSize?: number,
          numberOfInputChannels?: number,
          numberOfOutputChannels?: number,
        ) => ScriptProcessorNode;
      }
    ).createScriptProcessor;
    if (typeof createScript !== "function") {
      try {
        silentGain.disconnect();
      } catch {
        /* ignore */
      }
      if (ownsSourceNode) {
        try {
          sourceNode.disconnect();
        } catch {
          /* ignore */
        }
      }
      throw new Error("Neither AudioWorklet nor ScriptProcessor is available");
    }

    const scriptNode = createScript.call(ctx, SCRIPT_CAPTURE_BUFFER_SIZE, 1, 1);
    scriptNode.onaudioprocess = this.#handleScriptAudioProcess;
    sourceNode.connect(scriptNode);
    scriptNode.connect(silentGain);
    silentGain.connect(ctx.destination);

    this.#ctx = ctx;
    this.#sourceNode = sourceNode;
    this.#ownsSourceNode = ownsSourceNode;
    this.#scriptNode = scriptNode;
    this.#silentGain = silentGain;
    this.#setState("running");
  }

  #startCapture(rate: number): void {
    if (
      this.#disposed ||
      this.#stateValue === "unavailable" ||
      this.#refused ||
      !this.#open
    ) {
      return;
    }

    this.#targetRate = rate;

    if (this.#workletNode || this.#scriptNode) {
      this.#updateWorkletRate(rate);
      if (this.#ctx?.state === "running") {
        this.#setState("running");
      }
      return;
    }

    let ctx = this.#host.getContext({ create: true });
    if (!ctx) {
      if (this.#host.state.get() === "unsupported") {
        this.#setState("unavailable");
        return;
      }
      this.#setState("waiting");
      this.#host.markWaiting();
      void this.#host.resume({ create: true });
      return;
    }

    if (ctx.state === "suspended") {
      this.#setState("waiting");
      this.#host.markWaiting();
      void this.#host.resume({ create: true });
      return;
    }

    if (this.#asking) {
      return;
    }

    if (this.#options.inputNode) {
      this.#asking = true;
      const myEpoch = ++this.#epoch;
      void this.#buildPipeline(ctx, null, myEpoch)
        .catch((err) => {
          if (myEpoch !== this.#epoch || this.#disposed) return;
          this.#log(`[audio-in] inputNode pipeline failed: ${err}`);
          this.#release();
          this.#setState("unavailable");
        })
        .finally(() => {
          if (myEpoch === this.#epoch) {
            this.#asking = false;
          }
        });
      return;
    }

    if (this.#stream) {
      this.#asking = true;
      const myEpoch = ++this.#epoch;
      void this.#buildPipeline(ctx, this.#stream, myEpoch)
        .catch((err) => {
          if (myEpoch !== this.#epoch || this.#disposed) return;
          this.#log(`[audio-in] capture pipeline failed: ${err}`);
          this.#release();
          this.#setState("unavailable");
        })
        .finally(() => {
          if (myEpoch === this.#epoch) {
            this.#asking = false;
          }
        });
      return;
    }

    const requestGum =
      this.#options.getUserMedia ??
      (() => {
        const md = globalThis.navigator?.mediaDevices;
        if (!md || typeof md.getUserMedia !== "function") {
          return null;
        }
        return (constraints: MediaStreamConstraints) =>
          md.getUserMedia(constraints);
      })();

    if (!requestGum) {
      this.#log(
        "[audio-in] navigator.mediaDevices.getUserMedia is unavailable",
      );
      this.#setState("unavailable");
      return;
    }

    this.#asking = true;
    this.#setState("asking");
    const myEpoch = ++this.#epoch;

    void requestGum({
      audio: this.#options.constraints ?? { channelCount: { ideal: 1 } },
      video: false,
    })
      .then(async (stream) => {
        if (myEpoch !== this.#epoch || this.#disposed || !this.#open) {
          stopMediaStreamTracks(stream);
          return;
        }
        this.#stream = stream;
        const activeCtx = this.#host.getContext({ create: true });
        if (!activeCtx) {
          throw new Error("AudioContext unavailable for capture");
        }
        await this.#buildPipeline(activeCtx, stream, myEpoch);
      })
      .catch((err) => {
        if (myEpoch !== this.#epoch || this.#disposed) {
          return;
        }
        if (isPermissionDeniedError(err)) {
          this.#log(`[audio-in] microphone permission denied: ${err}`);
          this.#release();
          this.#refused = true;
          this.#setState("denied");
          return;
        }
        this.#log(`[audio-in] microphone capture unavailable: ${err}`);
        this.#release();
        this.#setState("unavailable");
      })
      .finally(() => {
        if (myEpoch === this.#epoch) {
          this.#asking = false;
        }
      });
  }

  handleState(event: VmAudioStateEvent, rate?: number): void {
    if (this.#disposed) return;

    if (event === "open") {
      this.#open = true;
      return;
    }

    if (event === "prepare") {
      if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
        this.#targetRate = Math.round(rate);
      }
      return;
    }

    if (event === "start") {
      this.#open = true;
      this.#capturing = true;
      const resolvedRate =
        typeof rate === "number" && Number.isFinite(rate) && rate > 0
          ? Math.round(rate)
          : this.#targetRate > 0
            ? this.#targetRate
            : DEFAULT_SAMPLE_RATE;
      this.#startCapture(resolvedRate);
      return;
    }

    if (event === "stop" || event === "drain") {
      this.#capturing = false;
      this.#targetRate = 0;
      this.#resamplePos = 0;
      this.#resamplePrev = 0;
      this.#updateWorkletRate(0);
      return;
    }

    if (event === "close") {
      this.#open = false;
      this.#capturing = false;
      this.#targetRate = 0;
      this.#release();
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#open = false;
    this.#capturing = false;
    this.#targetRate = 0;
    this.#unsubHost?.();
    this.#unsubHost = null;
    this.#release();
    this.#setState("closed");
  }
}

export function createPcmAudioCapture(
  host: AudioHostLike,
  options?: PcmAudioCaptureOptions,
): PcmAudioCapture {
  return new PcmAudioCapture(host, options);
}

export class PcmAudioStream {
  readonly busName: string;
  readonly holdSeconds: number;
  #host: AudioHostLike;
  #log: (msg: string) => void;
  #disposed = false;
  #mode: "worklet" | "buffers" | null = null;
  #workletLoading = false;
  #ctx: AudioContext | null = null;
  #streamGain: GainNode | null = null;
  #workletNode: AudioWorkletNode | null = null;
  #pcSpeakerOsc: OscillatorNode | null = null;
  #pcSpeakerGain: GainNode | null = null;
  #pcSpeakerStarted = false;
  #pcSpeakerEnabled = false;
  #pcSpeakerFreq = 440;
  #pendingGain = 1;
  #held: HeldChunk[] = [];
  #heldSeconds = 0;
  #quietSeconds = 0;
  #ran = false;
  #streaming = false;
  #heard = false;
  #kept = false;
  #keptUntil = 0;
  #nextTime = 0;
  #queuedSeconds = 0;
  #underruns = 0;
  #dropped = 0;
  #workletDropped = 0;
  #currentRate = DEFAULT_SAMPLE_RATE;
  #heldSources = new Set<AudioBufferSourceNode>();
  #attachedPort: MessagePort | null = null;
  #unsubHost: (() => void) | null = null;
  #capture: PcmAudioCapture;
  #captureSeq = 0;

  constructor(host: AudioHostLike, options: PcmAudioStreamOptions = {}) {
    this.#host = host;
    this.busName = options.busName ?? "vm";
    this.holdSeconds =
      typeof options.holdSeconds === "number" && options.holdSeconds >= 0
        ? options.holdSeconds
        : DEFAULT_HOLD_SECONDS;
    this.#log = options.log ?? (() => {});
    this.#capture = new PcmAudioCapture(host, {
      ...options.capture,
      log: this.#log,
      onChunk: (data, rate) => this.#emitCapturePcm(data, rate),
    });
    this.#unsubHost = this.#host.subscribe((state) => {
      if (this.#disposed) return;
      if (state === "running") {
        this.#ensurePipeline();
        this.#flushHeld();
      }
    });
  }

  #emitCapturePcm(data: Float32Array<ArrayBuffer>, rate: number): void {
    if (!this.#attachedPort || this.#disposed || !data.length) return;
    try {
      const msg: VmAudioBackchannelMessage = {
        type: "audio-capture-pcm",
        data,
        rate,
        seq: ++this.#captureSeq,
      };
      this.#attachedPort.postMessage(msg, [data.buffer]);
    } catch {
      /* ignore closed port */
    }
  }

  handleCaptureState(event: VmAudioStateEvent, rate?: number): void {
    if (this.#disposed) return;
    this.#capture.handleState(event, rate);
  }

  getCaptureState(): AudioCaptureState {
    return this.#capture.state.get();
  }

  #getOrCreateStreamGain(ctx: AudioContext): GainNode | null {
    if (this.#streamGain && this.#ctx === ctx) {
      return this.#streamGain;
    }
    const busInput = this.#host.getBus(this.busName).getInputNode();
    if (!busInput || typeof ctx.createGain !== "function") {
      return null;
    }
    const gain = ctx.createGain();
    setNodeGain(gain, this.#pendingGain, ctx);
    gain.connect(busInput);
    this.#ctx = ctx;
    this.#streamGain = gain;
    return gain;
  }

  #ensurePipeline(): void {
    if (this.#disposed) return;

    let ctx = this.#host.getContext({ create: false });
    if (!ctx) {
      if (!this.#host.mayStart() && this.#host.state.get() !== "running") {
        return;
      }
      ctx = this.#host.getContext({ create: true });
    }
    if (!ctx) {
      return;
    }

    const gain = this.#getOrCreateStreamGain(ctx);
    if (!gain) {
      return;
    }

    if (this.#mode === "worklet" && this.#workletNode) {
      return;
    }
    if (this.#mode === "buffers" || this.#workletLoading) {
      return;
    }

    const hasWorkletApi = Boolean(
      ctx.audioWorklet &&
      typeof ctx.audioWorklet.addModule === "function" &&
      globalThis.isSecureContext !== false &&
      typeof AudioWorkletNode === "function",
    );

    if (!hasWorkletApi) {
      this.#mode = "buffers";
      this.#flushHeld();
      return;
    }

    this.#workletLoading = true;
    void ensureWorkletModuleLoaded(ctx, this.#log).then((ok) => {
      this.#workletLoading = false;
      if (this.#disposed) return;
      if (!ok) {
        this.#mode = "buffers";
        this.#flushHeld();
        return;
      }
      try {
        const node = new AudioWorkletNode(
          ctx!,
          PCM_AUDIO_WORKLET_PROCESSOR_NAME,
          {
            numberOfInputs: 0,
            numberOfOutputs: 1,
            outputChannelCount: [2],
          },
        );
        node.port.onmessage = (
          ev: MessageEvent<{ sec: number; underruns: number; dropped: number }>,
        ) => {
          this.#queuedSeconds = ev.data.sec;
          this.#underruns = ev.data.underruns;
          this.#workletDropped = ev.data.dropped;
          this.#emitBackchannel();
        };
        node.connect(gain);
        this.#workletNode = node;
        this.#mode = "worklet";
        this.#flushHeld();
      } catch (err) {
        this.#log(`[audio] AudioWorkletNode setup failed: ${err}`);
        this.#mode = "buffers";
        this.#flushHeld();
      }
    });
  }

  #isReady(): boolean {
    const ctx = this.#ctx ?? this.#host.getContext({ create: false });
    if (!ctx || ctx.state !== "running") {
      return false;
    }
    return (
      this.#mode === "buffers" ||
      (this.#mode === "worklet" && this.#workletNode !== null)
    );
  }

  #live(): boolean {
    return this.#streaming && this.#quietSeconds < QUIET_PAUSE_SECONDS;
  }

  #holdChunk(chunk: HeldChunk): void {
    if (
      chunk.silent &&
      (!this.#held.length || this.#quietSeconds > QUIET_PAUSE_SECONDS)
    ) {
      return;
    }
    const before = this.#ran ? 0 : this.holdSeconds;
    const limit =
      this.#ctx?.state === "running" || this.#workletLoading
        ? Math.max(before, MAX_QUEUE_SECONDS)
        : before;
    this.#held.push(chunk);
    this.#heldSeconds += secondsOf(chunk);
    while (
      this.#held.length &&
      (this.#heldSeconds > limit || this.#held[0]!.silent)
    ) {
      this.#heldSeconds -= secondsOf(this.#held.shift()!);
      this.#dropped++;
    }
    if (!this.#held.length) {
      this.#heldSeconds = 0;
    }
  }

  #emitBackchannel(): void {
    if (!this.#attachedPort || this.#disposed) return;
    try {
      const msg: VmAudioBackchannelMessage = {
        type: "audio-queued",
        queuedFrames: Math.max(
          0,
          Math.round(this.#queuedSeconds * this.#currentRate),
        ),
        sampleRate: this.#currentRate,
      };
      this.#attachedPort.postMessage(msg);
    } catch {
      /* ignore closed port */
    }
  }

  #playChunk(chunk: HeldChunk, keep: boolean): number {
    const ctx = this.#ctx ?? this.#host.getContext({ create: false });
    const gain = ctx ? this.#getOrCreateStreamGain(ctx) : null;
    if (!ctx || !gain) return 0;

    const { d, ch, rate } = chunk;
    const seconds = secondsOf(chunk);
    this.#ran = true;

    if (this.#mode === "worklet" && this.#workletNode) {
      this.#workletNode.port.postMessage({ t: "pcm", d, ch, rate, keep }, [
        d.buffer,
      ]);
      this.#queuedSeconds += seconds;
      if (!keep && this.#queuedSeconds > MAX_QUEUE_SECONDS) {
        this.#queuedSeconds = this.#kept ? seconds : TARGET_QUEUE_SECONDS;
      }
      this.#kept = keep;
      return Math.round(this.#queuedSeconds * rate);
    }

    const now = ctx.currentTime;
    if (!keep && this.#kept && this.#nextTime - now > MAX_QUEUE_SECONDS) {
      for (const s of this.#heldSources) {
        try {
          s.stop();
        } catch {
          /* ignore */
        }
      }
      this.#nextTime = now;
    }
    this.#kept = keep;

    if (this.#nextTime < now + 0.005) {
      if (this.#nextTime && !keep) {
        this.#underruns++;
      }
      this.#nextTime = now + TARGET_QUEUE_SECONDS;
    }
    if (!keep && this.#nextTime - now > MAX_QUEUE_SECONDS) {
      this.#dropped++;
      return Math.round((this.#nextTime - now) * rate);
    }

    const frames = Math.floor(d.length / Math.max(1, ch));
    if (frames <= 0) return 0;

    const buf = ctx.createBuffer(ch, frames, rate);
    for (let k = 0; k < ch; k++) {
      const plane = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        plane[i] = d[i * ch + k]!;
      }
      buf.copyToChannel(plane, k);
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(gain);
    src.start(this.#nextTime);
    if (keep) {
      this.#heldSources.add(src);
      src.onended = () => {
        this.#heldSources.delete(src);
      };
    }

    this.#nextTime += seconds;
    this.#queuedSeconds = Math.max(0, this.#nextTime - now);
    this.#emitBackchannel();
    return Math.round(this.#queuedSeconds * rate);
  }

  #flushHeld(): void {
    if (!this.#held.length || !this.#isReady()) return;

    const keep = !this.#live();
    if (
      !keep &&
      (this.#heldSeconds > MAX_QUEUE_SECONDS || this.#mode === "buffers")
    ) {
      while (
        this.#held.length > 1 &&
        this.#heldSeconds > TARGET_QUEUE_SECONDS
      ) {
        this.#heldSeconds -= secondsOf(this.#held.shift()!);
        this.#dropped++;
      }
      if (this.#mode === "buffers" && this.#ctx) {
        this.#nextTime = Math.max(
          this.#nextTime,
          this.#ctx.currentTime +
            Math.max(0.01, TARGET_QUEUE_SECONDS - this.#heldSeconds),
        );
      }
    }

    const list = this.#held;
    if (keep) {
      this.#keptUntil = performance.now() + this.#heldSeconds * 1000;
    }
    this.#held = [];
    this.#heldSeconds = 0;

    for (const chunk of list) {
      this.#playChunk(chunk, keep);
    }
    if (keep && this.#workletNode) {
      this.#workletNode.port.postMessage({ t: "end" });
    }
  }

  handleState(event: VmAudioStateEvent, rate?: number): void {
    if (this.#disposed) return;
    if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
      this.#currentRate = rate;
    }
    this.#streaming = event === "start";
    if (event === "prepare" || event === "start") {
      this.#ensurePipeline();
      if (!this.#ctx && !this.#host.mayStart()) {
        this.#host.markWaiting();
      }
    }
    if (
      event === "start" &&
      this.#ctx &&
      this.#nextTime < this.#ctx.currentTime
    ) {
      this.#nextTime = 0;
    }
    if (event === "start") {
      this.#workletNode?.port.postMessage({ t: "start" });
    }
    if (event === "drain" || event === "stop") {
      this.#workletNode?.port.postMessage({ t: "end" });
    }
  }

  pushPcm(samples: Float32Array, channels: number, rate: number): number {
    if (this.#disposed || !samples.length) return 0;

    const ch = Math.max(1, Math.min(2, Math.floor(channels) || 1));
    const safeRate =
      rate > 0 && Number.isFinite(rate) ? rate : DEFAULT_SAMPLE_RATE;
    this.#currentRate = safeRate;

    const owned =
      samples.buffer instanceof ArrayBuffer &&
      samples.byteOffset === 0 &&
      samples.byteLength === samples.buffer.byteLength
        ? (samples as Float32Array<ArrayBuffer>)
        : new Float32Array(samples);

    const silent = isSilentPcm(owned);
    const chunk: HeldChunk = { d: owned, ch, rate: safeRate, silent };
    this.#quietSeconds = silent ? this.#quietSeconds + secondsOf(chunk) : 0;
    this.#heard ||= !silent;

    if (
      !silent &&
      !this.#ctx &&
      !this.#host.mayStart() &&
      this.#host.state.get() !== "running"
    ) {
      this.#host.markWaiting();
    } else {
      this.#ensurePipeline();
    }

    if (this.#isReady()) {
      this.#flushHeld();
      if (!(this.#kept && silent && performance.now() < this.#keptUntil)) {
        return this.#playChunk(chunk, false);
      }
      return Math.round(this.#queuedSeconds * safeRate);
    }

    this.#holdChunk(chunk);
    return 0;
  }

  setGain(left: number, right: number): void {
    if (this.#disposed) return;
    const avg = (left + right) / 2;
    this.#pendingGain = Math.max(
      0,
      Math.min(2, Number.isFinite(avg) ? avg : 1),
    );
    const ctx = this.#ctx ?? this.#host.getContext({ create: false });
    if (ctx) {
      const gain = this.#getOrCreateStreamGain(ctx);
      setNodeGain(gain, this.#pendingGain, ctx);
    }
  }

  setPcSpeaker(enabled: boolean, frequency?: number): void {
    if (this.#disposed) return;
    this.#pcSpeakerEnabled = Boolean(enabled);
    if (typeof frequency === "number" && Number.isFinite(frequency)) {
      this.#pcSpeakerFreq = Math.max(0, frequency);
    }

    this.#ensurePipeline();
    const ctx = this.#ctx ?? this.#host.getContext({ create: false });
    const streamGain = ctx ? this.#getOrCreateStreamGain(ctx) : null;
    if (!ctx || !streamGain) return;

    if (!this.#pcSpeakerEnabled && !this.#pcSpeakerOsc) {
      return;
    }

    if (!this.#pcSpeakerOsc && typeof ctx.createOscillator === "function") {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "square";
      setNodeGain(gain, 0, ctx);
      osc.connect(gain);
      gain.connect(streamGain);
      this.#pcSpeakerOsc = osc;
      this.#pcSpeakerGain = gain;
    }

    if (!this.#pcSpeakerOsc || !this.#pcSpeakerGain) return;

    const maxFreq = this.#pcSpeakerOsc.frequency?.maxValue ?? 24000;
    const clampedFreq = Math.max(0, Math.min(this.#pcSpeakerFreq, maxFreq));
    if (typeof this.#pcSpeakerOsc.frequency?.setValueAtTime === "function") {
      this.#pcSpeakerOsc.frequency.setValueAtTime(clampedFreq, ctx.currentTime);
    } else if (this.#pcSpeakerOsc.frequency) {
      this.#pcSpeakerOsc.frequency.value = clampedFreq;
    }

    if (this.#pcSpeakerEnabled && clampedFreq > 0) {
      if (!this.#pcSpeakerStarted) {
        this.#pcSpeakerStarted = true;
        this.#pcSpeakerOsc.start();
      }
      setNodeGain(this.#pcSpeakerGain, PC_SPEAKER_GAIN, ctx);
    } else {
      setNodeGain(this.#pcSpeakerGain, 0, ctx);
    }
  }

  attachMessagePort(port: MessagePort): () => void {
    if (this.#disposed) {
      try {
        port.close?.();
      } catch {
        /* ignore */
      }
      return () => {};
    }

    if (this.#attachedPort && this.#attachedPort !== port) {
      this.handleCaptureState("close");
      try {
        this.#attachedPort.onmessage = null;
        this.#attachedPort.close?.();
      } catch {
        /* ignore */
      }
    }

    this.#attachedPort = port;
    port.onmessage = (event: MessageEvent<VmAudioPortMessage>) => {
      const msg = event?.data;
      if (!msg || typeof msg !== "object" || this.#disposed) return;

      switch (msg.type) {
        case "audio-state":
          this.handleState(msg.event, msg.rate);
          break;
        case "audio-capture-state":
          this.handleCaptureState(msg.event, msg.rate);
          break;
        case "audio-pcm":
          if (msg.data) {
            this.pushPcm(msg.data, msg.channels, msg.rate);
          }
          break;
        case "audio-gain":
          this.setGain(msg.left, msg.right);
          break;
        case "audio-pcspeaker":
          this.setPcSpeaker(msg.enabled, msg.frequency);
          break;
        case "audio-end":
          this.handleState("close");
          this.handleCaptureState("close");
          break;
      }
    };
    port.start?.();

    return () => {
      if (this.#attachedPort === port) {
        this.#attachedPort = null;
        this.handleCaptureState("close");
      }
      try {
        port.onmessage = null;
        port.close?.();
      } catch {
        /* ignore */
      }
    };
  }

  getStats(): PcmAudioStreamStats {
    return {
      mode: this.#mode,
      queuedSeconds: this.#queuedSeconds,
      heldSeconds: this.#heldSeconds,
      underruns: this.#underruns,
      dropped: this.#dropped + this.#workletDropped,
    };
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#capture.dispose();
    this.#unsubHost?.();
    this.#unsubHost = null;
    this.#held = [];
    this.#heldSeconds = 0;

    for (const src of this.#heldSources) {
      try {
        src.stop();
      } catch {
        /* ignore */
      }
    }
    this.#heldSources.clear();

    if (this.#pcSpeakerOsc) {
      if (this.#pcSpeakerStarted) {
        try {
          this.#pcSpeakerOsc.stop();
        } catch {
          /* ignore */
        }
      }
      try {
        this.#pcSpeakerOsc.disconnect();
      } catch {
        /* ignore */
      }
      this.#pcSpeakerOsc = null;
    }

    if (this.#pcSpeakerGain) {
      try {
        this.#pcSpeakerGain.disconnect();
      } catch {
        /* ignore */
      }
      this.#pcSpeakerGain = null;
    }

    if (this.#workletNode) {
      try {
        this.#workletNode.port.onmessage = null;
        this.#workletNode.disconnect();
      } catch {
        /* ignore */
      }
      this.#workletNode = null;
    }

    if (this.#streamGain) {
      try {
        this.#streamGain.disconnect();
      } catch {
        /* ignore */
      }
      this.#streamGain = null;
    }

    if (this.#attachedPort) {
      try {
        this.#attachedPort.onmessage = null;
        this.#attachedPort.close?.();
      } catch {
        /* ignore */
      }
      this.#attachedPort = null;
    }
  }
}

export function createPcmAudioStream(
  host: AudioHostLike,
  options?: PcmAudioStreamOptions,
): PcmAudioStream {
  return new PcmAudioStream(host, options);
}

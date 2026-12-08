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

export interface VmAudioBackchannelMessage {
  type: "audio-queued";
  queuedFrames: number;
  sampleRate: number;
}

export type AudioHostState =
  "idle" | "waiting" | "running" | "interrupted" | "unsupported" | "closed";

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
  resume(): Promise<void> | void;
  subscribe(listener: (state: AudioHostState) => void): () => void;
}

export interface PcmAudioStreamOptions {
  busName?: string;
  holdSeconds?: number;
  log?: (msg: string) => void;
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

export const PCM_AUDIO_WORKLET_PROCESSOR_NAME = "shadow-claw-pcm";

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

function ensureWorkletModuleLoaded(
  ctx: AudioContext,
  log: (msg: string) => void,
): Promise<boolean> {
  const existing = loadedWorkletContexts.get(ctx);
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
    loadedWorkletContexts.set(ctx, p);
    return p;
  }

  const blobUrl = URL.createObjectURL(
    new Blob([PCM_AUDIO_WORKLET_SOURCE], { type: "text/javascript" }),
  );
  const p = ctx.audioWorklet
    .addModule(blobUrl)
    .then(() => true)
    .catch((err) => {
      log(`[audio] AudioWorklet load failed, falling back to buffers: ${err}`);
      return false;
    })
    .finally(() => {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {
        /* ignore */
      }
    });
  loadedWorkletContexts.set(ctx, p);
  return p;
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

  constructor(host: AudioHostLike, options: PcmAudioStreamOptions = {}) {
    this.#host = host;
    this.busName = options.busName ?? "vm";
    this.holdSeconds =
      typeof options.holdSeconds === "number" && options.holdSeconds >= 0
        ? options.holdSeconds
        : DEFAULT_HOLD_SECONDS;
    this.#log = options.log ?? (() => {});
    this.#unsubHost = this.#host.subscribe((state) => {
      if (this.#disposed) return;
      if (state === "running") {
        this.#ensurePipeline();
        this.#flushHeld();
      }
    });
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
          break;
      }
    };
    port.start?.();

    return () => {
      if (this.#attachedPort === port) {
        this.#attachedPort = null;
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

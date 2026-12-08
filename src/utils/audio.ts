// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { State } from "./signals.js";
import type {
  AudioBusLike,
  AudioHostLike,
  AudioHostState,
} from "./audio-pcm-stream.js";

export * from "./audio-pcm-stream.js";

const GESTURE_EVENTS = [
  "keydown",
  "mousedown",
  "pointerup",
  "touchend",
  "click",
] as const;

const SHARED_AUDIO_HOST_KEY = "__shadowClawAudioHost";

export interface AudioBus extends AudioBusLike {
  readonly name: string;
  readonly muted: InstanceType<typeof State<boolean>>;
  readonly volume: InstanceType<typeof State<number>>;
  setMuted(muted: boolean): void;
  toggleMuted(): boolean;
  setVolume(volume: number): void;
  getInputNode(): AudioNode | null;
  getOutputNode(): AudioNode | null;
  getAnalyserNode(): AnalyserNode | null;
  dispose(): void;
}

export interface AudioHostOptions {
  audioContext?: AudioContext | null;
  AudioContextClass?: typeof AudioContext | null;
  latencyHint?: AudioContextLatencyCategory;
  autoArmGestures?: boolean;
  log?: (msg: string) => void;
}

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0, Math.min(2, value));
}

function applyGainValue(
  gainNode: GainNode | null,
  value: number,
  ctx: AudioContext | null,
): void {
  if (!gainNode?.gain) return;
  if (typeof gainNode.gain.setValueAtTime === "function" && ctx) {
    gainNode.gain.setValueAtTime(value, ctx.currentTime);
  } else {
    gainNode.gain.value = value;
  }
}

function resolveAudioContextCtor(
  override?: typeof AudioContext | null,
): typeof AudioContext | null {
  if (override) return override;
  const g = globalThis as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
    window?: {
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
  };
  return (
    g.window?.AudioContext ??
    g.window?.webkitAudioContext ??
    g.AudioContext ??
    g.webkitAudioContext ??
    null
  );
}

class ManagedAudioBus implements AudioBus {
  readonly name: string;
  readonly muted = new State<boolean>(false);
  readonly volume = new State<number>(1);
  #host: AudioHost;
  #ctx: AudioContext | null = null;
  #gain: GainNode | null = null;
  #analyser: AnalyserNode | null = null;
  #disposed = false;

  constructor(name: string, host: AudioHost) {
    this.name = name;
    this.#host = host;
  }

  #syncGain(): void {
    const effective = this.muted.get() ? 0 : this.volume.get();
    applyGainValue(this.#gain, effective, this.#ctx);
  }

  setMuted(muted: boolean): void {
    this.muted.set(Boolean(muted));
    this.#syncGain();
  }

  toggleMuted(): boolean {
    const next = !this.muted.get();
    this.setMuted(next);
    return next;
  }

  setVolume(volume: number): void {
    this.volume.set(clampVolume(volume));
    this.#syncGain();
  }

  getInputNode(): AudioNode | null {
    if (this.#disposed) return null;
    const ctx = this.#host.getContext({ create: true });
    if (!ctx) return null;

    if (this.#gain && this.#ctx === ctx) {
      return this.#gain;
    }

    const destination = this.#host.getMasterInputNode() ?? ctx.destination;
    if (!destination || typeof ctx.createGain !== "function") {
      return destination ?? null;
    }

    const gain = ctx.createGain();
    this.#ctx = ctx;
    this.#gain = gain;
    this.#syncGain();
    gain.connect(destination);
    return gain;
  }

  getOutputNode(): AudioNode | null {
    return this.getInputNode();
  }

  getAnalyserNode(): AnalyserNode | null {
    if (this.#disposed) return null;
    const input = this.getInputNode();
    const ctx = this.#ctx ?? this.#host.getContext({ create: false });
    if (!input || !ctx || typeof ctx.createAnalyser !== "function") {
      return null;
    }
    if (!this.#analyser) {
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      input.connect(analyser);
      this.#analyser = analyser;
    }
    return this.#analyser;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    try {
      this.#analyser?.disconnect();
    } catch {
      /* ignore */
    }
    try {
      this.#gain?.disconnect();
    } catch {
      /* ignore */
    }
    this.#analyser = null;
    this.#gain = null;
    this.#ctx = null;
  }
}

export class AudioHost implements AudioHostLike {
  readonly state = new State<AudioHostState>("idle");
  readonly sampleRate = new State<number>(0);
  readonly muted = new State<boolean>(false);
  readonly volume = new State<number>(1);
  readonly unlocked = new State<boolean>(false);

  #audioContextClass: typeof AudioContext | null;
  #latencyHint: AudioContextLatencyCategory;
  #autoArmGestures: boolean;
  #log: (msg: string) => void;
  #ctx: AudioContext | null = null;
  #masterGain: GainNode | null = null;
  #masterCompressor: DynamicsCompressorNode | null = null;
  #buses = new Map<string, ManagedAudioBus>();
  #listeners = new Set<(state: AudioHostState) => void>();
  #armed = false;
  #closed = false;
  #waitingRequested = false;

  constructor(options: AudioHostOptions = {}) {
    this.#audioContextClass = options.AudioContextClass ?? null;
    this.#latencyHint = options.latencyHint ?? "interactive";
    this.#autoArmGestures = options.autoArmGestures !== false;
    this.#log = options.log ?? (() => {});

    if (options.audioContext) {
      this.#attachContext(options.audioContext);
    }
  }

  #setState(next: AudioHostState): void {
    if (this.state.get() === next) return;
    this.state.set(next);
    for (const listener of this.#listeners) {
      try {
        listener(next);
      } catch (err) {
        this.#log(`[audio] state listener error: ${err}`);
      }
    }
  }

  #onContextStateChange = (): void => {
    if (this.#closed) return;
    const ctxState = this.#ctx?.state;
    if (ctxState === "running") {
      this.#waitingRequested = false;
      this.unlocked.set(true);
      this.#armGestureListeners(false);
      this.#setState("running");
      return;
    }
    if (ctxState === "closed") {
      this.#armGestureListeners(false);
      this.#setState("closed");
      return;
    }
    if (ctxState === "suspended") {
      this.#setState(this.#waitingRequested ? "waiting" : "idle");
      this.#armGestureListeners(this.#waitingRequested);
    }
  };

  #onGesture = (): void => {
    void this.resume({ create: this.#waitingRequested || this.#ctx !== null });
  };

  #armGestureListeners(arm: boolean): void {
    if (!this.#autoArmGestures || typeof document === "undefined") {
      return;
    }
    if (arm === this.#armed) {
      return;
    }
    this.#armed = arm;
    for (const ev of GESTURE_EVENTS) {
      if (arm) {
        document.addEventListener(ev, this.#onGesture, {
          capture: true,
          passive: true,
        });
      } else {
        document.removeEventListener(ev, this.#onGesture, { capture: true });
      }
    }
  }

  #attachContext(ctx: AudioContext): void {
    this.#ctx = ctx;
    this.sampleRate.set(
      typeof ctx.sampleRate === "number" ? ctx.sampleRate : 0,
    );

    try {
      ctx.addEventListener?.("statechange", this.#onContextStateChange);
    } catch {
      /* ignore */
    }

    if (typeof ctx.createGain === "function" && ctx.destination) {
      try {
        const masterGain = ctx.createGain();
        this.#masterGain = masterGain;
        this.#syncMasterGain();

        if (typeof ctx.createDynamicsCompressor === "function") {
          const compressor = ctx.createDynamicsCompressor();
          if (compressor.threshold) compressor.threshold.value = -3;
          if (compressor.knee) compressor.knee.value = 6;
          if (compressor.ratio) compressor.ratio.value = 12;
          if (compressor.attack) compressor.attack.value = 0.003;
          if (compressor.release) compressor.release.value = 0.1;
          masterGain.connect(compressor);
          compressor.connect(ctx.destination);
          this.#masterCompressor = compressor;
        } else {
          masterGain.connect(ctx.destination);
        }
      } catch {
        this.#masterGain = null;
        this.#masterCompressor = null;
      }
    }

    this.#onContextStateChange();
  }

  #syncMasterGain(): void {
    const effective = this.muted.get() ? 0 : this.volume.get();
    applyGainValue(this.#masterGain, effective, this.#ctx);
  }

  getMasterInputNode(): AudioNode | null {
    return this.#masterGain ?? this.#ctx?.destination ?? null;
  }

  mayStart(): boolean {
    if (this.unlocked.get()) return true;
    const nav =
      typeof navigator !== "undefined"
        ? (navigator as Navigator & {
            getAutoplayPolicy?: (type: "audiocontext") => string;
          })
        : undefined;
    if (nav?.userActivation?.hasBeenActive) {
      return true;
    }
    try {
      return nav?.getAutoplayPolicy?.("audiocontext") === "allowed";
    } catch {
      return false;
    }
  }

  markUnlocked(): void {
    if (this.#closed) return;
    this.unlocked.set(true);
  }

  markWaiting(): void {
    if (this.#closed) return;
    this.#waitingRequested = true;
    const current = this.state.get();
    if (current === "idle" || current === "interrupted") {
      this.#setState("waiting");
    }
    this.#armGestureListeners(true);
  }

  getContext(options?: { create?: boolean }): AudioContext | null {
    if (this.#closed) return null;
    if (this.#ctx) return this.#ctx;
    if (!options?.create) return null;

    const Ctor = resolveAudioContextCtor(this.#audioContextClass);
    if (!Ctor) {
      this.#setState("unsupported");
      return null;
    }

    try {
      let ctx: AudioContext;
      try {
        ctx = new Ctor({ latencyHint: this.#latencyHint });
      } catch {
        ctx = new Ctor();
      }
      this.#attachContext(ctx);
      return ctx;
    } catch (err) {
      this.#log(`[audio] AudioContext creation failed: ${err}`);
      this.#setState("unsupported");
      return null;
    }
  }

  async resume(options?: { create?: boolean }): Promise<void> {
    if (this.#closed) return;
    this.unlocked.set(true);

    const ctx = this.getContext({ create: Boolean(options?.create) });
    if (!ctx) return;

    if (ctx.state === "suspended" && typeof ctx.resume === "function") {
      try {
        await ctx.resume();
      } catch (err) {
        this.#log(`[audio] AudioContext resume failed: ${err}`);
      }
      // iOS Safari unlock: play a 1-sample silent buffer inside the gesture
      try {
        if (
          typeof ctx.createBuffer === "function" &&
          typeof ctx.createBufferSource === "function" &&
          ctx.destination
        ) {
          const src = ctx.createBufferSource();
          src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate || 48000);
          src.connect(ctx.destination);
          src.start();
        }
      } catch {
        /* ignore */
      }
    }

    this.#onContextStateChange();
  }

  setMuted(muted: boolean): void {
    this.muted.set(Boolean(muted));
    this.#syncMasterGain();
  }

  setVolume(volume: number): void {
    this.volume.set(clampVolume(volume));
    this.#syncMasterGain();
  }

  getBus(name: string): AudioBus {
    const key = name.trim() || "default";
    let bus = this.#buses.get(key);
    if (!bus) {
      bus = new ManagedAudioBus(key, this);
      this.#buses.set(key, bus);
    }
    return bus;
  }

  subscribe(listener: (state: AudioHostState) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#armGestureListeners(false);

    for (const bus of this.#buses.values()) {
      bus.dispose();
    }
    this.#buses.clear();

    try {
      this.#masterGain?.disconnect();
      this.#masterCompressor?.disconnect();
    } catch {
      /* ignore */
    }
    this.#masterGain = null;
    this.#masterCompressor = null;

    const ctx = this.#ctx;
    this.#ctx = null;
    if (ctx) {
      try {
        ctx.removeEventListener?.("statechange", this.#onContextStateChange);
      } catch {
        /* ignore */
      }
      if (ctx.state !== "closed" && typeof ctx.close === "function") {
        await ctx.close().catch(() => {});
      }
    }

    this.#setState("closed");
    this.#listeners.clear();
  }
}

export function createAudioHost(options?: AudioHostOptions): AudioHost {
  return new AudioHost(options);
}

export function getSharedAudioHost(): AudioHost {
  const g = globalThis as Record<string, unknown>;
  let host = g[SHARED_AUDIO_HOST_KEY] as AudioHost | undefined;
  if (!host || host.state.get() === "closed") {
    host = new AudioHost();
    g[SHARED_AUDIO_HOST_KEY] = host;
  }
  return host;
}

export async function resetSharedAudioHost(): Promise<void> {
  const g = globalThis as Record<string, unknown>;
  const host = g[SHARED_AUDIO_HOST_KEY] as AudioHost | undefined;
  delete g[SHARED_AUDIO_HOST_KEY];
  if (host) {
    await host.close();
  }
}

/**
 * Coordinates single-tab Web Audio ownership using the Web Locks API when available,
 * gracefully executing `onAcquired` directly in environments without `navigator.locks`.
 */
export async function acquireAudioLeaderLock(
  name: string,
  onAcquired: () => Promise<void> | void,
  options?: { ifAvailable?: boolean },
): Promise<boolean> {
  const locks =
    typeof navigator !== "undefined"
      ? (navigator as Navigator & { locks?: LockManager }).locks
      : undefined;
  if (!locks || typeof locks.request !== "function") {
    await onAcquired();
    return true;
  }

  let acquired = false;
  await locks.request(
    name,
    options?.ifAvailable ? { ifAvailable: true } : {},
    async (lock) => {
      if (!lock) {
        acquired = false;
        return;
      }
      acquired = true;
      await onAcquired();
    },
  );
  return acquired;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import {
  PcmCaptureQueue,
  pcmBytesToFloat32,
  type VmAudioBackchannelMessage,
  type VmAudioConnectionMeta,
  type VmAudioPortMessage,
  type VmAudioStateEvent,
} from "../utils/audio-pcm-stream.js";

export interface UnkernelSoundFormat {
  rate: number;
  channels: number;
  format: number;
  frameBytes: number;
}

export interface UnkernelSoundState {
  open: boolean;
  playing: boolean;
  format: UnkernelSoundFormat | null;
}

export interface UnkernelSoundChunk {
  format: UnkernelSoundFormat;
  data: Uint8Array;
  frames: number;
}

export interface UnkernelSoundSink {
  rate?: number;
  onChunk?: (chunk: UnkernelSoundChunk) => number | void;
  onRing?: (ring: SharedArrayBuffer) => void;
  onState?: (state: UnkernelSoundState, event: VmAudioStateEvent) => void;
}

export interface UnkernelSoundSource {
  onState?: (state: UnkernelSoundState, event: VmAudioStateEvent) => void;
  read?: (out: Float32Array, rate: number) => number;
}

export interface UnkernelAudioBridgeOptions {
  preferredRate?: number;
  createMessageChannel?: () => { port1: MessagePort; port2: MessagePort };
}

export interface UnkernelAudioBridgeHandle {
  readonly soundSink: UnkernelSoundSink;
  readonly soundSource: UnkernelSoundSource;
  dispose(): void;
}

let nextAudioConnSeq = 1;

/**
 * Bridges Unkernel's worker-side `kwsnd` SoundSink (playback) and
 * SoundSource (microphone capture) to a transferable main-thread MessagePort
 * consumed by `PcmAudioStream`.
 */
export function createUnkernelAudioBridge(
  onConnection: (port: MessagePort, meta: VmAudioConnectionMeta) => void,
  options: UnkernelAudioBridgeOptions = {},
): UnkernelAudioBridgeHandle | null {
  if (!options.createMessageChannel && typeof MessageChannel === "undefined") {
    return null;
  }

  const preferredRate =
    typeof options.preferredRate === "number" && options.preferredRate > 0
      ? Math.round(options.preferredRate)
      : 48000;
  const createChannel =
    options.createMessageChannel ?? (() => new MessageChannel());

  const { port1, port2 } = createChannel();
  const connectionId = `unkernel-audio-${nextAudioConnSeq++}`;
  const captureQueue = new PcmCaptureQueue();

  let disposed = false;
  let seq = 0;
  let estimatedQueuedSeconds = 0;
  let lastEstimateAt = performance.now();

  port1.onmessage = (ev: MessageEvent<VmAudioBackchannelMessage>) => {
    const msg = ev?.data;
    if (!msg || typeof msg !== "object" || disposed) return;

    if (msg.type === "audio-queued") {
      const sr =
        typeof msg.sampleRate === "number" && msg.sampleRate > 0
          ? msg.sampleRate
          : preferredRate;
      const frames =
        typeof msg.queuedFrames === "number" && msg.queuedFrames >= 0
          ? msg.queuedFrames
          : 0;
      estimatedQueuedSeconds = frames / sr;
      lastEstimateAt = performance.now();
    } else if (msg.type === "audio-capture-pcm") {
      if (msg.data && typeof msg.rate === "number" && msg.rate > 0) {
        captureQueue.push(msg.data, msg.rate);
      }
    }
  };
  port1.start?.();

  onConnection(port2, {
    connectionId,
    engine: "unkernel",
    sampleRate: preferredRate,
  });

  const postMsg = (msg: VmAudioPortMessage, transfer?: Transferable[]) => {
    if (disposed) return;
    try {
      if (transfer && transfer.length > 0) {
        port1.postMessage(msg, transfer);
      } else {
        port1.postMessage(msg);
      }
    } catch {
      /* ignore closed port */
    }
  };

  const soundSink: UnkernelSoundSink = {
    rate: preferredRate,
    onState(state: UnkernelSoundState, event: VmAudioStateEvent): void {
      if (disposed) return;
      postMsg({
        type: "audio-state",
        event,
        rate: state.format?.rate,
        channels: state.format?.channels,
      });
      if (event === "close") {
        estimatedQueuedSeconds = 0;
      }
    },
    onChunk(chunk: UnkernelSoundChunk): number {
      if (disposed || !chunk.frames || !chunk.data?.length) {
        return 0;
      }
      const now = performance.now();
      const elapsedSeconds = Math.max(0, (now - lastEstimateAt) / 1000);
      estimatedQueuedSeconds = Math.max(
        0,
        estimatedQueuedSeconds - elapsedSeconds,
      );
      lastEstimateAt = now;

      const samples = pcmBytesToFloat32(chunk.data, chunk.format.format);
      const chunkSeconds = chunk.frames / Math.max(1, chunk.format.rate);
      estimatedQueuedSeconds = Math.min(
        0.5,
        estimatedQueuedSeconds + chunkSeconds,
      );

      postMsg(
        {
          type: "audio-pcm",
          data: samples,
          channels: chunk.format.channels,
          rate: chunk.format.rate,
          seq: ++seq,
        },
        [samples.buffer],
      );

      return Math.max(
        0,
        Math.round(estimatedQueuedSeconds * chunk.format.rate),
      );
    },
  };

  const soundSource: UnkernelSoundSource = {
    onState(state: UnkernelSoundState, event: VmAudioStateEvent): void {
      if (disposed) return;
      if (event === "start" && state.format) {
        captureQueue.start(state.format.rate);
      } else if (event === "stop" || event === "drain" || event === "close") {
        captureQueue.stop();
      }
      postMsg({
        type: "audio-capture-state",
        event,
        rate: state.format?.rate,
        channels: state.format?.channels,
      });
    },
    read(out: Float32Array, rate: number): number {
      if (disposed) return 0;
      return captureQueue.read(out, rate);
    },
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    captureQueue.stop();
    try {
      port1.postMessage({ type: "audio-end" } satisfies VmAudioPortMessage);
    } catch {
      /* ignore */
    }
    try {
      port1.onmessage = null;
      port1.close?.();
    } catch {
      /* ignore */
    }
  };

  return {
    soundSink,
    soundSource,
    dispose,
  };
}

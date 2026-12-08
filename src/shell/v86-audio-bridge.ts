// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import {
  interleavePlanarStereo,
  type VmAudioConnectionMeta,
  type VmAudioPortMessage,
} from "../utils/audio-pcm-stream.js";

export interface V86EmulatorAudioLike {
  add_listener?: (event: string, listener: (arg: any) => void) => void;
  remove_listener?: (event: string, listener: (arg: any) => void) => void;
  bus?: {
    send?: (name: string, value?: unknown) => void;
  };
}

export interface V86AudioBridgeOptions {
  createMessageChannel?: () => { port1: MessagePort; port2: MessagePort };
}

export interface V86AudioBridgeHandle {
  dispose(): void;
}

const DEFAULT_SB16_RATE = 22050;
const PIT_CLOCK_HZ = 1193181.6666;
const IDLE_POLL_MS = 20;
const MIN_PULL_DELAY_MS = 4;
const MAX_PULL_DELAY_MS = 40;
const LEAD_TIME_MS = 15;

let nextV86AudioConnSeq = 1;

/**
 * Bridges v86's worker-side `emulator.bus` audio events (SB16 DMA DAC, mixer,
 * and PIT PC Speaker) to a transferable main-thread MessagePort while keeping
 * `disable_speaker: true` on `new V86(...)` so DOM-only adapters are avoided.
 */
export function attachV86AudioBridge(
  emulator: V86EmulatorAudioLike | null | undefined,
  onConnection: (port: MessagePort, meta: VmAudioConnectionMeta) => void,
  options: V86AudioBridgeOptions = {},
): V86AudioBridgeHandle | null {
  if (!emulator || typeof emulator.add_listener !== "function") {
    return null;
  }

  if (!options.createMessageChannel && typeof MessageChannel === "undefined") {
    return null;
  }

  const createChannel =
    options.createMessageChannel ?? (() => new MessageChannel());
  const { port1, port2 } = createChannel();
  const connectionId = `v86-audio-${nextV86AudioConnSeq++}`;

  let disposed = false;
  let seq = 0;
  let samplingRate = DEFAULT_SB16_RATE;
  let dacEnabled = false;
  let nextPullAt = 0;
  let pullTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let pcSpeakerEnabled = false;
  let pcSpeakerFreq = 440;

  let masterLeft = 1;
  let masterRight = 1;
  let dacLeft = 1;
  let dacRight = 1;
  let gainLeft = 1;
  let gainRight = 1;

  onConnection(port2, {
    connectionId,
    engine: "v86",
    sampleRate: DEFAULT_SB16_RATE,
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

  const clearTimers = () => {
    if (pullTimer !== null) {
      clearTimeout(pullTimer);
      pullTimer = null;
    }
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const requestDacData = () => {
    if (disposed || !dacEnabled) return;
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
    }
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (!disposed && dacEnabled) {
        requestDacData();
      }
    }, IDLE_POLL_MS);

    try {
      emulator.bus?.send?.("dac-request-data");
    } catch {
      /* ignore bus errors during teardown */
    }
  };

  const emitGain = () => {
    const left = Math.max(0, Math.min(2, masterLeft * dacLeft * gainLeft));
    const right = Math.max(0, Math.min(2, masterRight * dacRight * gainRight));
    postMsg({ type: "audio-gain", left, right });
  };

  const registrations: Array<{ event: string; fn: (arg: any) => void }> = [];
  const listen = (event: string, fn: (arg: any) => void) => {
    registrations.push({ event, fn });
    emulator.add_listener!(event, fn);
  };

  listen("speaker-confirm-initialized", () => {
    emulator.bus?.send?.("speaker-has-initialized");
  });

  listen("dac-tell-sampling-rate", (rate: unknown) => {
    if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
      samplingRate = Math.round(rate);
    }
    postMsg({
      type: "audio-state",
      event: "prepare",
      rate: samplingRate,
      channels: 2,
    });
  });

  listen("dac-enable", () => {
    dacEnabled = true;
    nextPullAt = performance.now();
    postMsg({
      type: "audio-state",
      event: "start",
      rate: samplingRate,
      channels: 2,
    });
    requestDacData();
  });

  listen("dac-disable", () => {
    dacEnabled = false;
    clearTimers();
    postMsg({
      type: "audio-state",
      event: "stop",
      rate: samplingRate,
      channels: 2,
    });
  });

  listen("dac-send-data", (payload: unknown) => {
    if (disposed || !Array.isArray(payload) || payload.length < 2) return;
    const left = payload[0] as Float32Array;
    const right = payload[1] as Float32Array;
    if (!(left instanceof Float32Array) || !(right instanceof Float32Array)) {
      return;
    }

    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }

    const frames = Math.max(left.length, right.length);
    if (frames > 0) {
      const interleaved = interleavePlanarStereo(left, right);
      postMsg(
        {
          type: "audio-pcm",
          data: interleaved,
          channels: 2,
          rate: samplingRate,
          seq: ++seq,
        },
        [interleaved.buffer],
      );
    }

    if (dacEnabled) {
      const now = performance.now();
      const chunkMs = (frames / Math.max(1, samplingRate)) * 1000;
      nextPullAt = Math.max(now, nextPullAt) + chunkMs;
      const delay = Math.max(
        MIN_PULL_DELAY_MS,
        Math.min(
          MAX_PULL_DELAY_MS,
          Math.round(nextPullAt - now - LEAD_TIME_MS),
        ),
      );
      if (pullTimer !== null) {
        clearTimeout(pullTimer);
      }
      pullTimer = setTimeout(() => {
        pullTimer = null;
        requestDacData();
      }, delay);
    }
  });

  listen("mixer-volume", (payload: unknown) => {
    if (!Array.isArray(payload) || payload.length < 3) return;
    const sourceId = Number(payload[0]);
    const channel = Number(payload[1]);
    const db = Number(payload[2]);
    if (!Number.isFinite(db)) return;
    const linear = Math.pow(10, db / 20);
    if (sourceId === 0) {
      if (channel === 0 || channel === 2) masterLeft = linear;
      if (channel === 1 || channel === 2) masterRight = linear;
      emitGain();
    } else if (sourceId === 2) {
      if (channel === 0 || channel === 2) dacLeft = linear;
      if (channel === 1 || channel === 2) dacRight = linear;
      emitGain();
    }
  });

  listen("mixer-gain-left", (db: unknown) => {
    if (typeof db === "number" && Number.isFinite(db)) {
      gainLeft = Math.pow(10, db / 20);
      emitGain();
    }
  });

  listen("mixer-gain-right", (db: unknown) => {
    if (typeof db === "number" && Number.isFinite(db)) {
      gainRight = Math.pow(10, db / 20);
      emitGain();
    }
  });

  listen("pcspeaker-enable", () => {
    pcSpeakerEnabled = true;
    postMsg({
      type: "audio-pcspeaker",
      enabled: true,
      frequency: pcSpeakerFreq,
    });
  });

  listen("pcspeaker-disable", () => {
    pcSpeakerEnabled = false;
    postMsg({
      type: "audio-pcspeaker",
      enabled: false,
    });
  });

  listen("pcspeaker-update", (payload: unknown) => {
    if (!Array.isArray(payload) || payload.length < 2) return;
    const mode = Number(payload[0]);
    const reload = Number(payload[1]);
    const freq =
      mode === 3 && Number.isFinite(reload) && reload > 0
        ? Math.max(0, Math.min(PIT_CLOCK_HZ / reload, 24000))
        : 0;
    pcSpeakerFreq = freq;
    if (pcSpeakerEnabled) {
      postMsg({
        type: "audio-pcspeaker",
        enabled: true,
        frequency: freq,
      });
    }
  });

  // Trigger SB16 mixer initialization
  try {
    emulator.bus?.send?.("speaker-has-initialized");
  } catch {
    /* ignore */
  }

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    dacEnabled = false;
    clearTimers();

    for (const { event, fn } of registrations) {
      try {
        emulator.remove_listener?.(event, fn);
      } catch {
        /* ignore */
      }
    }
    registrations.length = 0;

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

  return { dispose };
}

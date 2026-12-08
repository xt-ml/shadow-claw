import { jest } from "@jest/globals";
import type {
  AudioBusLike,
  AudioHostLike,
  AudioHostState,
  VmAudioPortMessage,
} from "./audio-pcm-stream.js";
import {
  PCM_AUDIO_WORKLET_PROCESSOR_NAME,
  PCM_AUDIO_WORKLET_SOURCE,
  SOUND_FORMAT_S16_LE,
  SOUND_FORMAT_U8,
  createPcmAudioStream,
  interleavePlanarStereo,
  isSilentPcm,
  pcmBytesToFloat32,
} from "./audio-pcm-stream.js";

function createFakeMessagePort() {
  const posted: Array<{ data: unknown; transfer?: Transferable[] }> = [];
  const port: any = {
    onmessage: null as ((ev: MessageEvent) => void) | null,
    postMessage: jest.fn((data: unknown, transfer?: Transferable[]) => {
      posted.push({ data, transfer });
    }),
    close: jest.fn(),
    start: jest.fn(),
  };
  return { port: port as MessagePort, posted };
}

function createFakeAudioContext(
  options: {
    state?: AudioContextState;
    withWorklet?: boolean;
    failWorklet?: boolean;
  } = {},
) {
  const stateListeners = new Set<() => void>();
  let currentState: AudioContextState = options.state ?? "running";
  const createdSources: any[] = [];
  const createdOscillators: any[] = [];
  const createdGains: any[] = [];

  const ctx: any = {
    get state() {
      return currentState;
    },
    set state(next: AudioContextState) {
      currentState = next;
    },
    sampleRate: 48000,
    currentTime: 10,
    destination: { kind: "destination" },
    addEventListener: jest.fn((ev: string, fn: () => void) => {
      if (ev === "statechange") stateListeners.add(fn);
    }),
    removeEventListener: jest.fn((ev: string, fn: () => void) => {
      if (ev === "statechange") stateListeners.delete(fn);
    }),
    resume: jest.fn(async () => {
      currentState = "running";
      for (const fn of stateListeners) fn();
    }),
    createGain: jest.fn(() => {
      const node: any = {
        gain: {
          value: 1,
          setValueAtTime: jest.fn((v: number) => {
            node.gain.value = v;
          }),
        },
        connect: jest.fn(),
        disconnect: jest.fn(),
      };
      createdGains.push(node);
      return node;
    }),
    createBuffer: jest.fn(
      (channels: number, length: number, sampleRate: number) => {
        const planes = Array.from(
          { length: channels },
          () => new Float32Array(length),
        );
        return {
          numberOfChannels: channels,
          length,
          sampleRate,
          copyToChannel: jest.fn((src: Float32Array, ch: number) => {
            planes[ch]!.set(src);
          }),
          getChannelData: (ch: number) => planes[ch]!,
        };
      },
    ),
    createBufferSource: jest.fn(() => {
      const src: any = {
        buffer: null,
        onended: null as (() => void) | null,
        connect: jest.fn(),
        disconnect: jest.fn(),
        start: jest.fn(),
        stop: jest.fn(),
      };
      createdSources.push(src);
      return src;
    }),
    createOscillator: jest.fn(() => {
      const osc: any = {
        type: "sine",
        frequency: {
          value: 440,
          maxValue: 24000,
          setValueAtTime: jest.fn((v: number) => {
            osc.frequency.value = v;
          }),
        },
        connect: jest.fn(),
        disconnect: jest.fn(),
        start: jest.fn(),
        stop: jest.fn(),
      };
      createdOscillators.push(osc);
      return osc;
    }),
  };

  if (options.withWorklet) {
    ctx.audioWorklet = {
      addModule: jest.fn(async () => {
        if (options.failWorklet) {
          throw new Error("worklet blocked");
        }
      }),
    };
  }

  return {
    ctx: ctx as AudioContext,
    createdSources,
    createdOscillators,
    createdGains,
  };
}

function createFakeHost(
  options: {
    initialState?: AudioHostState;
    mayStart?: boolean;
    ctx?: AudioContext | null;
  } = {},
) {
  let currentState: AudioHostState = options.initialState ?? "idle";
  let mayStartFlag = options.mayStart ?? false;
  let ctx = options.ctx ?? null;
  const listeners = new Set<(state: AudioHostState) => void>();
  const busInput = {
    gain: { value: 1, setValueAtTime: jest.fn() },
    connect: jest.fn(),
    disconnect: jest.fn(),
  } as unknown as AudioNode;

  const bus: AudioBusLike = {
    name: "vm",
    getInputNode: jest.fn(() => busInput),
  };

  const host: AudioHostLike = {
    state: {
      get: () => currentState,
    },
    getContext: jest.fn((opts?: { create?: boolean }) => {
      if (!ctx && opts?.create) {
        ctx = createFakeAudioContext({ state: "running" }).ctx;
      }
      return ctx;
    }),
    getBus: jest.fn(() => bus),
    markWaiting: jest.fn(() => {
      if (currentState === "idle" || currentState === "interrupted") {
        currentState = "waiting";
        for (const fn of listeners) fn(currentState);
      }
    }),
    mayStart: jest.fn(() => mayStartFlag),
    resume: jest.fn(async () => {
      mayStartFlag = true;
      currentState = "running";
      if (!ctx) {
        ctx = createFakeAudioContext({ state: "running" }).ctx;
      }
      (ctx as any).state = "running";
      for (const fn of listeners) fn(currentState);
    }),
    subscribe: jest.fn((listener: (state: AudioHostState) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
  };

  return {
    host,
    busInput,
    setState(next: AudioHostState) {
      currentState = next;
      for (const fn of listeners) fn(next);
    },
    setMayStart(v: boolean) {
      mayStartFlag = v;
    },
    setCtx(nextCtx: AudioContext | null) {
      ctx = nextCtx;
    },
  };
}

describe("audio-pcm-stream", () => {
  it("converts U8 and S16_LE PCM bytes to normalized Float32Array", () => {
    const u8 = new Uint8Array([0, 128, 255]);
    const u8Float = pcmBytesToFloat32(u8, SOUND_FORMAT_U8);
    expect(u8Float[0]).toBeCloseTo(-1, 5);
    expect(u8Float[1]).toBe(0);
    expect(u8Float[2]).toBeCloseTo(127 / 128, 5);

    const s16Buf = new ArrayBuffer(4);
    const dv = new DataView(s16Buf);
    dv.setInt16(0, -32768, true);
    dv.setInt16(2, 16384, true);
    const s16Float = pcmBytesToFloat32(
      new Uint8Array(s16Buf),
      SOUND_FORMAT_S16_LE,
    );
    expect(s16Float[0]).toBe(-1);
    expect(s16Float[1]).toBe(0.5);
  });

  it("interleaves planar stereo Float32Arrays and detects silence", () => {
    const left = new Float32Array([0.25, -0.5]);
    const right = new Float32Array([-0.25, 0.75]);
    const interleaved = interleavePlanarStereo(left, right);
    expect(Array.from(interleaved)).toEqual([0.25, -0.25, -0.5, 0.75]);

    expect(isSilentPcm(new Float32Array([0, 0, 0]))).toBe(true);
    expect(isSilentPcm(interleaved)).toBe(false);
  });

  it("exposes a valid AudioWorklet processor source", () => {
    expect(PCM_AUDIO_WORKLET_PROCESSOR_NAME).toBe("shadow-claw-pcm");
    expect(PCM_AUDIO_WORKLET_SOURCE).toContain(
      `registerProcessor("${PCM_AUDIO_WORKLET_PROCESSOR_NAME}"`,
    );
  });

  it("holds pre-unlock PCM until host unlocks and flushes in scheduled-buffer mode", async () => {
    const { ctx, createdSources } = createFakeAudioContext({
      state: "running",
      withWorklet: false,
    });
    const fake = createFakeHost({
      initialState: "idle",
      mayStart: false,
      ctx: null,
    });

    const stream = createPcmAudioStream(fake.host, { busName: "vm" });
    const { port, posted } = createFakeMessagePort();
    stream.attachMessagePort(port);

    const pcm = new Float32Array([0.5, -0.5, 0.25, -0.25]);
    (port.onmessage as any)({
      data: {
        type: "audio-pcm",
        data: pcm,
        channels: 2,
        rate: 48000,
        seq: 1,
      } satisfies VmAudioPortMessage,
    });

    expect(fake.host.markWaiting).toHaveBeenCalled();
    expect(createdSources.length).toBe(0);
    expect(stream.getStats().heldSeconds).toBeGreaterThan(0);

    // Simulate user gesture unlocking the host
    fake.setCtx(ctx);
    await fake.host.resume();

    expect(createdSources.length).toBe(1);
    expect(createdSources[0].start).toHaveBeenCalledTimes(1);
    expect(stream.getStats().heldSeconds).toBe(0);
    expect(stream.getStats().mode).toBe("buffers");
    expect(posted.some((m) => (m.data as any)?.type === "audio-queued")).toBe(
      true,
    );

    stream.dispose();
    expect((port as any).close).toHaveBeenCalled();
  });

  it("plays live PCM over AudioWorkletNode when supported and forwards stats", async () => {
    const origNode = (globalThis as any).AudioWorkletNode;
    const origCreateObjectUrl = URL.createObjectURL;
    const origRevokeObjectUrl = URL.revokeObjectURL;

    const workletPosted: any[] = [];
    let activeWorkletNode: any = null;

    (globalThis as any).AudioWorkletNode = jest.fn(() => {
      activeWorkletNode = {
        port: {
          onmessage: null as ((ev: MessageEvent) => void) | null,
          postMessage: jest.fn((msg: unknown) => {
            workletPosted.push(msg);
          }),
          close: jest.fn(),
        },
        connect: jest.fn(),
        disconnect: jest.fn(),
      };
      return activeWorkletNode;
    });
    URL.createObjectURL = jest.fn(() => "blob:mock-worklet");
    URL.revokeObjectURL = jest.fn();

    try {
      const { ctx } = createFakeAudioContext({
        state: "running",
        withWorklet: true,
      });
      const fake = createFakeHost({
        initialState: "running",
        mayStart: true,
        ctx,
      });

      const stream = createPcmAudioStream(fake.host, { busName: "vm" });
      const { port, posted } = createFakeMessagePort();
      stream.attachMessagePort(port);

      (port.onmessage as any)({
        data: {
          type: "audio-state",
          event: "prepare",
          rate: 44100,
          channels: 2,
        } satisfies VmAudioPortMessage,
      });

      await new Promise((r) => setTimeout(r, 0));

      expect(activeWorkletNode).not.toBeNull();
      expect(stream.getStats().mode).toBe("worklet");

      const chunk = new Float32Array([0.2, -0.2, 0.4, -0.4]);
      (port.onmessage as any)({
        data: {
          type: "audio-pcm",
          data: chunk,
          channels: 2,
          rate: 44100,
          seq: 2,
        } satisfies VmAudioPortMessage,
      });

      expect(workletPosted.some((m) => m.t === "pcm" && m.rate === 44100)).toBe(
        true,
      );

      // Simulate worklet stats report propagating to worker backchannel
      activeWorkletNode.port.onmessage({
        data: { sec: 0.05, underruns: 1, dropped: 2 },
      });

      expect(stream.getStats().underruns).toBe(1);
      expect(stream.getStats().dropped).toBe(2);
      expect(
        posted.some(
          (m) =>
            (m.data as any)?.type === "audio-queued" &&
            (m.data as any)?.queuedFrames === Math.round(0.05 * 44100),
        ),
      ).toBe(true);

      stream.dispose();
      expect(activeWorkletNode.disconnect).toHaveBeenCalled();
    } finally {
      (globalThis as any).AudioWorkletNode = origNode;
      URL.createObjectURL = origCreateObjectUrl;
      URL.revokeObjectURL = origRevokeObjectUrl;
    }
  });

  it("handles v86 gain updates, PC speaker oscillator, and audio-end teardown", () => {
    const { ctx, createdOscillators, createdGains } = createFakeAudioContext({
      state: "running",
      withWorklet: false,
    });
    const fake = createFakeHost({
      initialState: "running",
      mayStart: true,
      ctx,
    });

    const stream = createPcmAudioStream(fake.host, { busName: "vm" });
    const { port } = createFakeMessagePort();
    stream.attachMessagePort(port);

    (port.onmessage as any)({
      data: {
        type: "audio-gain",
        left: 0.5,
        right: 0.5,
      } satisfies VmAudioPortMessage,
    });
    expect(createdGains[0].gain.setValueAtTime).toHaveBeenCalledWith(
      0.5,
      ctx.currentTime,
    );

    (port.onmessage as any)({
      data: {
        type: "audio-pcspeaker",
        enabled: true,
        frequency: 880,
      } satisfies VmAudioPortMessage,
    });
    expect(createdOscillators.length).toBe(1);
    expect(createdOscillators[0].type).toBe("square");
    expect(createdOscillators[0].frequency.setValueAtTime).toHaveBeenCalledWith(
      880,
      ctx.currentTime,
    );
    expect(createdOscillators[0].start).toHaveBeenCalledTimes(1);

    (port.onmessage as any)({
      data: {
        type: "audio-pcspeaker",
        enabled: false,
      } satisfies VmAudioPortMessage,
    });
    // PC speaker gain muted to 0
    expect(createdGains[1].gain.setValueAtTime).toHaveBeenCalledWith(
      0,
      ctx.currentTime,
    );

    (port.onmessage as any)({
      data: { type: "audio-end" } satisfies VmAudioPortMessage,
    });
    stream.dispose();
    expect(createdOscillators[0].stop).toHaveBeenCalled();
  });
});

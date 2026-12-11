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
  PCM_CAPTURE_WORKLET_PROCESSOR_NAME,
  PCM_CAPTURE_WORKLET_SOURCE,
  PcmCaptureQueue,
  SOUND_FORMAT_S16_LE,
  SOUND_FORMAT_U8,
  createPcmAudioCapture,
  createPcmAudioStream,
  interleavePlanarStereo,
  isSilentPcm,
  pcmBytesToFloat32,
  type AudioCaptureState,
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

  it("exposes a valid capture AudioWorklet processor source", () => {
    expect(PCM_CAPTURE_WORKLET_PROCESSOR_NAME).toBe("shadow-claw-pcm-capture");
    expect(PCM_CAPTURE_WORKLET_SOURCE).toContain(
      `registerProcessor("${PCM_CAPTURE_WORKLET_PROCESSOR_NAME}"`,
    );
  });

  describe("PcmCaptureQueue", () => {
    it("reads queued chunks in FIFO order and ignores inactive or mismatched rates", () => {
      const queue = new PcmCaptureQueue();
      const out = new Float32Array(4);

      expect(queue.read(out, 44100)).toBe(0);
      queue.push(new Float32Array([0.1, 0.2]), 44100);
      expect(queue.queued).toBe(0);

      queue.start(44100);
      expect(queue.rate).toBe(44100);

      queue.push(new Float32Array([0.5, 0.6]), 48000);
      expect(queue.queued).toBe(0);

      queue.push(new Float32Array([0.1, 0.2]), 44100);
      queue.push(new Float32Array([0.3, 0.4, 0.5]), 44100);
      expect(queue.queued).toBe(5);

      expect(queue.read(out, 48000)).toBe(0);
      expect(queue.read(out, 44100)).toBe(4);
      expect(Array.from(out).map((n) => Math.round(n * 10) / 10)).toEqual([
        0.1, 0.2, 0.3, 0.4,
      ]);
      expect(queue.queued).toBe(1);

      const tail = new Float32Array(4);
      expect(queue.read(tail, 44100)).toBe(1);
      expect(tail[0]).toBeCloseTo(0.5, 5);
      expect(queue.queued).toBe(0);

      queue.push(new Float32Array([0.7, 0.8]), 44100);
      queue.stop();
      expect(queue.rate).toBe(0);
      expect(queue.queued).toBe(0);
      expect(queue.read(out, 44100)).toBe(0);
    });

    it("trims oldest samples when buffer exceeds 0.2s down to 0.05s", () => {
      const queue = new PcmCaptureQueue();
      queue.start(1000); // max = 200 samples, target = 50 samples

      const chunk1 = new Float32Array(120).fill(1);
      const chunk2 = new Float32Array(120).fill(2);
      queue.push(chunk1, 1000);
      queue.push(chunk2, 1000);

      expect(queue.dropped).toBe(190);
      expect(queue.queued).toBe(50);

      const out = new Float32Array(50);
      expect(queue.read(out, 1000)).toBe(50);
      expect(out[0]).toBe(2);
      expect(out[49]).toBe(2);
    });
  });

  describe("PcmAudioCapture and port integration", () => {
    it("does not request getUserMedia on open/prepare/close", () => {
      const getUserMedia = jest.fn();
      const { ctx } = createFakeAudioContext({
        state: "running",
        withWorklet: true,
      });
      const fake = createFakeHost({
        initialState: "running",
        mayStart: true,
        ctx,
      });

      const capture = createPcmAudioCapture(fake.host, { getUserMedia });
      capture.handleState("open");
      capture.handleState("prepare", 44100);
      capture.handleState("close");

      expect(getUserMedia).not.toHaveBeenCalled();
      expect(capture.state.get()).toBe("idle");
      capture.dispose();
    });

    it("requests getUserMedia on start, routes through silentGain(0), forwards chunks, and stops tracks on close", async () => {
      const { ctx, createdGains } = createFakeAudioContext({
        state: "running",
        withWorklet: true,
      });
      const mediaSourceNode: any = {
        connect: jest.fn(),
        disconnect: jest.fn(),
      };
      (ctx as any).createMediaStreamSource = jest.fn(() => mediaSourceNode);

      const track = { stop: jest.fn() };
      const fakeStream = {
        getTracks: jest.fn(() => [track]),
      } as unknown as MediaStream;
      const getUserMedia = jest.fn(async () => fakeStream);

      const workletPosted: any[] = [];
      let activeWorkletNode: any = null;
      const origNode = (globalThis as any).AudioWorkletNode;
      const origCreateObjectUrl = URL.createObjectURL;
      const origRevokeObjectUrl = URL.revokeObjectURL;

      (globalThis as any).AudioWorkletNode = jest.fn(() => {
        activeWorkletNode = {
          port: {
            onmessage: null as any,
            postMessage: jest.fn((m: any) => workletPosted.push(m)),
            close: jest.fn(),
          },
          connect: jest.fn(),
          disconnect: jest.fn(),
        };
        return activeWorkletNode;
      });
      URL.createObjectURL = jest.fn(() => "blob:capture-worklet");
      URL.revokeObjectURL = jest.fn();

      try {
        const fake = createFakeHost({
          initialState: "running",
          mayStart: true,
          ctx,
        });
        const chunks: Array<{ data: Float32Array; rate: number }> = [];
        const states: AudioCaptureState[] = [];

        const capture = createPcmAudioCapture(fake.host, {
          getUserMedia,
          onChunk: (data, rate) => chunks.push({ data, rate }),
          onStateChange: (s) => states.push(s),
        });

        capture.handleState("open");
        capture.handleState("prepare", 44100);
        capture.handleState("start", 44100);

        await new Promise((r) => setTimeout(r, 0));
        await new Promise((r) => setTimeout(r, 0));

        expect(getUserMedia).toHaveBeenCalledWith({
          audio: { channelCount: { ideal: 1 } },
          video: false,
        });
        expect((ctx as any).createMediaStreamSource).toHaveBeenCalledWith(
          fakeStream,
        );
        expect(mediaSourceNode.connect).toHaveBeenCalledWith(activeWorkletNode);
        expect(createdGains).toHaveLength(1);
        expect(createdGains[0].gain.value).toBe(0);
        expect(activeWorkletNode.connect).toHaveBeenCalledWith(createdGains[0]);
        expect(createdGains[0].connect).toHaveBeenCalledWith(ctx.destination);
        expect(workletPosted).toContainEqual({ t: "rate", rate: 44100 });
        expect(capture.state.get()).toBe("running");

        const emitted = new Float32Array([0.25, -0.25]);
        activeWorkletNode.port.onmessage({ data: { d: emitted, rate: 44100 } });
        expect(chunks).toEqual([{ data: emitted, rate: 44100 }]);

        capture.handleState("stop");
        expect(workletPosted).toContainEqual({ t: "rate", rate: 0 });
        expect(track.stop).not.toHaveBeenCalled();

        capture.handleState("close");
        expect(track.stop).toHaveBeenCalledTimes(1);
        expect(capture.state.get()).toBe("idle");
        expect(states).toContain("asking");
        expect(states).toContain("running");

        capture.dispose();
        expect(capture.state.get()).toBe("closed");
      } finally {
        (globalThis as any).AudioWorkletNode = origNode;
        URL.createObjectURL = origCreateObjectUrl;
        URL.revokeObjectURL = origRevokeObjectUrl;
      }
    });

    it("stops late-resolving getUserMedia tracks when closed or disposed while asking", async () => {
      const { ctx } = createFakeAudioContext({
        state: "running",
        withWorklet: true,
      });
      (ctx as any).createMediaStreamSource = jest.fn();

      let resolveGum!: (stream: MediaStream) => void;
      const getUserMedia = jest.fn(
        () =>
          new Promise<MediaStream>((resolve) => {
            resolveGum = resolve;
          }),
      );
      const track = { stop: jest.fn() };
      const lateStream = {
        getTracks: jest.fn(() => [track]),
      } as unknown as MediaStream;

      const fake = createFakeHost({
        initialState: "running",
        mayStart: true,
        ctx,
      });
      const capture = createPcmAudioCapture(fake.host, { getUserMedia });
      capture.handleState("start", 48000);
      expect(capture.state.get()).toBe("asking");

      capture.handleState("close");
      resolveGum(lateStream);
      await new Promise((r) => setTimeout(r, 0));

      expect(track.stop).toHaveBeenCalledTimes(1);
      expect((ctx as any).createMediaStreamSource).not.toHaveBeenCalled();
      capture.dispose();
    });

    it("transitions to denied on NotAllowedError and allows retrying after close", async () => {
      const { ctx } = createFakeAudioContext({
        state: "running",
        withWorklet: true,
      });
      const deniedErr = Object.assign(new Error("Permission denied"), {
        name: "NotAllowedError",
      });
      const track = { stop: jest.fn() };
      const getUserMedia = jest
        .fn<() => Promise<MediaStream>>()
        .mockRejectedValueOnce(deniedErr)
        .mockResolvedValueOnce({
          getTracks: () => [track],
        } as unknown as MediaStream);
      (ctx as any).createMediaStreamSource = jest.fn(() => ({
        connect: jest.fn(),
        disconnect: jest.fn(),
      }));

      const fake = createFakeHost({
        initialState: "running",
        mayStart: true,
        ctx,
      });
      const capture = createPcmAudioCapture(fake.host, {
        getUserMedia,
      });

      capture.handleState("start", 48000);
      await new Promise((r) => setTimeout(r, 0));
      expect(capture.state.get()).toBe("denied");

      // Further start attempts while refused do not re-prompt until close resets
      capture.handleState("start", 48000);
      expect(getUserMedia).toHaveBeenCalledTimes(1);

      capture.handleState("close");
      expect(capture.state.get()).toBe("idle");

      capture.handleState("start", 48000);
      await new Promise((r) => setTimeout(r, 0));
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      capture.dispose();
    });

    it("falls back to createScriptProcessor when AudioWorklet is unavailable", async () => {
      const { ctx, createdGains } = createFakeAudioContext({
        state: "running",
        withWorklet: false,
      });
      const mediaSourceNode: any = {
        connect: jest.fn(),
        disconnect: jest.fn(),
      };
      let scriptNode: any = null;
      (ctx as any).createMediaStreamSource = jest.fn(() => mediaSourceNode);
      (ctx as any).createScriptProcessor = jest.fn(() => {
        scriptNode = {
          onaudioprocess: null as any,
          connect: jest.fn(),
          disconnect: jest.fn(),
        };
        return scriptNode;
      });

      const track = { stop: jest.fn() };
      const getUserMedia = jest.fn(
        async () =>
          ({
            getTracks: () => [track],
          }) as unknown as MediaStream,
      );

      const fake = createFakeHost({
        initialState: "running",
        mayStart: true,
        ctx,
      });
      const chunks: Array<{ data: Float32Array; rate: number }> = [];
      const capture = createPcmAudioCapture(fake.host, {
        getUserMedia,
        onChunk: (data, rate) => chunks.push({ data, rate }),
      });

      capture.handleState("start", 24000);
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));

      expect((ctx as any).createScriptProcessor).toHaveBeenCalledWith(
        2048,
        1,
        1,
      );
      expect(mediaSourceNode.connect).toHaveBeenCalledWith(scriptNode);
      expect(createdGains[0].gain.value).toBe(0);
      expect(scriptNode.connect).toHaveBeenCalledWith(createdGains[0]);

      const inputBuf = new Float32Array([0.2, 0.4, 0.6, 0.8]);
      scriptNode.onaudioprocess({
        inputBuffer: {
          numberOfChannels: 1,
          length: inputBuf.length,
          getChannelData: () => inputBuf,
        },
      });
      expect(chunks).toHaveLength(1);
      expect(chunks[0]!.rate).toBe(24000);
      expect(chunks[0]!.data.length).toBeGreaterThan(0);

      capture.dispose();
      expect(track.stop).toHaveBeenCalledTimes(1);
    });

    it("supports custom inputNode without calling getUserMedia and wires bidirectional PcmAudioStream port", async () => {
      const { ctx } = createFakeAudioContext({
        state: "running",
        withWorklet: true,
      });
      const customInputNode = {
        connect: jest.fn(),
        disconnect: jest.fn(),
      } as unknown as AudioNode;
      const getUserMedia = jest.fn();

      let activeWorkletNode: any = null;
      const origNode = (globalThis as any).AudioWorkletNode;
      const origCreateObjectUrl = URL.createObjectURL;
      const origRevokeObjectUrl = URL.revokeObjectURL;

      (globalThis as any).AudioWorkletNode = jest.fn(() => {
        activeWorkletNode = {
          port: {
            onmessage: null as any,
            postMessage: jest.fn(),
            close: jest.fn(),
          },
          connect: jest.fn(),
          disconnect: jest.fn(),
        };
        return activeWorkletNode;
      });
      URL.createObjectURL = jest.fn(() => "blob:capture-worklet");
      URL.revokeObjectURL = jest.fn();

      try {
        const fake = createFakeHost({
          initialState: "running",
          mayStart: true,
          ctx,
        });
        const stream = createPcmAudioStream(fake.host, {
          busName: "vm",
          capture: {
            inputNode: customInputNode,
            getUserMedia,
          },
        });
        const { port, posted } = createFakeMessagePort();
        stream.attachMessagePort(port);

        (port.onmessage as any)({
          data: {
            type: "audio-capture-state",
            event: "start",
            rate: 44100,
          } satisfies VmAudioPortMessage,
        });

        await new Promise((r) => setTimeout(r, 0));
        await new Promise((r) => setTimeout(r, 0));

        expect(getUserMedia).not.toHaveBeenCalled();
        expect((customInputNode as any).connect).toHaveBeenCalledWith(
          activeWorkletNode,
        );
        expect(stream.getCaptureState()).toBe("running");

        const captured = new Float32Array([0.1, -0.1, 0.2]);
        activeWorkletNode.port.onmessage({
          data: { d: captured, rate: 44100 },
        });

        expect(posted).toHaveLength(1);
        expect(posted[0]?.data).toEqual({
          type: "audio-capture-pcm",
          data: captured,
          rate: 44100,
          seq: 1,
        });
        expect(posted[0]?.transfer).toEqual([captured.buffer]);

        (port.onmessage as any)({
          data: { type: "audio-end" } satisfies VmAudioPortMessage,
        });
        expect(stream.getCaptureState()).toBe("idle");

        stream.dispose();
        expect(stream.getCaptureState()).toBe("closed");
      } finally {
        (globalThis as any).AudioWorkletNode = origNode;
        URL.createObjectURL = origCreateObjectUrl;
        URL.revokeObjectURL = origRevokeObjectUrl;
      }
    });
  });
});

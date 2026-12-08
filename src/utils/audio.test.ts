import { jest } from "@jest/globals";
import {
  AudioHost,
  acquireAudioLeaderLock,
  createAudioHost,
  getSharedAudioHost,
  resetSharedAudioHost,
} from "./audio.js";

function createMockAudioContext(initialState: AudioContextState = "running") {
  let state: AudioContextState = initialState;
  const listeners = new Set<() => void>();
  const gains: any[] = [];
  const analysers: any[] = [];
  const compressors: any[] = [];

  const ctx: any = {
    get state() {
      return state;
    },
    set state(next: AudioContextState) {
      state = next;
    },
    sampleRate: 48000,
    currentTime: 5,
    destination: { kind: "destination" },
    addEventListener: jest.fn((ev: string, fn: () => void) => {
      if (ev === "statechange") listeners.add(fn);
    }),
    removeEventListener: jest.fn((ev: string, fn: () => void) => {
      if (ev === "statechange") listeners.delete(fn);
    }),
    resume: jest.fn(async () => {
      state = "running";
      for (const fn of listeners) fn();
    }),
    close: jest.fn(async () => {
      state = "closed";
      for (const fn of listeners) fn();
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
      gains.push(node);
      return node;
    }),
    createDynamicsCompressor: jest.fn(() => {
      const node: any = {
        threshold: { value: -6 },
        knee: { value: 6 },
        ratio: { value: 12 },
        attack: { value: 0.003 },
        release: { value: 0.1 },
        connect: jest.fn(),
        disconnect: jest.fn(),
      };
      compressors.push(node);
      return node;
    }),
    createAnalyser: jest.fn(() => {
      const node: any = {
        fftSize: 2048,
        connect: jest.fn(),
        disconnect: jest.fn(),
      };
      analysers.push(node);
      return node;
    }),
    createBuffer: jest.fn((ch: number, len: number, sr: number) => ({
      numberOfChannels: ch,
      length: len,
      sampleRate: sr,
    })),
    createBufferSource: jest.fn(() => ({
      buffer: null,
      connect: jest.fn(),
      start: jest.fn(),
    })),
  };

  return {
    ctx: ctx as AudioContext,
    gains,
    analysers,
    compressors,
    triggerState(next: AudioContextState) {
      state = next;
      for (const fn of listeners) fn();
    },
  };
}

describe("audio host", () => {
  afterEach(async () => {
    await resetSharedAudioHost();
  });

  it("stays lazy until context creation is requested and updates signals on resume", async () => {
    const mock = createMockAudioContext("suspended");
    const Ctor = jest.fn(() => mock.ctx) as unknown as typeof AudioContext;
    const host = createAudioHost({
      AudioContextClass: Ctor,
      autoArmGestures: false,
    });

    expect(host.state.get()).toBe("idle");
    expect(host.sampleRate.get()).toBe(0);
    expect(host.getContext({ create: false })).toBeNull();
    expect(Ctor).not.toHaveBeenCalled();

    host.markWaiting();
    expect(host.state.get()).toBe("waiting");

    // Calling resume without create does not construct AudioContext eagerly
    await host.resume({ create: false });
    expect(host.unlocked.get()).toBe(true);
    expect(Ctor).not.toHaveBeenCalled();

    const ctx = host.getContext({ create: true });
    expect(ctx).toBe(mock.ctx);
    expect(host.sampleRate.get()).toBe(48000);
    expect(mock.compressors.length).toBe(1);

    await host.resume();
    expect(host.state.get()).toBe("running");

    await host.close();
    expect(host.state.get()).toBe("closed");
    expect(mock.ctx.close).toHaveBeenCalled();
  });

  it("provides isolated named buses with mute, volume, tap output, and analyser", async () => {
    const mock = createMockAudioContext("running");
    const host = new AudioHost({
      audioContext: mock.ctx,
      autoArmGestures: false,
    });

    const vmBus = host.getBus("vm");
    const sysBus = host.getBus("system");
    expect(host.getBus("vm")).toBe(vmBus);
    expect(vmBus).not.toBe(sysBus);

    const vmInput = vmBus.getInputNode() as any;
    const vmOutput = vmBus.getOutputNode() as any;
    const vmAnalyser = vmBus.getAnalyserNode() as any;
    expect(vmInput).toBeTruthy();
    expect(vmOutput).toBe(vmInput);
    expect(vmAnalyser).toBeTruthy();

    vmBus.setVolume(0.6);
    expect(vmBus.volume.get()).toBe(0.6);
    expect(vmInput.gain.setValueAtTime).toHaveBeenCalledWith(0.6, 5);

    expect(vmBus.toggleMuted()).toBe(true);
    expect(vmBus.muted.get()).toBe(true);
    expect(vmInput.gain.setValueAtTime).toHaveBeenCalledWith(0, 5);

    expect(vmBus.toggleMuted()).toBe(false);
    expect(vmInput.gain.setValueAtTime).toHaveBeenCalledWith(0.6, 5);

    host.setMuted(true);
    expect(host.muted.get()).toBe(true);
    host.setVolume(0.8);
    expect(host.volume.get()).toBe(0.8);

    await host.close();
  });

  it("shares a global singleton via getSharedAudioHost and resets cleanly", async () => {
    const a = getSharedAudioHost();
    const b = getSharedAudioHost();
    expect(a).toBe(b);
    expect((globalThis as any).__shadowClawAudioHost).toBe(a);

    await resetSharedAudioHost();
    const c = getSharedAudioHost();
    expect(c).not.toBe(a);
  });

  it("supports acquireAudioLeaderLock with Web Locks and fallback", async () => {
    const origLocks = (navigator as any).locks;
    const onAcquired = jest.fn(async () => {});

    try {
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: {
          request: jest.fn(
            async (
              _name: string,
              _opts: unknown,
              cb: (lock: unknown) => Promise<void>,
            ) => {
              await cb({ name: "test-lock" });
            },
          ),
        },
      });
      const acquired = await acquireAudioLeaderLock("test-lock", onAcquired, {
        ifAvailable: true,
      });
      expect(acquired).toBe(true);
      expect(onAcquired).toHaveBeenCalledTimes(1);

      // Unavailable lock returns false
      (navigator as any).locks.request = jest.fn(
        async (
          _name: string,
          _opts: unknown,
          cb: (lock: unknown) => Promise<void>,
        ) => {
          await cb(null);
        },
      );
      const unavailable = await acquireAudioLeaderLock(
        "test-lock",
        onAcquired,
        {
          ifAvailable: true,
        },
      );
      expect(unavailable).toBe(false);
    } finally {
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: origLocks,
      });
    }
  });
});

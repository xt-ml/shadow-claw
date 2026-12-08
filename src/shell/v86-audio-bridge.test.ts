import { jest } from "@jest/globals";
import { attachV86AudioBridge } from "./v86-audio-bridge.js";

function createFakeV86Emulator() {
  const listeners = new Map<string, Set<(arg: any) => void>>();
  const busSent: Array<{ name: string; value?: unknown }> = [];

  const emulator: any = {
    add_listener: jest.fn((event: string, fn: (arg: any) => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
    }),
    remove_listener: jest.fn((event: string, fn: (arg: any) => void) => {
      listeners.get(event)?.delete(fn);
    }),
    bus: {
      send: jest.fn((name: string, value?: unknown) => {
        busSent.push({ name, value });
      }),
    },
    emit(event: string, arg?: any) {
      for (const fn of listeners.get(event) ?? []) {
        fn(arg);
      }
    },
  };

  return { emulator, busSent, listeners };
}

function createFakeChannel() {
  const postedToMain: Array<{ data: unknown; transfer?: Transferable[] }> = [];
  const port1: any = {
    onmessage: null,
    postMessage: jest.fn((data: unknown, transfer?: Transferable[]) => {
      postedToMain.push({ data, transfer });
    }),
    close: jest.fn(),
    start: jest.fn(),
  };
  const port2: any = {
    postMessage: jest.fn(),
    close: jest.fn(),
  };
  return {
    port1: port1 as MessagePort,
    port2: port2 as MessagePort,
    postedToMain,
  };
}

describe("v86-audio-bridge", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("bridges SB16 DAC pull pump, mixer gain, and PC speaker events", () => {
    const { emulator, busSent, listeners } = createFakeV86Emulator();
    const channel = createFakeChannel();
    const onConnection = jest.fn();

    const handle = attachV86AudioBridge(emulator, onConnection, {
      createMessageChannel: () => ({
        port1: channel.port1,
        port2: channel.port2,
      }),
    });

    expect(handle).not.toBeNull();
    expect(onConnection).toHaveBeenCalledWith(
      channel.port2,
      expect.objectContaining({
        engine: "v86",
        sampleRate: 22050,
      }),
    );
    expect(busSent.some((m) => m.name === "speaker-has-initialized")).toBe(
      true,
    );

    // Sampling rate + enable triggers pull pump
    emulator.emit("dac-tell-sampling-rate", 44100);
    expect(channel.postedToMain[0]?.data).toEqual({
      type: "audio-state",
      event: "prepare",
      rate: 44100,
      channels: 2,
    });

    busSent.length = 0;
    emulator.emit("dac-enable");
    expect(channel.postedToMain[1]?.data).toEqual({
      type: "audio-state",
      event: "start",
      rate: 44100,
      channels: 2,
    });
    expect(busSent.some((m) => m.name === "dac-request-data")).toBe(true);

    // Planar stereo chunk arrives
    const left = new Float32Array([0.1, 0.2]);
    const right = new Float32Array([-0.1, -0.2]);
    emulator.emit("dac-send-data", [left, right]);

    const pcmMsg = channel.postedToMain[2];
    expect((pcmMsg?.data as any).type).toBe("audio-pcm");
    expect((pcmMsg?.data as any).rate).toBe(44100);
    expect((pcmMsg?.data as any).channels).toBe(2);
    expect(Array.from((pcmMsg?.data as any).data)).toEqual([
      expect.closeTo(0.1, 5),
      expect.closeTo(-0.1, 5),
      expect.closeTo(0.2, 5),
      expect.closeTo(-0.2, 5),
    ]);
    expect(pcmMsg?.transfer).toHaveLength(1);

    // Advance timers to verify pull pump keeps requesting while dacEnabled
    busSent.length = 0;
    jest.advanceTimersByTime(50);
    expect(busSent.some((m) => m.name === "dac-request-data")).toBe(true);

    // Mixer gain update
    emulator.emit("mixer-volume", [0, 2, -6]);
    const gainMsg = channel.postedToMain.find(
      (m) => (m.data as any)?.type === "audio-gain",
    )?.data as any;
    expect(gainMsg).toBeDefined();
    expect(gainMsg.left).toBeCloseTo(Math.pow(10, -6 / 20), 4);
    expect(gainMsg.right).toBeCloseTo(Math.pow(10, -6 / 20), 4);

    // PC speaker update and enable/disable
    emulator.emit("pcspeaker-update", [3, 1193]);
    emulator.emit("pcspeaker-enable");
    const pcEnableMsg = channel.postedToMain.at(-1)?.data as any;
    expect(pcEnableMsg.type).toBe("audio-pcspeaker");
    expect(pcEnableMsg.enabled).toBe(true);
    expect(pcEnableMsg.frequency).toBeCloseTo(1193181.6666 / 1193, 1);

    emulator.emit("pcspeaker-disable");
    expect(channel.postedToMain.at(-1)?.data).toEqual({
      type: "audio-pcspeaker",
      enabled: false,
    });

    // DAC disable stops pump
    emulator.emit("dac-disable");
    expect(channel.postedToMain.at(-1)?.data).toEqual({
      type: "audio-state",
      event: "stop",
      rate: 44100,
      channels: 2,
    });
    busSent.length = 0;
    jest.advanceTimersByTime(100);
    expect(busSent.some((m) => m.name === "dac-request-data")).toBe(false);

    // Dispose cleans up listeners and port
    handle!.dispose();
    expect(channel.postedToMain.at(-1)?.data).toEqual({ type: "audio-end" });
    expect((channel.port1 as any).close).toHaveBeenCalled();
    for (const set of listeners.values()) {
      expect(set.size).toBe(0);
    }
  });
});

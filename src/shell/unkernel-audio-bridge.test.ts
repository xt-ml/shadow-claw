import { jest } from "@jest/globals";
import {
  SOUND_FORMAT_S16_LE,
  SOUND_FORMAT_U8,
} from "../utils/audio-pcm-stream.js";
import { createUnkernelAudioBridge } from "./unkernel-audio-bridge.js";

function createFakeChannel() {
  const postedToMain: Array<{ data: unknown; transfer?: Transferable[] }> = [];
  const port1: any = {
    onmessage: null as ((ev: MessageEvent) => void) | null,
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

describe("unkernel-audio-bridge", () => {
  it("transfers converted PCM chunks, state events, and tracks queued frames", () => {
    const channel = createFakeChannel();
    const onConnection = jest.fn();

    const bridge = createUnkernelAudioBridge(onConnection, {
      preferredRate: 48000,
      createMessageChannel: () => ({
        port1: channel.port1,
        port2: channel.port2,
      }),
    });

    expect(bridge).not.toBeNull();
    expect(onConnection).toHaveBeenCalledWith(
      channel.port2,
      expect.objectContaining({
        engine: "unkernel",
        sampleRate: 48000,
      }),
    );
    expect(bridge!.soundSink.rate).toBe(48000);

    bridge!.soundSink.onState?.(
      {
        open: true,
        playing: false,
        format: {
          rate: 44100,
          channels: 2,
          format: SOUND_FORMAT_S16_LE,
          frameBytes: 4,
        },
      },
      "prepare",
    );

    expect(channel.postedToMain[0]?.data).toEqual({
      type: "audio-state",
      event: "prepare",
      rate: 44100,
      channels: 2,
    });

    const pcmBytes = new Uint8Array(8);
    const dv = new DataView(pcmBytes.buffer);
    dv.setInt16(0, 16384, true);
    dv.setInt16(2, -16384, true);
    dv.setInt16(4, 32767, true);
    dv.setInt16(6, -32768, true);

    const queued = bridge!.soundSink.onChunk?.({
      format: {
        rate: 44100,
        channels: 2,
        format: SOUND_FORMAT_S16_LE,
        frameBytes: 4,
      },
      data: pcmBytes,
      frames: 2,
    });

    expect(typeof queued).toBe("number");
    expect(queued).toBeGreaterThanOrEqual(2);

    const pcmMsg = channel.postedToMain[1];
    expect((pcmMsg?.data as any).type).toBe("audio-pcm");
    expect((pcmMsg?.data as any).channels).toBe(2);
    expect((pcmMsg?.data as any).rate).toBe(44100);
    expect((pcmMsg?.data as any).data).toBeInstanceOf(Float32Array);
    expect(pcmMsg?.transfer).toHaveLength(1);

    // U8 mono chunk
    bridge!.soundSink.onChunk?.({
      format: {
        rate: 22050,
        channels: 1,
        format: SOUND_FORMAT_U8,
        frameBytes: 1,
      },
      data: new Uint8Array([0, 128]),
      frames: 2,
    });
    const u8Msg = channel.postedToMain[2]?.data as any;
    expect(u8Msg.data[0]).toBeCloseTo(-1, 5);
    expect(u8Msg.data[1]).toBe(0);

    // Backchannel queued frames update
    (channel.port1 as any).onmessage?.({
      data: { type: "audio-queued", queuedFrames: 1024, sampleRate: 44100 },
    });

    const afterBackchannel = bridge!.soundSink.onChunk?.({
      format: {
        rate: 44100,
        channels: 2,
        format: SOUND_FORMAT_S16_LE,
        frameBytes: 4,
      },
      data: pcmBytes,
      frames: 2,
    });
    expect(afterBackchannel).toBeGreaterThanOrEqual(1000);

    bridge!.dispose();
    expect(channel.postedToMain.at(-1)?.data).toEqual({ type: "audio-end" });
    expect((channel.port1 as any).close).toHaveBeenCalled();

    // Post-dispose calls are no-ops
    expect(
      bridge!.soundSink.onChunk?.({
        format: {
          rate: 44100,
          channels: 2,
          format: SOUND_FORMAT_S16_LE,
          frameBytes: 4,
        },
        data: pcmBytes,
        frames: 2,
      }),
    ).toBe(0);
  });
});

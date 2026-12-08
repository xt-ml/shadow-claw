import { jest } from "@jest/globals";
import { createAudioHost, resetSharedAudioHost } from "../../../utils/audio.js";
import {
  disposeActiveVmAudioConnection,
  handleOrchestratorAudioConnection,
} from "./handle-orchestrator-audio-connection.js";

function createFakePort() {
  return {
    onmessage: null as ((ev: MessageEvent) => void) | null,
    postMessage: jest.fn(),
    close: jest.fn(),
    start: jest.fn(),
  } as unknown as MessagePort;
}

describe("handleOrchestratorAudioConnection", () => {
  afterEach(async () => {
    disposeActiveVmAudioConnection();
    await resetSharedAudioHost();
  });

  it("ignores missing port and disposes previous stream when a new connection attaches", () => {
    const host = createAudioHost({ autoArmGestures: false });

    expect(handleOrchestratorAudioConnection(null, host)).toBeNull();

    const port1 = createFakePort();
    const stream1 = handleOrchestratorAudioConnection(
      {
        connectionId: "unkernel-audio-1",
        engine: "unkernel",
        sampleRate: 48000,
        port: port1,
      },
      host,
    );
    expect(stream1).not.toBeNull();
    expect(stream1!.busName).toBe("vm");

    const port2 = createFakePort();
    const stream2 = handleOrchestratorAudioConnection(
      {
        connectionId: "v86-audio-1",
        engine: "v86",
        sampleRate: 22050,
        port: port2,
      },
      host,
    );
    expect(stream2).not.toBeNull();
    expect(stream2).not.toBe(stream1);
    expect((port1 as any).close).toHaveBeenCalledTimes(1);

    disposeActiveVmAudioConnection();
    expect((port2 as any).close).toHaveBeenCalledTimes(1);
  });
});

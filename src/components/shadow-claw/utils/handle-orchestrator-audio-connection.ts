import {
  createPcmAudioStream,
  getSharedAudioHost,
  type AudioHostLike,
  type PcmAudioStream,
} from "../../../utils/audio.js";
import type { VMAudioConnectionPayload } from "../../../subsystems/worker/types.js";

let activeVmAudioStream: PcmAudioStream | null = null;

/**
 * Attaches an incoming WebVM audio MessagePort to ShadowClaw's shared
 * `"vm"` Web Audio bus, disposing any previous VM stream first.
 */
export function handleOrchestratorAudioConnection(
  payload: Partial<VMAudioConnectionPayload> | null | undefined,
  host: AudioHostLike = getSharedAudioHost(),
): PcmAudioStream | null {
  const port = payload?.port;
  if (!port) {
    return null;
  }

  disposeActiveVmAudioConnection();

  const stream = createPcmAudioStream(host, {
    busName: "vm",
    log: (msg) => console.log(msg),
  });
  stream.attachMessagePort(port);
  activeVmAudioStream = stream;
  return stream;
}

/**
 * Disposes any currently active WebVM audio stream.
 */
export function disposeActiveVmAudioConnection(): void {
  if (!activeVmAudioStream) {
    return;
  }
  const stream = activeVmAudioStream;
  activeVmAudioStream = null;
  stream.dispose();
}

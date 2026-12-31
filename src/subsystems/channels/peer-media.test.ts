import { jest } from "@jest/globals";
import { CALL_METHOD } from "./peer-protocol.js";
import {
  CallAudioBusBridge,
  DEFAULT_ROOM_VIDEO_CAP,
  PeerMediaManager,
  type MediaConnectionLike,
  type PeerMediaDeviceAdapter,
  type PeerMediaTransport,
} from "./peer-media.js";

function makeFakeTrack(kind: "audio" | "video", id: string) {
  const listeners = new Map<string, Array<() => void>>();
  return {
    id,
    kind,
    enabled: true,
    readyState: "live",
    stop: jest.fn(function (this: any) {
      this.readyState = "ended";
    }),
    addEventListener: jest.fn((evt: string, cb: () => void) => {
      const list = listeners.get(evt) ?? [];
      list.push(cb);
      listeners.set(evt, list);
    }),
    removeEventListener: jest.fn((evt: string, cb: () => void) => {
      const list = (listeners.get(evt) ?? []).filter((x) => x !== cb);
      listeners.set(evt, list);
    }),
    emit(evt: string) {
      for (const cb of listeners.get(evt) ?? []) {
        cb();
      }
    },
  };
}

function makeFakeStream(
  audioTracks: ReturnType<typeof makeFakeTrack>[] = [],
  videoTracks: ReturnType<typeof makeFakeTrack>[] = [],
) {
  const all = [...audioTracks, ...videoTracks];
  return {
    getTracks: () => all,
    getAudioTracks: () => audioTracks,
    getVideoTracks: () => videoTracks,
  } as unknown as MediaStream;
}

function makeFakeMediaCall(peer: string): MediaConnectionLike & {
  emit: (evt: string, ...args: any[]) => void;
  answer: jest.Mock;
  close: jest.Mock;
  senderReplaceTrack: jest.Mock;
} {
  const handlers = new Map<string, Array<(...args: any[]) => void>>();
  const senderReplaceTrack = jest.fn(async () => {});
  return {
    peer,
    peerConnection: {
      getSenders: () => [
        {
          track: { kind: "video" },
          replaceTrack: senderReplaceTrack,
        },
      ],
    } as any,
    answer: jest.fn(),
    close: jest.fn(),
    on(evt: string, cb: (...args: any[]) => void) {
      const list = handlers.get(evt) ?? [];
      list.push(cb);
      handlers.set(evt, list);
    },
    emit(evt: string, ...args: any[]) {
      for (const cb of handlers.get(evt) ?? []) {
        cb(...args);
      }
    },
    senderReplaceTrack,
  };
}

function makeTransport(): PeerMediaTransport & {
  sent: Array<{ peerId: string; method: string; params: unknown }>;
  calls: Array<ReturnType<typeof makeFakeMediaCall> & { stream: MediaStream }>;
} {
  const sent: Array<{ peerId: string; method: string; params: unknown }> = [];
  const calls: Array<
    ReturnType<typeof makeFakeMediaCall> & { stream: MediaStream }
  > = [];
  return {
    localPeerId: "me",
    sent,
    calls,
    sendNotification: jest.fn(
      (peerId: string, method: string, params: unknown) => {
        sent.push({ peerId, method, params });
        return true;
      },
    ),
    callPeer: jest.fn((peerId: string, stream: MediaStream) => {
      const c = Object.assign(makeFakeMediaCall(peerId), { stream });
      calls.push(c);
      return c;
    }),
  };
}

function makeDevices(
  opts: {
    getUserMediaFail?: boolean;
    screenTrack?: ReturnType<typeof makeFakeTrack>;
    videoTrack?: ReturnType<typeof makeFakeTrack>;
    audioTrack?: ReturnType<typeof makeFakeTrack>;
  } = {},
) {
  const audioTrack = opts.audioTrack ?? makeFakeTrack("audio", "mic-1");
  const videoTrack = opts.videoTrack ?? makeFakeTrack("video", "cam-1");
  const screenTrack = opts.screenTrack ?? makeFakeTrack("video", "screen-1");
  const adapter: PeerMediaDeviceAdapter & {
    audioTrack: typeof audioTrack;
    videoTrack: typeof videoTrack;
    screenTrack: typeof screenTrack;
  } = {
    audioTrack,
    videoTrack,
    screenTrack,
    getUserMedia: jest.fn(async (constraints: MediaStreamConstraints) => {
      if (opts.getUserMediaFail) {
        throw new Error("Permission denied");
      }
      return makeFakeStream(
        constraints.audio ? [audioTrack] : [],
        constraints.video ? [videoTrack] : [],
      );
    }),
    getDisplayMedia: jest.fn(async () => makeFakeStream([], [screenTrack])),
  };
  return adapter;
}

describe("PeerMediaManager", () => {
  it("never auto-answers incoming invites or unconsented MediaConnections", async () => {
    const transport = makeTransport();
    const devices = makeDevices();
    const mgr = new PeerMediaManager({ transport, devices });

    mgr.handleCallNotification("alice", CALL_METHOD.INVITE, {
      callId: "call-1",
      scope: "peer:alice",
      kind: "video",
      callerAlias: "Alice",
    });

    expect(mgr.getSnapshot().status).toBe("incoming");
    expect(mgr.getSnapshot().incomingInvite?.callerAlias).toBe("Alice");
    expect(devices.getUserMedia).not.toHaveBeenCalled();

    // Unconsented MediaConnection before acceptCall must be closed immediately
    const rogueCall = makeFakeMediaCall("stranger");
    mgr.handleIncomingMediaConnection(rogueCall);
    expect(rogueCall.close).toHaveBeenCalledTimes(1);
    expect(rogueCall.answer).not.toHaveBeenCalled();

    // Accepting explicitly captures media and sends call/accept
    await mgr.acceptCall("call-1", "audio");
    expect(devices.getUserMedia).toHaveBeenCalledWith({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    expect(mgr.getSnapshot().status).toBe("active");
    expect(transport.sent).toContainEqual(
      expect.objectContaining({
        peerId: "alice",
        method: CALL_METHOD.ACCEPT,
      }),
    );

    // Now alice's MediaConnection is answered after explicit consent
    const aliceCall = makeFakeMediaCall("alice");
    mgr.handleIncomingMediaConnection(aliceCall);
    expect(aliceCall.answer).toHaveBeenCalledTimes(1);
    expect(aliceCall.close).not.toHaveBeenCalled();
  });

  it("declines incoming calls cleanly without touching media devices", () => {
    const transport = makeTransport();
    const devices = makeDevices();
    const mgr = new PeerMediaManager({ transport, devices });

    mgr.handleCallNotification("alice", CALL_METHOD.INVITE, {
      callId: "call-2",
      scope: "peer:alice",
      kind: "audio",
    });
    mgr.declineCall("call-2", "busy");

    expect(mgr.getSnapshot().status).toBe("idle");
    expect(devices.getUserMedia).not.toHaveBeenCalled();
    expect(transport.sent).toContainEqual({
      peerId: "alice",
      method: CALL_METHOD.DECLINE,
      params: { callId: "call-2", peerId: "me", reason: "busy" },
    });
  });

  it("degrades gracefully to listen-only when getUserMedia is denied", async () => {
    const transport = makeTransport();
    const devices = makeDevices({ getUserMediaFail: true });
    const mgr = new PeerMediaManager({ transport, devices });

    mgr.handleCallNotification("alice", CALL_METHOD.INVITE, {
      callId: "call-3",
      scope: "peer:alice",
      kind: "audio",
    });
    await mgr.acceptCall("call-3", "audio");

    const snap = mgr.getSnapshot();
    expect(snap.status).toBe("active");
    expect(snap.listenOnly).toBe(true);
    expect(snap.audioMuted).toBe(true);
  });

  it("initiates calls, toggles mute/video, shares screen via replaceTrack, and cleans up on track ended", async () => {
    const transport = makeTransport();
    const devices = makeDevices();
    const mgr = new PeerMediaManager({ transport, devices });

    await mgr.initiateCall({
      scope: "peer:bob",
      targetPeerIds: ["bob"],
      kind: "video",
      callerAlias: "Me",
    });
    expect(mgr.getSnapshot().status).toBe("outgoing");
    expect(transport.sent).toContainEqual(
      expect.objectContaining({
        peerId: "bob",
        method: CALL_METHOD.INVITE,
      }),
    );

    mgr.handleCallNotification("bob", CALL_METHOD.ACCEPT, {
      callId: mgr.getSnapshot().callId!,
      peerId: "bob",
      kind: "video",
    });
    expect(mgr.getSnapshot().status).toBe("active");
    expect(transport.calls).toHaveLength(1);

    mgr.toggleAudioMute();
    expect(mgr.getSnapshot().audioMuted).toBe(true);
    expect(devices.audioTrack.enabled).toBe(false);

    mgr.toggleVideoMute();
    expect(mgr.getSnapshot().videoMuted).toBe(true);
    expect(devices.videoTrack.enabled).toBe(false);

    const started = await mgr.startScreenShare();
    expect(started).toBe(true);
    expect(mgr.getSnapshot().screenSharing).toBe(true);
    expect(transport.calls[0].senderReplaceTrack).toHaveBeenCalledWith(
      devices.screenTrack,
    );

    // Simulate browser native "Stop sharing" firing ended event
    devices.screenTrack.emit("ended");
    expect(mgr.getSnapshot().screenSharing).toBe(false);
    expect(devices.screenTrack.stop).toHaveBeenCalled();

    mgr.hangup("done");
    expect(mgr.getSnapshot().status).toBe("idle");
    expect(devices.audioTrack.stop).toHaveBeenCalled();
    expect(devices.videoTrack.stop).toHaveBeenCalled();
    expect(transport.calls[0].close).toHaveBeenCalled();
  });

  it("enforces DEFAULT_ROOM_VIDEO_CAP with audioOnlyFallback for excess room participants", () => {
    const transport = makeTransport();
    const devices = makeDevices();
    const mgr = new PeerMediaManager({ transport, devices });

    mgr.handleCallNotification("host", CALL_METHOD.ROOM_ROSTER, {
      callId: "room-call-1",
      roomId: "room-1",
      participants: Array.from({ length: DEFAULT_ROOM_VIDEO_CAP }, (_, i) => ({
        peerId: `peer-${i}`,
      })),
    });

    mgr.handleCallNotification("late-peer", CALL_METHOD.ROOM_JOIN, {
      callId: "room-call-1",
      roomId: "room-1",
      peerId: "late-peer",
      kind: "video",
    });

    const late = mgr
      .getSnapshot()
      .participants.find((p) => p.peerId === "late-peer");
    expect(late?.audioOnlyFallback).toBe(true);
  });

  it("CallAudioBusBridge degrades gracefully when AudioContext is unavailable", () => {
    const bridge = new CallAudioBusBridge({
      audioHost: {
        getContext: () => null,
        getBus: () => ({
          setMuted: jest.fn(),
          setVolume: jest.fn(),
          getInputNode: () => null,
          getAnalyserNode: () => null,
          dispose: jest.fn(),
        }),
      } as any,
    });

    expect(bridge.attachStream("alice", makeFakeStream())).toBe(false);
    expect(bridge.getSpeakingLevel("alice")).toBe(0);
    bridge.setMuted(true);
    bridge.setVolume(0.5);
    bridge.dispose();
  });

  it("supports optional media encryption key and degrades gracefully without Encoded Streams", () => {
    const mgr = new PeerMediaManager({
      transport: makeTransport(),
      devices: makeDevices(),
    });
    expect(mgr.getMediaEncryptionStatus()).toEqual({
      supported: false,
      active: false,
    });
    mgr.setMediaEncryptionKey(new Uint8Array(32).fill(7));
    expect(mgr.getMediaEncryptionStatus().active).toBe(false);
    mgr.setMediaEncryptionKey(null);
    expect(mgr.getMediaEncryptionStatus().active).toBe(false);
  });

  it("aborts screen call cleanly without inviting when screen picker is cancelled", async () => {
    const transport = makeTransport();
    const devices = makeDevices();
    (devices.getDisplayMedia as jest.Mock<any>).mockRejectedValueOnce(
      new Error("User cancelled"),
    );
    const mgr = new PeerMediaManager({ transport, devices });

    const callId = await mgr.initiateCall({
      scope: "peer:bob",
      targetPeerIds: ["bob"],
      kind: "screen",
    });

    expect(callId).toBe("");
    expect(mgr.getSnapshot().status).toBe("idle");
    expect(transport.sent.some((m) => m.method === CALL_METHOD.INVITE)).toBe(
      false,
    );
  });

  it("sends screenShare track on call accept and broadcasts screenSharing state", async () => {
    const transport = makeTransport();
    const devices = makeDevices();
    const mgr = new PeerMediaManager({ transport, devices });

    const callId = await mgr.initiateCall({
      scope: "peer:bob",
      targetPeerIds: ["bob"],
      kind: "screen",
    });
    expect(callId).toBeTruthy();
    expect(mgr.getSnapshot().screenSharing).toBe(true);

    mgr.handleCallNotification("bob", CALL_METHOD.ACCEPT, {
      callId,
      peerId: "bob",
      kind: "screen",
    });

    expect(transport.calls).toHaveLength(1);
    expect(transport.calls[0].stream.getVideoTracks()).toContain(
      devices.screenTrack,
    );
    expect(transport.sent).toContainEqual(
      expect.objectContaining({
        peerId: "bob",
        method: CALL_METHOD.MEDIA_STATE,
        params: expect.objectContaining({ screenSharing: true }),
      }),
    );
  });

  it("re-calls peer with screen stream when upgrading an audio-only call without removing participant", async () => {
    const transport = makeTransport();
    const devices = makeDevices();
    const origCallPeer = transport.callPeer;
    const createdCalls: any[] = [];
    transport.callPeer = (peerId, stream, meta) => {
      const conn = origCallPeer(peerId, stream, meta);
      if (createdCalls.length === 0) {
        // Simulate audio-only connection with NO video sender
        (conn as any).peerConnection = { getSenders: () => [] };
      }
      createdCalls.push(conn);
      return conn;
    };
    const mgr = new PeerMediaManager({ transport, devices });

    const callId = await mgr.initiateCall({
      scope: "peer:bob",
      targetPeerIds: ["bob"],
      kind: "audio",
    });
    mgr.handleCallNotification("bob", CALL_METHOD.ACCEPT, {
      callId,
      peerId: "bob",
      kind: "audio",
    });
    expect(createdCalls).toHaveLength(1);

    const started = await mgr.startScreenShare();
    expect(started).toBe(true);
    expect(createdCalls).toHaveLength(2);
    expect(createdCalls[0].close).toHaveBeenCalledTimes(1);
    expect(createdCalls[1].stream.getVideoTracks()).toContain(
      devices.screenTrack,
    );
    // Simulate late close event from superseded audio-only call
    createdCalls[0].emit("close");
    expect(mgr.getSnapshot().participants.some((p) => p.peerId === "bob")).toBe(
      true,
    );
  });
});

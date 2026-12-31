/**
 * ShadowClaw — Voice, Video & Screenshare Media Call Engine
 *
 * Wraps PeerJS `MediaConnection` with explicit consent-before-answer DataChannel
 * signaling (`call/*` and `room/call-*`), live mute/video/screenshare track
 * switching (`RTCRtpSender.replaceTrack`), room mesh video capping, `AudioHost`
 * `"call"` bus routing with graceful native `<audio>`/`<video>` fallback, and
 * strict privacy guards (never silently captures mic/cam/screen).
 */

import { Signal } from "signal-polyfill";
import {
  attachMediaFrameEncryption,
  supportsEncodedMediaTransform,
} from "../../security/room-crypto.js";
import {
  getSharedAudioHost,
  type AudioBus,
  type AudioHost,
} from "../../utils/audio.js";
import { ulid } from "../../utils/ulid.js";
import {
  CALL_METHOD,
  type CallAcceptPayload,
  type CallDeclinePayload,
  type CallDeclineReason,
  type CallHangupPayload,
  type CallInvitePayload,
  type CallKind,
  type CallMediaStatePayload,
  type RoomCallJoinPayload,
  type RoomCallLeavePayload,
  type RoomCallRosterPayload,
} from "./peer-protocol.js";

export const DEFAULT_ROOM_VIDEO_CAP = 6;

export const DEFAULT_AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

export type CallStatus = "idle" | "outgoing" | "incoming" | "active" | "ended";

export interface CallParticipantState {
  peerId: string;
  alias?: string;
  audioMuted: boolean;
  videoMuted: boolean;
  screenSharing: boolean;
  speaking: boolean;
  audioOnlyFallback: boolean;
  stream?: MediaStream;
}

export interface CallSnapshot {
  status: CallStatus;
  callId: string | null;
  scope: string | null;
  kind: CallKind;
  incomingInvite: (CallInvitePayload & { fromPeerId: string }) | null;
  localStream: MediaStream | null;
  screenStream: MediaStream | null;
  audioMuted: boolean;
  videoMuted: boolean;
  screenSharing: boolean;
  remoteAudioMuted: boolean;
  listenOnly: boolean;
  agentInCall: boolean;
  supportsScreenShare: boolean;
  participants: CallParticipantState[];
  lastMessage: string;
}

export interface MediaConnectionLike {
  peer: string;
  peerConnection?: RTCPeerConnection;
  answer(stream?: MediaStream): void;
  close(): void;
  on(event: string, listener: (...args: any[]) => void): void;
}

export interface PeerMediaTransport {
  readonly localPeerId: string;
  sendNotification(
    remotePeerId: string,
    method: string,
    params: unknown,
  ): boolean;
  callPeer(
    remotePeerId: string,
    stream: MediaStream,
    metadata?: unknown,
  ): MediaConnectionLike | null;
}

export interface PeerMediaDeviceAdapter {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  getDisplayMedia?(
    constraints?: DisplayMediaStreamOptions,
  ): Promise<MediaStream>;
}

export interface CallAudioBusBridgeOptions {
  audioHost?: Pick<AudioHost, "getContext" | "getBus">;
}

/**
 * Routes remote call audio through ShadowClaw's shared `AudioHost` `"call"` bus
 * with speaking-level analyser support, degrading gracefully when Web Audio is
 * unavailable or suspended.
 */
export class CallAudioBusBridge {
  private _host: Pick<AudioHost, "getContext" | "getBus">;
  private _bus: AudioBus | null = null;
  private _sources = new Map<string, MediaStreamAudioSourceNode>();
  private _sampleBuf = new Uint8Array(64);

  constructor(options: CallAudioBusBridgeOptions = {}) {
    this._host = options.audioHost ?? getSharedAudioHost();
  }

  private getBus(): AudioBus | null {
    if (!this._bus) {
      try {
        this._bus = this._host.getBus("call");
      } catch {
        return null;
      }
    }
    return this._bus;
  }

  attachStream(peerId: string, stream: MediaStream): boolean {
    const ctx = this._host.getContext({ create: false });
    const bus = this.getBus();
    const input = bus?.getInputNode?.();
    if (!ctx || !input || typeof ctx.createMediaStreamSource !== "function") {
      return false;
    }

    this.detachStream(peerId);
    try {
      const source = ctx.createMediaStreamSource(stream);
      source.connect(input);
      this._sources.set(peerId, source);
      return true;
    } catch {
      return false;
    }
  }

  detachStream(peerId: string): void {
    const source = this._sources.get(peerId);
    if (!source) {
      return;
    }
    try {
      source.disconnect();
    } catch {
      // ignore disconnect errors
    }
    this._sources.delete(peerId);
  }

  setMuted(muted: boolean): void {
    this.getBus()?.setMuted(muted);
  }

  setVolume(volume: number): void {
    this.getBus()?.setVolume(volume);
  }

  getSpeakingLevel(_peerId?: string): number {
    const analyser = this.getBus()?.getAnalyserNode?.();
    if (!analyser || typeof analyser.getByteFrequencyData !== "function") {
      return 0;
    }
    try {
      if (this._sampleBuf.length !== analyser.frequencyBinCount) {
        this._sampleBuf = new Uint8Array(
          Math.max(1, analyser.frequencyBinCount),
        );
      }
      analyser.getByteFrequencyData(this._sampleBuf);
      let sum = 0;
      for (let i = 0; i < this._sampleBuf.length; i++) {
        sum += this._sampleBuf[i];
      }
      return Math.min(1, sum / (this._sampleBuf.length * 255));
    } catch {
      return 0;
    }
  }

  dispose(): void {
    for (const peerId of [...this._sources.keys()]) {
      this.detachStream(peerId);
    }
    this._bus?.dispose?.();
    this._bus = null;
  }
}

function createEmptyStream(): MediaStream {
  if (typeof MediaStream !== "undefined") {
    return new MediaStream();
  }
  return {
    getTracks: () => [],
    getAudioTracks: () => [],
    getVideoTracks: () => [],
  } as unknown as MediaStream;
}

function defaultDeviceAdapter(): PeerMediaDeviceAdapter {
  return {
    getUserMedia: (constraints) => {
      if (!navigator?.mediaDevices?.getUserMedia) {
        return Promise.reject(new Error("getUserMedia is not available"));
      }
      return navigator.mediaDevices.getUserMedia(constraints);
    },
    getDisplayMedia: navigator?.mediaDevices?.getDisplayMedia
      ? (constraints) => navigator.mediaDevices.getDisplayMedia(constraints)
      : undefined,
  };
}

function stopStreamTracks(stream: MediaStream | null): void {
  if (!stream) {
    return;
  }
  for (const track of stream.getTracks?.() ?? []) {
    try {
      track.stop();
    } catch {
      // ignore stop errors
    }
  }
}

export interface PeerMediaManagerOptions {
  transport: PeerMediaTransport;
  devices?: PeerMediaDeviceAdapter;
  audioBus?: CallAudioBusBridge;
  roomVideoCap?: number;
}

function createIdleSnapshot(supportsScreenShare: boolean): CallSnapshot {
  return {
    status: "idle",
    callId: null,
    scope: null,
    kind: "audio",
    incomingInvite: null,
    localStream: null,
    screenStream: null,
    audioMuted: false,
    videoMuted: true,
    screenSharing: false,
    remoteAudioMuted: false,
    listenOnly: false,
    agentInCall: false,
    supportsScreenShare,
    participants: [],
    lastMessage: "",
  };
}

export class PeerMediaManager {
  readonly stateSignal: Signal.State<CallSnapshot>;

  private _transport: PeerMediaTransport;
  private _devices: PeerMediaDeviceAdapter;
  private _audioBus: CallAudioBusBridge;
  private _roomVideoCap: number;
  private _connections = new Map<string, MediaConnectionLike>();
  private _consentedPeers = new Set<string>();
  private _screenEndedCleanup: (() => void) | null = null;
  private _targetPeerIds = new Set<string>();
  private _mediaEncryptionKey: Uint8Array | null = null;
  private _mediaEncryptionActive = false;

  constructor(options: PeerMediaManagerOptions) {
    this._transport = options.transport;
    this._devices = options.devices ?? defaultDeviceAdapter();
    this._audioBus = options.audioBus ?? new CallAudioBusBridge();
    this._roomVideoCap = options.roomVideoCap ?? DEFAULT_ROOM_VIDEO_CAP;
    this.stateSignal = new Signal.State<CallSnapshot>(
      createIdleSnapshot(typeof this._devices.getDisplayMedia === "function"),
    );
  }

  getSnapshot(): CallSnapshot {
    return this.stateSignal.get();
  }

  private updateState(patch: Partial<CallSnapshot>): void {
    this.stateSignal.set({
      ...this.stateSignal.get(),
      ...patch,
    });
  }

  private upsertParticipant(
    peerId: string,
    patch: Partial<CallParticipantState>,
  ): void {
    const snap = this.getSnapshot();
    const list = [...snap.participants];
    const idx = list.findIndex((p) => p.peerId === peerId);
    if (idx >= 0) {
      list[idx] = { ...list[idx], ...patch };
    } else {
      list.push({
        peerId,
        audioMuted: false,
        videoMuted: false,
        screenSharing: false,
        speaking: false,
        audioOnlyFallback: false,
        ...patch,
      });
    }
    this.updateState({ participants: list });
  }

  private removeParticipant(peerId: string): void {
    const snap = this.getSnapshot();
    this._audioBus.detachStream(peerId);
    this.updateState({
      participants: snap.participants.filter((p) => p.peerId !== peerId),
    });
  }

  private broadcastMediaState(): void {
    const snap = this.getSnapshot();
    if (!snap.callId) {
      return;
    }
    const payload: CallMediaStatePayload = {
      callId: snap.callId,
      peerId: this._transport.localPeerId,
      audioMuted: snap.audioMuted,
      videoMuted: snap.videoMuted,
      screenSharing: snap.screenSharing,
    };
    for (const peerId of this._targetPeerIds) {
      this._transport.sendNotification(
        peerId,
        CALL_METHOD.MEDIA_STATE,
        payload,
      );
    }
  }

  private async captureLocalMedia(
    kind: CallKind,
  ): Promise<{ stream: MediaStream; listenOnly: boolean }> {
    const wantVideo = kind === "video";
    try {
      const stream = await this._devices.getUserMedia({
        audio: DEFAULT_AUDIO_CONSTRAINTS,
        video: wantVideo,
      });
      return { stream, listenOnly: false };
    } catch {
      return { stream: createEmptyStream(), listenOnly: true };
    }
  }

  setMediaEncryptionKey(key: Uint8Array | null): void {
    this._mediaEncryptionKey = key;
    if (!key) {
      this._mediaEncryptionActive = false;
    }
  }

  getMediaEncryptionStatus(): { supported: boolean; active: boolean } {
    return {
      supported: supportsEncodedMediaTransform(),
      active: this._mediaEncryptionActive,
    };
  }

  private buildOutgoingStream(snap: CallSnapshot): MediaStream {
    const audioTracks = snap.localStream?.getAudioTracks?.() ?? [];
    const videoTracks =
      snap.screenSharing && snap.screenStream
        ? (snap.screenStream.getVideoTracks?.() ?? [])
        : (snap.localStream?.getVideoTracks?.() ?? []);
    if (
      typeof MediaStream === "function" &&
      audioTracks.length + videoTracks.length > 0
    ) {
      return new MediaStream([...audioTracks, ...videoTracks]);
    }
    return snap.screenSharing && snap.screenStream
      ? snap.screenStream
      : (snap.localStream ?? createEmptyStream());
  }

  private wireMediaConnection(conn: MediaConnectionLike): void {
    const prev = this._connections.get(conn.peer);
    this._connections.set(conn.peer, conn);
    if (prev && prev !== conn) {
      try {
        prev.close();
      } catch {
        // ignore close errors
      }
    }
    if (this._mediaEncryptionKey && conn.peerConnection) {
      void attachMediaFrameEncryption(
        conn.peerConnection,
        this._mediaEncryptionKey,
      ).then((res) => {
        if (res.active) {
          this._mediaEncryptionActive = true;
        }
      });
    }
    conn.on("stream", (remoteStream: MediaStream) => {
      this._audioBus.attachStream(conn.peer, remoteStream);
      this.upsertParticipant(conn.peer, { stream: remoteStream });
    });
    conn.on("close", () => {
      if (this._connections.get(conn.peer) !== conn) {
        return;
      }
      this._connections.delete(conn.peer);
      this.removeParticipant(conn.peer);
    });
  }

  async initiateCall(options: {
    scope: string;
    targetPeerIds: string[];
    kind: CallKind;
    callerAlias?: string;
  }): Promise<string> {
    const callId = ulid();
    const { stream, listenOnly } = await this.captureLocalMedia(options.kind);

    this._targetPeerIds = new Set(options.targetPeerIds);
    this._consentedPeers = new Set(options.targetPeerIds);

    this.updateState({
      status: "outgoing",
      callId,
      scope: options.scope,
      kind: options.kind,
      incomingInvite: null,
      localStream: stream,
      listenOnly,
      audioMuted: listenOnly,
      videoMuted: options.kind !== "video" || listenOnly,
      lastMessage: `Calling ${options.targetPeerIds.join(", ")}...`,
    });

    if (options.kind === "screen") {
      const started = await this.startScreenShare();
      if (!started) {
        this.cleanupResources();
        this.updateState(
          createIdleSnapshot(this.getSnapshot().supportsScreenShare),
        );
        return "";
      }
    }

    const invite: CallInvitePayload = {
      callId,
      scope: options.scope,
      kind: options.kind,
      callerAlias: options.callerAlias,
      audio: true,
      video: options.kind === "video",
      screen: options.kind === "screen",
    };

    for (const peerId of options.targetPeerIds) {
      this._transport.sendNotification(peerId, CALL_METHOD.INVITE, invite);
    }

    if (options.scope.startsWith("room:")) {
      const joinPayload: RoomCallJoinPayload = {
        callId,
        roomId: options.scope.slice("room:".length),
        peerId: this._transport.localPeerId,
        alias: options.callerAlias,
        kind: options.kind,
      };
      for (const peerId of options.targetPeerIds) {
        this._transport.sendNotification(
          peerId,
          CALL_METHOD.ROOM_JOIN,
          joinPayload,
        );
      }
    }

    return callId;
  }

  async acceptCall(callId: string, kind?: CallKind): Promise<boolean> {
    const snap = this.getSnapshot();
    const invite = snap.incomingInvite;
    if (!invite || invite.callId !== callId) {
      return false;
    }

    const acceptedKind = kind ?? invite.kind;
    const { stream, listenOnly } = await this.captureLocalMedia(acceptedKind);

    this._targetPeerIds = new Set([invite.fromPeerId]);
    this._consentedPeers.add(invite.fromPeerId);

    this.updateState({
      status: "active",
      callId,
      scope: invite.scope,
      kind: acceptedKind,
      incomingInvite: null,
      localStream: stream,
      listenOnly,
      audioMuted: listenOnly,
      videoMuted: acceptedKind !== "video" || listenOnly,
      lastMessage: listenOnly
        ? "Joined call in listen-only mode."
        : "Connected to call.",
    });

    this.upsertParticipant(invite.fromPeerId, { alias: invite.callerAlias });

    const acceptPayload: CallAcceptPayload = {
      callId,
      peerId: this._transport.localPeerId,
      kind: acceptedKind,
    };
    this._transport.sendNotification(
      invite.fromPeerId,
      CALL_METHOD.ACCEPT,
      acceptPayload,
    );
    return true;
  }

  declineCall(callId: string, reason: CallDeclineReason = "declined"): void {
    const snap = this.getSnapshot();
    const invite = snap.incomingInvite;
    if (!invite || invite.callId !== callId) {
      return;
    }
    const payload: CallDeclinePayload = {
      callId,
      peerId: this._transport.localPeerId,
      reason,
    };
    this._transport.sendNotification(
      invite.fromPeerId,
      CALL_METHOD.DECLINE,
      payload,
    );
    this.updateState(createIdleSnapshot(snap.supportsScreenShare));
  }

  handleIncomingMediaConnection(call: MediaConnectionLike): void {
    const snap = this.getSnapshot();
    if (snap.status !== "active" && !this._consentedPeers.has(call.peer)) {
      try {
        call.close();
      } catch {
        // ignore close errors
      }
      return;
    }

    if (!this._consentedPeers.has(call.peer)) {
      try {
        call.close();
      } catch {
        // ignore close errors
      }
      return;
    }

    this.wireMediaConnection(call);
    call.answer(this.buildOutgoingStream(snap));
  }

  handleCallNotification(
    fromPeerId: string,
    method: string,
    params: unknown,
  ): void {
    if (!params || typeof params !== "object") {
      return;
    }
    const snap = this.getSnapshot();

    switch (method) {
      case CALL_METHOD.INVITE: {
        const invite = params as CallInvitePayload;
        if (snap.status !== "idle" && snap.callId !== invite.callId) {
          this._transport.sendNotification(fromPeerId, CALL_METHOD.DECLINE, {
            callId: invite.callId,
            peerId: this._transport.localPeerId,
            reason: "busy",
          } satisfies CallDeclinePayload);
          return;
        }
        this.updateState({
          status: "incoming",
          callId: invite.callId,
          scope: invite.scope,
          kind: invite.kind,
          incomingInvite: { ...invite, fromPeerId },
          lastMessage: `Incoming ${invite.kind} call from ${invite.callerAlias || fromPeerId}`,
        });
        break;
      }

      case CALL_METHOD.ACCEPT: {
        const accept = params as CallAcceptPayload;
        if (snap.callId !== accept.callId) {
          return;
        }
        this._consentedPeers.add(fromPeerId);
        this._targetPeerIds.add(fromPeerId);
        this.upsertParticipant(fromPeerId, {
          audioOnlyFallback: Boolean(accept.audioOnlyFallback),
        });
        this.updateState({
          status: "active",
          lastMessage: `${fromPeerId} joined the call.`,
        });
        const currentSnap = this.getSnapshot();
        const stream = this.buildOutgoingStream(currentSnap);
        const conn = this._transport.callPeer(fromPeerId, stream, {
          callId: accept.callId,
        });
        if (conn) {
          this.wireMediaConnection(conn);
        }
        if (currentSnap.screenSharing) {
          this.broadcastMediaState();
        }
        break;
      }

      case CALL_METHOD.DECLINE: {
        const decline = params as CallDeclinePayload;
        if (snap.callId !== decline.callId) {
          return;
        }
        this.cleanupResources();
        this.updateState({
          ...createIdleSnapshot(snap.supportsScreenShare),
          lastMessage: `Call declined (${decline.reason ?? "declined"}).`,
        });
        break;
      }

      case CALL_METHOD.HANGUP: {
        const hangup = params as CallHangupPayload;
        if (snap.callId && snap.callId !== hangup.callId) {
          return;
        }
        this.removeParticipant(fromPeerId);
        if (this.getSnapshot().participants.length === 0) {
          this.cleanupResources();
          this.updateState({
            ...createIdleSnapshot(snap.supportsScreenShare),
            lastMessage: "Call ended.",
          });
        }
        break;
      }

      case CALL_METHOD.MEDIA_STATE: {
        const state = params as CallMediaStatePayload;
        this.upsertParticipant(fromPeerId, {
          audioMuted: state.audioMuted,
          videoMuted: state.videoMuted,
          screenSharing: state.screenSharing,
          speaking: Boolean(state.speaking),
        });
        break;
      }

      case CALL_METHOD.ROOM_ROSTER: {
        const roster = params as RoomCallRosterPayload;
        this.updateState({
          callId: roster.callId,
          scope: `room:${roster.roomId}`,
          participants: roster.participants.map((p, idx) => ({
            peerId: p.peerId,
            alias: p.alias,
            audioMuted: Boolean(p.audioMuted),
            videoMuted: Boolean(p.videoMuted),
            screenSharing: Boolean(p.screenSharing),
            speaking: false,
            audioOnlyFallback:
              Boolean(p.audioOnlyFallback) || idx >= this._roomVideoCap,
          })),
        });
        break;
      }

      case CALL_METHOD.ROOM_JOIN: {
        const join = params as RoomCallJoinPayload;
        const activeVideoCount = this.getSnapshot().participants.filter(
          (p) => !p.audioOnlyFallback,
        ).length;
        const overCap = activeVideoCount >= this._roomVideoCap;
        this.upsertParticipant(join.peerId, {
          alias: join.alias,
          audioOnlyFallback: overCap || Boolean(join.audioOnlyFallback),
        });
        this.updateState({
          lastMessage: overCap
            ? `${join.alias || join.peerId} joined audio-only (video cap reached).`
            : `${join.alias || join.peerId} joined the call.`,
        });
        break;
      }

      case CALL_METHOD.ROOM_LEAVE: {
        const leave = params as RoomCallLeavePayload;
        this.removeParticipant(leave.peerId);
        this.updateState({ lastMessage: `${leave.peerId} left the call.` });
        break;
      }

      default:
        break;
    }
  }

  toggleAudioMute(): boolean {
    const snap = this.getSnapshot();
    const next = !snap.audioMuted;
    for (const track of snap.localStream?.getAudioTracks?.() ?? []) {
      track.enabled = !next;
    }
    this.updateState({
      audioMuted: next,
      lastMessage: next ? "Microphone muted." : "Microphone unmuted.",
    });
    this.broadcastMediaState();
    return next;
  }

  toggleVideoMute(): boolean {
    const snap = this.getSnapshot();
    const next = !snap.videoMuted;
    for (const track of snap.localStream?.getVideoTracks?.() ?? []) {
      track.enabled = !next;
    }
    this.updateState({
      videoMuted: next,
      lastMessage: next ? "Camera off." : "Camera on.",
    });
    this.broadcastMediaState();
    return next;
  }

  setRemoteAudioMuted(muted: boolean): void {
    this._audioBus.setMuted(muted);
    this.updateState({ remoteAudioMuted: muted });
  }

  setAgentInCall(active: boolean): void {
    this.updateState({ agentInCall: Boolean(active) });
  }

  async startScreenShare(): Promise<boolean> {
    if (typeof this._devices.getDisplayMedia !== "function") {
      return false;
    }
    try {
      const screenStream = await this._devices.getDisplayMedia({
        video: true,
        audio: false,
      });
      const screenTrack = screenStream.getVideoTracks?.()[0];
      if (!screenTrack) {
        stopStreamTracks(screenStream);
        return false;
      }

      const onEnded = () => {
        this.stopScreenShare();
      };
      screenTrack.addEventListener?.("ended", onEnded);
      this._screenEndedCleanup = () =>
        screenTrack.removeEventListener?.("ended", onEnded);

      this.updateState({
        screenStream,
        screenSharing: true,
        lastMessage: "Screen sharing started.",
      });
      await this.replaceOutgoingVideoTrack(screenTrack);
      this.broadcastMediaState();
      return true;
    } catch {
      return false;
    }
  }

  stopScreenShare(): void {
    const snap = this.getSnapshot();
    this._screenEndedCleanup?.();
    this._screenEndedCleanup = null;

    if (snap.screenStream) {
      stopStreamTracks(snap.screenStream);
    }

    const camTrack = snap.localStream?.getVideoTracks?.()[0] ?? null;
    void this.replaceOutgoingVideoTrack(camTrack);

    if (snap.screenSharing || snap.screenStream) {
      this.updateState({
        screenStream: null,
        screenSharing: false,
        lastMessage: "Screen sharing stopped.",
      });
      this.broadcastMediaState();
    }
  }

  private async replaceOutgoingVideoTrack(
    nextTrack: MediaStreamTrack | null,
  ): Promise<void> {
    const entries = Array.from(this._connections.entries());
    for (const [peerId, conn] of entries) {
      const senders = conn.peerConnection?.getSenders?.() ?? [];
      const videoSender = senders.find((s) => s.track?.kind === "video");
      if (videoSender && typeof videoSender.replaceTrack === "function") {
        await videoSender.replaceTrack(nextTrack).catch(() => {});
      } else if (nextTrack) {
        const snap = this.getSnapshot();
        const upgraded = this._transport.callPeer(
          peerId,
          this.buildOutgoingStream(snap),
          { callId: snap.callId, screen: true },
        );
        if (upgraded) {
          this.wireMediaConnection(upgraded);
        }
      }
    }
  }

  private cleanupResources(): void {
    const snap = this.getSnapshot();
    this._screenEndedCleanup?.();
    this._screenEndedCleanup = null;

    stopStreamTracks(snap.screenStream);
    stopStreamTracks(snap.localStream);

    for (const conn of this._connections.values()) {
      try {
        conn.close();
      } catch {
        // ignore close errors
      }
    }
    this._connections.clear();
    this._consentedPeers.clear();
    this._targetPeerIds.clear();
    this._audioBus.dispose();
  }

  hangup(reason = "hangup"): void {
    const snap = this.getSnapshot();
    if (snap.callId) {
      const payload: CallHangupPayload = {
        callId: snap.callId,
        peerId: this._transport.localPeerId,
        reason,
      };
      for (const peerId of this._targetPeerIds) {
        this._transport.sendNotification(peerId, CALL_METHOD.HANGUP, payload);
        if (snap.scope?.startsWith("room:")) {
          this._transport.sendNotification(peerId, CALL_METHOD.ROOM_LEAVE, {
            callId: snap.callId,
            roomId: snap.scope.slice("room:".length),
            peerId: this._transport.localPeerId,
          } satisfies RoomCallLeavePayload);
        }
      }
    }
    this.cleanupResources();
    this.updateState({
      ...createIdleSnapshot(snap.supportsScreenShare),
      lastMessage: "Call ended.",
    });
  }
}

let _sharedManager: PeerMediaManager | null = null;

export function getPeerMediaManager(
  options?: PeerMediaManagerOptions,
): PeerMediaManager | null {
  if (options) {
    _sharedManager = new PeerMediaManager(options);
  }
  return _sharedManager;
}

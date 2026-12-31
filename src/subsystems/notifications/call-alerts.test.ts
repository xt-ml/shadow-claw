import { jest } from "@jest/globals";
import type { CallSnapshot } from "../channels/peer-media.js";
import {
  CallAlertController,
  getDefaultCallAlertsConfig,
  resolveCallRingtoneUrl,
  showBrowserCallNotification,
  type AudioElementLike,
  type CallAlertsConfig,
  type NotificationConstructorLike,
  type NotificationLike,
} from "./call-alerts.js";

function makeSnapshot(overrides: Partial<CallSnapshot> = {}): CallSnapshot {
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
    supportsScreenShare: true,
    participants: [],
    lastMessage: "",
    ...overrides,
  };
}

function makeFakeAudioCtor(options?: {
  playImpl?: () => Promise<void> | void;
}) {
  const instances: Array<
    AudioElementLike & { playCalls: number; pauseCalls: number; src?: string }
  > = [];
  class FakeAudio implements AudioElementLike {
    src?: string;
    loop = false;
    volume = 1;
    currentTime = 0;
    playCalls = 0;
    pauseCalls = 0;
    constructor(src?: string) {
      this.src = src;
      instances.push(this);
    }
    play() {
      this.playCalls++;
      return options?.playImpl ? options.playImpl() : Promise.resolve();
    }
    pause() {
      this.pauseCalls++;
    }
  }
  return { AudioCtor: FakeAudio, instances };
}

function makeFakeNotificationCtor(permission: NotificationPermission) {
  const instances: Array<
    NotificationLike & { title: string; options?: NotificationOptions }
  > = [];
  const ctor = function (
    this: NotificationLike & { title: string; options?: NotificationOptions },
    title: string,
    options?: NotificationOptions,
  ) {
    this.title = title;
    this.options = options;
    this.onclick = null;
    this.close = jest.fn();
    instances.push(this);
  } as unknown as NotificationConstructorLike;
  Object.defineProperty(ctor, "permission", {
    value: permission,
    configurable: true,
  });
  return { NotificationCtor: ctor, instances };
}

function makeFakeAudioHost() {
  const started: number[] = [];
  const stopped: number[] = [];
  const oscFactory = () => ({
    type: "sine",
    frequency: { setValueAtTime: jest.fn() },
    connect: jest.fn(),
    start: jest.fn((t: number) => started.push(t)),
    stop: jest.fn((t: number) => stopped.push(t)),
  });
  const ctx = {
    currentTime: 0,
    destination: {},
    createOscillator: jest.fn(oscFactory),
    createGain: jest.fn(() => ({
      gain: {
        setValueAtTime: jest.fn(),
        linearRampToValueAtTime: jest.fn(),
      },
      connect: jest.fn(),
    })),
  };
  return {
    host: { getContext: jest.fn(() => ctx as unknown as AudioContext) },
    ctx,
    started,
    stopped,
  };
}

describe("call-alerts", () => {
  it("resolves default ringtone asset path and respects custom URLs", () => {
    expect(resolveCallRingtoneUrl()).toContain("assets/audio/ringtone.wav");
    expect(resolveCallRingtoneUrl("")).toContain("assets/audio/ringtone.wav");
    expect(resolveCallRingtoneUrl("https://example.com/ring.mp3")).toBe(
      "https://example.com/ring.mp3",
    );
    expect(resolveCallRingtoneUrl("data:audio/wav;base64,AAAA")).toBe(
      "data:audio/wav;base64,AAAA",
    );
  });

  it("plays looping ringtone on incoming call and stops on active/ended", async () => {
    const { AudioCtor, instances } = makeFakeAudioCtor();
    const { NotificationCtor } = makeFakeNotificationCtor("default");
    const ctrl = new CallAlertController({
      AudioCtor,
      NotificationCtor,
      loadConfig: async () => getDefaultCallAlertsConfig(),
      audioHost: null,
    });
    await ctrl.reloadConfig();

    ctrl.handleSnapshot(
      makeSnapshot({
        status: "incoming",
        callId: "c1",
        kind: "audio",
        incomingInvite: {
          callId: "c1",
          scope: "peer:alice",
          kind: "audio",
          fromPeerId: "alice",
          callerAlias: "Alice",
        },
      }),
    );

    expect(instances).toHaveLength(1);
    expect(instances[0].loop).toBe(true);
    expect(instances[0].volume).toBeCloseTo(0.75);
    expect(instances[0].playCalls).toBe(1);
    expect(instances[0].src).toContain("assets/audio/ringtone.wav");

    ctrl.handleSnapshot(makeSnapshot({ status: "active", callId: "c1" }));
    expect(instances[0].pauseCalls).toBe(1);
    ctrl.dispose();
  });

  it("fires Browser Notification once per callId when granted and closes it on answer", async () => {
    const { AudioCtor } = makeFakeAudioCtor();
    const { NotificationCtor, instances } = makeFakeNotificationCtor("granted");
    const focusWindow = jest.fn();
    const ctrl = new CallAlertController({
      AudioCtor,
      NotificationCtor,
      focusWindow,
      loadConfig: async () => getDefaultCallAlertsConfig(),
      audioHost: null,
    });
    await ctrl.reloadConfig();

    const incoming = makeSnapshot({
      status: "incoming",
      callId: "c-notify",
      kind: "video",
      incomingInvite: {
        callId: "c-notify",
        scope: "peer:bob",
        kind: "video",
        fromPeerId: "bob",
        callerAlias: "Bob",
      },
    });
    ctrl.handleSnapshot(incoming);
    ctrl.handleSnapshot(incoming);

    expect(instances).toHaveLength(1);
    expect(instances[0].title).toBe("Incoming video call");
    expect(instances[0].options?.body).toContain("Bob");
    expect(instances[0].options?.tag).toBe("shadow-claw-call-c-notify");
    expect(instances[0].options?.requireInteraction).toBe(true);
    expect(instances[0].options?.silent).toBe(true);

    instances[0].onclick?.(new Event("click"));
    expect(focusWindow).toHaveBeenCalledTimes(1);
    expect(instances[0].close).toHaveBeenCalledTimes(1);

    ctrl.handleSnapshot(makeSnapshot({ status: "active", callId: "c-notify" }));
    expect(instances[0].close).toHaveBeenCalledTimes(2);
    ctrl.dispose();
  });

  it("degrades safely when Notification API is missing or permission is denied", () => {
    expect(
      showBrowserCallNotification(
        { title: "Test", body: "Body" },
        { NotificationCtor: null },
      ),
    ).toBeNull();
    const { NotificationCtor } = makeFakeNotificationCtor("denied");
    expect(
      showBrowserCallNotification(
        { title: "Test", body: "Body" },
        { NotificationCtor },
      ),
    ).toBeNull();
  });

  it("respects ringtoneEnabled, ringbackEnabled, and notificationsEnabled toggles", async () => {
    const { AudioCtor, instances } = makeFakeAudioCtor();
    const { NotificationCtor, instances: notifs } =
      makeFakeNotificationCtor("granted");
    const fakeHost = makeFakeAudioHost();
    const cfg: CallAlertsConfig = {
      notificationsEnabled: false,
      ringtoneEnabled: false,
      ringbackEnabled: false,
      volume: 0.5,
      ringtoneUrl: "",
      ringtoneName: "",
    };
    const ctrl = new CallAlertController({
      AudioCtor,
      NotificationCtor,
      loadConfig: async () => cfg,
      audioHost: fakeHost.host,
    });
    await ctrl.reloadConfig();

    ctrl.handleSnapshot(
      makeSnapshot({
        status: "incoming",
        callId: "c-muted",
        kind: "audio",
        incomingInvite: {
          callId: "c-muted",
          scope: "peer:alice",
          kind: "audio",
          fromPeerId: "alice",
        },
      }),
    );
    expect(instances).toHaveLength(0);
    expect(notifs).toHaveLength(0);

    ctrl.handleSnapshot(makeSnapshot({ status: "outgoing", callId: "c-out" }));
    expect(fakeHost.started).toHaveLength(0);
    ctrl.dispose();
  });

  it("synthesizes outgoing ringback tone and stops interval on hangup", async () => {
    const clearIntervalFn = jest.fn((id: any) => clearInterval(id));
    const fakeHost = makeFakeAudioHost();
    const ctrl = new CallAlertController({
      AudioCtor: null,
      NotificationCtor: null,
      audioHost: fakeHost.host,
      clearIntervalFn: clearIntervalFn as any,
      loadConfig: async () => getDefaultCallAlertsConfig(),
    });
    await ctrl.reloadConfig();

    ctrl.handleSnapshot(makeSnapshot({ status: "outgoing", callId: "c-out" }));
    expect(fakeHost.started.length).toBeGreaterThan(0);

    ctrl.handleSnapshot(makeSnapshot({ status: "ended", callId: "c-out" }));
    expect(clearIntervalFn).toHaveBeenCalledTimes(1);
    ctrl.dispose();
  });

  it("retries playback on user gesture when Audio.play rejects with NotAllowedError", async () => {
    let attempt = 0;
    const { AudioCtor, instances } = makeFakeAudioCtor({
      playImpl: () => {
        attempt++;
        if (attempt === 1) {
          const err = new Error("autoplay blocked");
          err.name = "NotAllowedError";
          return Promise.reject(err);
        }
        return Promise.resolve();
      },
    });
    const ctrl = new CallAlertController({
      AudioCtor,
      NotificationCtor: null,
      audioHost: null,
      loadConfig: async () => getDefaultCallAlertsConfig(),
    });
    await ctrl.reloadConfig();

    ctrl.handleSnapshot(
      makeSnapshot({
        status: "incoming",
        callId: "c-auto",
        kind: "audio",
        incomingInvite: {
          callId: "c-auto",
          scope: "peer:alice",
          kind: "audio",
          fromPeerId: "alice",
        },
      }),
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(instances).toHaveLength(1);

    document.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(instances.length).toBeGreaterThanOrEqual(2);
    ctrl.dispose();
  });

  it("falls back to Web Audio synthesis when Audio.play fails with a decode error", async () => {
    const { AudioCtor } = makeFakeAudioCtor({
      playImpl: () => Promise.reject(new Error("decode failed")),
    });
    const fakeHost = makeFakeAudioHost();
    const ctrl = new CallAlertController({
      AudioCtor,
      NotificationCtor: null,
      audioHost: fakeHost.host,
      loadConfig: async () => getDefaultCallAlertsConfig(),
    });
    await ctrl.reloadConfig();

    ctrl.handleSnapshot(
      makeSnapshot({
        status: "incoming",
        callId: "c-fallback",
        kind: "audio",
        incomingInvite: {
          callId: "c-fallback",
          scope: "peer:alice",
          kind: "audio",
          fromPeerId: "alice",
        },
      }),
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(fakeHost.started.length).toBeGreaterThan(0);
    ctrl.dispose();
  });

  it("supports preview start/stop and dispose cleanup", async () => {
    const { AudioCtor, instances } = makeFakeAudioCtor();
    const ctrl = new CallAlertController({
      AudioCtor,
      NotificationCtor: null,
      audioHost: null,
      loadConfig: async () => getDefaultCallAlertsConfig(),
    });
    await ctrl.reloadConfig();

    ctrl.startPreview({ volume: 0.4 });
    expect(ctrl.isPreviewPlaying()).toBe(true);
    expect(instances).toHaveLength(1);
    expect(instances[0].volume).toBeCloseTo(0.4);

    ctrl.setPreviewVolume(0.9);
    expect(instances[0].volume).toBeCloseTo(0.9);

    ctrl.stopPreview();
    expect(ctrl.isPreviewPlaying()).toBe(false);
    expect(instances[0].pauseCalls).toBe(1);
    ctrl.dispose();
  });
});

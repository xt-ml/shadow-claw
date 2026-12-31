import { jest } from "@jest/globals";
import type { CallSnapshot } from "../../subsystems/channels/peer-media.js";
import {
  DRAG_RESTORE_THRESHOLD_PX,
  RESIZE_DIRECTIONS,
} from "../common/floating-window-controls.js";
import { ShadowClawCallStage } from "./shadow-claw-call-stage.js";

function dispatchPointer(
  target: Element,
  type: string,
  init: {
    clientX?: number;
    clientY?: number;
    pointerId?: number;
    button?: number;
    pointerType?: string;
  } = {},
): void {
  const EventCtor =
    typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
  const ev = new EventCtor(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    button: init.button ?? 0,
  });
  Object.defineProperty(ev, "pointerId", { value: init.pointerId ?? 1 });
  Object.defineProperty(ev, "pointerType", {
    value: init.pointerType ?? "mouse",
  });
  target.dispatchEvent(ev);
}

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

describe("<shadow-claw-call-stage>", () => {
  let stage: ShadowClawCallStage;

  beforeEach(() => {
    stage = new ShadowClawCallStage();
    document.body.appendChild(stage);
  });

  afterEach(() => {
    stage.remove();
  });

  it("stays hidden when call status is idle", () => {
    stage.snapshot = makeSnapshot({ status: "idle" });
    const dialog = stage.shadowRoot?.querySelector("dialog.call-stage");
    expect(dialog?.hasAttribute("open")).toBe(false);
  });

  it("renders accessible role='alert' incoming call banner and emits accept/decline events", () => {
    const events: Array<{ type: string; detail: any }> = [];
    for (const type of ["call-accept", "call-decline"]) {
      stage.addEventListener(type, (e) => {
        events.push({ type, detail: (e as CustomEvent).detail });
      });
    }

    stage.snapshot = makeSnapshot({
      status: "incoming",
      callId: "c-in",
      scope: "peer:alice",
      kind: "video",
      incomingInvite: {
        callId: "c-in",
        scope: "peer:alice",
        kind: "video",
        fromPeerId: "alice",
        callerAlias: "Alice",
      },
    });

    const banner = stage.shadowRoot?.querySelector('[role="alert"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain("Alice");

    (
      stage.shadowRoot?.querySelector(
        'button[data-action="accept-audio"]',
      ) as HTMLButtonElement
    ).click();
    (
      stage.shadowRoot?.querySelector(
        'button[data-action="accept-video"]',
      ) as HTMLButtonElement
    ).click();
    (
      stage.shadowRoot?.querySelector(
        'button[data-action="decline"]',
      ) as HTMLButtonElement
    ).click();

    expect(events).toEqual([
      { type: "call-accept", detail: { callId: "c-in", kind: "audio" } },
      { type: "call-accept", detail: { callId: "c-in", kind: "video" } },
      { type: "call-decline", detail: { callId: "c-in" } },
    ]);
  });

  it("renders active call controls with aria-pressed, hides Share Screen when unsupported, and shows persistent Agent in call badge", () => {
    const emitSpy = jest.fn();
    for (const type of [
      "call-toggle-audio",
      "call-toggle-video",
      "call-toggle-screen",
      "call-toggle-remote-audio",
      "call-hangup",
    ]) {
      stage.addEventListener(type, (e) => emitSpy(e.type));
    }

    stage.snapshot = makeSnapshot({
      status: "active",
      callId: "c-act",
      scope: "peer:alice",
      kind: "video",
      audioMuted: true,
      videoMuted: false,
      screenSharing: false,
      remoteAudioMuted: true,
      agentInCall: true,
      supportsScreenShare: false,
      participants: [
        {
          peerId: "alice",
          alias: "Alice",
          audioMuted: false,
          videoMuted: false,
          screenSharing: false,
          speaking: true,
          audioOnlyFallback: false,
        },
      ],
      lastMessage: "Connected to call.",
    });

    const badge = stage.shadowRoot?.querySelector(".call-stage__agent-badge");
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toContain("Agent in call");

    const screenBtn = stage.shadowRoot?.querySelector(
      'button[data-action="toggle-screen"]',
    ) as HTMLButtonElement;
    expect(screenBtn.hidden).toBe(true);

    const micBtn = stage.shadowRoot?.querySelector(
      'button[data-action="toggle-audio"]',
    ) as HTMLButtonElement;
    const camBtn = stage.shadowRoot?.querySelector(
      'button[data-action="toggle-video"]',
    ) as HTMLButtonElement;
    const remoteMuteBtn = stage.shadowRoot?.querySelector(
      'button[data-action="toggle-remote-audio"]',
    ) as HTMLButtonElement;
    expect(micBtn.getAttribute("aria-pressed")).toBe("true");
    expect(camBtn.getAttribute("aria-pressed")).toBe("false");
    expect(remoteMuteBtn.getAttribute("aria-pressed")).toBe("true");

    const statusEl = stage.shadowRoot?.querySelector('[role="status"]');
    expect(statusEl?.textContent).toContain("Connected");

    micBtn.click();
    camBtn.click();
    remoteMuteBtn.click();
    (
      stage.shadowRoot?.querySelector(
        'button[data-action="hangup"]',
      ) as HTMLButtonElement
    ).click();

    expect(emitSpy.mock.calls.flat()).toEqual([
      "call-toggle-audio",
      "call-toggle-video",
      "call-toggle-remote-audio",
      "call-hangup",
    ]);
  });

  it("supports minimize/restore window modes", () => {
    stage.snapshot = makeSnapshot({
      status: "active",
      callId: "c-min",
      scope: "peer:bob",
      kind: "audio",
    });

    const dialog = stage.shadowRoot?.querySelector(
      "dialog.call-stage",
    ) as HTMLDialogElement;
    expect(dialog.dataset.mode).toBe("normal");

    (
      stage.shadowRoot?.querySelector(
        'button[data-action="minimize"]',
      ) as HTMLButtonElement
    ).click();
    expect(dialog.dataset.mode).toBe("minimized");

    (
      stage.shadowRoot?.querySelector(
        'button[data-action="minimize"]',
      ) as HTMLButtonElement
    ).click();
    expect(dialog.dataset.mode).toBe("normal");

    (
      stage.shadowRoot?.querySelector(
        'button[data-action="maximize"]',
      ) as HTMLButtonElement
    ).click();
    expect(dialog.dataset.mode).toBe("maximized");
  });

  it("renders all 8 resize handles with aria-hidden='true'", () => {
    const dialog = stage.shadowRoot?.querySelector(
      "dialog.call-stage",
    ) as HTMLDialogElement;
    const handles = Array.from(
      dialog.querySelectorAll(".call-stage__resize"),
    ) as HTMLElement[];
    expect(handles).toHaveLength(RESIZE_DIRECTIONS.length);
    for (const dir of RESIZE_DIRECTIONS) {
      const handle = dialog.querySelector(`.call-stage__resize--${dir}`);
      expect(handle).not.toBeNull();
      expect(handle?.getAttribute("data-resize")).toBe(dir);
      expect(handle?.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("drags via chrome, clamps to viewport, ignores button clicks, and persists across minimize/maximize", () => {
    stage.snapshot = makeSnapshot({
      status: "active",
      callId: "c-drag",
      scope: "peer:alice",
      kind: "screen",
    });

    const dialog = stage.shadowRoot?.querySelector(
      "dialog.call-stage",
    ) as HTMLDialogElement;
    const chrome = stage.shadowRoot?.querySelector(
      ".call-stage__chrome",
    ) as HTMLElement;
    const minBtn = stage.shadowRoot?.querySelector(
      'button[data-action="minimize"]',
    ) as HTMLButtonElement;

    Object.defineProperty(window, "innerWidth", {
      value: 1000,
      configurable: true,
    });
    Object.defineProperty(window, "innerHeight", {
      value: 700,
      configurable: true,
    });

    dialog.getBoundingClientRect = () =>
      ({
        left: 300,
        top: 200,
        width: 480,
        height: 340,
        right: 780,
        bottom: 540,
        x: 300,
        y: 200,
        toJSON: () => ({}),
      }) as DOMRect;

    // Clicking a window control button must not initiate a drag
    dispatchPointer(minBtn, "pointerdown", { clientX: 700, clientY: 210 });
    dispatchPointer(chrome, "pointermove", { clientX: 500, clientY: 100 });
    dispatchPointer(chrome, "pointerup", { clientX: 500, clientY: 100 });
    expect(dialog.style.left).toBe("");
    expect(dialog.style.top).toBe("");

    // Normal drag moves the dialog and clears right/bottom to auto
    dispatchPointer(chrome, "pointerdown", { clientX: 350, clientY: 215 });
    dispatchPointer(chrome, "pointermove", { clientX: 250, clientY: 115 });
    expect(dialog.dataset.dragging).toBe("true");
    expect(dialog.style.left).toBe("200px");
    expect(dialog.style.top).toBe("100px");
    expect(dialog.style.right).toBe("auto");
    expect(dialog.style.bottom).toBe("auto");

    // Dragging beyond viewport bounds clamps safely
    dispatchPointer(chrome, "pointermove", { clientX: 1500, clientY: 1200 });
    expect(dialog.style.left).toBe("920px");
    expect(dialog.style.top).toBe("660px");

    dispatchPointer(chrome, "pointermove", { clientX: 200, clientY: 105 });
    dialog.getBoundingClientRect = () =>
      ({
        left: 150,
        top: 90,
        width: 480,
        height: 340,
        right: 630,
        bottom: 430,
        x: 150,
        y: 90,
        toJSON: () => ({}),
      }) as DOMRect;
    dispatchPointer(chrome, "pointerup", { clientX: 200, clientY: 105 });
    expect(dialog.hasAttribute("data-dragging")).toBe(false);

    // Minimize -> restore preserves dragged position
    minBtn.click();
    expect(dialog.dataset.mode).toBe("minimized");
    expect(dialog.style.width).toBe("");
    expect(dialog.style.height).toBe("");
    chrome.click();
    expect(dialog.dataset.mode).toBe("normal");
    expect(dialog.style.left).toBe("150px");
    expect(dialog.style.top).toBe("90px");

    // Maximize -> restore preserves dragged position
    (
      stage.shadowRoot?.querySelector(
        'button[data-action="maximize"]',
      ) as HTMLButtonElement
    ).click();
    expect(dialog.dataset.mode).toBe("maximized");
    expect(dialog.style.left).toBe("");
    (
      stage.shadowRoot?.querySelector(
        'button[data-action="maximize"]',
      ) as HTMLButtonElement
    ).click();
    expect(dialog.dataset.mode).toBe("normal");
    expect(dialog.style.left).toBe("150px");
    expect(dialog.style.top).toBe("90px");
  });

  it("double-clicks chrome to toggle maximize and drags from maximized past threshold to restore", () => {
    stage.snapshot = makeSnapshot({
      status: "active",
      callId: "c-max-drag",
      scope: "peer:alice",
      kind: "video",
    });

    const dialog = stage.shadowRoot?.querySelector(
      "dialog.call-stage",
    ) as HTMLDialogElement;
    const chrome = stage.shadowRoot?.querySelector(
      ".call-stage__chrome",
    ) as HTMLElement;

    Object.defineProperty(window, "innerWidth", {
      value: 1000,
      configurable: true,
    });
    Object.defineProperty(window, "innerHeight", {
      value: 700,
      configurable: true,
    });

    chrome.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(dialog.dataset.mode).toBe("maximized");

    // Drag less than threshold stays maximized
    dispatchPointer(chrome, "pointerdown", { clientX: 500, clientY: 16 });
    dispatchPointer(chrome, "pointermove", {
      clientX: 500 + DRAG_RESTORE_THRESHOLD_PX - 1,
      clientY: 16,
    });
    expect(dialog.dataset.mode).toBe("maximized");

    // Drag past threshold restores to normal centered under pointer
    dispatchPointer(chrome, "pointermove", { clientX: 520, clientY: 40 });
    expect(dialog.dataset.mode).toBe("normal");
    expect(dialog.style.left).toBe("280px");
    expect(dialog.style.top).toBe("26px");
    dispatchPointer(chrome, "pointerup", { clientX: 520, clientY: 40 });

    // Double-click again maximizes, double-click again restores
    chrome.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(dialog.dataset.mode).toBe("maximized");
    chrome.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(dialog.dataset.mode).toBe("normal");
  });

  it("resizes via se and nw handles, enforces minimum dimensions, and persists across minimize/maximize", () => {
    stage.snapshot = makeSnapshot({
      status: "active",
      callId: "c-resize",
      scope: "peer:alice",
      kind: "screen",
    });

    const dialog = stage.shadowRoot?.querySelector(
      "dialog.call-stage",
    ) as HTMLDialogElement;
    const seHandle = dialog.querySelector(
      ".call-stage__resize--se",
    ) as HTMLElement;
    const nwHandle = dialog.querySelector(
      ".call-stage__resize--nw",
    ) as HTMLElement;

    Object.defineProperty(window, "innerWidth", {
      value: 1200,
      configurable: true,
    });
    Object.defineProperty(window, "innerHeight", {
      value: 800,
      configurable: true,
    });

    dialog.getBoundingClientRect = () =>
      ({
        left: 200,
        top: 150,
        width: 480,
        height: 340,
        right: 680,
        bottom: 490,
        x: 200,
        y: 150,
        toJSON: () => ({}),
      }) as DOMRect;

    // Resize larger from SE corner
    dispatchPointer(seHandle, "pointerdown", { clientX: 680, clientY: 490 });
    dispatchPointer(seHandle, "pointermove", { clientX: 820, clientY: 610 });
    expect(dialog.style.width).toBe("620px");
    expect(dialog.style.height).toBe("460px");
    expect(dialog.style.left).toBe("200px");
    expect(dialog.style.top).toBe("150px");
    // Enforce minimums when dragging too far inward
    dispatchPointer(seHandle, "pointermove", { clientX: 250, clientY: 200 });
    expect(dialog.style.width).toBe("280px");
    expect(dialog.style.height).toBe("220px");
    // Move back to target size and release
    dispatchPointer(seHandle, "pointermove", { clientX: 780, clientY: 570 });
    dispatchPointer(seHandle, "pointerup", { clientX: 780, clientY: 570 });
    expect(dialog.style.width).toBe("580px");
    expect(dialog.style.height).toBe("420px");

    // Resize from NW corner updates left/top and width/height
    dialog.getBoundingClientRect = () =>
      ({
        left: 200,
        top: 150,
        width: 580,
        height: 420,
        right: 780,
        bottom: 570,
        x: 200,
        y: 150,
        toJSON: () => ({}),
      }) as DOMRect;
    dispatchPointer(nwHandle, "pointerdown", { clientX: 200, clientY: 150 });
    dispatchPointer(nwHandle, "pointermove", { clientX: 120, clientY: 100 });
    dialog.getBoundingClientRect = () =>
      ({
        left: 120,
        top: 100,
        width: 660,
        height: 470,
        right: 780,
        bottom: 570,
        x: 120,
        y: 100,
        toJSON: () => ({}),
      }) as DOMRect;
    dispatchPointer(nwHandle, "pointerup", { clientX: 120, clientY: 100 });
    expect(dialog.style.left).toBe("120px");
    expect(dialog.style.top).toBe("100px");
    expect(dialog.style.width).toBe("660px");
    expect(dialog.style.height).toBe("470px");

    // Minimize -> restore preserves resized bounds
    (
      stage.shadowRoot?.querySelector(
        'button[data-action="minimize"]',
      ) as HTMLButtonElement
    ).click();
    expect(dialog.dataset.mode).toBe("minimized");
    (
      stage.shadowRoot?.querySelector(
        'button[data-action="minimize"]',
      ) as HTMLButtonElement
    ).click();
    expect(dialog.dataset.mode).toBe("normal");
    expect(dialog.style.left).toBe("120px");
    expect(dialog.style.top).toBe("100px");
    expect(dialog.style.width).toBe("660px");
    expect(dialog.style.height).toBe("470px");
  });

  it("applies call-stage__video--contain during screenshare calls", () => {
    const fakeStream = { getTracks: () => [] } as unknown as MediaStream;
    stage.snapshot = makeSnapshot({
      status: "active",
      callId: "c-screen",
      scope: "peer:alice",
      kind: "screen",
      screenSharing: true,
      screenStream: fakeStream,
      participants: [
        {
          peerId: "alice",
          alias: "Alice",
          audioMuted: false,
          videoMuted: false,
          screenSharing: true,
          speaking: false,
          audioOnlyFallback: false,
          stream: fakeStream,
        },
      ],
    });

    const remoteVideo = stage.shadowRoot?.querySelector(".call-stage__video");
    const localPip = stage.shadowRoot?.querySelector(".call-stage__local-pip");
    expect(remoteVideo?.classList.contains("call-stage__video--contain")).toBe(
      true,
    );
    expect(localPip?.classList.contains("call-stage__video--contain")).toBe(
      true,
    );
  });

  it("minimizes cleanly when clicking directly on the button's inner svg icon", () => {
    stage.snapshot = makeSnapshot({
      status: "active",
      callId: "c-svg-min",
      scope: "peer:alice",
      kind: "video",
    });

    const dialog = stage.shadowRoot?.querySelector(
      "dialog.call-stage",
    ) as HTMLDialogElement;
    const minBtn = stage.shadowRoot?.querySelector(
      'button[data-action="minimize"]',
    ) as HTMLButtonElement;
    const svg = minBtn.querySelector("svg");
    expect(svg).not.toBeNull();

    svg!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(dialog.dataset.mode).toBe("minimized");
  });
});

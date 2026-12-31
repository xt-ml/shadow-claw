import { test, expect } from "./fixtures.js";

test.use({
  launchOptions: {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
    ],
  },
});

test.describe("Voice, Video Chat & Call Stage UI", () => {
  test("hides call controls in br: chat, handles incoming decline, accepts video call, toggles controls, persists minimized PiP across Files navigation, and hangs up", async ({
    app,
    chat,
    files,
    page,
  }) => {
    await chat.open();

    // 1. Call buttons are hidden in default browser chat
    const voiceBtn = chat.host.locator('[data-action="call-voice"]');
    const videoBtn = chat.host.locator('[data-action="call-video"]');
    await expect(voiceBtn).toBeHidden();
    await expect(videoBtn).toBeHidden();

    // 2. Call buttons appear in peer: conversations
    await page.evaluate(async () => {
      const bridge = (window as any).__SHADOWCLAW_E2E__;
      await bridge?.switchConversation?.("peer:alice");
    });
    await expect(voiceBtn).toBeVisible();
    await expect(videoBtn).toBeVisible();

    const stage = app.root.locator("shadow-claw-call-stage");
    const dialog = stage.locator("dialog.call-stage");

    // 3. Trigger incoming call banner and decline cleanly
    await page.evaluate(() => {
      const sc = document.querySelector("shadow-claw");
      const el = sc?.shadowRoot?.querySelector("shadow-claw-call-stage") as any;
      if (!el) throw new Error("shadow-claw-call-stage missing");
      el.addEventListener("call-decline", () => {
        el.snapshot = { ...el.snapshot, status: "idle", incomingInvite: null };
      });
      el.addEventListener("call-accept", (e: Event) => {
        const { kind } = (e as CustomEvent).detail;
        el.snapshot = {
          ...el.snapshot,
          status: "active",
          kind,
          incomingInvite: null,
          audioMuted: false,
          videoMuted: kind !== "video",
          lastMessage: "Connected to Alice.",
          participants: [
            {
              peerId: "alice",
              alias: "Alice",
              audioMuted: false,
              videoMuted: kind !== "video",
              screenSharing: false,
              speaking: true,
              audioOnlyFallback: false,
            },
          ],
        };
      });
      el.addEventListener("call-toggle-audio", () => {
        el.snapshot = {
          ...el.snapshot,
          audioMuted: !el.snapshot.audioMuted,
        };
      });
      el.addEventListener("call-toggle-video", () => {
        el.snapshot = {
          ...el.snapshot,
          videoMuted: !el.snapshot.videoMuted,
        };
      });
      el.addEventListener("call-hangup", () => {
        el.snapshot = { ...el.snapshot, status: "idle", participants: [] };
      });

      el.snapshot = {
        status: "incoming",
        callId: "e2e-call-1",
        scope: "peer:alice",
        kind: "video",
        incomingInvite: {
          callId: "e2e-call-1",
          scope: "peer:alice",
          kind: "video",
          fromPeerId: "alice",
          callerAlias: "Alice",
        },
        localStream: null,
        screenStream: null,
        audioMuted: false,
        videoMuted: false,
        screenSharing: false,
        remoteAudioMuted: false,
        listenOnly: false,
        agentInCall: false,
        supportsScreenShare: true,
        participants: [],
        lastMessage: "Incoming video call from Alice",
      };
    });

    const alertBanner = stage.locator('[role="alert"]');
    await expect(alertBanner).toBeVisible();
    await alertBanner.locator('button[data-action="decline"]').click();
    await expect(dialog).toBeHidden();

    // 4. Trigger incoming call again and accept video
    await page.evaluate(() => {
      const sc = document.querySelector("shadow-claw");
      const el = sc?.shadowRoot?.querySelector("shadow-claw-call-stage") as any;
      el.snapshot = {
        ...el.snapshot,
        status: "incoming",
        callId: "e2e-call-2",
        incomingInvite: {
          callId: "e2e-call-2",
          scope: "peer:alice",
          kind: "video",
          fromPeerId: "alice",
          callerAlias: "Alice",
        },
      };
    });
    await expect(alertBanner).toBeVisible();
    await alertBanner.locator('button[data-action="accept-video"]').click();
    await expect(dialog).toBeVisible();

    // 5. Toggle Mic and Camera aria-pressed states
    const micBtn = stage.locator('button[data-action="toggle-audio"]');
    const camBtn = stage.locator('button[data-action="toggle-video"]');
    await micBtn.click();
    await expect(micBtn).toHaveAttribute("aria-pressed", "true");
    await camBtn.click();
    await expect(camBtn).toHaveAttribute("aria-pressed", "true");

    // 6. Drag via titlebar chrome and resize via SE corner handle
    const initialBox = await dialog.boundingBox();
    expect(initialBox).not.toBeNull();
    const chromeBox = await stage.locator(".call-stage__chrome").boundingBox();
    expect(chromeBox).not.toBeNull();
    await page.mouse.move(chromeBox!.x + 40, chromeBox!.y + 16);
    await page.mouse.down();
    await page.mouse.move(chromeBox!.x - 80, chromeBox!.y - 60);
    await page.mouse.up();
    const draggedBox = await dialog.boundingBox();
    expect(draggedBox).not.toBeNull();
    expect(Math.abs(draggedBox!.x - initialBox!.x)).toBeGreaterThan(20);
    expect(Math.abs(draggedBox!.y - initialBox!.y)).toBeGreaterThan(20);

    const seHandleBox = await stage
      .locator(".call-stage__resize--se")
      .boundingBox();
    expect(seHandleBox).not.toBeNull();
    await page.mouse.move(
      seHandleBox!.x + seHandleBox!.width / 2,
      seHandleBox!.y + seHandleBox!.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      seHandleBox!.x + seHandleBox!.width / 2 + 80,
      seHandleBox!.y + seHandleBox!.height / 2 + 60,
    );
    await page.mouse.up();
    const resizedBox = await dialog.boundingBox();
    expect(resizedBox).not.toBeNull();
    expect(resizedBox!.width).toBeGreaterThan(draggedBox!.width + 40);
    expect(resizedBox!.height).toBeGreaterThan(draggedBox!.height + 30);

    // 7. Minimize to PiP tray and navigate to Files — PiP stays visible
    await stage.locator('button[data-action="minimize"]').click();
    await expect(dialog).toHaveAttribute("data-mode", "minimized");
    await files.open();
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("data-mode", "minimized");

    // 8. Restore preserves custom position/size, then hang up
    await stage.locator('button[data-action="minimize"]').click();
    await expect(dialog).toHaveAttribute("data-mode", "normal");
    const restoredBox = await dialog.boundingBox();
    expect(restoredBox).not.toBeNull();
    expect(Math.abs(restoredBox!.x - resizedBox!.x)).toBeLessThanOrEqual(4);
    expect(Math.abs(restoredBox!.y - resizedBox!.y)).toBeLessThanOrEqual(4);
    expect(
      Math.abs(restoredBox!.width - resizedBox!.width),
    ).toBeLessThanOrEqual(4);
    expect(
      Math.abs(restoredBox!.height - resizedBox!.height),
    ).toBeLessThanOrEqual(4);
    await stage.locator('button[data-action="hangup"]').click();
    await expect(dialog).toBeHidden();
  });
});

import { jest } from "@jest/globals";

jest.unstable_mockModule(
  "../../../subsystems/notifications/push-client.js",
  () => ({
    getCurrentSubscription: jest.fn<any>().mockResolvedValue(null),
    subscribeToPush: jest
      .fn<any>()
      .mockResolvedValue({ endpoint: "test-endpoint" }),
    unsubscribeFromPush: jest.fn<any>().mockResolvedValue(true),
    getPushUrl: jest
      .fn<any>()
      .mockImplementation((path: string) => Promise.resolve(path)),
    getPushFetchOptions: jest
      .fn<any>()
      .mockImplementation((_url: string, opts?: any) => opts || {}),
  }),
);

jest.unstable_mockModule("../../../ui/toast.js", () => ({
  showSuccess: jest.fn(),
  showError: jest.fn(),
}));

jest.unstable_mockModule("../../../db/set-config.js", () => ({
  setConfig: jest.fn<any>().mockResolvedValue(undefined),
}));

jest.unstable_mockModule("../../../db/get-config.js", () => ({
  getConfig: jest.fn<any>().mockResolvedValue(undefined),
}));

jest.unstable_mockModule("../../../db/db.js", () => ({
  getDb: jest.fn<any>().mockResolvedValue({
    transaction: jest.fn(() => ({
      objectStore: jest.fn(() => ({
        get: jest.fn(() => ({
          onsuccess: null,
          onerror: null,
        })),
        put: jest.fn(() => ({
          onsuccess: null,
          onerror: null,
        })),
      })),
    })),
  }),
}));

const { ShadowClawNotifications } =
  await import("./shadow-claw-notifications.js");
const pushClient =
  await import("../../../subsystems/notifications/push-client.js");

describe("shadow-claw-notifications", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn() as any;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("registers custom element", () => {
    expect(customElements.get("shadow-claw-notifications")).toBe(
      ShadowClawNotifications,
    );
  });

  it("renders state correctly when unsubscribed", async () => {
    const el = new ShadowClawNotifications();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));
    await el.refreshState();

    const status = el.shadowRoot?.querySelector(
      '[data-info="subscription-status"]',
    );
    expect(status?.textContent).toContain("Disabled");

    document.body.removeChild(el);
  });

  it("renders state correctly when subscribed", async () => {
    (
      (pushClient as any).getCurrentSubscription as jest.Mock<any>
    ).mockResolvedValue({
      endpoint: "test",
    });

    const el = new ShadowClawNotifications();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));
    await el.refreshState();

    const status = el.shadowRoot?.querySelector(
      '[data-info="subscription-status"]',
    );
    expect(status?.textContent).toContain("Enabled");

    document.body.removeChild(el);
  });

  it("handles push toggle correctly (enable and disable)", async () => {
    const el = new ShadowClawNotifications();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));

    // Enable
    el._subscribed = false;
    const toggle = el.shadowRoot?.querySelector('[data-action="toggle-push"]');
    toggle?.dispatchEvent(new Event("click"));

    await new Promise((r) => setTimeout(r, 50));
    expect(pushClient.subscribeToPush).toHaveBeenCalled();
    expect(el._subscribed).toBe(true);

    // Disable
    toggle?.dispatchEvent(new Event("click"));
    await new Promise((r) => setTimeout(r, 50));
    expect(pushClient.unsubscribeFromPush).toHaveBeenCalled();
    expect(el._subscribed).toBe(false);

    document.body.removeChild(el);
  });

  it("renders subscription list correctly", async () => {
    const el = new ShadowClawNotifications();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));

    el._subscriptions = [
      { id: 1, endpoint: "https://example.com/1", created_at: "2026-01-01" },
      {
        id: 2,
        endpoint: "https://example.com/2".repeat(10),
        created_at: "2026-01-02",
      },
    ];
    el.renderSubscriptionList();

    const items = el.shadowRoot?.querySelectorAll(".subscription-item");
    expect(items?.length).toBe(2);

    // Test selection
    (items?.[0] as HTMLElement).click();
    expect(el._selectedId).toBe(1);

    document.body.removeChild(el);
  });

  it("handles loadSubscriptions success and error", async () => {
    const el = new ShadowClawNotifications();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));

    // Success
    global.fetch = jest.fn<any>().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([{ id: 1, endpoint: "test" }]),
    });
    await el.loadSubscriptions();
    expect(el._subscriptions.length).toBe(1);
    expect(el._backendAvailable).toBe(true);

    // Error
    global.fetch = jest.fn<any>().mockRejectedValue(new Error("Network Error"));
    await el.loadSubscriptions();
    expect(el._subscriptions.length).toBe(0);
    expect(el._backendAvailable).toBe(false);

    document.body.removeChild(el);
  });

  it("handles delete subscription", async () => {
    const el = new ShadowClawNotifications();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));

    el._selectedId = 1;
    global.fetch = jest.fn<any>().mockResolvedValue({ ok: true });

    const deleteBtn = el.shadowRoot?.querySelector(
      '[data-action="delete-subscription"]',
    );
    deleteBtn?.dispatchEvent(new Event("click"));

    await new Promise((r) => setTimeout(r, 50));
    expect(global.fetch).toHaveBeenCalledWith("/push/subscription/1", {
      method: "DELETE",
    });

    document.body.removeChild(el);
  });

  it("handles send notification", async () => {
    const el = new ShadowClawNotifications();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));

    el._subscriptions = [{ id: 1, endpoint: "test-end", created_at: "" }];
    el._selectedId = 1;
    global.fetch = jest.fn<any>().mockResolvedValue({ ok: true });

    const sendBtn = el.shadowRoot?.querySelector(
      '[data-action="send-notification"]',
    );
    sendBtn?.dispatchEvent(new Event("click"));

    await new Promise((r) => setTimeout(r, 50));
    expect(global.fetch).toHaveBeenCalledWith(
      "/push/send",
      expect.objectContaining({ method: "POST" }),
    );

    document.body.removeChild(el);
  });

  it("handles proxy url change", async () => {
    const el = new ShadowClawNotifications();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));

    const input = el.shadowRoot?.querySelector(
      '[data-input="push-proxy-url"]',
    ) as HTMLInputElement;
    if (input) {
      input.value = "new-url";
      input.dispatchEvent(new Event("change"));
      await new Promise((r) => setTimeout(r, 50));
    }

    document.body.removeChild(el);
  });

  it("handles push toggle error branch", async () => {
    const el = new ShadowClawNotifications();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));

    el._subscribed = false;
    (
      (pushClient as any).subscribeToPush as jest.Mock<any>
    ).mockRejectedValueOnce(new Error("Permission denied"));

    const toggle = el.shadowRoot?.querySelector('[data-action="toggle-push"]');
    toggle?.dispatchEvent(new Event("click"));
    await new Promise((r) => setTimeout(r, 50));

    document.body.removeChild(el);
  });

  it("handles refreshState failure branch", async () => {
    (
      (pushClient as any).getCurrentSubscription as jest.Mock<any>
    ).mockRejectedValue(new Error("SW failed"));
    const el = new ShadowClawNotifications();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));
    await el.refreshState();

    expect(el._subscribed).toBe(false);
    (
      (pushClient as any).getCurrentSubscription as jest.Mock<any>
    ).mockResolvedValue(null);
    document.body.removeChild(el);
  });

  it("handles loadSubscriptions non-ok response", async () => {
    const el = new ShadowClawNotifications();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));

    global.fetch = jest.fn<any>().mockResolvedValue({
      ok: false,
      status: 500,
    });
    await el.loadSubscriptions();
    expect(el._subscriptions.length).toBe(0);
    expect(el._backendAvailable).toBe(false);

    document.body.removeChild(el);
  });

  it("handles delete subscription error and failure", async () => {
    const el = new ShadowClawNotifications();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));

    el._selectedId = 1;
    global.fetch = jest.fn<any>().mockResolvedValue({ ok: false });

    const deleteBtn = el.shadowRoot?.querySelector(
      '[data-action="delete-subscription"]',
    );
    deleteBtn?.dispatchEvent(new Event("click"));
    await new Promise((r) => setTimeout(r, 50));

    // Also throw
    global.fetch = jest.fn<any>().mockRejectedValue(new Error("Network fail"));
    deleteBtn?.dispatchEvent(new Event("click"));
    await new Promise((r) => setTimeout(r, 50));

    document.body.removeChild(el);
  });

  it("handles send notification failure", async () => {
    const el = new ShadowClawNotifications();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));

    el._subscriptions = [{ id: 1, endpoint: "test-end", created_at: "" }];
    el._selectedId = 1;
    global.fetch = jest.fn<any>().mockResolvedValue({
      ok: false,
      text: () => Promise.resolve("Bad request"),
    });

    const sendBtn = el.shadowRoot?.querySelector(
      '[data-action="send-notification"]',
    );
    sendBtn?.dispatchEvent(new Event("click"));
    await new Promise((r) => setTimeout(r, 50));

    document.body.removeChild(el);
  });

  it("handles 410 expired subscription, json error response, and custom payload", async () => {
    const { showError } = await import("../../../ui/toast.js");
    const el = new ShadowClawNotifications();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));

    el._subscriptions = [
      { id: 42, endpoint: "https://expired.push/42", created_at: "now" },
    ];
    el._selectedId = 42;

    const input = el.shadowRoot?.querySelector(
      '[data-input="notification-text"]',
    ) as HTMLInputElement;
    if (input) {
      input.value = "Custom message";
    }

    // 410 response
    global.fetch = jest.fn<any>().mockResolvedValue({
      ok: false,
      status: 410,
    });
    await el.handleSendNotification();
    expect(showError).toHaveBeenCalledWith(
      "Subscription expired and was removed.",
    );

    // non-410 with json error - re-populate subscriptions and re-select since loadSubscriptions resets both
    el._subscriptions = [
      { id: 42, endpoint: "https://expired.push/42", created_at: "now" },
    ];
    el._selectedId = 42;
    global.fetch = jest.fn<any>().mockResolvedValue({
      ok: false,
      status: 500,
      json: () => Promise.resolve({ error: "Payload malformed" }),
    });
    await el.handleSendNotification();
    expect(showError).toHaveBeenCalledWith("Failed to send: Payload malformed");

    // send with missing sub in array
    el._selectedId = 999;
    await el.handleSendNotification();

    // send with null selectedId
    el._selectedId = null;
    await el.handleSendNotification();

    document.body.removeChild(el);
  });

  it("handles empty subscription list with backend unavailable and missing list query", async () => {
    const el = new ShadowClawNotifications();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));

    el._subscriptions = [];
    el._backendAvailable = false;
    el.renderSubscriptionList();

    const empty = el.shadowRoot?.querySelector("shadow-claw-empty-state");
    expect(empty?.getAttribute("message")).toContain(
      "Backend services unavailable",
    );

    // missing list query
    const fakeRoot = document.createElement("div");
    Object.defineProperty(el, "shadowRoot", {
      value: fakeRoot,
      configurable: true,
    });
    el.renderSubscriptionList();

    document.body.removeChild(el);
  });

  it("handles static host without proxy url in loadSubscriptions", async () => {
    const el = new ShadowClawNotifications();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 50));

    const symbols = Object.getOwnPropertySymbols(window.location);
    const impl = symbols[0] ? (window.location as any)[symbols[0]] : null;
    const originalHost = impl?._relevantDocument?._URL?.host;

    try {
      if (impl?._relevantDocument?._URL) {
        impl._relevantDocument._URL.host = "test.github.io";
      }

      await el.loadSubscriptions();
      expect(el._backendAvailable).toBe(false);
      expect(el._subscriptions).toEqual([]);
    } finally {
      if (impl?._relevantDocument?._URL && originalHost) {
        impl._relevantDocument._URL.host = originalHost;
      }
      document.body.removeChild(el);
    }
  });

  it("guards against null shadowRoot across methods and throws in connectedCallback", async () => {
    const el = new ShadowClawNotifications();
    Object.defineProperty(el, "shadowRoot", {
      value: null,
      configurable: true,
    });

    await expect(el.connectedCallback()).rejects.toThrow(
      "shadowRoot not found",
    );
    el.bindEventListeners();
    el.renderSubscriptionList();
    el.updateActionButtons();
    el.updateToggle();
    await el.handleSendNotification();
    await el.loadProxyConfig();
    await el.loadSubscriptions();

    // handleDeleteSubscription with null selectedId
    el._selectedId = null;
    await el.handleDeleteSubscription();
  });

  describe("Call Alerts & Browser Notifications", () => {
    const origNotification = (globalThis as any).Notification;
    const origAudio = (globalThis as any).Audio;

    afterEach(() => {
      if (origNotification === undefined) {
        delete (globalThis as any).Notification;
      } else {
        (globalThis as any).Notification = origNotification;
      }
      if (origAudio === undefined) {
        delete (globalThis as any).Audio;
      } else {
        (globalThis as any).Audio = origAudio;
      }
    });

    it("handles Browser Notifications toggle for granted, denied, and unsupported states", async () => {
      const { showError, showSuccess } = await import("../../../ui/toast.js");
      const { setConfig } = await import("../../../db/set-config.js");

      // Unsupported
      delete (globalThis as any).Notification;
      const el = new ShadowClawNotifications();
      document.body.appendChild(el);
      await new Promise((r) => setTimeout(r, 30));

      const toggle = el.shadowRoot?.querySelector(
        '[data-action="toggle-browser-notifications"]',
      ) as HTMLButtonElement;
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      await el.handleToggleBrowserNotifications();
      expect(showError).toHaveBeenCalledWith(
        "Browser Notifications API is not supported in this browser.",
      );

      // Default -> requestPermission returns denied
      const notifMock: any = jest.fn(() => ({
        onclick: null,
        close: jest.fn(),
      }));
      notifMock.permission = "default";
      notifMock.requestPermission = jest.fn<any>().mockResolvedValue("denied");
      (globalThis as any).Notification = notifMock;

      await el.handleToggleBrowserNotifications();
      expect(notifMock.requestPermission).toHaveBeenCalledTimes(1);
      expect(toggle.getAttribute("aria-checked")).toBe("false");

      // Granted -> enables and saves config
      notifMock.permission = "default";
      notifMock.requestPermission = jest.fn<any>().mockResolvedValue("granted");
      await el.handleToggleBrowserNotifications();
      expect(setConfig).toHaveBeenCalledWith(
        expect.anything(),
        "call_notifications_enabled",
        true,
      );
      expect(showSuccess).toHaveBeenCalledWith(
        "Browser call notifications enabled.",
      );

      // Test notification button sends Notification when granted
      notifMock.permission = "granted";
      await el.handleTestBrowserNotification();
      expect(notifMock).toHaveBeenCalledWith(
        "ShadowClaw Call Alert",
        expect.objectContaining({
          body: "Incoming call notifications are enabled.",
        }),
      );

      el.remove();
    });

    it("toggles incoming ringtone, outgoing ringback, and persists volume slider", async () => {
      const { setConfig } = await import("../../../db/set-config.js");
      const el = new ShadowClawNotifications();
      document.body.appendChild(el);
      await new Promise((r) => setTimeout(r, 30));

      await el.handleToggleCallRingtone();
      expect(setConfig).toHaveBeenCalledWith(
        expect.anything(),
        "call_ringtone_enabled",
        false,
      );

      await el.handleToggleCallRingback();
      expect(setConfig).toHaveBeenCalledWith(
        expect.anything(),
        "call_ringback_enabled",
        false,
      );

      const slider = el.shadowRoot?.querySelector(
        '[data-input="call-ringtone-volume"]',
      ) as HTMLInputElement;
      slider.value = "40";
      slider.dispatchEvent(new Event("input"));
      expect(
        el.shadowRoot?.querySelector('[data-info="call-ringtone-volume-value"]')
          ?.textContent,
      ).toBe("40%");

      await el.handleRingtoneVolumeChange({ target: slider } as any);
      expect(setConfig).toHaveBeenCalledWith(
        expect.anything(),
        "call_ringtone_volume",
        0.4,
      );

      el.remove();
    });

    it("toggles ringtone preview playback, handles custom URL, upload validation, and reset", async () => {
      const { showError, showSuccess } = await import("../../../ui/toast.js");
      const { setConfig } = await import("../../../db/set-config.js");
      const playMock = jest.fn<any>().mockResolvedValue(undefined);
      const pauseMock = jest.fn();
      (globalThis as any).Audio = class {
        loop = false;
        volume = 1;
        currentTime = 0;
        play = playMock;
        pause = pauseMock;
      };

      const el = new ShadowClawNotifications();
      document.body.appendChild(el);
      await new Promise((r) => setTimeout(r, 30));

      const testBtn = el.shadowRoot?.querySelector(
        '[data-action="test-call-ringtone"]',
      ) as HTMLButtonElement;
      testBtn.click();
      expect(playMock).toHaveBeenCalledTimes(1);
      expect(testBtn.getAttribute("aria-pressed")).toBe("true");
      expect(testBtn.textContent).toContain("Stop Ringtone");

      testBtn.click();
      expect(pauseMock).toHaveBeenCalledTimes(1);
      expect(testBtn.getAttribute("aria-pressed")).toBe("false");

      // Custom URL
      const urlInput = el.shadowRoot?.querySelector(
        '[data-input="call-ringtone-url"]',
      ) as HTMLInputElement;
      urlInput.value = "https://example.com/custom.mp3";
      await el.handleRingtoneUrlChange({ target: urlInput } as any);
      expect(setConfig).toHaveBeenCalledWith(
        expect.anything(),
        "call_ringtone_url",
        "https://example.com/custom.mp3",
      );

      // Oversized file rejected
      const bigFile = new File([new Uint8Array(3 * 1024 * 1024)], "big.wav", {
        type: "audio/wav",
      });
      await el.handleRingtoneFileChange({
        target: { files: [bigFile], value: "big.wav" },
      } as any);
      expect(showError).toHaveBeenCalledWith(
        "Ringtone audio file must be 2 MB or smaller.",
      );

      // Valid file saved as data URL
      const smallFile = new File([new Uint8Array([82, 73, 70, 70])], "my.wav", {
        type: "audio/wav",
      });
      await el.handleRingtoneFileChange({
        target: { files: [smallFile], value: "my.wav" },
      } as any);
      expect(setConfig).toHaveBeenCalledWith(
        expect.anything(),
        "call_ringtone_name",
        "my.wav",
      );
      expect(showSuccess).toHaveBeenCalledWith(
        'Custom ringtone "my.wav" saved.',
      );

      // Reset to default
      await el.handleResetCallRingtone();
      expect(setConfig).toHaveBeenCalledWith(
        expect.anything(),
        "call_ringtone_url",
        "",
      );
      expect(
        el.shadowRoot?.querySelector('[data-info="call-ringtone-source"]')
          ?.textContent,
      ).toContain("Default");

      el.remove();
    });
  });
});

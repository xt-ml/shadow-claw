import {
  getCurrentSubscription,
  getPushFetchOptions,
  getPushUrl,
  subscribeToPush,
  unsubscribeFromPush,
} from "../../../subsystems/notifications/push-client.js";
import {
  CallAlertController,
  getBrowserNotificationPermission,
  getCallRingtoneDisplayName,
  getDefaultCallAlertsConfig,
  loadCallAlertsConfig,
  requestBrowserNotificationPermission,
  saveCallAlertsConfig,
  showBrowserCallNotification,
  type CallAlertsConfig,
} from "../../../subsystems/notifications/call-alerts.js";

import {
  CONFIG_KEYS,
  MAX_CALL_RINGTONE_FILE_BYTES,
} from "../../../config/config.js";
import { resolveRuntimeAsset } from "../../../utils/runtime-assets.js";
import { getDb } from "../../../db/db.js";
import { getConfig } from "../../../db/get-config.js";
import { setConfig } from "../../../db/set-config.js";
import { showError, showSuccess } from "../../../ui/toast.js";

import "../../common/shadow-claw-empty-state/shadow-claw-empty-state.js";

import ShadowClawElement, { defineElement } from "../../shadow-claw-element.js";
import shadowClawNotificationsStyles from "./shadow-claw-notifications.css" with { type: "css" };
import shadowClawNotificationsTemplate from "./shadow-claw-notifications.html" with { type: "html" };

const elementName = "shadow-claw-notifications";

/**
 * Settings sub-component for Web Push Notification management:
 * subscribe/unsubscribe toggle, subscription list, send test notification.
 */
export class ShadowClawNotifications extends ShadowClawElement {
  static styles = shadowClawNotificationsStyles;
  static template = shadowClawNotificationsTemplate;

  public _backendAvailable: boolean = true;
  public _selectedId: number | null = null;
  public _subscribed: boolean = false;
  public _subscriptions: Array<{
    id: number;
    endpoint: string;
    created_at: string;
  }> = [];
  public _callAlertsConfig: CallAlertsConfig = getDefaultCallAlertsConfig();
  public _callAlertsPreview: CallAlertController | null = null;
  private _previewTimer: ReturnType<typeof setInterval> | null = null;
  private _listenersBound = false;

  constructor() {
    super();
  }

  async connectedCallback() {
    const root = this.shadowRoot;
    if (!root) {
      throw new Error("shadowRoot not found");
    }

    await this.loadCallAlertsState();
    await this.refreshState();
    await this.loadProxyConfig();
    await this.loadSubscriptions();

    this.bindEventListeners();
  }

  disconnectedCallback() {
    this.stopRingtonePreview();
    this._callAlertsPreview?.dispose();
    this._callAlertsPreview = null;
    this._listenersBound = false;
  }

  bindEventListeners() {
    const root = this.shadowRoot;
    if (!root || this._listenersBound) {
      return;
    }
    this._listenersBound = true;

    root
      .querySelector('[data-action="toggle-browser-notifications"]')
      ?.addEventListener("click", () =>
        this.handleToggleBrowserNotifications(),
      );

    root
      .querySelector('[data-action="test-browser-notification"]')
      ?.addEventListener("click", () => this.handleTestBrowserNotification());

    root
      .querySelector('[data-action="toggle-call-ringtone"]')
      ?.addEventListener("click", () => this.handleToggleCallRingtone());

    root
      .querySelector('[data-action="toggle-call-ringback"]')
      ?.addEventListener("click", () => this.handleToggleCallRingback());

    root
      .querySelector('[data-input="call-ringtone-volume"]')
      ?.addEventListener("input", (e) => this.handleRingtoneVolumeInput(e));

    root
      .querySelector('[data-input="call-ringtone-volume"]')
      ?.addEventListener("change", (e) => this.handleRingtoneVolumeChange(e));

    root
      .querySelector('[data-input="call-ringtone-url"]')
      ?.addEventListener("change", (e) => this.handleRingtoneUrlChange(e));

    root
      .querySelector('[data-action="test-call-ringtone"]')
      ?.addEventListener("click", () => this.handleTestCallRingtone());

    root
      .querySelector('[data-action="upload-call-ringtone"]')
      ?.addEventListener("click", () => {
        (
          root.querySelector(
            '[data-input="call-ringtone-file"]',
          ) as HTMLInputElement | null
        )?.click();
      });

    root
      .querySelector('[data-input="call-ringtone-file"]')
      ?.addEventListener("change", (e) => this.handleRingtoneFileChange(e));

    root
      .querySelector('[data-action="reset-call-ringtone"]')
      ?.addEventListener("click", () => this.handleResetCallRingtone());

    root
      .querySelector('[data-action="toggle-push"]')
      ?.addEventListener("click", () => this.handleToggle());

    root
      .querySelector('[data-action="send-notification"]')
      ?.addEventListener("click", () => this.handleSendNotification());

    root
      .querySelector('[data-action="delete-subscription"]')
      ?.addEventListener("click", () => this.handleDeleteSubscription());

    root
      .querySelector('[data-action="refresh-subscriptions"]')
      ?.addEventListener("click", () => this.loadSubscriptions());

    root
      .querySelector('[data-input="push-proxy-url"]')
      ?.addEventListener("change", (e) => this.handleProxyUrlChange(e));
  }

  async loadCallAlertsState() {
    this._callAlertsConfig = await loadCallAlertsConfig();
    this.renderCallAlertsState();
  }

  renderCallAlertsState() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const cfg = this._callAlertsConfig;
    const permission = getBrowserNotificationPermission();
    const effectiveNotifChecked =
      cfg.notificationsEnabled && permission === "granted";

    const notifToggle = root.querySelector(
      '[data-action="toggle-browser-notifications"]',
    );
    const notifStatus = root.querySelector(
      '[data-info="browser-notifications-status"]',
    );
    const permBadge = root.querySelector(
      '[data-info="browser-notifications-permission"]',
    );

    if (notifToggle) {
      notifToggle.setAttribute("aria-checked", String(effectiveNotifChecked));
    }
    if (notifStatus) {
      if (permission === "unsupported") {
        notifStatus.textContent = "Unsupported in this browser";
      } else if (permission === "denied") {
        notifStatus.textContent = "Blocked by browser";
      } else if (effectiveNotifChecked) {
        notifStatus.textContent = "Enabled";
      } else if (cfg.notificationsEnabled && permission === "default") {
        notifStatus.textContent = "Needs permission";
      } else {
        notifStatus.textContent = "Disabled";
      }
    }
    if (permBadge) {
      permBadge.setAttribute("data-permission", permission);
      permBadge.textContent = `Permission: ${permission}`;
    }

    const ringToggle = root.querySelector(
      '[data-action="toggle-call-ringtone"]',
    );
    const ringStatus = root.querySelector('[data-info="call-ringtone-status"]');
    if (ringToggle) {
      ringToggle.setAttribute("aria-checked", String(cfg.ringtoneEnabled));
    }
    if (ringStatus) {
      ringStatus.textContent = `Incoming Ringtone: ${cfg.ringtoneEnabled ? "Enabled" : "Disabled"}`;
    }

    const backToggle = root.querySelector(
      '[data-action="toggle-call-ringback"]',
    );
    const backStatus = root.querySelector('[data-info="call-ringback-status"]');
    if (backToggle) {
      backToggle.setAttribute("aria-checked", String(cfg.ringbackEnabled));
    }
    if (backStatus) {
      backStatus.textContent = `Outgoing Ringback: ${cfg.ringbackEnabled ? "Enabled" : "Disabled"}`;
    }

    const pct = Math.round(cfg.volume * 100);
    const slider = root.querySelector(
      '[data-input="call-ringtone-volume"]',
    ) as HTMLInputElement | null;
    const valueEl = root.querySelector(
      '[data-info="call-ringtone-volume-value"]',
    );
    if (slider) {
      slider.value = String(pct);
    }
    if (valueEl) {
      valueEl.textContent = `${pct}%`;
    }

    const sourceEl = root.querySelector('[data-info="call-ringtone-source"]');
    if (sourceEl) {
      sourceEl.textContent = getCallRingtoneDisplayName(cfg);
    }

    const urlInput = root.querySelector(
      '[data-input="call-ringtone-url"]',
    ) as HTMLInputElement | null;
    if (urlInput) {
      urlInput.value = cfg.ringtoneUrl.startsWith("data:")
        ? ""
        : cfg.ringtoneUrl;
    }

    this.updatePreviewButton();
  }

  private updatePreviewButton() {
    const btn = this.shadowRoot?.querySelector(
      '[data-action="test-call-ringtone"]',
    ) as HTMLButtonElement | null;
    if (!btn) {
      return;
    }
    const playing = Boolean(this._callAlertsPreview?.isPreviewPlaying());
    btn.setAttribute("aria-pressed", String(playing));
    btn.textContent = playing ? "⏹ Stop Ringtone" : "▶ Test Ringtone";
  }

  private stopRingtonePreview() {
    if (this._previewTimer !== null) {
      clearInterval(this._previewTimer);
      this._previewTimer = null;
    }
    this._callAlertsPreview?.stopPreview();
    this.updatePreviewButton();
  }

  async handleToggleBrowserNotifications() {
    const permission = getBrowserNotificationPermission();
    const currentlyEffective =
      this._callAlertsConfig.notificationsEnabled && permission === "granted";

    if (currentlyEffective) {
      this._callAlertsConfig = await saveCallAlertsConfig({
        notificationsEnabled: false,
      });
      this.renderCallAlertsState();
      showSuccess("Browser call notifications disabled.");
      return;
    }

    if (permission === "unsupported") {
      this.renderCallAlertsState();
      showError("Browser Notifications API is not supported in this browser.");
      return;
    }

    let nextPerm: NotificationPermission | "unsupported" = permission;
    if (nextPerm === "default") {
      nextPerm = await requestBrowserNotificationPermission();
    }

    if (nextPerm !== "granted") {
      this._callAlertsConfig = await saveCallAlertsConfig({
        notificationsEnabled: false,
      });
      this.renderCallAlertsState();
      showError(
        "Notification permission was denied. Enable notifications in your browser site settings.",
      );
      return;
    }

    this._callAlertsConfig = await saveCallAlertsConfig({
      notificationsEnabled: true,
    });
    this.renderCallAlertsState();
    showSuccess("Browser call notifications enabled.");
  }

  async handleTestBrowserNotification() {
    let permission = getBrowserNotificationPermission();
    if (permission === "unsupported") {
      showError("Browser Notifications API is not supported in this browser.");
      return;
    }
    if (permission === "default") {
      permission = await requestBrowserNotificationPermission();
      this.renderCallAlertsState();
    }
    if (permission !== "granted") {
      showError(
        "Notification permission is blocked. Allow notifications in your browser settings to test.",
      );
      return;
    }

    const notification = showBrowserCallNotification({
      title: "ShadowClaw Call Alert",
      body: "Incoming call notifications are enabled.",
      tag: "shadow-claw-call-test",
      icon: resolveRuntimeAsset("assets/icons/192.png"),
      silent: this._callAlertsConfig.ringtoneEnabled,
    });
    if (notification) {
      showSuccess("Test browser notification sent.");
    } else {
      showError("Could not display browser notification.");
    }
  }

  async handleToggleCallRingtone() {
    const nextEnabled = !this._callAlertsConfig.ringtoneEnabled;
    this._callAlertsConfig = await saveCallAlertsConfig({
      ringtoneEnabled: nextEnabled,
    });
    this.renderCallAlertsState();
    showSuccess(
      `Incoming call ringtone ${nextEnabled ? "enabled" : "disabled"}.`,
    );
  }

  async handleToggleCallRingback() {
    const nextEnabled = !this._callAlertsConfig.ringbackEnabled;
    this._callAlertsConfig = await saveCallAlertsConfig({
      ringbackEnabled: nextEnabled,
    });
    this.renderCallAlertsState();
    showSuccess(
      `Outgoing ringback tone ${nextEnabled ? "enabled" : "disabled"}.`,
    );
  }

  handleRingtoneVolumeInput(e: Event) {
    const slider = e.target as HTMLInputElement;
    const pct = Math.max(0, Math.min(100, Number(slider.value) || 0));
    const valueEl = this.shadowRoot?.querySelector(
      '[data-info="call-ringtone-volume-value"]',
    );
    if (valueEl) {
      valueEl.textContent = `${pct}%`;
    }
    this._callAlertsPreview?.setPreviewVolume(pct / 100);
  }

  async handleRingtoneVolumeChange(e: Event) {
    const slider = e.target as HTMLInputElement;
    const pct = Math.max(0, Math.min(100, Number(slider.value) || 0));
    const volume = pct / 100;
    this._callAlertsConfig = await saveCallAlertsConfig({ volume });
    this._callAlertsPreview?.setPreviewVolume(volume);
    this.renderCallAlertsState();
  }

  async handleRingtoneUrlChange(e: Event) {
    const input = e.target as HTMLInputElement;
    const url = input.value.trim();
    this.stopRingtonePreview();
    this._callAlertsConfig = await saveCallAlertsConfig({
      ringtoneUrl: url,
      ringtoneName: "",
    });
    this.renderCallAlertsState();
    showSuccess(
      url ? "Custom ringtone URL saved." : "Ringtone reset to default.",
    );
  }

  handleTestCallRingtone() {
    this._callAlertsPreview ??= new CallAlertController({
      loadConfig: async () => this._callAlertsConfig,
    });
    if (this._callAlertsPreview.isPreviewPlaying()) {
      this.stopRingtonePreview();
      return;
    }
    this._callAlertsPreview.startPreview(this._callAlertsConfig);
    this.updatePreviewButton();
    if (this._previewTimer !== null) {
      clearInterval(this._previewTimer);
    }
    this._previewTimer = setInterval(() => {
      if (!this._callAlertsPreview?.isPreviewPlaying()) {
        this.stopRingtonePreview();
      }
    }, 250);
  }

  async handleRingtoneFileChange(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) {
      return;
    }
    if (file.size > MAX_CALL_RINGTONE_FILE_BYTES) {
      showError("Ringtone audio file must be 2 MB or smaller.");
      return;
    }
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () =>
          reject(reader.error ?? new Error("Failed to read audio file."));
        reader.readAsDataURL(file);
      });
      this.stopRingtonePreview();
      this._callAlertsConfig = await saveCallAlertsConfig({
        ringtoneUrl: dataUrl,
        ringtoneName: file.name,
      });
      this.renderCallAlertsState();
      showSuccess(`Custom ringtone "${file.name}" saved.`);
    } catch (err) {
      showError(`Failed to load audio file: ${(err as Error).message}`);
    }
  }

  async handleResetCallRingtone() {
    this.stopRingtonePreview();
    this._callAlertsConfig = await saveCallAlertsConfig({
      ringtoneUrl: "",
      ringtoneName: "",
    });
    this.renderCallAlertsState();
    showSuccess("Ringtone reset to default.");
  }

  renderSubscriptionList() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const list = root.querySelector('[data-info="subscription-list"]');
    if (!list) {
      return;
    }

    list.replaceChildren();

    if (this._subscriptions.length === 0) {
      const message = this._backendAvailable
        ? "No subscriptions stored."
        : "⚠️ Backend services unavailable (push notification server is not running).";

      const emptyState = document.createElement("shadow-claw-empty-state");
      emptyState.setAttribute("compact", "");
      emptyState.setAttribute("message", message);
      list.append(emptyState);

      return;
    }

    this._subscriptions.forEach((sub) => {
      const shortId = `#${sub.id}`;
      const endpointShort =
        sub.endpoint.length > 60 ? `…${sub.endpoint.slice(-56)}` : sub.endpoint;
      const date = sub.created_at || "";

      const item = document.createElement("div");
      item.className = `subscription-item${this._selectedId === sub.id ? " selected" : ""}`;
      item.setAttribute("data-sub-id", String(sub.id));
      item.setAttribute("data-endpoint", sub.endpoint);

      const idEl = document.createElement("span");
      idEl.className = "subscription-id";
      idEl.title = sub.endpoint;
      idEl.textContent = `${shortId} ${endpointShort}`;

      const dateEl = document.createElement("span");
      dateEl.className = "subscription-date";
      dateEl.textContent = date;

      item.append(idEl, dateEl);

      item.addEventListener("click", () => {
        this._selectedId = sub.id;
        this.renderSubscriptionList();
        this.updateActionButtons();
      });

      list.append(item);
    });
  }

  updateActionButtons() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const hasSelection = this._selectedId != null;
    const sendBtn = root.querySelector(
      '[data-action="send-notification"]',
    ) as HTMLButtonElement | null;
    const deleteBtn = root.querySelector(
      '[data-action="delete-subscription"]',
    ) as HTMLButtonElement | null;

    if (sendBtn) {
      sendBtn.disabled = !hasSelection;
    }

    if (deleteBtn) {
      deleteBtn.disabled = !hasSelection;
    }
  }

  updateToggle() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const toggle = root.querySelector('[data-action="toggle-push"]');
    const status = root.querySelector('[data-info="subscription-status"]');

    if (toggle) {
      toggle.setAttribute("aria-checked", String(this._subscribed));
    }

    if (status) {
      status.textContent = this._subscribed ? "Enabled" : "Disabled";
    }
  }

  async handleDeleteSubscription() {
    if (this._selectedId == null) {
      return;
    }

    try {
      const url = await getPushUrl(`/push/subscription/${this._selectedId}`);
      const res = await fetch(
        url,
        getPushFetchOptions(url, {
          method: "DELETE",
        }),
      );

      if (res.ok) {
        showSuccess("Subscription deleted.");
        await this.loadSubscriptions();
      } else {
        showError("Failed to delete subscription.");
      }
    } catch (err) {
      showError(`Delete failed: ${(err as Error).message}`);
    }
  }

  async handleProxyUrlChange(e: Event) {
    const input = e.target as HTMLInputElement;
    const value = input.value.trim();

    try {
      const db = await getDb();
      await setConfig(db, CONFIG_KEYS.PUSH_PROXY_URL, value);
      showSuccess("Push proxy URL updated.");
      await this.loadSubscriptions();
    } catch (err) {
      showError(`Failed to save proxy URL: ${(err as Error).message}`);
    }
  }

  async handleSendNotification() {
    if (this._selectedId == null) {
      return;
    }

    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const input = root.querySelector(
      '[data-input="notification-text"]',
    ) as HTMLInputElement | null;
    const payload = input?.value?.trim() || "Test notification from ShadowClaw";

    const sub = this._subscriptions.find((s) => s.id === this._selectedId);
    if (!sub) {
      return;
    }

    try {
      const url = await getPushUrl("/push/send");
      const res = await fetch(
        url,
        getPushFetchOptions(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: sub.endpoint, payload }),
        }),
      );

      if (res.ok) {
        showSuccess("Notification sent!");
      } else if (res.status === 410) {
        showError("Subscription expired and was removed.");
        await this.loadSubscriptions();
      } else {
        const data = await res.json().catch(() => ({}));
        showError(`Failed to send: ${data.error || res.statusText}`);
      }
    } catch (err) {
      showError(`Send failed: ${(err as Error).message}`);
    }
  }

  async handleToggle() {
    try {
      if (this._subscribed) {
        await unsubscribeFromPush();
        this._subscribed = false;
        showSuccess("Push notifications disabled.");
      } else {
        await subscribeToPush();
        this._subscribed = true;
        showSuccess("Push notifications enabled!");
      }

      this.updateToggle();
      await this.loadSubscriptions();
    } catch (err) {
      showError(`Push notification error: ${(err as Error).message}`);
    }
  }

  async loadProxyConfig() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    const db = await getDb();
    const proxyUrl = await getConfig(db, CONFIG_KEYS.PUSH_PROXY_URL);
    const input = root.querySelector(
      '[data-input="push-proxy-url"]',
    ) as HTMLInputElement | null;

    if (input) {
      input.value = proxyUrl || "";
    }
  }

  /**
   * Load all stored subscriptions from the server.
   */
  async loadSubscriptions() {
    const root = this.shadowRoot;
    if (!root) {
      return;
    }

    try {
      const isStaticHost =
        typeof location !== "undefined" &&
        (location.protocol === "file:" ||
          location.hostname.endsWith(".github.io") ||
          location.hostname.endsWith(".pages.dev"));

      const db = await getDb();
      const proxyUrl =
        (await getConfig(db, CONFIG_KEYS.PUSH_PROXY_URL)) ||
        (typeof localStorage !== "undefined"
          ? localStorage.getItem(CONFIG_KEYS.PUSH_PROXY_URL)
          : null);

      if (isStaticHost && !proxyUrl) {
        this._subscriptions = [];
        this._backendAvailable = false;
        this._selectedId = null;
        this.renderSubscriptionList();
        this.updateActionButtons();
        return;
      }

      const url = await getPushUrl("/push/subscriptions");
      const res = await fetch(url, getPushFetchOptions(url));

      if (!res.ok) {
        this._subscriptions = [];
        this._backendAvailable = false;
        this._selectedId = null;
        this.renderSubscriptionList();
        this.updateActionButtons();
        return;
      }

      this._subscriptions = await res.json();
      this._backendAvailable = true;
    } catch {
      this._subscriptions = [];
      this._backendAvailable = false;
    }

    this._selectedId = null;
    this.renderSubscriptionList();
    this.updateActionButtons();
  }

  /**
   * Check current subscription state and update the toggle.
   */
  async refreshState() {
    try {
      const sub = await getCurrentSubscription();
      this._subscribed = !!sub;
      this.updateToggle();
    } catch {
      // Service worker may not be ready
      this._subscribed = false;
      this.updateToggle();
    }
  }
}

/**
 * Encode a string safe for use as an HTML attribute value.
 */
defineElement(elementName, ShadowClawNotifications);

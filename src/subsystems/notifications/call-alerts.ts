// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

/**
 * ShadowClaw — Audible Call Ringing & Local Browser Notifications API Alerts
 *
 * Provides incoming call ringtone playback (bundled `assets/audio/ringtone.wav`
 * or custom URL/uploaded audio data URL with Web Audio synthesis fallback),
 * gentle outgoing ringback tone synthesis, autoplay gesture unlock retry,
 * and local Browser Notifications API alerts without requiring Push/VAPID.
 */

import {
  CONFIG_KEYS,
  DEFAULT_CALL_NOTIFICATIONS_ENABLED,
  DEFAULT_CALL_RINGBACK_ENABLED,
  DEFAULT_CALL_RINGTONE_ASSET,
  DEFAULT_CALL_RINGTONE_ENABLED,
  DEFAULT_CALL_RINGTONE_VOLUME,
} from "../../config/config.js";
import { getDb } from "../../db/db.js";
import { getConfig } from "../../db/get-config.js";
import { setConfig } from "../../db/set-config.js";
import { getSharedAudioHost, type AudioHost } from "../../utils/audio.js";
import { resolveRuntimeAsset } from "../../utils/runtime-assets.js";
import type { CallSnapshot } from "../channels/peer-media.js";

export const CALL_ALERTS_CONFIG_EVENT =
  "shadow-claw-call-alerts-config-changed";

const DEFAULT_RINGTONE_LABEL = "Default (ShadowClaw Classic Ring)";
const PREVIEW_MAX_DURATION_MS = 10_000;
const FALLBACK_RING_CADENCE_MS = 2_400;
const RINGBACK_CADENCE_MS = 3_500;

const UNLOCK_GESTURE_EVENTS = ["pointerdown", "keydown", "click"] as const;

export interface CallAlertsConfig {
  notificationsEnabled: boolean;
  ringtoneEnabled: boolean;
  ringbackEnabled: boolean;
  volume: number;
  ringtoneUrl: string;
  ringtoneName: string;
}

export interface BrowserCallNotificationOptions {
  title: string;
  body: string;
  tag?: string;
  icon?: string;
  silent?: boolean;
  requireInteraction?: boolean;
  onClick?: () => void;
}

export interface AudioElementLike {
  src?: string;
  loop: boolean;
  volume: number;
  currentTime: number;
  play(): Promise<void> | void;
  pause(): void;
}

export type AudioElementConstructor = new (src?: string) => AudioElementLike;

export interface NotificationLike {
  onclick: ((ev: Event) => unknown) | null;
  close(): void;
}

export interface NotificationConstructorLike {
  new (title: string, options?: NotificationOptions): NotificationLike;
  readonly permission: NotificationPermission;
  requestPermission?: () => Promise<NotificationPermission>;
}

export interface CallAlertControllerOptions {
  AudioCtor?: AudioElementConstructor | null;
  NotificationCtor?: NotificationConstructorLike | null;
  loadConfig?: () => Promise<CallAlertsConfig>;
  audioHost?: Pick<AudioHost, "getContext"> | null;
  focusWindow?: () => void;
  setIntervalFn?: typeof setInterval;
  clearIntervalFn?: typeof clearInterval;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
}

function clampVolume(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) {
    return DEFAULT_CALL_RINGTONE_VOLUME;
  }
  return Math.max(0, Math.min(1, num));
}

function toBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  if (value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }
  return fallback;
}

export function getDefaultCallAlertsConfig(): CallAlertsConfig {
  return {
    notificationsEnabled: DEFAULT_CALL_NOTIFICATIONS_ENABLED,
    ringtoneEnabled: DEFAULT_CALL_RINGTONE_ENABLED,
    ringbackEnabled: DEFAULT_CALL_RINGBACK_ENABLED,
    volume: DEFAULT_CALL_RINGTONE_VOLUME,
    ringtoneUrl: "",
    ringtoneName: "",
  };
}

export function getCallRingtoneDisplayName(config: {
  ringtoneUrl?: string;
  ringtoneName?: string;
}): string {
  const name = config.ringtoneName?.trim();
  if (name) {
    return name;
  }
  const url = config.ringtoneUrl?.trim();
  if (url) {
    if (url.startsWith("data:")) {
      return "Custom uploaded audio";
    }
    return url;
  }
  return DEFAULT_RINGTONE_LABEL;
}

export function resolveCallRingtoneUrl(customUrl?: string): string {
  const trimmed = typeof customUrl === "string" ? customUrl.trim() : "";
  if (trimmed) {
    if (
      trimmed.startsWith("data:") ||
      trimmed.startsWith("blob:") ||
      trimmed.startsWith("http://") ||
      trimmed.startsWith("https://") ||
      trimmed.startsWith("//")
    ) {
      return trimmed;
    }
    return resolveRuntimeAsset(trimmed);
  }
  return resolveRuntimeAsset(DEFAULT_CALL_RINGTONE_ASSET);
}

export async function loadCallAlertsConfig(): Promise<CallAlertsConfig> {
  const defaults = getDefaultCallAlertsConfig();
  try {
    const db = await getDb();
    const [
      notificationsEnabled,
      ringtoneEnabled,
      ringbackEnabled,
      volume,
      ringtoneUrl,
      ringtoneName,
    ] = await Promise.all([
      getConfig(db, CONFIG_KEYS.CALL_NOTIFICATIONS_ENABLED),
      getConfig(db, CONFIG_KEYS.CALL_RINGTONE_ENABLED),
      getConfig(db, CONFIG_KEYS.CALL_RINGBACK_ENABLED),
      getConfig(db, CONFIG_KEYS.CALL_RINGTONE_VOLUME),
      getConfig(db, CONFIG_KEYS.CALL_RINGTONE_URL),
      getConfig(db, CONFIG_KEYS.CALL_RINGTONE_NAME),
    ]);

    return {
      notificationsEnabled: toBoolean(
        notificationsEnabled,
        defaults.notificationsEnabled,
      ),
      ringtoneEnabled: toBoolean(ringtoneEnabled, defaults.ringtoneEnabled),
      ringbackEnabled: toBoolean(ringbackEnabled, defaults.ringbackEnabled),
      volume:
        volume === undefined || volume === null || volume === ""
          ? defaults.volume
          : clampVolume(volume),
      ringtoneUrl: typeof ringtoneUrl === "string" ? ringtoneUrl.trim() : "",
      ringtoneName: typeof ringtoneName === "string" ? ringtoneName.trim() : "",
    };
  } catch {
    return defaults;
  }
}

export async function saveCallAlertsConfig(
  partial: Partial<CallAlertsConfig>,
): Promise<CallAlertsConfig> {
  const current = await loadCallAlertsConfig();
  const next: CallAlertsConfig = {
    notificationsEnabled:
      partial.notificationsEnabled !== undefined
        ? Boolean(partial.notificationsEnabled)
        : current.notificationsEnabled,
    ringtoneEnabled:
      partial.ringtoneEnabled !== undefined
        ? Boolean(partial.ringtoneEnabled)
        : current.ringtoneEnabled,
    ringbackEnabled:
      partial.ringbackEnabled !== undefined
        ? Boolean(partial.ringbackEnabled)
        : current.ringbackEnabled,
    volume:
      partial.volume !== undefined
        ? clampVolume(partial.volume)
        : current.volume,
    ringtoneUrl:
      partial.ringtoneUrl !== undefined
        ? partial.ringtoneUrl.trim()
        : current.ringtoneUrl,
    ringtoneName:
      partial.ringtoneName !== undefined
        ? partial.ringtoneName.trim()
        : current.ringtoneName,
  };

  try {
    const db = await getDb();
    const writes: Array<Promise<unknown>> = [];
    if (partial.notificationsEnabled !== undefined) {
      writes.push(
        setConfig(
          db,
          CONFIG_KEYS.CALL_NOTIFICATIONS_ENABLED,
          next.notificationsEnabled,
        ),
      );
    }
    if (partial.ringtoneEnabled !== undefined) {
      writes.push(
        setConfig(db, CONFIG_KEYS.CALL_RINGTONE_ENABLED, next.ringtoneEnabled),
      );
    }
    if (partial.ringbackEnabled !== undefined) {
      writes.push(
        setConfig(db, CONFIG_KEYS.CALL_RINGBACK_ENABLED, next.ringbackEnabled),
      );
    }
    if (partial.volume !== undefined) {
      writes.push(setConfig(db, CONFIG_KEYS.CALL_RINGTONE_VOLUME, next.volume));
    }
    if (partial.ringtoneUrl !== undefined) {
      writes.push(
        setConfig(db, CONFIG_KEYS.CALL_RINGTONE_URL, next.ringtoneUrl),
      );
    }
    if (partial.ringtoneName !== undefined) {
      writes.push(
        setConfig(db, CONFIG_KEYS.CALL_RINGTONE_NAME, next.ringtoneName),
      );
    }
    await Promise.all(writes);
  } catch {
    // Degrade gracefully when storage is unavailable
  }

  if (typeof window !== "undefined" && typeof CustomEvent === "function") {
    try {
      window.dispatchEvent(
        new CustomEvent(CALL_ALERTS_CONFIG_EVENT, { detail: next }),
      );
    } catch {
      // Ignore dispatch errors in restricted environments
    }
  }

  return next;
}

function resolveDefaultNotificationCtor(): NotificationConstructorLike | null {
  const g = globalThis as {
    Notification?: NotificationConstructorLike;
    window?: { Notification?: NotificationConstructorLike };
  };
  return g.window?.Notification ?? g.Notification ?? null;
}

function resolveDefaultAudioCtor(): AudioElementConstructor | null {
  const g = globalThis as {
    Audio?: AudioElementConstructor;
    window?: { Audio?: AudioElementConstructor };
  };
  return g.window?.Audio ?? g.Audio ?? null;
}

export function getBrowserNotificationPermission(
  notificationCtor: NotificationConstructorLike | null = resolveDefaultNotificationCtor(),
): NotificationPermission | "unsupported" {
  if (!notificationCtor) {
    return "unsupported";
  }
  return notificationCtor.permission ?? "default";
}

export async function requestBrowserNotificationPermission(
  notificationCtor: NotificationConstructorLike | null = resolveDefaultNotificationCtor(),
): Promise<NotificationPermission | "unsupported"> {
  if (!notificationCtor) {
    return "unsupported";
  }
  if (typeof notificationCtor.requestPermission !== "function") {
    return notificationCtor.permission ?? "default";
  }
  try {
    return await notificationCtor.requestPermission();
  } catch {
    return notificationCtor.permission ?? "denied";
  }
}

export function showBrowserCallNotification(
  options: BrowserCallNotificationOptions,
  deps: {
    NotificationCtor?: NotificationConstructorLike | null;
    focusWindow?: () => void;
  } = {},
): NotificationLike | null {
  const NotificationCtor =
    deps.NotificationCtor !== undefined
      ? deps.NotificationCtor
      : resolveDefaultNotificationCtor();

  if (!NotificationCtor || NotificationCtor.permission !== "granted") {
    return null;
  }

  try {
    const notification = new NotificationCtor(options.title, {
      body: options.body,
      tag: options.tag,
      icon: options.icon,
      silent: options.silent,
      requireInteraction: options.requireInteraction,
    });
    notification.onclick = () => {
      try {
        if (deps.focusWindow) {
          deps.focusWindow();
        } else if (typeof window !== "undefined") {
          window.focus?.();
        }
      } catch {
        // ignore focus errors
      }
      try {
        options.onClick?.();
      } catch {
        // ignore callback errors
      }
      try {
        notification.close?.();
      } catch {
        // ignore close errors
      }
    };
    return notification;
  } catch {
    return null;
  }
}

function isNotAllowedError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }
  return (err as { name?: string }).name === "NotAllowedError";
}

/**
 * Manages audible incoming ringtone playback, outgoing ringback tone synthesis,
 * autoplay-policy gesture retry, and local Browser Notifications API alerts
 * driven by `CallSnapshot` state transitions.
 */
export class CallAlertController {
  private _config: CallAlertsConfig = getDefaultCallAlertsConfig();
  private _configLoadStarted = false;
  private _activeMode: "none" | "incoming" | "outgoing" = "none";
  private _previewActive = false;
  private _notifiedCallId: string | null = null;
  private _notification: NotificationLike | null = null;
  private _audio: AudioElementLike | null = null;
  private _audioUrl: string | null = null;
  private _ringInterval: ReturnType<typeof setInterval> | null = null;
  private _previewTimeout: ReturnType<typeof setTimeout> | null = null;
  private _gestureCleanup: (() => void) | null = null;
  private _onConfigEvent: (() => void) | null = null;
  private _disposed = false;

  private _audioCtor: AudioElementConstructor | null | undefined;
  private _notificationCtor: NotificationConstructorLike | null | undefined;
  private _loadConfig: () => Promise<CallAlertsConfig>;
  private _audioHost: Pick<AudioHost, "getContext"> | null | undefined;
  private _focusWindow?: () => void;
  private _setInterval: typeof setInterval;
  private _clearInterval: typeof clearInterval;
  private _setTimeout: typeof setTimeout;
  private _clearTimeout: typeof clearTimeout;

  constructor(options: CallAlertControllerOptions = {}) {
    this._audioCtor = options.AudioCtor;
    this._notificationCtor = options.NotificationCtor;
    this._loadConfig = options.loadConfig ?? loadCallAlertsConfig;
    this._audioHost = options.audioHost;
    this._focusWindow = options.focusWindow;
    this._setInterval = options.setIntervalFn ?? setInterval;
    this._clearInterval = options.clearIntervalFn ?? clearInterval;
    this._setTimeout = options.setTimeoutFn ?? setTimeout;
    this._clearTimeout = options.clearTimeoutFn ?? clearTimeout;

    if (typeof window !== "undefined") {
      this._onConfigEvent = () => {
        void this.reloadConfig();
      };
      window.addEventListener(CALL_ALERTS_CONFIG_EVENT, this._onConfigEvent);
    }
  }

  private getAudioCtor(): AudioElementConstructor | null {
    return this._audioCtor !== undefined
      ? this._audioCtor
      : resolveDefaultAudioCtor();
  }

  private getNotificationCtor(): NotificationConstructorLike | null {
    return this._notificationCtor !== undefined
      ? this._notificationCtor
      : resolveDefaultNotificationCtor();
  }

  private getAudioHost(): Pick<AudioHost, "getContext"> | null {
    if (this._audioHost !== undefined) {
      return this._audioHost;
    }
    try {
      return getSharedAudioHost();
    } catch {
      return null;
    }
  }

  async reloadConfig(): Promise<CallAlertsConfig> {
    this._configLoadStarted = true;
    const loaded = await this._loadConfig().catch(() =>
      getDefaultCallAlertsConfig(),
    );
    if (this._disposed) {
      return loaded;
    }
    this._config = {
      ...loaded,
      volume: clampVolume(loaded.volume),
    };

    if (this._audio) {
      this._audio.volume =
        this._activeMode === "outgoing"
          ? this._config.volume * 0.35
          : this._config.volume;
    }

    if (this._activeMode === "incoming") {
      if (!this._config.ringtoneEnabled) {
        this.stopAudioAndTimers();
      } else {
        const expectedUrl = resolveCallRingtoneUrl(this._config.ringtoneUrl);
        if (this._audio && this._audioUrl !== expectedUrl) {
          this.stopAudioAndTimers();
          this.startIncomingRingtone();
        }
      }
    } else if (this._activeMode === "outgoing") {
      if (!this._config.ringbackEnabled) {
        this.stopAudioAndTimers();
      }
    }

    return this._config;
  }

  handleSnapshot(snapshot: CallSnapshot | null): void {
    if (this._disposed) {
      return;
    }
    if (!this._configLoadStarted) {
      this._configLoadStarted = true;
      void this.reloadConfig();
    }

    if (
      !snapshot ||
      snapshot.status === "idle" ||
      snapshot.status === "ended"
    ) {
      this._notifiedCallId = null;
      this.stopAll();
      return;
    }

    if (snapshot.status === "active") {
      this.stopAll();
      return;
    }

    if (snapshot.status === "incoming") {
      const invite = snapshot.incomingInvite;
      const callId = invite?.callId ?? snapshot.callId ?? "incoming";

      if (this._activeMode !== "incoming") {
        this.stopAudioAndTimers();
        this._activeMode = "incoming";
        if (this._config.ringtoneEnabled) {
          this.startIncomingRingtone();
        }
      }

      if (
        this._config.notificationsEnabled &&
        this._notifiedCallId !== callId
      ) {
        const kind = invite?.kind ?? snapshot.kind;
        const kindLabel = kind === "screen" ? "screenshare" : `${kind} call`;
        const caller =
          invite?.callerAlias || invite?.fromPeerId || snapshot.scope || "Peer";
        const notification = showBrowserCallNotification(
          {
            title: `Incoming ${kindLabel}`,
            body: `${caller} is calling you on ShadowClaw.`,
            tag: `shadow-claw-call-${callId}`,
            icon: resolveRuntimeAsset("assets/icons/192.png"),
            requireInteraction: true,
            silent: this._config.ringtoneEnabled,
          },
          {
            NotificationCtor: this.getNotificationCtor(),
            focusWindow: this._focusWindow,
          },
        );
        if (notification) {
          this.closeNotification();
          this._notification = notification;
          this._notifiedCallId = callId;
        }
      }
      return;
    }

    if (snapshot.status === "outgoing") {
      this.closeNotification();
      if (this._activeMode !== "outgoing") {
        this.stopAudioAndTimers();
        this._activeMode = "outgoing";
        if (this._config.ringbackEnabled) {
          this.startOutgoingRingback();
        }
      }
    }
  }

  startPreview(configOverride?: Partial<CallAlertsConfig>): void {
    if (this._disposed) {
      return;
    }
    this.stopPreview();
    this._previewActive = true;
    const volume = clampVolume(configOverride?.volume ?? this._config.volume);
    const url = resolveCallRingtoneUrl(
      configOverride?.ringtoneUrl ?? this._config.ringtoneUrl,
    );
    this.playRingtoneAudio(url, volume, /* allowGestureRetry */ false);
    this._previewTimeout = this._setTimeout(() => {
      this.stopPreview();
    }, PREVIEW_MAX_DURATION_MS);
  }

  setPreviewVolume(volume: number): void {
    const clamped = clampVolume(volume);
    this._config.volume = clamped;
    if (
      this._audio &&
      (this._previewActive || this._activeMode === "incoming")
    ) {
      this._audio.volume = clamped;
    }
  }

  stopPreview(): void {
    if (this._previewTimeout !== null) {
      this._clearTimeout(this._previewTimeout);
      this._previewTimeout = null;
    }
    if (!this._previewActive) {
      return;
    }
    this._previewActive = false;
    if (this._activeMode === "none") {
      this.stopAudioAndTimers();
    }
  }

  isPreviewPlaying(): boolean {
    return this._previewActive;
  }

  stopAll(): void {
    this._activeMode = "none";
    this.closeNotification();
    if (!this._previewActive) {
      this.stopAudioAndTimers();
    }
  }

  dispose(): void {
    this._disposed = true;
    this._notifiedCallId = null;
    this.stopPreview();
    this.stopAll();
    this.stopAudioAndTimers();
    if (this._onConfigEvent && typeof window !== "undefined") {
      window.removeEventListener(CALL_ALERTS_CONFIG_EVENT, this._onConfigEvent);
      this._onConfigEvent = null;
    }
  }

  private startIncomingRingtone(): void {
    const url = resolveCallRingtoneUrl(this._config.ringtoneUrl);
    this.playRingtoneAudio(
      url,
      this._config.volume,
      /* allowGestureRetry */ true,
    );
  }

  private playRingtoneAudio(
    url: string,
    volume: number,
    allowGestureRetry: boolean,
  ): void {
    const AudioCtor = this.getAudioCtor();
    if (!AudioCtor) {
      this.startSynthCadence(
        0.35 * volume,
        0.42,
        0.62,
        FALLBACK_RING_CADENCE_MS,
      );
      return;
    }

    try {
      const audio = new AudioCtor(url);
      audio.loop = true;
      audio.volume = clampVolume(volume);
      this._audio = audio;
      this._audioUrl = url;

      const result = audio.play();
      if (result && typeof (result as Promise<void>).catch === "function") {
        void (result as Promise<void>).catch((err) => {
          if (this._audio !== audio || this._disposed) {
            return;
          }
          if (allowGestureRetry && isNotAllowedError(err)) {
            this.armGestureUnlock(() => {
              if (this._activeMode !== "incoming" || this._disposed) {
                return;
              }
              this.playRingtoneAudio(url, this._config.volume, false);
            });
            return;
          }
          this.stopCurrentAudioElement();
          this.startSynthCadence(
            0.35 * this._config.volume,
            0.42,
            0.62,
            FALLBACK_RING_CADENCE_MS,
          );
        });
      }
    } catch {
      this.stopCurrentAudioElement();
      this.startSynthCadence(
        0.35 * volume,
        0.42,
        0.62,
        FALLBACK_RING_CADENCE_MS,
      );
    }
  }

  private startOutgoingRingback(): void {
    const started = this.startSynthCadence(
      0.15 * this._config.volume,
      1.0,
      null,
      RINGBACK_CADENCE_MS,
    );
    if (!started) {
      const url = resolveCallRingtoneUrl(this._config.ringtoneUrl);
      this.playRingtoneAudio(
        url,
        this._config.volume * 0.35,
        /* allowGestureRetry */ false,
      );
    }
  }

  private startSynthCadence(
    peakGain: number,
    burstDurationSec: number,
    secondBurstOffsetSec: number | null,
    cadenceMs: number,
  ): boolean {
    const ctx = this.getAudioHost()?.getContext({ create: true });
    if (
      !ctx ||
      typeof ctx.createOscillator !== "function" ||
      typeof ctx.createGain !== "function"
    ) {
      return false;
    }

    const playBurst = (offsetSec: number) => {
      try {
        const now = ctx.currentTime + offsetSec;
        const gain = ctx.createGain();
        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        osc1.type = "sine";
        osc2.type = "sine";
        osc1.frequency.setValueAtTime(440, now);
        osc2.frequency.setValueAtTime(480, now);

        const safePeak = Math.max(0.001, Math.min(0.8, peakGain));
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(safePeak, now + 0.02);
        gain.gain.setValueAtTime(
          safePeak,
          Math.max(now + 0.02, now + burstDurationSec - 0.03),
        );
        gain.gain.linearRampToValueAtTime(0.0001, now + burstDurationSec);

        osc1.connect(gain);
        osc2.connect(gain);
        gain.connect(ctx.destination);

        osc1.start(now);
        osc2.start(now);
        osc1.stop(now + burstDurationSec + 0.02);
        osc2.stop(now + burstDurationSec + 0.02);
      } catch {
        // ignore synthesis errors
      }
    };

    const triggerCycle = () => {
      if (
        this._disposed ||
        (this._activeMode === "none" && !this._previewActive)
      ) {
        return;
      }
      playBurst(0);
      if (secondBurstOffsetSec !== null) {
        playBurst(secondBurstOffsetSec);
      }
    };

    triggerCycle();
    this._ringInterval = this._setInterval(triggerCycle, cadenceMs);
    return true;
  }

  private armGestureUnlock(retry: () => void): void {
    this.disarmGestureUnlock();
    if (typeof document === "undefined") {
      return;
    }
    const handler = () => {
      this.disarmGestureUnlock();
      retry();
    };
    for (const evt of UNLOCK_GESTURE_EVENTS) {
      document.addEventListener(evt, handler, { once: true });
    }
    this._gestureCleanup = () => {
      for (const evt of UNLOCK_GESTURE_EVENTS) {
        document.removeEventListener(evt, handler);
      }
    };
  }

  private disarmGestureUnlock(): void {
    if (this._gestureCleanup) {
      this._gestureCleanup();
      this._gestureCleanup = null;
    }
  }

  private stopCurrentAudioElement(): void {
    if (this._audio) {
      try {
        this._audio.pause();
        this._audio.currentTime = 0;
      } catch {
        // ignore pause errors
      }
      this._audio = null;
      this._audioUrl = null;
    }
  }

  private stopAudioAndTimers(): void {
    this.disarmGestureUnlock();
    this.stopCurrentAudioElement();
    if (this._ringInterval !== null) {
      this._clearInterval(this._ringInterval);
      this._ringInterval = null;
    }
  }

  private closeNotification(): void {
    if (this._notification) {
      try {
        this._notification.close?.();
      } catch {
        // ignore close errors
      }
      this._notification = null;
    }
  }
}

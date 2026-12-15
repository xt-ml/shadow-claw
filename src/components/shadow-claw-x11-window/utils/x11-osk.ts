// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import {
  ALT_LEFT_KEYSYM,
  CONTROL_LEFT_KEYSYM,
  META_LEFT_KEYSYM,
  SHIFT_LEFT_KEYSYM,
  charToKeysym,
} from "./x11-key-spec.js";
import {
  ESCAPE_KEYSYM,
  TAB_KEYSYM,
  type X11InputPresenter,
} from "./x11-input-proxy.js";
import {
  getX11OskLayout,
  type X11OskKeySpec,
  type X11OskLayer,
  type X11OskLayoutDefinition,
} from "./x11-osk-layouts.js";

export type { X11OskLayer, X11OskLayoutDefinition } from "./x11-osk-layouts.js";
export type X11StickyModifierName = "ctrl" | "alt" | "shift" | "super";
export type X11StickyModifierMode = "off" | "once" | "locked";

const MODIFIER_ORDER: ReadonlyArray<{
  name: X11StickyModifierName;
  label: string;
  title: string;
  keysym: number;
}> = [
  {
    name: "ctrl",
    label: "Ctrl",
    title: "Control modifier (tap: once, tap again: lock)",
    keysym: CONTROL_LEFT_KEYSYM,
  },
  {
    name: "alt",
    label: "Alt",
    title: "Alt modifier (tap: once, tap again: lock)",
    keysym: ALT_LEFT_KEYSYM,
  },
  {
    name: "shift",
    label: "Shift",
    title: "Shift modifier (tap: once, tap again: lock)",
    keysym: SHIFT_LEFT_KEYSYM,
  },
  {
    name: "super",
    label: "Super",
    title: "Super modifier (tap: once, tap again: lock)",
    keysym: META_LEFT_KEYSYM,
  },
];

const KEYSYM_LEFT = 0xff51;
const KEYSYM_UP = 0xff52;
const KEYSYM_RIGHT = 0xff53;
const KEYSYM_DOWN = 0xff54;

const REPEAT_DELAY_MS = 420;
const REPEAT_INTERVAL_MS = 55;

export interface X11OnScreenKeyboardOptions {
  presenter: X11InputPresenter;
  layout?: string;
  onFocusProxy?: () => void;
  onDone?: () => void;
  onAnnounce?: (message: string) => void;
  onBuiltInToggle?: (visible: boolean) => void;
  onBeforeKeyInject?: () => void;
  onPasteRequest?: () =>
    Promise<string | null | undefined> | string | null | undefined;
}

/**
 * Renders the `.x11-dialog__keys` special-key accessory toolbar (sticky
 * Ctrl/Alt/Shift/Super + Esc/Tab/arrows/Undo/Paste/Keyboard/Done) and the
 * multi-layer responsive built-in `.x11-osk` virtual keyboard.
 */
export class X11OnScreenKeyboard {
  readonly toolbarEl: HTMLElement;
  readonly oskEl: HTMLElement;

  private readonly presenter: X11InputPresenter;
  private readonly onFocusProxy?: () => void;
  private readonly onDone?: () => void;
  private readonly onAnnounce?: (message: string) => void;
  private readonly onBuiltInToggle?: (visible: boolean) => void;
  private readonly onBeforeKeyInject?: () => void;
  private readonly onPasteRequest?: () =>
    Promise<string | null | undefined> | string | null | undefined;

  private readonly modifierStates = new Map<
    X11StickyModifierName,
    X11StickyModifierMode
  >([
    ["ctrl", "off"],
    ["alt", "off"],
    ["shift", "off"],
    ["super", "off"],
  ]);
  private readonly modifierButtons = new Map<
    X11StickyModifierName,
    HTMLButtonElement
  >();
  private readonly shiftableButtons: Array<{
    button: HTMLButtonElement;
    lower: string;
    upper: string;
  }> = [];

  private layout: X11OskLayoutDefinition;
  private builtInKeyboardToggleBtn!: HTMLButtonElement;
  private toolbarVisible = false;
  private builtInVisible = false;
  private currentLayer: X11OskLayer = "abc";
  private repeatDelayTimer: ReturnType<typeof setTimeout> | null = null;
  private repeatIntervalTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(options: X11OnScreenKeyboardOptions) {
    this.presenter = options.presenter;
    this.layout = getX11OskLayout(options.layout);
    this.onFocusProxy = options.onFocusProxy;
    this.onDone = options.onDone;
    this.onAnnounce = options.onAnnounce;
    this.onBuiltInToggle = options.onBuiltInToggle;
    this.onBeforeKeyInject = options.onBeforeKeyInject;
    this.onPasteRequest = options.onPasteRequest;

    this.toolbarEl = document.createElement("div");
    this.toolbarEl.className = "x11-dialog__keys";
    this.toolbarEl.setAttribute("role", "toolbar");
    this.toolbarEl.setAttribute("aria-label", "X11 keyboard keys");
    this.toolbarEl.hidden = true;

    this.oskEl = document.createElement("div");
    this.oskEl.className = "x11-osk";
    this.oskEl.setAttribute("role", "group");
    this.oskEl.setAttribute(
      "aria-label",
      `${this.layout.label} virtual keyboard`,
    );
    this.oskEl.dataset.layout = this.layout.id;
    this.oskEl.hidden = true;

    this.buildToolbar();
    this.renderOskLayer("abc");
  }

  private buildToolbar(): void {
    for (const mod of MODIFIER_ORDER) {
      const btn = this.createButton(mod.label, {
        className: "x11-key-btn x11-key-btn--modifier",
        title: mod.title,
        dataset: { keyAction: "modifier", modifier: mod.name, state: "off" },
        pressed: false,
        onTap: () => this.cycleModifier(mod.name),
      });
      this.modifierButtons.set(mod.name, btn);
      this.toolbarEl.appendChild(btn);
    }

    const navKeys: Array<{
      label: string;
      ariaLabel: string;
      keysym: number;
      repeatable?: boolean;
    }> = [
      { label: "Esc", ariaLabel: "Escape", keysym: ESCAPE_KEYSYM },
      { label: "Tab", ariaLabel: "Tab", keysym: TAB_KEYSYM },
      {
        label: "←",
        ariaLabel: "Left arrow",
        keysym: KEYSYM_LEFT,
        repeatable: true,
      },
      {
        label: "↓",
        ariaLabel: "Down arrow",
        keysym: KEYSYM_DOWN,
        repeatable: true,
      },
      {
        label: "↑",
        ariaLabel: "Up arrow",
        keysym: KEYSYM_UP,
        repeatable: true,
      },
      {
        label: "→",
        ariaLabel: "Right arrow",
        keysym: KEYSYM_RIGHT,
        repeatable: true,
      },
    ];

    for (const k of navKeys) {
      this.toolbarEl.appendChild(
        this.createButton(k.label, {
          className: "x11-key-btn",
          ariaLabel: k.ariaLabel,
          dataset: { keyAction: "keysym", keyLabel: k.ariaLabel },
          repeatable: k.repeatable,
          onTap: () => this.sendKeysymWithStickyModifiers(k.keysym),
        }),
      );
    }

    this.toolbarEl.appendChild(
      this.createButton("Undo", {
        className: "x11-key-btn",
        ariaLabel: "Undo",
        dataset: { keyAction: "combo", combo: "Ctrl+z" },
        onTap: () => this.sendKeyCombo("Ctrl+z"),
      }),
    );

    this.toolbarEl.appendChild(
      this.createButton("Paste", {
        className: "x11-key-btn",
        ariaLabel: "Paste text",
        dataset: { keyAction: "paste" },
        onTap: () => void this.triggerPaste(),
      }),
    );

    this.builtInKeyboardToggleBtn = this.createButton("Keyboard", {
      className: "x11-key-btn x11-key-btn--toggle",
      ariaLabel: "Toggle built-in on-screen keyboard",
      dataset: { keyAction: "toggle-built-in" },
      pressed: false,
      onTap: () => this.toggleBuiltInKeyboard(),
    });
    this.toolbarEl.appendChild(this.builtInKeyboardToggleBtn);

    this.toolbarEl.appendChild(
      this.createButton("Done", {
        className: "x11-key-btn x11-key-btn--done",
        ariaLabel: "Hide keyboard",
        dataset: { keyAction: "done" },
        onTap: () => this.onDone?.(),
      }),
    );
  }

  private renderOskLayer(layer: X11OskLayer): void {
    const layerSpec = this.layout.layers[layer] ?? this.layout.layers.abc;
    this.currentLayer = layerSpec === this.layout.layers[layer] ? layer : "abc";
    this.shiftableButtons.length = 0;
    this.oskEl.innerHTML = "";
    this.oskEl.dataset.layer = this.currentLayer;

    for (const rowSpec of layerSpec.rows) {
      const row = document.createElement("div");
      row.className = rowSpec.scrollable
        ? "x11-osk__row x11-osk__row--scrollable"
        : "x11-osk__row";
      if (rowSpec.name) {
        row.dataset.row = rowSpec.name;
      }
      for (const keySpec of rowSpec.keys) {
        row.appendChild(this.renderKeySpec(keySpec));
      }
      this.oskEl.appendChild(row);
    }
    this.syncShiftDisplay();
  }

  private renderKeySpec(spec: X11OskKeySpec): HTMLButtonElement {
    const widthClass =
      spec.width === "space"
        ? " x11-osk__key--space"
        : spec.width === "wide"
          ? " x11-osk__key--wide"
          : "";
    const className = `x11-osk__key${widthClass}`;

    if (spec.kind === "char") {
      const initialLabel = spec.label ?? spec.value;
      const ariaLabel = spec.ariaLabel ?? initialLabel;
      if (spec.shiftedValue !== undefined) {
        const lower = spec.value;
        const upper = spec.shiftedValue;
        const button = this.createButton(initialLabel, {
          className,
          ariaLabel,
          dataset: spec.dataset,
          onTap: () => {
            const shifted = this.modifierStates.get("shift") !== "off";
            this.sendCharacter(shifted ? upper : lower, {
              respectStickyShift: true,
            });
          },
        });
        this.shiftableButtons.push({ button, lower, upper });
        return button;
      }
      return this.createButton(initialLabel, {
        className,
        ariaLabel,
        dataset: spec.dataset,
        onTap: () =>
          this.sendCharacter(spec.value, { respectStickyShift: false }),
      });
    }

    if (spec.kind === "keysym") {
      return this.createButton(spec.label, {
        className,
        ariaLabel: spec.ariaLabel,
        dataset: spec.dataset,
        repeatable: spec.repeatable,
        onTap: () => this.sendKeysymWithStickyModifiers(spec.keysym),
      });
    }

    if (spec.kind === "combo") {
      return this.createButton(spec.label, {
        className,
        ariaLabel: spec.ariaLabel,
        dataset: spec.dataset,
        onTap: () => this.sendKeyCombo(spec.combo),
      });
    }

    // spec.kind === "action"
    if (spec.action === "shift") {
      return this.createButton(spec.label, {
        className,
        ariaLabel: spec.ariaLabel,
        dataset: spec.dataset,
        pressed: this.modifierStates.get("shift") !== "off",
        onTap: () => this.cycleModifier("shift"),
      });
    }

    if (spec.action === "done") {
      return this.createButton(spec.label, {
        className,
        ariaLabel: spec.ariaLabel,
        dataset: spec.dataset,
        onTap: () => this.onDone?.(),
      });
    }

    return this.createButton(spec.label, {
      className,
      ariaLabel: spec.ariaLabel,
      dataset: spec.dataset,
      onTap: () => this.setLayer(spec.targetLayer ?? "abc"),
    });
  }

  private createButton(
    label: string,
    opts: {
      className: string;
      ariaLabel?: string;
      title?: string;
      pressed?: boolean;
      repeatable?: boolean;
      dataset?: Record<string, string>;
      onTap: () => void;
    },
  ): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = opts.className;
    btn.textContent = label;
    if (opts.ariaLabel) {
      btn.setAttribute("aria-label", opts.ariaLabel);
    }
    if (opts.title) {
      btn.title = opts.title;
    }
    if (opts.pressed !== undefined) {
      btn.setAttribute("aria-pressed", opts.pressed ? "true" : "false");
    }
    if (opts.dataset) {
      for (const [k, v] of Object.entries(opts.dataset)) {
        btn.dataset[k] = v;
      }
    }

    let handledByPointer = false;
    btn.addEventListener("pointerdown", (ev) => {
      // Keep focus on the hidden <textarea> so tapping keys does not dismiss the OSK.
      ev.preventDefault();
      if (this.disposed) return;
      handledByPointer = true;
      opts.onTap();
      if (opts.repeatable) {
        this.startRepeat(() => opts.onTap());
      }
    });
    btn.addEventListener("pointerup", () => this.stopRepeat());
    btn.addEventListener("pointercancel", () => this.stopRepeat());
    btn.addEventListener("pointerleave", () => this.stopRepeat());
    btn.addEventListener("click", (ev) => {
      if (handledByPointer) {
        handledByPointer = false;
        return;
      }
      // Keyboard / screen-reader activation (Space/Enter on focused button).
      ev.preventDefault();
      if (this.disposed) return;
      opts.onTap();
      this.onFocusProxy?.();
    });

    return btn;
  }

  private startRepeat(fn: () => void): void {
    this.stopRepeat();
    this.repeatDelayTimer = setTimeout(() => {
      if (this.disposed) return;
      this.repeatIntervalTimer = setInterval(() => {
        if (this.disposed) {
          this.stopRepeat();
          return;
        }
        fn();
      }, REPEAT_INTERVAL_MS);
    }, REPEAT_DELAY_MS);
  }

  private stopRepeat(): void {
    if (this.repeatDelayTimer !== null) {
      clearTimeout(this.repeatDelayTimer);
      this.repeatDelayTimer = null;
    }
    if (this.repeatIntervalTimer !== null) {
      clearInterval(this.repeatIntervalTimer);
      this.repeatIntervalTimer = null;
    }
  }

  cycleModifier(name: X11StickyModifierName): X11StickyModifierMode {
    const current = this.modifierStates.get(name) ?? "off";
    const next: X11StickyModifierMode =
      current === "off" ? "once" : current === "once" ? "locked" : "off";
    this.setModifierState(name, next);
    const label = MODIFIER_ORDER.find((m) => m.name === name)?.label ?? name;
    this.onAnnounce?.(
      next === "off"
        ? `${label} released`
        : next === "once"
          ? `${label} active for next key`
          : `${label} locked`,
    );
    return next;
  }

  setModifierState(
    name: X11StickyModifierName,
    mode: X11StickyModifierMode,
  ): void {
    this.modifierStates.set(name, mode);
    const btn = this.modifierButtons.get(name);
    if (btn) {
      btn.dataset.state = mode;
      btn.setAttribute("aria-pressed", mode === "off" ? "false" : "true");
    }
    if (name === "shift") {
      this.syncShiftDisplay();
    }
  }

  private syncShiftDisplay(): void {
    const shiftState = this.modifierStates.get("shift") ?? "off";
    const shifted = shiftState !== "off";
    for (const item of this.shiftableButtons) {
      item.button.textContent = shifted ? item.upper : item.lower;
    }
    const oskShiftBtn = this.oskEl.querySelector<HTMLButtonElement>(
      '[data-osk-action="shift"]',
    );
    if (oskShiftBtn) {
      oskShiftBtn.dataset.state = shiftState;
      oskShiftBtn.setAttribute("aria-pressed", shifted ? "true" : "false");
    }
  }

  getModifierState(name: X11StickyModifierName): X11StickyModifierMode {
    return this.modifierStates.get(name) ?? "off";
  }

  getActiveModifierKeysyms(): number[] {
    const keysyms: number[] = [];
    for (const mod of MODIFIER_ORDER) {
      if ((this.modifierStates.get(mod.name) ?? "off") !== "off") {
        keysyms.push(mod.keysym);
      }
    }
    return keysyms;
  }

  consumeOneShotModifiers(): void {
    for (const mod of MODIFIER_ORDER) {
      if (this.modifierStates.get(mod.name) === "once") {
        this.setModifierState(mod.name, "off");
      }
    }
  }

  clearAllModifiers(): void {
    for (const mod of MODIFIER_ORDER) {
      this.setModifierState(mod.name, "off");
    }
  }

  private sendKeysymWithStickyModifiers(keysym: number): void {
    this.onBeforeKeyInject?.();
    const mods = this.getActiveModifierKeysyms();
    const pressed: number[] = [];
    for (const m of mods) {
      if (this.presenter.injectKeysym(m, true)) {
        pressed.push(m);
      }
    }
    const ok = this.presenter.injectKeysym(keysym, true);
    if (ok) {
      this.presenter.injectKeysym(keysym, false);
    }
    for (let i = pressed.length - 1; i >= 0; i--) {
      this.presenter.injectKeysym(pressed[i]!, false);
    }
    if (pressed.length > 0 && ok) {
      this.consumeOneShotModifiers();
    }
  }

  private sendCharacter(
    ch: string,
    opts: { respectStickyShift?: boolean } = {},
  ): void {
    const mapped = charToKeysym(ch);
    if (!mapped.keysym) {
      return;
    }
    this.onBeforeKeyInject?.();
    const respectStickyShift = opts.respectStickyShift !== false;
    let mods = this.getActiveModifierKeysyms();
    if (!respectStickyShift) {
      mods = mods.filter((sym) => sym !== SHIFT_LEFT_KEYSYM);
    }
    if (mapped.shift && !mods.includes(SHIFT_LEFT_KEYSYM)) {
      mods.push(SHIFT_LEFT_KEYSYM);
    }
    const pressed: number[] = [];
    for (const m of mods) {
      if (this.presenter.injectKeysym(m, true)) {
        pressed.push(m);
      }
    }
    const ok = this.presenter.injectKeysym(mapped.keysym, true);
    if (ok) {
      this.presenter.injectKeysym(mapped.keysym, false);
    }
    for (let i = pressed.length - 1; i >= 0; i--) {
      this.presenter.injectKeysym(pressed[i]!, false);
    }
    if (ok) {
      if (respectStickyShift) {
        this.consumeOneShotModifiers();
      } else {
        for (const mod of MODIFIER_ORDER) {
          if (
            mod.name !== "shift" &&
            this.modifierStates.get(mod.name) === "once"
          ) {
            this.setModifierState(mod.name, "off");
          }
        }
      }
    }
  }

  private sendKeyCombo(spec: string): void {
    const parts = spec.split("+");
    if (parts.length !== 2) return;
    const modKeysym =
      parts[0] === "Ctrl"
        ? CONTROL_LEFT_KEYSYM
        : parts[0] === "Alt"
          ? ALT_LEFT_KEYSYM
          : parts[0] === "Shift"
            ? SHIFT_LEFT_KEYSYM
            : META_LEFT_KEYSYM;
    const keyMapped = charToKeysym(parts[1]!);
    if (!keyMapped.keysym) return;
    this.onBeforeKeyInject?.();

    const pressed: number[] = [];
    if (this.presenter.injectKeysym(modKeysym, true)) {
      pressed.push(modKeysym);
    }
    for (const active of this.getActiveModifierKeysyms()) {
      if (
        !pressed.includes(active) &&
        this.presenter.injectKeysym(active, true)
      ) {
        pressed.push(active);
      }
    }
    if (this.presenter.injectKeysym(keyMapped.keysym, true)) {
      this.presenter.injectKeysym(keyMapped.keysym, false);
    }
    for (let i = pressed.length - 1; i >= 0; i--) {
      this.presenter.injectKeysym(pressed[i]!, false);
    }
    this.consumeOneShotModifiers();
  }

  private async triggerPaste(): Promise<void> {
    this.onBeforeKeyInject?.();
    if (this.onPasteRequest) {
      try {
        const text = await this.onPasteRequest();
        if (typeof text === "string" && text.length > 0) {
          this.presenter.injectText(text);
          return;
        }
      } catch {
        /* fallback to Ctrl+v below */
      }
    }
    if (typeof navigator !== "undefined" && navigator.clipboard?.readText) {
      try {
        const text = await navigator.clipboard.readText();
        if (text.length > 0) {
          this.presenter.injectText(text);
          return;
        }
      } catch {
        /* permission denied or unavailable; fall through to Ctrl+v */
      }
    }
    this.sendKeyCombo("Ctrl+v");
  }

  setToolbarVisible(visible: boolean): void {
    this.toolbarVisible = visible;
    this.toolbarEl.hidden = !visible;
  }

  isToolbarVisible(): boolean {
    return this.toolbarVisible;
  }

  setBuiltInKeyboardVisible(visible: boolean): void {
    this.builtInVisible = visible;
    this.oskEl.hidden = !visible;
    this.builtInKeyboardToggleBtn.setAttribute(
      "aria-pressed",
      visible ? "true" : "false",
    );
    this.onBuiltInToggle?.(visible);
  }

  isBuiltInKeyboardVisible(): boolean {
    return this.builtInVisible;
  }

  toggleBuiltInKeyboard(): boolean {
    const next = !this.builtInVisible;
    this.setBuiltInKeyboardVisible(next);
    return next;
  }

  setLayout(layoutId: string): void {
    this.layout = getX11OskLayout(layoutId);
    this.oskEl.dataset.layout = this.layout.id;
    this.oskEl.setAttribute(
      "aria-label",
      `${this.layout.label} virtual keyboard`,
    );
    this.renderOskLayer(this.currentLayer);
  }

  getLayout(): X11OskLayoutDefinition {
    return this.layout;
  }

  setLayer(layer: X11OskLayer): void {
    this.renderOskLayer(layer);
    const layerSpec =
      this.layout.layers[this.currentLayer] ?? this.layout.layers.abc;
    this.onAnnounce?.(layerSpec.announcement);
  }

  getLayer(): X11OskLayer {
    return this.currentLayer;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopRepeat();
    this.clearAllModifiers();
    this.toolbarEl.remove();
    this.oskEl.remove();
  }
}

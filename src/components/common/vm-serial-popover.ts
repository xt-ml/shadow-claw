// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { effect } from "../../utils/signals.js";
import {
  formatVmSerialLabel,
  getSharedVmSerialHost,
  type VmSerialHost,
  type VmSerialPortState,
} from "../../utils/vm-serial-host.js";
import {
  closeNonModalPopoverDialog,
  openNonModalPopoverDialog,
} from "./floating-window-controls.js";

export interface VmSerialPopoverOptions {
  doc: Document;
  host?: VmSerialHost;
  onAnnounce?: (message: string) => void;
}

/**
 * Compact popover dialog listing WebVM `kwserial` ports (`/dev/ttyACM0..3`)
 * and allowing the user to explicitly connect, detach, or forget Web Serial
 * devices.
 */
export class VmSerialPopover {
  readonly element: HTMLElement;

  private readonly doc: Document;
  private readonly host: VmSerialHost;
  private readonly onAnnounce?: (message: string) => void;
  private readonly statusEl: HTMLParagraphElement;
  private readonly listEl: HTMLUListElement;
  private readonly connectBtn: HTMLButtonElement;
  private readonly onDocPointerDown: (ev: Event) => void;
  private effectCleanup: (() => void) | null = null;
  private opened = false;

  constructor(options: VmSerialPopoverOptions) {
    this.doc = options.doc;
    this.host = options.host ?? getSharedVmSerialHost();
    this.onAnnounce = options.onAnnounce;

    const el = this.doc.createElement("div");
    el.className = "vm-usb-popover vm-serial-popover";
    el.setAttribute("popover", "manual");
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "WebVM Serial ports");
    el.hidden = true;

    const header = this.doc.createElement("div");
    header.className = "vm-usb-popover__header";

    const title = this.doc.createElement("h2");
    title.className = "vm-usb-popover__title";
    title.textContent = "Serial Ports";

    this.connectBtn = this.doc.createElement("button");
    this.connectBtn.type = "button";
    this.connectBtn.className =
      "vm-usb-popover__btn vm-usb-popover__btn--primary";
    this.connectBtn.dataset.action = "serial-connect";
    this.connectBtn.textContent = "Connect Serial port…";

    const closeBtn = this.doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "vm-usb-popover__btn";
    closeBtn.dataset.action = "serial-close";
    closeBtn.textContent = "Close";
    closeBtn.setAttribute("aria-label", "Close Serial ports panel");

    header.append(title, this.connectBtn, closeBtn);

    this.statusEl = this.doc.createElement("p");
    this.statusEl.className = "vm-usb-popover__status";
    this.statusEl.setAttribute("role", "status");
    this.statusEl.setAttribute("aria-live", "polite");

    this.listEl = this.doc.createElement("ul");
    this.listEl.className = "vm-usb-popover__list";

    el.append(header, this.statusEl, this.listEl);
    this.element = el;

    this.connectBtn.addEventListener("click", () => {
      void this.handleConnectClick();
    });
    closeBtn.addEventListener("click", () => {
      this.close();
    });
    el.addEventListener("keydown", (ev) => {
      if ((ev as KeyboardEvent).key === "Escape") {
        ev.stopPropagation();
        this.close();
      }
    });

    this.onDocPointerDown = (ev: Event) => {
      if (!this.opened) return;
      const path = ev.composedPath?.() ?? [];
      if (path.includes(this.element)) return;
      const target = ev.target as HTMLElement | null;
      if (
        target?.closest?.(
          '[data-action="open-serial"], [data-action="kiosk-serial"]',
        )
      ) {
        return;
      }
      this.close();
    };

    this.effectCleanup = effect(() => {
      this.render();
    });
  }

  isOpen(): boolean {
    return this.opened;
  }

  open(): void {
    if (this.opened) return;
    this.opened = true;
    this.element.hidden = false;
    this.render();
    openNonModalPopoverDialog(this.element);
    this.doc.addEventListener("pointerdown", this.onDocPointerDown, true);
  }

  close(): void {
    if (!this.opened) return;
    this.opened = false;
    this.doc.removeEventListener("pointerdown", this.onDocPointerDown, true);
    closeNonModalPopoverDialog(this.element);
    this.element.hidden = true;
  }

  toggle(): boolean {
    if (this.opened) {
      this.close();
      return false;
    }
    this.open();
    return true;
  }

  dispose(): void {
    this.close();
    if (this.effectCleanup) {
      this.effectCleanup();
      this.effectCleanup = null;
    }
    this.element.remove();
  }

  private async handleConnectClick(): Promise<void> {
    if (!this.host.isSupported() || !this.host.connected.get()) {
      return;
    }
    try {
      const result = await this.host.requestAndAttachPort();
      if (!result) {
        this.announce("Serial port selection canceled.");
        return;
      }
      if (result.alreadyAttached) {
        this.announce(
          `${result.label} is already attached as ${result.device}.`,
        );
        return;
      }
      this.announce(`${result.label} attached as ${result.device}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.announce(`Serial error: ${msg}`);
    }
  }

  private async handleDetach(slot: number, forget: boolean): Promise<void> {
    try {
      await this.host.detachSlot(slot, { forget });
      this.announce(
        forget
          ? `/dev/ttyACM${slot} detached and forgotten.`
          : `/dev/ttyACM${slot} detached.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.announce(`Serial detach error: ${msg}`);
    }
  }

  private announce(message: string): void {
    this.onAnnounce?.(message);
  }

  private render(): void {
    const supported = this.host.isSupported();
    const connected = this.host.connected.get();
    const busy = this.host.busy.get();
    const portsCount = this.host.portsCount.get();
    const ports = this.host.ports.get();
    const lastError = this.host.lastError.get();
    const attached = ports.filter((p) => p.attached);

    this.connectBtn.disabled = !supported || !connected || busy;

    if (!supported) {
      this.statusEl.textContent =
        this.host.getBlocker() ?? "Web Serial is unavailable.";
      this.statusEl.classList.add("vm-usb-popover__status--error");
    } else if (lastError) {
      this.statusEl.textContent = lastError;
      this.statusEl.classList.add("vm-usb-popover__status--error");
    } else if (!connected) {
      this.statusEl.textContent = "WebVM serial controller is not connected.";
      this.statusEl.classList.remove("vm-usb-popover__status--error");
    } else {
      const portWord = portsCount === 1 ? "port" : "ports";
      this.statusEl.textContent = `kwserial: ${portsCount} ${portWord} · ${attached.length} attached`;
      this.statusEl.classList.remove("vm-usb-popover__status--error");
    }

    this.listEl.replaceChildren();
    if (attached.length === 0) {
      const empty = this.doc.createElement("li");
      empty.className = "vm-usb-popover__empty";
      empty.textContent = supported
        ? "No serial ports attached. Click Connect Serial port… to share a port with WebVM."
        : "Web Serial is not supported in this browser.";
      this.listEl.appendChild(empty);
      return;
    }

    for (const slotState of attached) {
      this.listEl.appendChild(this.renderSlotItem(slotState, busy));
    }
  }

  private renderSlotItem(
    slotState: VmSerialPortState,
    busy: boolean,
  ): HTMLLIElement {
    const li = this.doc.createElement("li");
    li.className = "vm-usb-popover__item";
    li.dataset.slot = String(slotState.slot);

    const meta = this.doc.createElement("div");
    meta.className = "vm-usb-popover__meta";

    const label = this.doc.createElement("span");
    label.className = "vm-usb-popover__label";
    label.textContent = `${slotState.device}: ${formatVmSerialLabel(slotState.info)}`;

    const detailsParts: string[] = [];
    if (slotState.config?.baudRate) {
      detailsParts.push(`${slotState.config.baudRate} baud`);
    }
    detailsParts.push(slotState.guestOpen ? "open" : "idle");

    const detail = this.doc.createElement("span");
    detail.className = "vm-usb-popover__detail";
    detail.textContent = detailsParts.join(" · ");

    meta.append(label, detail);

    if (slotState.error) {
      const errEl = this.doc.createElement("span");
      errEl.className = "vm-usb-popover__item-error";
      errEl.textContent = slotState.error;
      meta.appendChild(errEl);
    }

    const actions = this.doc.createElement("div");
    actions.className = "vm-usb-popover__actions";

    const detachBtn = this.doc.createElement("button");
    detachBtn.type = "button";
    detachBtn.className = "vm-usb-popover__btn";
    detachBtn.dataset.action = "serial-detach";
    detachBtn.disabled = busy;
    detachBtn.textContent = "Detach";
    detachBtn.addEventListener("click", () => {
      void this.handleDetach(slotState.slot, false);
    });

    const forgetBtn = this.doc.createElement("button");
    forgetBtn.type = "button";
    forgetBtn.className = "vm-usb-popover__btn";
    forgetBtn.dataset.action = "serial-forget";
    forgetBtn.disabled = busy;
    forgetBtn.textContent = "Forget";
    forgetBtn.addEventListener("click", () => {
      void this.handleDetach(slotState.slot, true);
    });

    actions.append(detachBtn, forgetBtn);
    li.append(meta, actions);
    return li;
  }
}

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { effect } from "../../utils/signals.js";
import {
  getSharedVmBluetoothHost,
  type VmBluetoothHost,
  type VmBtDeviceInfo,
} from "../../utils/vm-bluetooth-host.js";
import {
  closeNonModalPopoverDialog,
  openNonModalPopoverDialog,
} from "./floating-window-controls.js";

export interface VmBluetoothPopoverOptions {
  doc: Document;
  host?: VmBluetoothHost;
  onAnnounce?: (message: string) => void;
}

/**
 * Compact popover dialog listing WebVM `kwbt` Bluetooth LE devices and
 * allowing the user to configure custom GATT service UUIDs and explicitly
 * add, remove, or forget devices.
 */
export class VmBluetoothPopover {
  readonly element: HTMLElement;

  private readonly doc: Document;
  private readonly host: VmBluetoothHost;
  private readonly onAnnounce?: (message: string) => void;
  private readonly statusEl: HTMLParagraphElement;
  private readonly uuidsInput: HTMLInputElement;
  private readonly listEl: HTMLUListElement;
  private readonly connectBtn: HTMLButtonElement;
  private readonly onDocPointerDown: (ev: Event) => void;
  private effectCleanup: (() => void) | null = null;
  private opened = false;

  constructor(options: VmBluetoothPopoverOptions) {
    this.doc = options.doc;
    this.host = options.host ?? getSharedVmBluetoothHost();
    this.onAnnounce = options.onAnnounce;

    const el = this.doc.createElement("div");
    el.className = "vm-usb-popover vm-bt-popover";
    el.setAttribute("popover", "manual");
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "WebVM Bluetooth devices");
    el.hidden = true;

    const header = this.doc.createElement("div");
    header.className = "vm-usb-popover__header";

    const title = this.doc.createElement("h2");
    title.className = "vm-usb-popover__title";
    title.textContent = "Bluetooth Devices";

    this.connectBtn = this.doc.createElement("button");
    this.connectBtn.type = "button";
    this.connectBtn.className =
      "vm-usb-popover__btn vm-usb-popover__btn--primary";
    this.connectBtn.dataset.action = "bt-connect";
    this.connectBtn.textContent = "Add Bluetooth device…";

    const closeBtn = this.doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "vm-usb-popover__btn";
    closeBtn.dataset.action = "bt-close";
    closeBtn.textContent = "Close";
    closeBtn.setAttribute("aria-label", "Close Bluetooth devices panel");

    header.append(title, this.connectBtn, closeBtn);

    this.statusEl = this.doc.createElement("p");
    this.statusEl.className = "vm-usb-popover__status";
    this.statusEl.setAttribute("role", "status");
    this.statusEl.setAttribute("aria-live", "polite");

    this.uuidsInput = this.doc.createElement("input");
    this.uuidsInput.type = "text";
    this.uuidsInput.className = "vm-bt-popover__uuids";
    this.uuidsInput.dataset.role = "bt-custom-services-input";
    this.uuidsInput.placeholder =
      "Custom service UUIDs (comma-separated, optional)";
    this.uuidsInput.setAttribute(
      "aria-label",
      "Custom Bluetooth GATT service UUIDs",
    );
    this.uuidsInput.value = this.host.customServices.get().join(", ");

    const syncUuids = () => {
      this.host.setCustomServices(this.uuidsInput.value);
    };
    this.uuidsInput.addEventListener("change", syncUuids);
    this.uuidsInput.addEventListener("blur", syncUuids);

    this.listEl = this.doc.createElement("ul");
    this.listEl.className = "vm-usb-popover__list";

    el.append(header, this.statusEl, this.uuidsInput, this.listEl);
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
          '[data-action="open-bluetooth"], [data-action="kiosk-bluetooth"]',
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
    this.uuidsInput.value = this.host.customServices.get().join(", ");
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
    const { invalid } = this.host.setCustomServices(this.uuidsInput.value);
    if (invalid.length > 0) {
      this.announce(
        `Ignored invalid or blocked Bluetooth UUIDs: ${invalid.join(", ")}`,
      );
    }
    try {
      const device = await this.host.requestAndAddDevice();
      if (!device) {
        this.announce("Bluetooth device selection canceled.");
        return;
      }
      this.announce(
        `${device.name || device.id} added to hci0. Run bluetoothctl scan on in the guest.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.announce(`Bluetooth error: ${msg}`);
    }
  }

  private async handleRemove(id: string, forget: boolean): Promise<void> {
    try {
      await this.host.removeDevice(id, { forget });
      this.announce(
        forget
          ? "Bluetooth device removed and forgotten."
          : "Bluetooth device removed from hci0.",
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.announce(`Bluetooth remove error: ${msg}`);
    }
  }

  private announce(message: string): void {
    this.onAnnounce?.(message);
  }

  private render(): void {
    const supported = this.host.isSupported();
    const connected = this.host.connected.get();
    const busy = this.host.busy.get();
    const address = this.host.address.get();
    const scanning = this.host.scanning.get();
    const connectedIds = new Set(this.host.connectedIds.get());
    const devices = this.host.devices.get();
    const lastError = this.host.lastError.get();

    this.connectBtn.disabled = !supported || !connected || busy;

    if (!supported) {
      this.statusEl.textContent =
        this.host.getBlocker() ?? "Web Bluetooth is unavailable.";
      this.statusEl.classList.add("vm-usb-popover__status--error");
    } else if (lastError) {
      this.statusEl.textContent = lastError;
      this.statusEl.classList.add("vm-usb-popover__status--error");
    } else if (!connected) {
      this.statusEl.textContent =
        "WebVM Bluetooth controller is not connected.";
      this.statusEl.classList.remove("vm-usb-popover__status--error");
    } else {
      const parts: string[] = [address ? `hci0 (${address})` : "hci0"];
      if (scanning) parts.push("Scanning…");
      parts.push(`${devices.length} added`);
      parts.push(`${connectedIds.size} connected`);
      this.statusEl.textContent = parts.join(" · ");
      this.statusEl.classList.remove("vm-usb-popover__status--error");
    }

    this.listEl.replaceChildren();
    if (devices.length === 0) {
      const empty = this.doc.createElement("li");
      empty.className = "vm-usb-popover__empty";
      empty.textContent = supported
        ? "No Bluetooth devices added. Click Add Bluetooth device… to share a BLE peripheral with WebVM."
        : "Web Bluetooth is not supported in this browser.";
      this.listEl.appendChild(empty);
      return;
    }

    for (const dev of devices) {
      this.listEl.appendChild(
        this.renderDeviceItem(dev, connectedIds.has(dev.id), busy),
      );
    }
  }

  private renderDeviceItem(
    dev: VmBtDeviceInfo,
    isConnected: boolean,
    busy: boolean,
  ): HTMLLIElement {
    const li = this.doc.createElement("li");
    li.className = "vm-usb-popover__item";
    li.dataset.deviceId = dev.id;

    const meta = this.doc.createElement("div");
    meta.className = "vm-usb-popover__meta";

    const label = this.doc.createElement("span");
    label.className = "vm-usb-popover__label";
    label.textContent = dev.name || dev.id;

    const detail = this.doc.createElement("span");
    detail.className = "vm-usb-popover__detail";
    detail.textContent = isConnected ? "Connected" : "Ready for guest scan";

    meta.append(label, detail);

    const actions = this.doc.createElement("div");
    actions.className = "vm-usb-popover__actions";

    const removeBtn = this.doc.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "vm-usb-popover__btn";
    removeBtn.dataset.action = "bt-remove";
    removeBtn.disabled = busy;
    removeBtn.textContent = "Remove";
    removeBtn.addEventListener("click", () => {
      void this.handleRemove(dev.id, false);
    });

    const forgetBtn = this.doc.createElement("button");
    forgetBtn.type = "button";
    forgetBtn.className = "vm-usb-popover__btn";
    forgetBtn.dataset.action = "bt-forget";
    forgetBtn.disabled = busy;
    forgetBtn.textContent = "Forget";
    forgetBtn.addEventListener("click", () => {
      void this.handleRemove(dev.id, true);
    });

    actions.append(removeBtn, forgetBtn);
    li.append(meta, actions);
    return li;
  }
}

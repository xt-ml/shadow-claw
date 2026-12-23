// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { jest } from "@jest/globals";
import { VmUsbHost } from "../../utils/vm-usb-host.js";
import { VmUsbPopover } from "./vm-usb-popover.js";

describe("VmUsbPopover", () => {
  it("disables connect button and explains unavailability when WebUSB is unsupported", () => {
    const host = new VmUsbHost({
      env: { isSecureContext: true, navigator: {}, document: {} },
    });
    const popover = new VmUsbPopover({ doc: document, host });
    document.body.appendChild(popover.element);

    popover.open();
    const connectBtn = popover.element.querySelector(
      '[data-action="usb-connect"]',
    ) as HTMLButtonElement;
    expect(connectBtn.disabled).toBe(true);
    expect(popover.element.textContent).toMatch(/not supported/i);

    popover.dispose();
    host.dispose();
  });

  it("renders attached slots and triggers connect, detach, and forget on explicit user clicks", async () => {
    const requestAndAttachDevice = jest.fn(async () => ({
      slot: 0,
      label: "USB 0bda:2838 RTL2838",
      runs: "worker" as const,
    }));
    const detachSlot = jest.fn(async () => {});
    const host = new VmUsbHost({
      env: {
        isSecureContext: true,
        navigator: {
          usb: {
            requestDevice: jest.fn(),
            getDevices: jest.fn(async () => []),
          },
        },
        document: {},
      },
    });
    host.requestAndAttachDevice = requestAndAttachDevice;
    host.detachSlot = detachSlot;

    const port: any = {
      onmessage: null,
      postMessage: jest.fn(),
      start: jest.fn(),
      close: jest.fn(),
    };
    host.attachMessagePort(port, {
      connectionId: "c1",
      engine: "unkernel",
      ports: 4,
    });
    host.ports.set([
      {
        slot: 0,
        attached: true,
        info: { vendorId: 0x0bda, productId: 0x2838, productName: "RTL2838" },
        phase: "connected",
        speed: "high",
        configuration: 1,
        claimed: [0],
        hidden: [1],
        runs: "worker",
      },
    ]);

    const onAnnounce = jest.fn();
    const popover = new VmUsbPopover({ doc: document, host, onAnnounce });
    document.body.appendChild(popover.element);
    popover.open();

    // Flush reactive signal microtask
    await new Promise((r) => setTimeout(r, 0));

    expect(popover.element.textContent).toContain(
      "Port 1: USB 0bda:2838 RTL2838",
    );
    expect(popover.element.textContent).toContain("hidden interfaces: 1");

    const connectBtn = popover.element.querySelector(
      '[data-action="usb-connect"]',
    ) as HTMLButtonElement;
    expect(connectBtn.disabled).toBe(false);
    connectBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(requestAndAttachDevice).toHaveBeenCalledTimes(1);

    const detachBtn = popover.element.querySelector(
      '[data-action="usb-detach"]',
    ) as HTMLButtonElement;
    detachBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(detachSlot).toHaveBeenCalledWith(0, { forget: false });

    const forgetBtn = popover.element.querySelector(
      '[data-action="usb-forget"]',
    ) as HTMLButtonElement;
    forgetBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(detachSlot).toHaveBeenCalledWith(0, { forget: true });

    popover.dispose();
    host.dispose();
  });
});

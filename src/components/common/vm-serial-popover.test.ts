// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { jest } from "@jest/globals";
import { VmSerialHost } from "../../utils/vm-serial-host.js";
import { VmSerialPopover } from "./vm-serial-popover.js";

describe("VmSerialPopover", () => {
  it("disables connect button and explains unavailability when Web Serial is unsupported", () => {
    const host = new VmSerialHost({
      env: { isSecureContext: true, navigator: {}, document: {} },
    });
    const popover = new VmSerialPopover({ doc: document, host });
    document.body.appendChild(popover.element);

    popover.open();
    const connectBtn = popover.element.querySelector(
      '[data-action="serial-connect"]',
    ) as HTMLButtonElement;
    expect(connectBtn.disabled).toBe(true);
    expect(popover.element.textContent).toMatch(/not supported/i);

    popover.dispose();
    host.dispose();
  });

  it("renders attached serial ports and triggers connect, detach, and forget on user clicks", async () => {
    const requestAndAttachPort = jest.fn(async () => ({
      slot: 0,
      device: "/dev/ttyACM0",
      label: "USB 303a:1001",
    }));
    const detachSlot = jest.fn(async () => {});
    const host = new VmSerialHost({
      env: {
        isSecureContext: true,
        navigator: { serial: { requestPort: jest.fn() } },
        document: {},
      },
    });
    host.requestAndAttachPort = requestAndAttachPort;
    host.detachSlot = detachSlot;

    host.attachMessagePort(
      {
        onmessage: null,
        postMessage: jest.fn(),
        start: jest.fn(),
        close: jest.fn(),
      } as any,
      { connectionId: "s1", engine: "unkernel", ports: 4 },
    );
    host.ports.set([
      {
        slot: 0,
        device: "/dev/ttyACM0",
        attached: true,
        info: { usbVendorId: 0x303a, usbProductId: 0x1001 },
        guestOpen: true,
        hungUp: false,
        phase: "open",
        config: {
          baudRate: 115200,
          dataBits: 8,
          stopBits: 1,
          parity: "none",
          flowControl: "none",
        },
      },
    ]);

    const popover = new VmSerialPopover({ doc: document, host });
    document.body.appendChild(popover.element);
    popover.open();
    await new Promise((r) => setTimeout(r, 0));

    expect(popover.element.textContent).toContain(
      "/dev/ttyACM0: USB 303a:1001",
    );
    expect(popover.element.textContent).toContain("115200 baud · open");

    (
      popover.element.querySelector(
        '[data-action="serial-connect"]',
      ) as HTMLButtonElement
    ).click();
    await new Promise((r) => setTimeout(r, 0));
    expect(requestAndAttachPort).toHaveBeenCalledTimes(1);

    (
      popover.element.querySelector(
        '[data-action="serial-detach"]',
      ) as HTMLButtonElement
    ).click();
    await new Promise((r) => setTimeout(r, 0));
    expect(detachSlot).toHaveBeenCalledWith(0, { forget: false });

    (
      popover.element.querySelector(
        '[data-action="serial-forget"]',
      ) as HTMLButtonElement
    ).click();
    await new Promise((r) => setTimeout(r, 0));
    expect(detachSlot).toHaveBeenCalledWith(0, { forget: true });

    popover.dispose();
    host.dispose();
  });
});

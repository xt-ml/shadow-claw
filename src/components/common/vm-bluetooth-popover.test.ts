// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { jest } from "@jest/globals";
import { VmBluetoothHost } from "../../utils/vm-bluetooth-host.js";
import { VmBluetoothPopover } from "./vm-bluetooth-popover.js";

describe("VmBluetoothPopover", () => {
  it("disables Add button and explains unavailability when Web Bluetooth is unsupported", () => {
    const host = new VmBluetoothHost({
      env: { isSecureContext: true, navigator: {}, document: {} },
    });
    const popover = new VmBluetoothPopover({ doc: document, host });
    document.body.appendChild(popover.element);

    popover.open();
    const btn = popover.element.querySelector(
      '[data-action="bt-connect"]',
    ) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(popover.element.textContent).toMatch(/not supported/i);

    popover.dispose();
    host.dispose();
  });

  it("syncs custom service UUIDs and triggers add, remove, and forget on user clicks", async () => {
    const requestAndAddDevice = jest.fn(async () => ({
      id: "bt-1",
      name: "TinyDuino BLE",
      seen: false,
    }));
    const removeDevice = jest.fn(async () => {});
    const host = new VmBluetoothHost({
      env: {
        isSecureContext: true,
        navigator: {
          bluetooth: { requestDevice: jest.fn() },
        },
        document: {},
      },
    });
    host.requestAndAddDevice = requestAndAddDevice;
    host.removeDevice = removeDevice;

    const port: any = {
      onmessage: null,
      postMessage: jest.fn(),
      start: jest.fn(),
      close: jest.fn(),
    };
    host.attachMessagePort(port, {
      connectionId: "bt-c1",
      engine: "unkernel",
      address: "AA:BB:CC:DD:EE:01",
    });
    host.devices.set([{ id: "bt-1", name: "TinyDuino BLE" }]);
    host.connectedIds.set(["bt-1"]);

    const popover = new VmBluetoothPopover({ doc: document, host });
    document.body.appendChild(popover.element);
    popover.open();
    await new Promise((r) => setTimeout(r, 0));

    expect(popover.element.textContent).toContain("TinyDuino BLE");
    expect(popover.element.textContent).toContain("Connected");

    const uuidInput = popover.element.querySelector(
      '[data-role="bt-custom-services-input"]',
    ) as HTMLInputElement;
    uuidInput.value = "195ae58a-437a-489b-b0cd-b7c9c394bae4";

    const addBtn = popover.element.querySelector(
      '[data-action="bt-connect"]',
    ) as HTMLButtonElement;
    addBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(host.customServices.get()).toEqual([
      "195ae58a-437a-489b-b0cd-b7c9c394bae4",
    ]);
    expect(requestAndAddDevice).toHaveBeenCalledTimes(1);

    const removeBtn = popover.element.querySelector(
      '[data-action="bt-remove"]',
    ) as HTMLButtonElement;
    removeBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(removeDevice).toHaveBeenCalledWith("bt-1", { forget: false });

    const forgetBtn = popover.element.querySelector(
      '[data-action="bt-forget"]',
    ) as HTMLButtonElement;
    forgetBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(removeDevice).toHaveBeenCalledWith("bt-1", { forget: true });

    popover.dispose();
    host.dispose();
  });
});

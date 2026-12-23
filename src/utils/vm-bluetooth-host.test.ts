// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { jest } from "@jest/globals";
import {
  GATT_PROP_NOTIFY,
  GATT_PROP_READ,
  VmBluetoothHost,
  canonicalizeBluetoothUuid,
  classifyGattDomError,
  getWebBluetoothBlocker,
  isWebBluetoothSupported,
  parseBluetoothServiceUuids,
  type VmBtMainToWorkerMessage,
  type VmBtVirtualConnectionLike,
  type VmBtWorkerToMainMessage,
} from "./vm-bluetooth-host.js";

function createFakePort() {
  const sentToWorker: VmBtMainToWorkerMessage[] = [];
  const port: any = {
    onmessage: null as ((ev: MessageEvent) => void) | null,
    postMessage: jest.fn((data: VmBtMainToWorkerMessage) => {
      sentToWorker.push(data);
    }),
    start: jest.fn(),
    close: jest.fn(),
  };
  const emitFromWorker = (data: VmBtWorkerToMainMessage) => {
    port.onmessage?.({ data } as MessageEvent);
  };
  return { port: port as MessagePort, sentToWorker, emitFromWorker };
}

describe("vm-bluetooth-host feature detection & UUID helpers", () => {
  it("reports unsupported when navigator.bluetooth is missing", () => {
    const env = { isSecureContext: true, navigator: {}, document: {} };
    expect(isWebBluetoothSupported(env)).toBe(false);
    expect(getWebBluetoothBlocker(env)).toMatch(/not supported/i);
  });

  it("reports unsupported in insecure contexts", () => {
    const env = {
      isSecureContext: false,
      navigator: { bluetooth: { requestDevice: jest.fn() } },
      document: {},
    };
    expect(isWebBluetoothSupported(env)).toBe(false);
    expect(getWebBluetoothBlocker(env)).toMatch(/secure context/i);
  });

  it("reports unsupported when permissionsPolicy blocks bluetooth", () => {
    const env = {
      isSecureContext: true,
      navigator: { bluetooth: { requestDevice: jest.fn() } },
      document: {
        permissionsPolicy: { allowsFeature: (f: string) => f !== "bluetooth" },
      },
    };
    expect(isWebBluetoothSupported(env)).toBe(false);
    expect(getWebBluetoothBlocker(env)).toMatch(/permissions policy/i);
  });

  it("canonicalizes UUIDs and filters blocklisted/invalid entries", () => {
    expect(canonicalizeBluetoothUuid(0x180f)).toBe(
      "0000180f-0000-1000-8000-00805f9b34fb",
    );
    const parsed = parseBluetoothServiceUuids(
      "195ae58a-437a-489b-b0cd-b7c9c394bae4, 0x1812, not-a-uuid, 195ae58a-437a-489b-b0cd-b7c9c394bae4",
    );
    expect(parsed.uuids).toEqual(["195ae58a-437a-489b-b0cd-b7c9c394bae4"]);
    expect(parsed.invalid).toEqual(["0x1812", "not-a-uuid"]);
  });

  it("classifies GATT DOM errors", () => {
    expect(
      classifyGattDomError(
        Object.assign(new Error("GATT Server is disconnected"), {
          name: "NetworkError",
        }),
        "read",
      ).kind,
    ).toBe("disconnected");
    expect(
      classifyGattDomError(
        Object.assign(new Error("Not paired"), { name: "SecurityError" }),
        "read",
      ).kind,
    ).toBe("insufficient-authentication");
  });
});

describe("VmBluetoothHost", () => {
  it("never calls navigator.bluetooth on construction or attachMessagePort", () => {
    const bt = {
      requestDevice: jest.fn(),
      getDevices: jest.fn(),
      getAvailability: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    };
    const host = new VmBluetoothHost({
      env: {
        isSecureContext: true,
        navigator: { bluetooth: bt },
        document: {},
      },
    });
    const { port } = createFakePort();
    host.attachMessagePort(port);

    expect(bt.requestDevice).not.toHaveBeenCalled();
    expect(bt.getDevices).not.toHaveBeenCalled();
    expect(bt.getAvailability).not.toHaveBeenCalled();
    host.dispose();
  });

  it("requests device with custom optionalServices, handles cancel, and forgets on remove", async () => {
    const target = new EventTarget();
    const fakeDevice = Object.assign(target, {
      id: "dev-1",
      name: "TinyDuino BLE",
      gatt: null,
      forget: jest.fn(async () => {}),
    });
    const bt = Object.assign(new EventTarget(), {
      requestDevice: jest.fn(async () => fakeDevice),
    });
    const host = new VmBluetoothHost({
      env: {
        isSecureContext: true,
        navigator: { bluetooth: bt },
        document: {},
      },
    });
    const { port, sentToWorker } = createFakePort();
    host.attachMessagePort(port);
    host.setCustomServices("195ae58a-437a-489b-b0cd-b7c9c394bae4");

    const info = await host.requestAndAddDevice();
    expect(info).toEqual({ id: "dev-1", name: "TinyDuino BLE", seen: false });
    expect(bt.requestDevice).toHaveBeenCalledWith(
      expect.objectContaining({
        acceptAllDevices: true,
        optionalServices: expect.arrayContaining([
          "195ae58a-437a-489b-b0cd-b7c9c394bae4",
        ]),
      }),
    );
    expect(sentToWorker[0]).toEqual({
      type: "bt-device-added",
      device: { id: "dev-1", name: "TinyDuino BLE", seen: false },
    });

    // Cancel returns null silently
    bt.requestDevice.mockRejectedValueOnce(
      Object.assign(new Error("User cancelled"), { name: "NotFoundError" }),
    );
    await expect(host.requestAndAddDevice()).resolves.toBeNull();

    // Forget invokes device.forget()
    await host.removeDevice("dev-1", { forget: true });
    expect(fakeDevice.forget).toHaveBeenCalledTimes(1);
    expect(sentToWorker[1]).toEqual({ type: "bt-device-removed", id: "dev-1" });
    host.dispose();
  });

  it("supports virtual BLE peripherals over full bt-rpc round-trip", async () => {
    const host = new VmBluetoothHost({
      env: { isSecureContext: true, navigator: {}, document: {} },
    });
    const { port, sentToWorker, emitFromWorker } = createFakePort();
    host.attachMessagePort(port);

    let notifyCb: ((path: any, value: Uint8Array) => void) | null = null;
    const virtualConn: VmBtVirtualConnectionLike = {
      discover: jest.fn(async () => [
        {
          uuid: "0000180f-0000-1000-8000-00805f9b34fb",
          primary: true,
          characteristics: [
            {
              uuid: "00002a19-0000-1000-8000-00805f9b34fb",
              properties: GATT_PROP_READ | GATT_PROP_NOTIFY,
              descriptors: [],
            },
          ],
        },
      ]),
      read: jest.fn(async () => new Uint8Array([87])),
      write: jest.fn(async () => {}),
      subscribe: jest.fn(async () => {}),
      onNotify: (cb) => {
        notifyCb = cb;
        return () => {
          notifyCb = null;
        };
      },
      onDisconnect: () => () => {},
      disconnect: jest.fn(),
    };

    host.attachVirtualDevice(
      { id: "virt-1", name: "Mock Battery" },
      async () => virtualConn,
    );

    emitFromWorker({
      type: "bt-rpc",
      callId: 1,
      op: "connect",
      args: ["virt-1"],
    });
    await new Promise((r) => setTimeout(r, 0));
    const connRes = sentToWorker.find(
      (m) => m.type === "bt-rpc-result" && m.callId === 1,
    ) as Extract<VmBtMainToWorkerMessage, { type: "bt-rpc-result" }>;
    expect(connRes.ok).toBe(true);
    const connId = (connRes as any).value.connId as number;

    emitFromWorker({
      type: "bt-rpc",
      callId: 2,
      op: "discover",
      args: [connId],
    });
    emitFromWorker({
      type: "bt-rpc",
      callId: 3,
      op: "read",
      args: [connId, { service: 0, char: 0 }],
    });
    await new Promise((r) => setTimeout(r, 0));

    const readRes = sentToWorker.find(
      (m) => m.type === "bt-rpc-result" && m.callId === 3,
    ) as any;
    expect(readRes.ok).toBe(true);
    expect(Array.from(readRes.value)).toEqual([87]);

    notifyCb!({ service: 0, char: 0 }, new Uint8Array([86]));
    const notifyMsg = sentToWorker.find((m) => m.type === "bt-notify") as any;
    expect(Array.from(notifyMsg.value)).toEqual([86]);

    emitFromWorker({
      type: "bt-rpc",
      callId: 4,
      op: "disconnect",
      args: [connId],
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(virtualConn.disconnect).toHaveBeenCalledTimes(1);
    host.dispose();
  });
});

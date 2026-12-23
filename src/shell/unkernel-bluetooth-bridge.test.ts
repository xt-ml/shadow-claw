// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { jest } from "@jest/globals";
import {
  attachUnkernelBluetoothBridge,
  type UnkernelBluetoothHost,
  type UnkernelGattCentralLike,
} from "./unkernel-bluetooth-bridge.js";
import type {
  VmBtMainToWorkerMessage,
  VmBtWorkerToMainMessage,
} from "../utils/vm-bluetooth-host.js";

function createFakeChannel() {
  const sentToMain: VmBtWorkerToMainMessage[] = [];
  const port1: any = {
    onmessage: null as ((ev: MessageEvent) => void) | null,
    postMessage: jest.fn((data: VmBtWorkerToMainMessage) => {
      sentToMain.push(data);
    }),
    start: jest.fn(),
    close: jest.fn(),
  };
  const port2: any = {
    onmessage: null,
    postMessage: jest.fn(),
    start: jest.fn(),
    close: jest.fn(),
  };
  const sendFromMain = (data: VmBtMainToWorkerMessage) => {
    port1.onmessage?.({ data } as MessageEvent);
  };
  return { port1, port2, sentToMain, sendFromMain };
}

describe("attachUnkernelBluetoothBridge", () => {
  it("returns null cleanly when kernel.bluetooth or VirtualLeController is missing", () => {
    const onConnection = jest.fn();
    expect(attachUnkernelBluetoothBridge({}, {}, onConnection)).toBeNull();
    expect(onConnection).not.toHaveBeenCalled();
  });

  it("attaches VirtualLeController, forwards devices, scan, RPC, and notifications", async () => {
    const btHost: UnkernelBluetoothHost = {
      probed: true,
      state: {},
      attach: jest.fn(async () => {}),
      detach: jest.fn(async () => {}),
      onChange: () => () => {},
    };
    let capturedCentral: UnkernelGattCentralLike | null = null;
    let activityCb:
      ((a: { scanning: boolean; connected: string[] }) => void) | null = null;

    class FakeVirtualLeController {
      addressText = "AA:BB:CC:DD:EE:01";
      activity = { scanning: false, connected: [] as string[] };
      constructor(opts: { central: UnkernelGattCentralLike }) {
        capturedCentral = opts.central;
      }
      onActivity(cb: any) {
        activityCb = cb;
        return () => {
          activityCb = null;
        };
      }
    }

    const channel = createFakeChannel();
    const onConnection = jest.fn();
    const handle = attachUnkernelBluetoothBridge(
      { bluetooth: btHost },
      { VirtualLeController: FakeVirtualLeController },
      onConnection,
      { createMessageChannel: () => channel },
    );

    expect(handle).not.toBeNull();
    await new Promise((r) => setTimeout(r, 0));
    expect(btHost.attach).toHaveBeenCalledTimes(1);
    expect(onConnection).toHaveBeenCalledWith(channel.port2, {
      connectionId: expect.stringMatching(/^unkernel-bt-/),
      engine: "unkernel",
      address: "AA:BB:CC:DD:EE:01",
    });

    // Device add/remove propagation
    const onDev = jest.fn();
    const onRem = jest.fn();
    capturedCentral!.onDevice(onDev);
    capturedCentral!.onRemove(onRem);
    channel.sendFromMain({
      type: "bt-device-added",
      device: { id: "d1", name: "Sensor" },
    });
    expect(capturedCentral!.devices()).toEqual([{ id: "d1", name: "Sensor" }]);
    expect(onDev).toHaveBeenCalledWith({ id: "d1", name: "Sensor" });

    // Scan forwarding
    capturedCentral!.scan(true);
    expect(channel.sentToMain).toContainEqual({ type: "bt-scan", on: true });

    // Activity update pushes bt-state
    activityCb!({ scanning: true, connected: ["d1"] });
    expect(channel.sentToMain.at(-1)).toMatchObject({
      type: "bt-state",
      attached: true,
      address: "AA:BB:CC:DD:EE:01",
    });

    // Connect + notify + disconnect
    const connPromise = capturedCentral!.connect("d1");
    const rpcMsg = channel.sentToMain.find(
      (m) => m.type === "bt-rpc",
    ) as Extract<VmBtWorkerToMainMessage, { type: "bt-rpc" }>;
    channel.sendFromMain({
      type: "bt-rpc-result",
      callId: rpcMsg.callId,
      ok: true,
      value: { connId: 99 },
    });
    const conn = await connPromise;
    const onNotify = jest.fn();
    conn.onNotify(onNotify);
    channel.sendFromMain({
      type: "bt-notify",
      connId: 99,
      path: { service: 0, char: 0 },
      value: new Uint8Array([42]),
    });
    expect(onNotify).toHaveBeenCalledWith(
      { service: 0, char: 0 },
      new Uint8Array([42]),
    );

    channel.sendFromMain({ type: "bt-device-removed", id: "d1" });
    expect(onRem).toHaveBeenCalledWith("d1");

    handle?.dispose();
    expect(btHost.detach).toHaveBeenCalledTimes(1);
    expect(channel.sentToMain.at(-1)).toEqual({ type: "bt-closed" });
  });
});

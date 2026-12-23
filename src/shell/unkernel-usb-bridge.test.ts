// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { jest } from "@jest/globals";
import {
  attachUnkernelUsbBridge,
  type UnkernelUsbHost,
  type UnkernelUsbPortStateLike,
} from "./unkernel-usb-bridge.js";
import type {
  VmUsbBackendLike,
  VmUsbMainToWorkerMessage,
  VmUsbWorkerToMainMessage,
} from "../utils/vm-usb-host.js";

function createFakeChannel() {
  const sentToMain: VmUsbWorkerToMainMessage[] = [];
  const port1: any = {
    onmessage: null as ((ev: MessageEvent) => void) | null,
    postMessage: jest.fn((data: VmUsbWorkerToMainMessage) => {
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
  const sendFromMain = (data: VmUsbMainToWorkerMessage) => {
    port1.onmessage?.({ data } as MessageEvent);
  };
  return { port1, port2, sentToMain, sendFromMain };
}

function createFakeUsbHost(): {
  host: UnkernelUsbHost;
  attached: Map<number, VmUsbBackendLike>;
} {
  const attached = new Map<number, VmUsbBackendLike>();
  const listeners = new Set<(s: UnkernelUsbPortStateLike) => void>();
  const states: UnkernelUsbPortStateLike[] = [0, 1, 2, 3].map((slot) => ({
    slot,
    attached: false,
    phase: "empty",
    configuration: 0,
    claimed: [],
    hidden: [],
    runs: "inline",
  }));

  const host: UnkernelUsbHost = {
    ports: 4,
    probed: true,
    states,
    state: (slot) => states[slot]!,
    attach: jest.fn(async (backend, opts) => {
      const slot = opts?.slot ?? states.findIndex((s) => !s.attached);
      if (slot < 0) throw new Error("No free USB ports.");
      attached.set(slot, backend);
      states[slot] = {
        slot,
        attached: true,
        info: backend.info,
        phase: "connected",
        speed: "high",
        configuration: 1,
        claimed: [0],
        hidden: [],
        runs: "inline",
      };
      for (const l of listeners) l(states[slot]!);
      return slot;
    }),
    detach: jest.fn(async (slot) => {
      attached.delete(slot);
      states[slot] = {
        slot,
        attached: false,
        phase: "empty",
        configuration: 0,
        claimed: [],
        hidden: [],
        runs: "inline",
      };
      for (const l of listeners) l(states[slot]!);
    }),
    onChange: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };

  return { host, attached };
}

describe("attachUnkernelUsbBridge", () => {
  it("returns null cleanly when kernel has no usb host", () => {
    const onConnection = jest.fn();
    expect(attachUnkernelUsbBridge({}, {}, onConnection)).toBeNull();
    expect(onConnection).not.toHaveBeenCalled();
  });

  it("uses worker fast path when sdk.openWebUsbByKey resolves a backend", async () => {
    const { host } = createFakeUsbHost();
    const channel = createFakeChannel();
    const onConnection = jest.fn();
    const workerBackend = {
      info: { vendorId: 0x0bda, productId: 0x2838, label: "Worker SDR" },
    } as VmUsbBackendLike;
    const openWebUsbByKey = jest.fn(async () => workerBackend);

    const handle = attachUnkernelUsbBridge(
      { usb: host },
      { openWebUsbByKey },
      onConnection,
      { createMessageChannel: () => channel },
    );
    expect(handle).not.toBeNull();
    expect(onConnection).toHaveBeenCalledWith(channel.port2, {
      connectionId: expect.stringMatching(/^unkernel-usb-/),
      engine: "unkernel",
      ports: 4,
    });
    expect(channel.sentToMain[0]?.type).toBe("usb-state");

    channel.sendFromMain({
      type: "usb-attach",
      requestId: 1,
      backendId: 10,
      info: { vendorId: 0x0bda, productId: 0x2838 },
      workerKey: { vendorId: 0x0bda, productId: 0x2838, serialNumber: "ABC" },
    });
    await new Promise((r) => setTimeout(r, 0));

    expect(openWebUsbByKey).toHaveBeenCalledTimes(1);
    const attachResult = channel.sentToMain.find(
      (m) => m.type === "usb-attach-result",
    );
    expect(attachResult).toEqual({
      type: "usb-attach-result",
      requestId: 1,
      ok: true,
      slot: 0,
      runs: "worker",
    });

    handle?.dispose();
  });

  it("falls back to MessagePort proxy when openWebUsbByKey returns undefined or throws", async () => {
    const { host, attached } = createFakeUsbHost();
    const channel = createFakeChannel();
    const openWebUsbByKey = jest.fn(async () => {
      throw new Error("no worker webusb");
    });

    const handle = attachUnkernelUsbBridge(
      { usb: host },
      { openWebUsbByKey },
      jest.fn(),
      { createMessageChannel: () => channel },
    );

    channel.sendFromMain({
      type: "usb-attach",
      requestId: 2,
      backendId: 20,
      info: { vendorId: 0x1209, productId: 0x0001, label: "Virtual Dev" },
      workerKey: { vendorId: 0x1209, productId: 0x0001 },
    });
    await new Promise((r) => setTimeout(r, 0));

    const attachResult = channel.sentToMain.find(
      (m) => m.type === "usb-attach-result",
    );
    expect(attachResult).toEqual({
      type: "usb-attach-result",
      requestId: 2,
      ok: true,
      slot: 0,
      runs: "owner",
    });

    const proxy = attached.get(0)!;
    const txPromise = proxy.transferOut(2, new Uint8Array([1, 2, 3]));
    const rpcMsg = channel.sentToMain.find(
      (m) => m.type === "usb-call",
    ) as Extract<VmUsbWorkerToMainMessage, { type: "usb-call" }>;
    expect(rpcMsg.op).toBe("transferOut");

    channel.sendFromMain({
      type: "usb-call-result",
      callId: rpcMsg.callId,
      ok: true,
      value: { status: "ok", bytesWritten: 3 },
    });
    await expect(txPromise).resolves.toEqual({ status: "ok", bytesWritten: 3 });

    // Disconnect signal reaches proxy.listen()
    const lostSpy = jest.fn();
    proxy.listen?.(lostSpy);
    channel.sendFromMain({ type: "usb-backend-lost", backendId: 20 });
    expect(lostSpy).toHaveBeenCalledTimes(1);

    // Detach removes slot
    channel.sendFromMain({ type: "usb-detach", requestId: 3, slot: 0 });
    await new Promise((r) => setTimeout(r, 0));
    expect(host.detach).toHaveBeenCalledWith(0);

    handle?.dispose();
    expect(channel.sentToMain[channel.sentToMain.length - 1]).toEqual({
      type: "usb-closed",
    });
  });
});

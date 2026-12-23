// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { jest } from "@jest/globals";
import {
  attachUnkernelSerialBridge,
  type UnkernelSerialHost,
  type UnkernelSerialPortStateLike,
} from "./unkernel-serial-bridge.js";
import type {
  VmSerialBackendLike,
  VmSerialMainToWorkerMessage,
  VmSerialWorkerToMainMessage,
} from "../utils/vm-serial-host.js";

function createFakeChannel() {
  const sentToMain: VmSerialWorkerToMainMessage[] = [];
  const port1: any = {
    onmessage: null as ((ev: MessageEvent) => void) | null,
    postMessage: jest.fn((data: VmSerialWorkerToMainMessage) => {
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
  const sendFromMain = (data: VmSerialMainToWorkerMessage) => {
    port1.onmessage?.({ data } as MessageEvent);
  };
  return { port1, port2, sentToMain, sendFromMain };
}

describe("attachUnkernelSerialBridge", () => {
  it("returns null cleanly when kernel has no serial host", () => {
    const onConnection = jest.fn();
    expect(attachUnkernelSerialBridge({}, onConnection)).toBeNull();
    expect(onConnection).not.toHaveBeenCalled();
  });

  it("attaches proxy backend, routes RPC calls, wanted notifications, and detach", async () => {
    const attached = new Map<number, VmSerialBackendLike>();
    const changeListeners = new Set<(s: UnkernelSerialPortStateLike) => void>();
    const wantedListeners = new Set<(slot: number) => void>();
    const states: UnkernelSerialPortStateLike[] = [0, 1].map((slot) => ({
      slot,
      device: `/dev/ttyACM${slot}`,
      attached: false,
      guestOpen: false,
      hungUp: false,
      phase: "closed",
    }));

    const serialHost: UnkernelSerialHost = {
      ports: 2,
      probed: true,
      states,
      state: (slot) => states[slot]!,
      attach: jest.fn((backend, requestedSlot) => {
        const slot = requestedSlot ?? states.findIndex((s) => !s.attached);
        attached.set(slot, backend);
        states[slot] = {
          ...states[slot]!,
          attached: true,
          info: backend.info,
        };
        for (const l of changeListeners) l(states[slot]!);
        return slot;
      }),
      detach: jest.fn(async (slot) => {
        attached.delete(slot);
        states[slot] = {
          ...states[slot]!,
          attached: false,
          info: undefined,
        };
        for (const l of changeListeners) l(states[slot]!);
      }),
      onChange: (l) => {
        changeListeners.add(l);
        return () => changeListeners.delete(l);
      },
      onWanted: (l) => {
        wantedListeners.add(l);
        return () => wantedListeners.delete(l);
      },
    };

    const channel = createFakeChannel();
    const onConnection = jest.fn();
    const handle = attachUnkernelSerialBridge(
      { serial: serialHost },
      onConnection,
      { createMessageChannel: () => channel },
    );
    expect(handle).not.toBeNull();
    expect(onConnection).toHaveBeenCalledWith(channel.port2, {
      connectionId: expect.stringMatching(/^unkernel-serial-/),
      engine: "unkernel",
      ports: 2,
    });

    for (const l of wantedListeners) l(0);
    expect(channel.sentToMain).toContainEqual({
      type: "serial-wanted",
      slot: 0,
    });

    channel.sendFromMain({
      type: "serial-attach",
      requestId: 1,
      backendId: 5,
      info: { label: "USB 303a:1001" },
    });
    expect(channel.sentToMain).toContainEqual({
      type: "serial-attach-result",
      requestId: 1,
      ok: true,
      slot: 0,
      device: "/dev/ttyACM0",
    });

    const proxy = attached.get(0)!;
    const writePromise = proxy.write(new Uint8Array([0x41, 0x42]));
    const rpcMsg = channel.sentToMain.find(
      (m) => m.type === "serial-call",
    ) as Extract<VmSerialWorkerToMainMessage, { type: "serial-call" }>;
    expect(rpcMsg.op).toBe("write");
    channel.sendFromMain({
      type: "serial-call-result",
      callId: rpcMsg.callId,
      ok: true,
    });
    await expect(writePromise).resolves.toBeUndefined();

    const lostSpy = jest.fn();
    proxy.listen?.(lostSpy);
    channel.sendFromMain({ type: "serial-backend-lost", backendId: 5 });
    expect(lostSpy).toHaveBeenCalledTimes(1);

    channel.sendFromMain({ type: "serial-detach", requestId: 2, slot: 0 });
    await new Promise((r) => setTimeout(r, 0));
    expect(serialHost.detach).toHaveBeenCalledWith(0);

    handle?.dispose();
    expect(channel.sentToMain.at(-1)).toEqual({ type: "serial-closed" });
  });
});

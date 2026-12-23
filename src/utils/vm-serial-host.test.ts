// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { jest } from "@jest/globals";
import {
  VmSerialHost,
  formatVmSerialLabel,
  getWebSerialBlocker,
  isWebSerialSupported,
  type VmSerialBackendLike,
  type VmSerialMainToWorkerMessage,
  type VmSerialWorkerToMainMessage,
  type WebSerialPortLike,
} from "./vm-serial-host.js";

function createFakePort() {
  const sentToWorker: VmSerialMainToWorkerMessage[] = [];
  const port: any = {
    onmessage: null as ((ev: MessageEvent) => void) | null,
    postMessage: jest.fn((data: VmSerialMainToWorkerMessage) => {
      sentToWorker.push(data);
    }),
    start: jest.fn(),
    close: jest.fn(),
  };
  const emitFromWorker = (data: VmSerialWorkerToMainMessage) => {
    port.onmessage?.({ data } as MessageEvent);
  };
  return { port: port as MessagePort, sentToWorker, emitFromWorker };
}

function createFakeWebSerialPort(): WebSerialPortLike {
  const target = new EventTarget();
  return Object.assign(target, {
    readable: null,
    writable: null,
    open: jest.fn(async () => {}),
    close: jest.fn(async () => {}),
    getInfo: jest.fn(() => ({ usbVendorId: 0x303a, usbProductId: 0x1001 })),
    setSignals: jest.fn(async () => {}),
    getSignals: jest.fn(async () => ({
      clearToSend: true,
      dataSetReady: false,
      dataCarrierDetect: false,
      ringIndicator: false,
    })),
    forget: jest.fn(async () => {}),
  });
}

describe("vm-serial-host feature detection", () => {
  it("reports unsupported when navigator.serial is missing", () => {
    const env = { isSecureContext: true, navigator: {}, document: {} };
    expect(isWebSerialSupported(env)).toBe(false);
    expect(getWebSerialBlocker(env)).toMatch(/not supported/i);
  });

  it("reports unsupported in insecure contexts", () => {
    const env = {
      isSecureContext: false,
      navigator: { serial: { requestPort: jest.fn() } },
      document: {},
    };
    expect(isWebSerialSupported(env)).toBe(false);
    expect(getWebSerialBlocker(env)).toMatch(/secure context/i);
  });

  it("reports unsupported when permissionsPolicy blocks serial", () => {
    const env = {
      isSecureContext: true,
      navigator: { serial: { requestPort: jest.fn() } },
      document: {
        permissionsPolicy: { allowsFeature: (f: string) => f !== "serial" },
      },
    };
    expect(isWebSerialSupported(env)).toBe(false);
    expect(getWebSerialBlocker(env)).toMatch(/permissions policy/i);
  });

  it("formats USB VID/PID and fallback labels", () => {
    expect(
      formatVmSerialLabel({ usbVendorId: 0x303a, usbProductId: 0x1001 }),
    ).toBe("USB 303a:1001");
    expect(formatVmSerialLabel({})).toBe("Serial port");
  });
});

describe("VmSerialHost", () => {
  it("never calls navigator.serial on construction or attachMessagePort", () => {
    const serial = {
      requestPort: jest.fn(),
      getPorts: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    };
    const host = new VmSerialHost({
      env: { isSecureContext: true, navigator: { serial }, document: {} },
    });
    const { port } = createFakePort();
    host.attachMessagePort(port, {
      connectionId: "s1",
      engine: "unkernel",
      ports: 4,
    });

    expect(serial.requestPort).not.toHaveBeenCalled();
    expect(serial.getPorts).not.toHaveBeenCalled();
    expect(host.portsCount.get()).toBe(4);
    host.dispose();
  });

  it("attaches port on user action, detects duplicates, cancels silently, and forgets on detach", async () => {
    const rawPort = createFakeWebSerialPort();
    const serial = Object.assign(new EventTarget(), {
      requestPort: jest.fn(async () => rawPort),
    });
    const host = new VmSerialHost({
      env: { isSecureContext: true, navigator: { serial }, document: {} },
    });
    const { port, sentToWorker, emitFromWorker } = createFakePort();
    host.attachMessagePort(port, {
      connectionId: "s1",
      engine: "unkernel",
      ports: 4,
    });

    const attachPromise = host.requestAndAttachPort();
    await new Promise((r) => setTimeout(r, 0));

    const req = sentToWorker[0] as Extract<
      VmSerialMainToWorkerMessage,
      { type: "serial-attach" }
    >;
    emitFromWorker({
      type: "serial-attach-result",
      requestId: req.requestId,
      ok: true,
      slot: 0,
      device: "/dev/ttyACM0",
    });
    await expect(attachPromise).resolves.toEqual({
      slot: 0,
      device: "/dev/ttyACM0",
      label: "USB 303a:1001",
    });

    // Duplicate selection returns alreadyAttached: true
    await expect(host.requestAndAttachPort()).resolves.toMatchObject({
      slot: 0,
      alreadyAttached: true,
    });

    // Cancel returns null
    serial.requestPort.mockRejectedValueOnce(
      Object.assign(new Error("No port selected."), { name: "NotFoundError" }),
    );
    await expect(host.requestAndAttachPort()).resolves.toBeNull();

    // Detach with forget invokes rawPort.forget()
    const detachPromise = host.detachSlot(0, { forget: true });
    const detachReq = sentToWorker[1] as Extract<
      VmSerialMainToWorkerMessage,
      { type: "serial-detach" }
    >;
    emitFromWorker({
      type: "serial-detach-result",
      requestId: detachReq.requestId,
      ok: true,
    });
    await detachPromise;
    expect(rawPort.forget).toHaveBeenCalledTimes(1);
    host.dispose();
  });

  it("proxies virtual serial backend RPC calls and disconnect notification", async () => {
    const host = new VmSerialHost({
      env: { isSecureContext: true, navigator: {}, document: {} },
    });
    const { port, sentToWorker, emitFromWorker } = createFakePort();
    host.attachMessagePort(port);

    let triggerLost: (() => void) | null = null;
    const virtualBackend: VmSerialBackendLike = {
      info: { label: "Virtual UART" },
      open: jest.fn(async () => {}),
      close: jest.fn(async () => {}),
      read: jest.fn(async () => new Uint8Array([0x4f, 0x4b])),
      write: jest.fn(async () => {}),
      setSignals: jest.fn(async () => {}),
      getSignals: jest.fn(async () => ({
        clearToSend: true,
        dataSetReady: true,
        dataCarrierDetect: false,
        ringIndicator: false,
      })),
      listen: (lost) => {
        triggerLost = lost;
        return () => {
          triggerLost = null;
        };
      },
    };

    const attachPromise = host.attachBackend(virtualBackend);
    const req = sentToWorker[0] as Extract<
      VmSerialMainToWorkerMessage,
      { type: "serial-attach" }
    >;
    emitFromWorker({
      type: "serial-attach-result",
      requestId: req.requestId,
      ok: true,
      slot: 1,
      device: "/dev/ttyACM1",
    });
    await attachPromise;

    emitFromWorker({
      type: "serial-call",
      callId: 10,
      backendId: req.backendId,
      op: "read",
      args: [],
    });
    await new Promise((r) => setTimeout(r, 0));

    const readReply = sentToWorker[1] as Extract<
      VmSerialMainToWorkerMessage,
      { type: "serial-call-result" }
    >;
    expect(readReply.ok).toBe(true);
    if (readReply.ok) {
      expect(Array.from(readReply.value as Uint8Array)).toEqual([0x4f, 0x4b]);
    }

    triggerLost!();
    expect(sentToWorker[2]).toEqual({
      type: "serial-backend-lost",
      backendId: req.backendId,
    });
    host.dispose();
  });
});

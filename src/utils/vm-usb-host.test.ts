// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { jest } from "@jest/globals";
import {
  VmUsbHost,
  buildVmUsbDeviceKey,
  formatVmUsbLabel,
  getWebUsbBlocker,
  isSameVmUsbDeviceKey,
  isWebUsbSupported,
  type VmUsbBackendLike,
  type VmUsbMainToWorkerMessage,
  type VmUsbWorkerToMainMessage,
  type WebUsbDeviceLike,
} from "./vm-usb-host.js";

function createFakePortPair() {
  const sentToWorker: VmUsbMainToWorkerMessage[] = [];
  const mainPort: any = {
    onmessage: null as ((ev: MessageEvent) => void) | null,
    postMessage: jest.fn((data: VmUsbMainToWorkerMessage) => {
      sentToWorker.push(data);
    }),
    start: jest.fn(),
    close: jest.fn(),
  };

  const emitFromWorker = (data: VmUsbWorkerToMainMessage) => {
    mainPort.onmessage?.({ data } as MessageEvent);
  };

  return { mainPort: mainPort as MessagePort, sentToWorker, emitFromWorker };
}

function createFakeWebUsbDevice(
  overrides: Partial<WebUsbDeviceLike> = {},
): WebUsbDeviceLike {
  const target = new EventTarget();
  return Object.assign(target, {
    vendorId: 0x0bda,
    productId: 0x2838,
    serialNumber: "SN1234",
    manufacturerName: "Realtek",
    productName: "RTL2838UHIDIR",
    deviceVersionMajor: 1,
    deviceVersionMinor: 0,
    deviceVersionSubminor: 0,
    opened: false,
    configuration: null,
    open: jest.fn(async () => {}),
    close: jest.fn(async () => {}),
    reset: jest.fn(async () => {}),
    selectConfiguration: jest.fn(async () => {}),
    claimInterface: jest.fn(async () => {}),
    releaseInterface: jest.fn(async () => {}),
    selectAlternateInterface: jest.fn(async () => {}),
    clearHalt: jest.fn(async () => {}),
    controlTransferIn: jest.fn(async () => ({
      status: "ok",
      data: new DataView(new Uint8Array([1, 2, 3]).buffer),
    })),
    controlTransferOut: jest.fn(async () => ({
      status: "ok",
      bytesWritten: 2,
    })),
    transferIn: jest.fn(async () => ({
      status: "ok",
      data: new DataView(new Uint8Array([9, 8]).buffer),
    })),
    transferOut: jest.fn(async () => ({
      status: "ok",
      bytesWritten: 2,
    })),
    isochronousTransferIn: jest.fn(async () => ({ packets: [] })),
    isochronousTransferOut: jest.fn(async () => ({ packets: [] })),
    forget: jest.fn(async () => {}),
    ...overrides,
  });
}

function createFakeUsbApi(devices: WebUsbDeviceLike[]) {
  const target = new EventTarget();
  return Object.assign(target, {
    requestDevice: jest.fn(async () => devices[0]!),
    getDevices: jest.fn(async () => devices),
  });
}

describe("vm-usb-host feature detection", () => {
  it("reports unsupported when navigator.usb is missing", () => {
    const env = { isSecureContext: true, navigator: {}, document: {} };
    expect(isWebUsbSupported(env)).toBe(false);
    expect(getWebUsbBlocker(env)).toMatch(/not supported/i);
  });

  it("reports unsupported in insecure contexts", () => {
    const usb = createFakeUsbApi([]);
    const env = { isSecureContext: false, navigator: { usb }, document: {} };
    expect(isWebUsbSupported(env)).toBe(false);
    expect(getWebUsbBlocker(env)).toMatch(/secure context/i);
  });

  it("reports unsupported when permissionsPolicy blocks usb", () => {
    const usb = createFakeUsbApi([]);
    const env = {
      isSecureContext: true,
      navigator: { usb },
      document: {
        permissionsPolicy: { allowsFeature: (f: string) => f !== "usb" },
      },
    };
    expect(isWebUsbSupported(env)).toBe(false);
    expect(getWebUsbBlocker(env)).toMatch(/permissions policy/i);
  });

  it("tolerates throwing permissionsPolicy probes", () => {
    const usb = createFakeUsbApi([]);
    const env = {
      isSecureContext: true,
      navigator: { usb },
      document: {
        permissionsPolicy: {
          allowsFeature: () => {
            throw new Error("boom");
          },
        },
      },
    };
    expect(isWebUsbSupported(env)).toBe(true);
    expect(getWebUsbBlocker(env)).toBeNull();
  });

  it("formats labels and matches unique device keys", () => {
    expect(
      formatVmUsbLabel({
        vendorId: 0x0bda,
        productId: 0x2838,
        productName: "RTL2838",
      }),
    ).toBe("USB 0bda:2838 RTL2838");

    const k1 = buildVmUsbDeviceKey(createFakeWebUsbDevice());
    const k2 = buildVmUsbDeviceKey(createFakeWebUsbDevice());
    const k3 = buildVmUsbDeviceKey(
      createFakeWebUsbDevice({ serialNumber: "OTHER" }),
    );
    expect(isSameVmUsbDeviceKey(k1, k2)).toBe(true);
    expect(isSameVmUsbDeviceKey(k1, k3)).toBe(false);
  });
});

describe("VmUsbHost", () => {
  it("never calls navigator.usb on construction or attachMessagePort", () => {
    const device = createFakeWebUsbDevice();
    const usb = createFakeUsbApi([device]);
    const host = new VmUsbHost({
      env: { isSecureContext: true, navigator: { usb }, document: {} },
    });
    const { mainPort } = createFakePortPair();

    host.attachMessagePort(mainPort, {
      connectionId: "c1",
      engine: "unkernel",
      ports: 4,
    });

    expect(usb.requestDevice).not.toHaveBeenCalled();
    expect(usb.getDevices).not.toHaveBeenCalled();
    expect(host.connected.get()).toBe(true);
    expect(host.portsCount.get()).toBe(4);
    host.dispose();
  });

  it("attaches device on worker fast path when key is unique and handles duplicate clicks", async () => {
    const device = createFakeWebUsbDevice();
    const usb = createFakeUsbApi([device]);
    const host = new VmUsbHost({
      env: { isSecureContext: true, navigator: { usb }, document: {} },
    });
    const { mainPort, sentToWorker, emitFromWorker } = createFakePortPair();
    host.attachMessagePort(mainPort, {
      connectionId: "c1",
      engine: "unkernel",
      ports: 4,
    });

    const attachPromise = host.requestAndAttachDevice();
    await new Promise((r) => setTimeout(r, 0));

    expect(sentToWorker).toHaveLength(1);
    const req = sentToWorker[0] as Extract<
      VmUsbMainToWorkerMessage,
      { type: "usb-attach" }
    >;
    expect(req.type).toBe("usb-attach");
    expect(req.workerKey).toBeDefined();

    emitFromWorker({
      type: "usb-attach-result",
      requestId: req.requestId,
      ok: true,
      slot: 0,
      runs: "worker",
    });

    const res = await attachPromise;
    expect(res).toEqual({
      slot: 0,
      label: "USB 0bda:2838 RTL2838UHIDIR",
      runs: "worker",
    });
    // Worker opened it directly; main thread must not call device.open()
    expect(device.open).not.toHaveBeenCalled();

    // Selecting the same device again returns alreadyAttached: true
    const dup = await host.requestAndAttachDevice();
    expect(dup?.alreadyAttached).toBe(true);
    expect(sentToWorker).toHaveLength(1);

    // Detaching with forget invokes device.forget()
    const detachPromise = host.detachSlot(0, { forget: true });
    const detachReq = sentToWorker[1] as Extract<
      VmUsbMainToWorkerMessage,
      { type: "usb-detach" }
    >;
    emitFromWorker({
      type: "usb-detach-result",
      requestId: detachReq.requestId,
      ok: true,
    });
    await detachPromise;
    expect(device.forget).toHaveBeenCalledTimes(1);
    host.dispose();
  });

  it("returns null silently when user cancels the chooser (NotFoundError)", async () => {
    const usb = createFakeUsbApi([]);
    usb.requestDevice.mockRejectedValueOnce(
      Object.assign(new Error("No device selected."), {
        name: "NotFoundError",
      }),
    );
    const host = new VmUsbHost({
      env: { isSecureContext: true, navigator: { usb }, document: {} },
    });
    const { mainPort } = createFakePortPair();
    host.attachMessagePort(mainPort);

    await expect(host.requestAndAttachDevice()).resolves.toBeNull();
    expect(host.lastError.get()).toBeNull();
    host.dispose();
  });

  it("proxies custom/virtual backends over MessagePort RPC and notifies disconnect", async () => {
    const host = new VmUsbHost({
      env: { isSecureContext: true, navigator: {}, document: {} },
    });
    const { mainPort, sentToWorker, emitFromWorker } = createFakePortPair();
    host.attachMessagePort(mainPort);

    let triggerLost: (() => void) | null = null;
    const virtualBackend: VmUsbBackendLike = {
      info: { vendorId: 0x1209, productId: 0x0001, productName: "Virtual" },
      open: jest.fn(async () => {}),
      close: jest.fn(async () => {}),
      reset: jest.fn(async () => {}),
      selectConfiguration: jest.fn(async () => {}),
      claimInterface: jest.fn(async () => {}),
      releaseInterface: jest.fn(async () => {}),
      selectAlternateInterface: jest.fn(async () => {}),
      clearHalt: jest.fn(async () => {}),
      controlTransferIn: jest.fn(async () => ({
        status: "ok" as const,
        data: new Uint8Array([0x12, 0x01]),
      })),
      controlTransferOut: jest.fn(async () => ({
        status: "ok" as const,
        bytesWritten: 0,
      })),
      transferIn: jest.fn(async () => ({
        status: "ok" as const,
        data: new Uint8Array([0xaa, 0xbb]),
      })),
      transferOut: jest.fn(async (_ep, data) => ({
        status: "ok" as const,
        bytesWritten: data.byteLength,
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
      VmUsbMainToWorkerMessage,
      { type: "usb-attach" }
    >;
    emitFromWorker({
      type: "usb-attach-result",
      requestId: req.requestId,
      ok: true,
      slot: 1,
      runs: "owner",
    });
    const attached = await attachPromise;
    expect(attached).toEqual({
      slot: 1,
      label: "USB 1209:0001 Virtual",
      runs: "owner",
    });

    // Worker invokes transferIn via RPC
    emitFromWorker({
      type: "usb-call",
      callId: 42,
      backendId: req.backendId,
      op: "transferIn",
      args: [1, 64],
    });
    await new Promise((r) => setTimeout(r, 0));

    const reply = sentToWorker[1] as Extract<
      VmUsbMainToWorkerMessage,
      { type: "usb-call-result" }
    >;
    expect(reply.type).toBe("usb-call-result");
    expect(reply.callId).toBe(42);
    expect(reply.ok).toBe(true);
    if (reply.ok) {
      const val = reply.value as { status: string; data: Uint8Array };
      expect(val.status).toBe("ok");
      expect(Array.from(val.data)).toEqual([0xaa, 0xbb]);
    }

    // Disconnect triggers usb-backend-lost
    triggerLost!();
    const lostMsg = sentToWorker[2] as Extract<
      VmUsbMainToWorkerMessage,
      { type: "usb-backend-lost" }
    >;
    expect(lostMsg.type).toBe("usb-backend-lost");
    expect(lostMsg.backendId).toBe(req.backendId);

    host.dispose();
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { jest } from "@jest/globals";
import { VmUsbHost } from "../../../utils/vm-usb-host.js";
import {
  disposeActiveVmUsbConnection,
  handleOrchestratorUsbConnection,
} from "./handle-orchestrator-usb-connection.js";

describe("handleOrchestratorUsbConnection", () => {
  it("returns null when payload has no port", () => {
    const host = new VmUsbHost();
    expect(handleOrchestratorUsbConnection(null, host)).toBeNull();
    expect(handleOrchestratorUsbConnection({}, host)).toBeNull();
    expect(host.connected.get()).toBe(false);
  });

  it("drops and closes incoming MessagePort when WebUSB is unsupported", () => {
    const host = new VmUsbHost({
      env: { isSecureContext: true, navigator: {}, document: {} },
    });
    const port: any = {
      onmessage: null,
      postMessage: jest.fn(),
      start: jest.fn(),
      close: jest.fn(),
    };

    const result = handleOrchestratorUsbConnection(
      {
        connectionId: "unkernel-usb-unsupported",
        engine: "unkernel",
        ports: 4,
        port,
      },
      host,
    );

    expect(result).toBeNull();
    expect(host.connected.get()).toBe(false);
    expect(port.start).not.toHaveBeenCalled();
    expect(port.close).toHaveBeenCalledTimes(1);
  });

  it("drops and closes incoming MessagePort in insecure contexts", () => {
    const host = new VmUsbHost({
      env: {
        isSecureContext: false,
        navigator: {
          usb: { requestDevice: jest.fn(), getDevices: jest.fn() },
        },
        document: {},
      },
    });
    const port: any = {
      onmessage: null,
      postMessage: jest.fn(),
      start: jest.fn(),
      close: jest.fn(),
    };

    const result = handleOrchestratorUsbConnection(
      {
        connectionId: "unkernel-usb-insecure",
        engine: "unkernel",
        ports: 4,
        port,
      },
      host,
    );

    expect(result).toBeNull();
    expect(host.connected.get()).toBe(false);
    expect(port.start).not.toHaveBeenCalled();
    expect(port.close).toHaveBeenCalledTimes(1);
  });

  it("attaches and disposes the incoming MessagePort on VmUsbHost", () => {
    const host = new VmUsbHost({
      env: {
        isSecureContext: true,
        navigator: {
          usb: { requestDevice: jest.fn(), getDevices: jest.fn() },
        },
        document: {},
      },
    });
    const port: any = {
      onmessage: null,
      postMessage: jest.fn(),
      start: jest.fn(),
      close: jest.fn(),
    };

    const result = handleOrchestratorUsbConnection(
      {
        connectionId: "unkernel-usb-1",
        engine: "unkernel",
        ports: 4,
        port,
      },
      host,
    );

    expect(result).toBe(host);
    expect(host.connected.get()).toBe(true);
    expect(host.portsCount.get()).toBe(4);
    expect(port.start).toHaveBeenCalledTimes(1);

    disposeActiveVmUsbConnection(host);
    expect(host.connected.get()).toBe(false);
    expect(port.close).toHaveBeenCalledTimes(1);
  });
});

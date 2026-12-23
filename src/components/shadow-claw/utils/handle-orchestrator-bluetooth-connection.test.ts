// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { jest } from "@jest/globals";
import { VmBluetoothHost } from "../../../utils/vm-bluetooth-host.js";
import {
  disposeActiveVmBluetoothConnection,
  handleOrchestratorBluetoothConnection,
} from "./handle-orchestrator-bluetooth-connection.js";

describe("handleOrchestratorBluetoothConnection", () => {
  it("returns null when payload has no port", () => {
    const host = new VmBluetoothHost();
    expect(handleOrchestratorBluetoothConnection(null, host)).toBeNull();
    expect(handleOrchestratorBluetoothConnection({}, host)).toBeNull();
    expect(host.connected.get()).toBe(false);
  });

  it("drops and closes incoming MessagePort when Web Bluetooth is unsupported", () => {
    const host = new VmBluetoothHost({
      env: { isSecureContext: true, navigator: {}, document: {} },
    });
    const port: any = {
      onmessage: null,
      postMessage: jest.fn(),
      start: jest.fn(),
      close: jest.fn(),
    };

    const result = handleOrchestratorBluetoothConnection(
      {
        connectionId: "unkernel-bt-unsupported",
        engine: "unkernel",
        address: "AA:BB:CC:DD:EE:01",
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
    const host = new VmBluetoothHost({
      env: {
        isSecureContext: false,
        navigator: {
          bluetooth: { requestDevice: jest.fn() },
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

    const result = handleOrchestratorBluetoothConnection(
      {
        connectionId: "unkernel-bt-insecure",
        engine: "unkernel",
        address: "AA:BB:CC:DD:EE:01",
        port,
      },
      host,
    );

    expect(result).toBeNull();
    expect(host.connected.get()).toBe(false);
    expect(port.start).not.toHaveBeenCalled();
    expect(port.close).toHaveBeenCalledTimes(1);
  });

  it("attaches and disposes the incoming MessagePort on VmBluetoothHost", () => {
    const host = new VmBluetoothHost({
      env: {
        isSecureContext: true,
        navigator: {
          bluetooth: { requestDevice: jest.fn() },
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

    const result = handleOrchestratorBluetoothConnection(
      {
        connectionId: "unkernel-bt-1",
        engine: "unkernel",
        address: "AA:BB:CC:DD:EE:01",
        port,
      },
      host,
    );

    expect(result).toBe(host);
    expect(host.connected.get()).toBe(true);
    expect(host.address.get()).toBe("AA:BB:CC:DD:EE:01");
    expect(port.start).toHaveBeenCalledTimes(1);

    disposeActiveVmBluetoothConnection(host);
    expect(host.connected.get()).toBe(false);
    expect(port.close).toHaveBeenCalledTimes(1);
  });
});

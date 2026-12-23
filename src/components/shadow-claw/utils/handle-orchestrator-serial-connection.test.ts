// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 ShadowClaw contributors

import { jest } from "@jest/globals";
import { VmSerialHost } from "../../../utils/vm-serial-host.js";
import {
  disposeActiveVmSerialConnection,
  handleOrchestratorSerialConnection,
} from "./handle-orchestrator-serial-connection.js";

describe("handleOrchestratorSerialConnection", () => {
  it("returns null when payload has no port", () => {
    const host = new VmSerialHost();
    expect(handleOrchestratorSerialConnection(null, host)).toBeNull();
    expect(handleOrchestratorSerialConnection({}, host)).toBeNull();
    expect(host.connected.get()).toBe(false);
  });

  it("drops and closes incoming MessagePort when Web Serial is unsupported", () => {
    const host = new VmSerialHost({
      env: { isSecureContext: true, navigator: {}, document: {} },
    });
    const port: any = {
      onmessage: null,
      postMessage: jest.fn(),
      start: jest.fn(),
      close: jest.fn(),
    };

    const result = handleOrchestratorSerialConnection(
      {
        connectionId: "unkernel-serial-unsupported",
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
    const host = new VmSerialHost({
      env: {
        isSecureContext: false,
        navigator: {
          serial: { requestPort: jest.fn() },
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

    const result = handleOrchestratorSerialConnection(
      {
        connectionId: "unkernel-serial-insecure",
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

  it("attaches and disposes the incoming MessagePort on VmSerialHost", () => {
    const host = new VmSerialHost({
      env: {
        isSecureContext: true,
        navigator: {
          serial: { requestPort: jest.fn() },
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

    const result = handleOrchestratorSerialConnection(
      {
        connectionId: "unkernel-serial-1",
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

    disposeActiveVmSerialConnection(host);
    expect(host.connected.get()).toBe(false);
    expect(port.close).toHaveBeenCalledTimes(1);
  });
});

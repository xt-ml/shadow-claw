import { jest } from "@jest/globals";
import { EventEmitter } from "node:events";

describe("attachPeerServer", () => {
  it("attaches ExpressPeerServer and listens to connection and disconnect events", async () => {
    const mockPeerServer: any = new EventEmitter();
    const expressPeerServerMock = jest.fn(() => mockPeerServer);

    jest.unstable_mockModule("peer", () => ({
      ExpressPeerServer: expressPeerServerMock,
    }));

    const { attachPeerServer } = await import("./peer.js");

    const mockHttpServer: any = {};
    const mockApp: any = {
      use: jest.fn(),
    };

    const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});

    try {
      attachPeerServer(mockHttpServer, mockApp);

      expect(expressPeerServerMock).toHaveBeenCalledWith(mockHttpServer, {
        path: "/",
        allow_discovery: false,
        createWebSocketServer: expect.any(Function),
      });
      expect(mockApp.use).toHaveBeenCalledWith(mockPeerServer);

      const mockClient = { getId: () => "peer-client-123" };
      mockPeerServer.emit("connection", mockClient);
      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining("PeerJS: client connected — peer-client-123"),
      );

      mockPeerServer.emit("disconnect", mockClient);
      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          "PeerJS: client disconnected — peer-client-123",
        ),
      );
    } finally {
      logSpy.mockRestore();
    }
  });

  it("creates a noServer WebSocketServer that ignores non-/peerjs upgrades and cleans up on close", async () => {
    jest.resetModules();
    const mockPeerServer: any = new EventEmitter();
    const expressPeerServerMock = jest.fn(() => mockPeerServer);

    jest.unstable_mockModule("peer", () => ({
      ExpressPeerServer: expressPeerServerMock,
    }));

    const { attachPeerServer } = await import("./peer.js");

    const httpServer: any = new EventEmitter();
    const mockApp: any = {
      use: jest.fn(),
    };

    attachPeerServer(httpServer, mockApp);

    const passedOptions = (expressPeerServerMock.mock.calls[0] as any)?.[1];
    expect(typeof passedOptions?.createWebSocketServer).toBe("function");

    const wss = passedOptions.createWebSocketServer({
      path: "/peerjs",
      server: httpServer,
    });

    expect(wss.options.noServer).toBe(true);
    expect(wss.options.path).toBe("/peerjs");

    const handleUpgradeSpy = jest
      .spyOn(wss, "handleUpgrade")
      .mockImplementation((req: any, socket: any, head: any, cb: any) => {
        cb({ fakeWs: true, req, socket, head });
      });
    const connectionSpy = jest.fn();
    wss.on("connection", connectionSpy);

    const untouchedSocket: any = {
      write: jest.fn(),
      end: jest.fn(),
      destroy: jest.fn(),
    };

    // Non-matching path is ignored completely without touching socket
    httpServer.emit(
      "upgrade",
      { url: "/ws/wisp" },
      untouchedSocket,
      Buffer.alloc(0),
    );
    httpServer.emit("upgrade", {}, untouchedSocket, Buffer.alloc(0));

    expect(handleUpgradeSpy).not.toHaveBeenCalled();
    expect(untouchedSocket.write).not.toHaveBeenCalled();
    expect(untouchedSocket.end).not.toHaveBeenCalled();
    expect(untouchedSocket.destroy).not.toHaveBeenCalled();
    expect(connectionSpy).not.toHaveBeenCalled();

    // Matching /peerjs path is upgraded and emits connection
    const matchingReq = { url: "/peerjs?key=peerjs&id=p1&token=t1" };
    const matchingSocket: any = {
      write: jest.fn(),
      end: jest.fn(),
      destroy: jest.fn(),
    };
    const matchingHead = Buffer.from("head");

    httpServer.emit("upgrade", matchingReq, matchingSocket, matchingHead);

    expect(handleUpgradeSpy).toHaveBeenCalledTimes(1);
    expect(handleUpgradeSpy).toHaveBeenCalledWith(
      matchingReq,
      matchingSocket,
      matchingHead,
      expect.any(Function),
    );
    expect(connectionSpy).toHaveBeenCalledTimes(1);

    // Emitting close removes the upgrade listener and closes wss
    const wssCloseSpy = jest.spyOn(wss, "close");
    expect(httpServer.listenerCount("upgrade")).toBe(1);

    httpServer.emit("close");

    expect(httpServer.listenerCount("upgrade")).toBe(0);
    expect(wssCloseSpy).toHaveBeenCalledTimes(1);
  });
});

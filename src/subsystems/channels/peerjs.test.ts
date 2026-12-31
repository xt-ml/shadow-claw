import { jest } from "@jest/globals";

// ---------------------------------------------------------------------------
// Minimal PeerJS mocks
// ---------------------------------------------------------------------------

type EventHandler = (...args: any[]) => void;

class MockDataConnection {
  open = true;
  peer: string;
  remotePeerId: string;
  _chunkedData: Record<string, any> = {};

  send = jest.fn();
  private handlers: Map<string, EventHandler[]> = new Map();

  constructor(remotePeerId: string) {
    this.remotePeerId = remotePeerId;
    this.peer = remotePeerId;
  }

  _handleChunk(data: any) {
    const id = data.__peerData;
    const chunkInfo = this._chunkedData[id] || { count: 0, total: data.total };
    chunkInfo.count++;
    this._chunkedData[id] = chunkInfo;
  }

  close() {
    this.emit("close");
  }

  emit(event: string, ...args: any[]) {
    (this.handlers.get(event) || []).forEach((h) => h(...args));
  }

  on(event: string, handler: EventHandler) {
    const list = this.handlers.get(event) || [];
    list.push(handler);
    this.handlers.set(event, list);

    return this;
  }
}

class MockPeer {
  destroyed = false;
  disconnected = false;
  open = true;
  id: string;
  reconnect = jest.fn(() => {
    this.disconnected = false;
    this.open = true;
    this.emit("open", this.id);
  });
  private handlers: Map<string, EventHandler[]> = new Map();

  constructor(id: string, _opts?: unknown) {
    this.id = id;
    this.open = true;
    setTimeout(() => this.emit("open", id), 0);
  }

  connect(remotePeerId: string): MockDataConnection {
    const conn = new MockDataConnection(remotePeerId);
    setTimeout(() => conn.emit("open"), 0);

    return conn;
  }

  destroy() {
    this.destroyed = true;
    this.open = false;
    this.emit("disconnected");
  }

  emit(event: string, ...args: any[]) {
    (this.handlers.get(event) || []).forEach((h) => h(...args));
  }

  on(event: string, handler: EventHandler) {
    const list = this.handlers.get(event) || [];
    list.push(handler);
    this.handlers.set(event, list);

    return this;
  }
}

let lastPeerInstance: MockPeer | null = null;

jest.unstable_mockModule("peerjs", () => ({
  Peer: jest.fn<any>().mockImplementation((id: string, opts?: unknown) => {
    lastPeerInstance = new MockPeer(id, opts);

    return lastPeerInstance;
  }),
}));

jest.unstable_mockModule("../../db/db.js", () => ({
  getDb: jest.fn(async () => ({})),
}));

jest.unstable_mockModule("../../storage/read-group-file-bytes.js", () => ({
  readGroupFileBytes: jest.fn(async () => new Uint8Array([1, 2, 3])),
}));

jest.unstable_mockModule("../../storage/write-group-file-bytes.js", () => ({
  writeGroupFileBytes: jest.fn(async () => {}),
}));

jest.unstable_mockModule("../../utils/utils.js", () => ({
  computeSha256: jest.fn(async () => "mock-hash"),
}));

const { PeerJsChannel, transferProgressSignal } = await import("./peerjs.js");
const { writeGroupFileBytes } =
  (await import("../../storage/write-group-file-bytes.js")) as any;

function flushMicrotasks(): Promise<void> {
  return new Promise((r) => setTimeout(r, 10));
}

describe("PeerJsChannel", () => {
  beforeEach(() => {
    lastPeerInstance = null;
    jest.clearAllMocks();
  });

  describe("configure()", () => {
    it("stores myPeerId and trustedPeerIds", () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", ["trusted-1", "trusted-2"]);
      expect(ch.myPeerId).toBe("my-id");
      expect(ch.trustedPeerIds).toEqual(new Set(["trusted-1", "trusted-2"]));
    });

    it("trims peer IDs and filters empties", () => {
      const ch = new PeerJsChannel();
      ch.configure("  my-id  ", ["  a  ", "", "  b  "]);
      expect(ch.myPeerId).toBe("my-id");
      expect(ch.trustedPeerIds).toEqual(new Set(["a", "b"]));
    });

    it("accepts empty trustedPeerIds (allow-all mode)", () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      expect(ch.trustedPeerIds.size).toBe(0);
    });
  });

  describe("start() / stop()", () => {
    it("creates a Peer on start", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();
      await new Promise((r) => setTimeout(r, 0));
      expect(lastPeerInstance).not.toBeNull();
    });

    it("does not create a second Peer when already running", async () => {
      const { Peer } = await import("peerjs");
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();
      await new Promise((r) => setTimeout(r, 0));
      ch.start();
      await new Promise((r) => setTimeout(r, 0));
      expect(Peer).toHaveBeenCalledTimes(1);
    });

    it("does not start without configure being called first", async () => {
      const { Peer } = await import("peerjs");
      const ch = new PeerJsChannel();
      ch.start();
      await new Promise((r) => setTimeout(r, 0));
      expect(Peer).not.toHaveBeenCalled();
    });

    it("stops and clears state", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();
      await new Promise((r) => setTimeout(r, 0));
      ch.stop();
      expect(lastPeerInstance?.destroyed).toBe(true);
      expect(ch.running).toBe(false);
    });
  });

  describe("onMessage() and typing callbacks", () => {
    it("stores the message callback and fires on chat message", async () => {
      const ch = new PeerJsChannel();
      const cb = jest.fn();
      ch.onMessage(cb);
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      incomingConn.emit("data", { type: "chat", text: "hello" });

      expect(cb).toHaveBeenCalledWith(
        expect.objectContaining({
          groupId: "peer:remote-peer",
          sender: "remote-peer",
          content: "hello",
          channel: "peerjs",
        }),
      );
    });

    it("fires onTyping callback when typing event received", async () => {
      const ch = new PeerJsChannel();
      const typingCb = jest.fn();
      ch.onTyping(typingCb);
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      incomingConn.emit("data", { type: "typing", typing: true });

      expect(typingCb).toHaveBeenCalledWith("peer:remote-peer", true);
    });

    it("rejects messages from untrusted peers when trustedPeerIds is set", async () => {
      const ch = new PeerJsChannel();
      const cb = jest.fn();
      ch.onMessage(cb);
      ch.configure("my-id", ["trusted-peer"]);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("unknown-peer");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");
      incomingConn.emit("data", { type: "chat", text: "hello" });

      expect(cb).not.toHaveBeenCalled();
    });

    it("accepts messages from any peer when trustedPeerIds is empty", async () => {
      const ch = new PeerJsChannel();
      const cb = jest.fn();
      ch.onMessage(cb);
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("anyone");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");
      incomingConn.emit("data", { type: "chat", text: "hi" });

      expect(cb).toHaveBeenCalledWith(
        expect.objectContaining({ groupId: "peer:anyone", content: "hi" }),
      );
    });
  });

  describe("send() and setTyping()", () => {
    it("sends a chat message over an open connection", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      await ch.send("peer:remote-peer", "hello world");

      const calls = (incomingConn.send as jest.Mock).mock.calls;
      const sendMsgCall = calls.find(
        (c: any[]) => c[0]?.method === "SendMessage",
      );
      expect(sendMsgCall).toBeDefined();
      const envelope = sendMsgCall![0] as any;
      expect(envelope.jsonrpc).toBe("2.0");
      expect(envelope.method).toBe("SendMessage");
      expect(envelope.params.message.role).toBe("ROLE_AGENT");
      expect(envelope.params.message.parts).toEqual([
        { kind: "text", text: "hello world" },
      ]);
    });

    it("sends a chat message with attachments", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      await ch.send("peer:remote-peer", "check this file", [
        {
          path: "images/test.png",
          mimeType: "image/png",
          size: 3,
        } as any,
      ]);

      const calls = (incomingConn.send as jest.Mock).mock.calls;
      const sendMsgCall = calls.find(
        (c: any[]) => c[0]?.method === "SendMessage",
      );
      expect(sendMsgCall).toBeDefined();
      expect(
        (sendMsgCall![0] as any).params.message.parts.some(
          (p: any) => p.kind === "file",
        ),
      ).toBe(true);
    });

    it("sends typing notifications", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      ch.setTyping("peer:remote-peer", true);
      expect(incomingConn.send).toHaveBeenCalledWith(
        expect.objectContaining({ type: "typing", typing: true }),
      );

      ch.setTyping("peer:remote-peer", false);
      expect(incomingConn.send).toHaveBeenCalledWith(
        expect.objectContaining({ type: "typing", typing: false }),
      );
    });
  });

  describe("A2A JSON-RPC request handling", () => {
    it("responds to GetAgentCard request", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      incomingConn.emit("data", {
        jsonrpc: "2.0",
        id: "req-1",
        method: "GetAgentCard",
      });

      expect(incomingConn.send).toHaveBeenCalledWith(
        expect.objectContaining({
          jsonrpc: "2.0",
          id: "req-1",
          result: expect.objectContaining({
            name: "my-id",
          }),
        }),
      );
    });

    it("responds to unknown method with METHOD_NOT_FOUND", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      incomingConn.emit("data", {
        jsonrpc: "2.0",
        id: "req-unknown",
        method: "NonExistentMethod",
      });

      expect(incomingConn.send).toHaveBeenCalledWith(
        expect.objectContaining({
          jsonrpc: "2.0",
          id: "req-unknown",
          error: expect.objectContaining({
            code: -32601,
          }),
        }),
      );
    });
  });

  describe("isConfigured()", () => {
    it("returns false before configure", () => {
      const ch = new PeerJsChannel();
      expect(ch.isConfigured()).toBe(false);
    });

    it("returns true after configure with a peer id", () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      expect(ch.isConfigured()).toBe(true);
    });
  });

  describe("A2UI & room notification methods", () => {
    it("sends A2UI surface envelopes and A2UI actions", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      // 1. sendA2UI
      await ch.sendA2UI("peer:remote-peer", {
        surfaces: { main: { type: "text", content: "Hello A2UI" } },
      } as any);

      expect(incomingConn.send).toHaveBeenCalledWith(
        expect.objectContaining({
          jsonrpc: "2.0",
          method: "message/send",
          params: expect.objectContaining({
            message: expect.objectContaining({
              role: "agent",
              parts: [
                expect.objectContaining({
                  kind: "data",
                  metadata: { mimeType: "application/a2ui+json" },
                }),
              ],
            }),
          }),
        }),
      );

      // 2. sendA2UIAction
      await ch.sendA2UIAction("peer:remote-peer", {
        surfaceId: "main",
        action: "submit",
        payload: { text: "Clicked" },
      } as any);

      expect(incomingConn.send).toHaveBeenCalledWith(
        expect.objectContaining({
          jsonrpc: "2.0",
          method: "message/send",
          params: expect.objectContaining({
            message: expect.objectContaining({
              role: "user",
              parts: [
                expect.objectContaining({
                  kind: "data",
                  metadata: { mimeType: "application/a2ui+json" },
                }),
              ],
            }),
          }),
        }),
      );
    });

    it("sends room notifications and dispatches to handler", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      // 1. sendRoomNotification
      const sent = ch.sendRoomNotification("remote-peer", {
        jsonrpc: "2.0",
        method: "room/join",
        params: { roomId: "room-123" },
      });
      expect(sent).toBe(true);
      expect(incomingConn.send).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "room/join",
        }),
      );

      // 2. setRoomNotificationHandler & receive notification
      const roomHandler = jest.fn();
      ch.setRoomNotificationHandler(roomHandler);

      incomingConn.emit("data", {
        jsonrpc: "2.0",
        method: "room/message",
        params: { text: "Hello Room" },
      });

      expect(roomHandler).toHaveBeenCalledWith("remote-peer", "room/message", {
        text: "Hello Room",
      });
    });

    it("manages task lifecycle and notifies onTaskComplete", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      const onComplete = jest.fn();
      ch.onTaskComplete(onComplete);

      // Verify task manager creation
      const tm = ch.getTaskManager("remote-peer");
      expect(tm).toBeDefined();

      // Emit terminal task status update from remote peer
      incomingConn.emit("data", {
        jsonrpc: "2.0",
        method: "tasks/statusUpdate",
        params: {
          taskId: "t-1",
          contextId: "c-1",
          status: {
            state: "TASK_STATE_COMPLETED",
          },
        },
      });

      expect(onComplete).toHaveBeenCalledWith("peer:remote-peer");
    });

    it("tracks peer connection status with isPeerConnected", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      expect(ch.isPeerConnected("remote-peer")).toBe(false);

      const incomingConn = new MockDataConnection("remote-peer");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      expect(ch.isPeerConnected("remote-peer")).toBe(true);

      ch.stop();
      expect(ch.isPeerConnected("remote-peer")).toBe(false);
    });

    it("processes inbound A2A envelopes with file attachments and remapping", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      const messageCallback = jest.fn();
      ch.onMessage(messageCallback);

      // Inbound A2A envelope with text and file part
      incomingConn.emit("data", {
        jsonrpc: "2.0",
        method: "message/send",
        params: {
          message: {
            role: "user",
            parts: [
              { kind: "text", text: "Here is the report [doc](doc.pdf)" },
              {
                kind: "file",
                name: "doc.pdf",
                mimeType: "application/pdf",
                size: 1024,
              },
            ],
          },
        },
      });

      expect(messageCallback).toHaveBeenCalledWith(
        expect.objectContaining({
          groupId: "peer:remote-peer",
          sender: "remote-peer",
          content: "Here is the report [doc](doc.pdf)",
          attachments: [
            expect.objectContaining({
              fileName: "doc.pdf",
              mimeType: "application/pdf",
              size: 1024,
            }),
          ],
        }),
      );
    });

    it("completes active task when present and returns false when absent", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      expect(ch.completeActiveTask("peer:remote-peer")).toBe(false);

      const tm = ch.getTaskManager("remote-peer");
      expect(ch.completeActiveTask("peer:remote-peer")).toBe(false);

      // Create a task
      tm.handleSendMessage({
        message: {
          messageId: "msg-123",
          role: "user" as any,
          parts: [{ text: "do task" }],
        },
      });

      expect(ch.completeActiveTask("peer:remote-peer")).toBe(true);
    });

    it("handles connectPeer, setTyping, and room notifications", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      ch.connectPeer("remote-peer-2");
      expect(ch.isPeerConnected("remote-peer-2")).toBe(true);

      ch.setTyping("peer:remote-peer-2", true);
      const conn = (ch as any).connections.get("remote-peer-2");
      expect(conn.send).toHaveBeenCalledWith({ type: "typing", typing: true });

      // sendRoomNotification with open connection
      const sent = ch.sendRoomNotification("remote-peer-2", {
        jsonrpc: "2.0",
        method: "room/custom",
        params: { ok: true },
      });
      expect(sent).toBe(true);

      // sendRoomNotification when connection opens later
      const freshConn = new MockDataConnection("remote-peer-3");
      freshConn.open = false;
      (lastPeerInstance as any).connect = jest.fn(() => freshConn);

      const queued = ch.sendRoomNotification("remote-peer-3", {
        jsonrpc: "2.0",
        method: "room/queued",
        params: {},
      });
      expect(queued).toBe(true);

      freshConn.open = true;
      freshConn.emit("open");
      await flushMicrotasks();
      expect(freshConn.send).toHaveBeenCalledWith({
        jsonrpc: "2.0",
        method: "room/queued",
        params: {},
      });
    });

    it("tracks peerjs-dc-handle-chunk event on globalThis", async () => {
      new PeerJsChannel();
      const customEvent = new CustomEvent("peerjs-dc-handle-chunk", {
        detail: {
          chunkInfo: { count: 1, total: 3 },
        },
      });
      globalThis.dispatchEvent(customEvent);

      const { transferProgressSignal } = await import("./peerjs.js");
      expect(transferProgressSignal.get()).toEqual({
        count: 2,
        total: 3,
        direction: "receive",
      });
    });

    it("intercepts _handleChunk on incoming DataConnection and updates transferProgressSignal", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-chunk-peer");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      const { transferProgressSignal } = await import("./peerjs.js");
      transferProgressSignal.set(null);

      // Simulate first chunk arriving
      incomingConn._handleChunk({
        __peerData: 42,
        n: 0,
        total: 5,
        data: new Uint8Array([1, 2, 3]),
      });

      expect(transferProgressSignal.get()).toEqual({
        count: 1,
        total: 5,
        direction: "receive",
      });

      // Simulate second chunk arriving
      incomingConn._handleChunk({
        __peerData: 42,
        n: 1,
        total: 5,
        data: new Uint8Array([4, 5, 6]),
      });

      expect(transferProgressSignal.get()).toEqual({
        count: 2,
        total: 5,
        direction: "receive",
      });
    });

    it("sends file attachments and markdown links over DataConnection", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer-files");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      await ch.send("peer:remote-peer-files", "See [notes](notes.txt)", [
        { path: "image.png", mimeType: "image/png" } as any,
      ]);

      expect(incomingConn.send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "__file_header",
          name: "image.png",
          mimeType: "image/png",
        }),
      );
    });

    it("chunks outbound file attachments into __file_header and __file_chunk frames", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer-files");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      await ch.send("peer:remote-peer-files", "See [notes](notes.txt)", [
        { path: "image.png", mimeType: "image/png" } as any,
      ]);

      // Verify header contains totalChunks
      expect(incomingConn.send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "__file_header",
          name: "image.png",
          mimeType: "image/png",
          totalChunks: expect.any(Number),
        }),
      );

      // Verify chunk frame was sent
      expect(incomingConn.send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "__file_chunk",
          name: "image.png",
          index: 0,
          totalChunks: expect.any(Number),
          data: expect.any(ArrayBuffer),
        }),
      );
    });

    it("reassembles inbound __file_chunk frames and writes complete file to DB", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer-chunk-sender");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      transferProgressSignal.set(null);

      // Inbound header
      incomingConn.emit("data", {
        type: "__file_header",
        id: "tx-1",
        name: "test.bin",
        mimeType: "application/octet-stream",
        size: 6,
        totalChunks: 2,
        chunkSize: 3,
      });

      // Inbound chunk 0
      incomingConn.emit("data", {
        type: "__file_chunk",
        id: "tx-1",
        name: "test.bin",
        index: 0,
        totalChunks: 2,
        data: new Uint8Array([10, 20, 30]).buffer,
      });

      expect(transferProgressSignal.get()).toEqual({
        count: 1,
        total: 2,
        direction: "receive",
      });
      expect(writeGroupFileBytes).not.toHaveBeenCalled();

      // Inbound chunk 1
      incomingConn.emit("data", {
        type: "__file_chunk",
        id: "tx-1",
        name: "test.bin",
        index: 1,
        totalChunks: 2,
        data: new Uint8Array([40, 50, 60]).buffer,
      });

      expect(transferProgressSignal.get()).toEqual({
        count: 2,
        total: 2,
        direction: "receive",
      });

      await flushMicrotasks();

      expect(writeGroupFileBytes).toHaveBeenCalledWith(
        expect.anything(),
        "peer:remote-peer-chunk-sender",
        "test.bin",
        new Uint8Array([10, 20, 30, 40, 50, 60]),
      );
    });

    it("reassembles out-of-order __file_chunk frames correctly", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer-ooo");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      incomingConn.emit("data", {
        type: "__file_header",
        id: "tx-ooo",
        name: "ooo.bin",
        mimeType: "application/octet-stream",
        size: 9,
        totalChunks: 3,
        chunkSize: 3,
      });

      // Send chunk index 2 first
      incomingConn.emit("data", {
        type: "__file_chunk",
        id: "tx-ooo",
        name: "ooo.bin",
        index: 2,
        totalChunks: 3,
        data: new Uint8Array([7, 8, 9]).buffer,
      });

      // Then chunk index 0
      incomingConn.emit("data", {
        type: "__file_chunk",
        id: "tx-ooo",
        name: "ooo.bin",
        index: 0,
        totalChunks: 3,
        data: new Uint8Array([1, 2, 3]).buffer,
      });

      // Finally chunk index 1
      incomingConn.emit("data", {
        type: "__file_chunk",
        id: "tx-ooo",
        name: "ooo.bin",
        index: 1,
        totalChunks: 3,
        data: new Uint8Array([4, 5, 6]).buffer,
      });

      await flushMicrotasks();

      expect(writeGroupFileBytes).toHaveBeenCalledWith(
        expect.anything(),
        "peer:remote-peer-ooo",
        "ooo.bin",
        new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]),
      );
    });

    it("does not flicker or overwrite transferProgressSignal when raw chunks arrive during an application file transfer", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer-flicker-test");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      transferProgressSignal.set(null);

      // Inbound application file header for a 10-chunk file
      incomingConn.emit("data", {
        type: "__file_header",
        id: "tx-flicker",
        name: "test-flicker.bin",
        mimeType: "application/octet-stream",
        size: 100,
        totalChunks: 10,
        chunkSize: 10,
      });

      // Transfer progress is immediately initialized upon header receipt
      expect(transferProgressSignal.get()).toEqual({
        count: 0,
        total: 10,
        direction: "receive",
      });

      // Simulate a raw PeerJS binarypack frame chunk arriving on the connection
      // (e.g. if the message was fragmented at the WebRTC layer)
      incomingConn._handleChunk({
        __peerData: 99,
        n: 0,
        total: 2,
        data: new Uint8Array([1, 2]),
      });

      // The raw PeerJS frame must NOT overwrite the application file progress with count: 1, total: 2
      expect(transferProgressSignal.get()).toEqual({
        count: 0,
        total: 10,
        direction: "receive",
      });

      // Deliver application chunk 0
      incomingConn.emit("data", {
        type: "__file_chunk",
        id: "tx-flicker",
        name: "test-flicker.bin",
        index: 0,
        totalChunks: 10,
        data: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]).buffer,
      });

      expect(transferProgressSignal.get()).toEqual({
        count: 1,
        total: 10,
        direction: "receive",
      });

      // Simulate second subchunk of the raw frame completing (which previously triggered setTimeout(() => null, 1500))
      incomingConn._handleChunk({
        __peerData: 99,
        n: 1,
        total: 2,
        data: new Uint8Array([3, 4]),
      });

      // Still unaffected
      expect(transferProgressSignal.get()).toEqual({
        count: 1,
        total: 10,
        direction: "receive",
      });
    });

    it("cancels pending clear timeouts when subsequent chunks arrive", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      jest.useFakeTimers();
      try {
        const incomingConn = new MockDataConnection("remote-peer-timer-test");
        lastPeerInstance!.emit("connection", incomingConn);
        incomingConn.emit("open");

        transferProgressSignal.set(null);

        // Header
        incomingConn.emit("data", {
          type: "__file_header",
          id: "tx-timer",
          name: "timer.bin",
          mimeType: "application/octet-stream",
          size: 20,
          totalChunks: 2,
          chunkSize: 10,
        });

        expect(transferProgressSignal.get()).toEqual({
          count: 0,
          total: 2,
          direction: "receive",
        });

        // Chunk 0
        incomingConn.emit("data", {
          type: "__file_chunk",
          id: "tx-timer",
          name: "timer.bin",
          index: 0,
          totalChunks: 2,
          data: new Uint8Array(10).buffer,
        });

        expect(transferProgressSignal.get()).toEqual({
          count: 1,
          total: 2,
          direction: "receive",
        });

        // Advance timer by 1000ms (not yet 1500ms)
        jest.advanceTimersByTime(1000);

        // Progress should still be 1/2
        expect(transferProgressSignal.get()).toEqual({
          count: 1,
          total: 2,
          direction: "receive",
        });

        // Deliver chunk 1
        incomingConn.emit("data", {
          type: "__file_chunk",
          id: "tx-timer",
          name: "timer.bin",
          index: 1,
          totalChunks: 2,
          data: new Uint8Array(10).buffer,
        });

        expect(transferProgressSignal.get()).toEqual({
          count: 2,
          total: 2,
          direction: "receive",
        });

        // Advance another 1000ms (total 2000ms from start, but only 1000ms from chunk 1)
        jest.advanceTimersByTime(1000);

        // Progress must NOT have reset to null yet (as 1500ms hasn't passed since chunk 1 completed)
        expect(transferProgressSignal.get()).toEqual({
          count: 2,
          total: 2,
          direction: "receive",
        });

        // Advance remaining 600ms (now 1600ms from completion)
        jest.advanceTimersByTime(600);

        // Now it should be cleared
        expect(transferProgressSignal.get()).toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });

    it("sends A2UI and A2UIAction envelopes", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer-a2ui");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      // 1. sendA2UI
      await ch.sendA2UI("peer:remote-peer-a2ui", {
        surfaceId: "s1",
        components: [],
      } as any);
      expect(incomingConn.send).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "message/send",
        }),
      );

      // 2. sendA2UIAction
      await ch.sendA2UIAction("peer:remote-peer-a2ui", {
        actionId: "a1",
        surfaceId: "s1",
        componentId: "c1",
      } as any);
      expect(incomingConn.send).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "message/send",
        }),
      );
    });

    it("handles inbound A2A JSON-RPC requests, errors, and responses", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer-rpc");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      // 1. Unknown method
      incomingConn.emit("data", {
        jsonrpc: "2.0",
        id: "req-1",
        method: "unknown/method",
        params: {},
      });
      expect(incomingConn.send).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "req-1",
          error: expect.objectContaining({ code: -32601 }),
        }),
      );

      // 2. GetTask missing params
      incomingConn.emit("data", {
        jsonrpc: "2.0",
        id: "req-2",
        method: "GetTask",
        params: {},
      });
      expect(incomingConn.send).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "req-2",
          error: expect.objectContaining({ code: -32602 }),
        }),
      );

      // 3. CancelTask missing params
      incomingConn.emit("data", {
        jsonrpc: "2.0",
        id: "req-3",
        method: "CancelTask",
        params: {},
      });
      expect(incomingConn.send).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "req-3",
          error: expect.objectContaining({ code: -32602 }),
        }),
      );

      // 4. Pending request resolution
      const resolveFn = jest.fn();
      (ch as any)._pendingRequests.set("req-test", {
        resolve: resolveFn,
        reject: jest.fn(),
        timer: setTimeout(() => {}, 10000),
      });
      incomingConn.emit("data", {
        jsonrpc: "2.0",
        id: "req-test",
        result: { ok: true },
      });
      expect(resolveFn).toHaveBeenCalledWith(
        expect.objectContaining({ result: { ok: true } }),
      );
    });

    it("supports wildcard and prefix trusted peer matching", async () => {
      const ch = new PeerJsChannel();
      ch.trustedPeerIds = new Set(["cli-*", "server-node"]);

      expect((ch as any)._isTrustedPeer("cli-01m1cke479mr186s4hbp4a3c3h")).toBe(
        true,
      );
      expect((ch as any)._isTrustedPeer("server-node")).toBe(true);
      expect((ch as any)._isTrustedPeer("random-untrusted-peer")).toBe(false);

      ch.trustedPeerIds = new Set(["cli"]);
      expect((ch as any)._isTrustedPeer("cli-12345")).toBe(true);
      expect((ch as any)._isTrustedPeer("other-12345")).toBe(false);
    });

    it("ensureConnected reconnects disconnected peer and resets backoff", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-test-peer", []);
      ch.start();
      await new Promise((resolve) => setTimeout(resolve, 10));

      const peer = (ch as any).peer as MockPeer;
      expect(peer).toBeDefined();

      // Simulate disconnect
      peer.disconnected = true;
      peer.open = false;
      (ch as any)._reconnectAttempts = 3;
      (ch as any)._reconnectTimer = setTimeout(() => {}, 8000);

      ch.ensureConnected(false);

      expect((ch as any)._reconnectTimer).toBeNull();
      expect((ch as any)._reconnectAttempts).toBe(0);
      expect(peer.reconnect).toHaveBeenCalled();

      ch.stop();
    });

    it("ensureConnected re-initializes a destroyed peer instance", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-test-peer-2", []);
      ch.start();
      await new Promise((resolve) => setTimeout(resolve, 10));

      const initialPeer = (ch as any).peer as MockPeer;
      expect(initialPeer).toBeDefined();

      // Destroy peer instance
      initialPeer.destroy();
      expect(initialPeer.destroyed).toBe(true);

      ch.ensureConnected(true);
      await new Promise((resolve) => setTimeout(resolve, 10));

      const newPeer = (ch as any).peer as MockPeer;
      expect(newPeer).not.toBe(initialPeer);
      expect(newPeer.destroyed).toBe(false);

      ch.stop();
    });

    it("streams attachments to all room members with room groupId in file header", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const memberConn1 = new MockDataConnection("peer-1");
      const memberConn2 = new MockDataConnection("peer-2");
      lastPeerInstance!.emit("connection", memberConn1);
      lastPeerInstance!.emit("connection", memberConn2);
      memberConn1.emit("open");
      memberConn2.emit("open");

      const room = {
        roomId: "test-room",
        name: "Test Room",
        hostPeerId: "my-id",
        members: [
          { peerId: "my-id", alias: "Me", kind: "agent" as const },
          { peerId: "peer-1", alias: "Peer 1", kind: "human" as const },
          { peerId: "peer-2", alias: "Peer 2", kind: "human" as const },
        ],
        createdAt: 1,
      };

      await (ch as any).sendAttachmentsToRoom(room, "room:test-room", [
        { path: "shared.pdf", mimeType: "application/pdf" } as any,
      ]);

      expect(memberConn1.send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "__file_header",
          name: "shared.pdf",
          groupId: "room:test-room",
        }),
      );
      expect(memberConn2.send).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "__file_header",
          name: "shared.pdf",
          groupId: "room:test-room",
        }),
      );
    });

    it("saves inbound file to target room groupId when specified in __file_header", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer-sender");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      incomingConn.emit("data", {
        type: "__file_header",
        id: "room-tx-1",
        name: "room-file.txt",
        mimeType: "text/plain",
        size: 3,
        totalChunks: 1,
        chunkSize: 10,
        groupId: "room:target-room",
      });

      incomingConn.emit("data", {
        type: "__file_chunk",
        id: "room-tx-1",
        name: "room-file.txt",
        index: 0,
        totalChunks: 1,
        data: new Uint8Array([1, 2, 3]).buffer,
      });

      await flushMicrotasks();

      expect(writeGroupFileBytes).toHaveBeenCalledWith(
        expect.anything(),
        "room:target-room",
        "room-file.txt",
        new Uint8Array([1, 2, 3]),
      );
    });

    it("saves inbound file to peer groupId (peer:<remotePeerId>) even when __file_header specifies recipient peer groupId", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer-sender");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      incomingConn.emit("data", {
        type: "__file_header",
        id: "peer-tx-1",
        name: "files.md",
        mimeType: "text/markdown",
        size: 6,
        totalChunks: 1,
        chunkSize: 10,
        groupId: "peer:my-id",
      });

      incomingConn.emit("data", {
        type: "__file_chunk",
        id: "peer-tx-1",
        name: "files.md",
        index: 0,
        totalChunks: 1,
        data: new Uint8Array([1, 2, 3, 4, 5, 6]).buffer,
      });

      await flushMicrotasks();

      expect(writeGroupFileBytes).toHaveBeenCalledWith(
        expect.anything(),
        "peer:remote-peer-sender",
        "files.md",
        new Uint8Array([1, 2, 3, 4, 5, 6]),
      );
    });

    it("saves inbound file to peer:<remotePeerId> for raw ArrayBuffer data transfer", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer-raw");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      // Inbound header
      incomingConn.emit("data", {
        type: "__file_header",
        id: "raw-tx-1",
        name: "raw.bin",
        mimeType: "application/octet-stream",
        size: 4,
        totalChunks: 1,
        chunkSize: 4,
        groupId: "peer:my-id",
      });

      // Raw array buffer data frame
      incomingConn.emit("data", new Uint8Array([7, 8, 9, 10]).buffer);

      await flushMicrotasks();

      expect(writeGroupFileBytes).toHaveBeenCalledWith(
        expect.anything(),
        "peer:remote-peer-raw",
        "raw.bin",
        new Uint8Array([7, 8, 9, 10]),
      );
    });

    it("awaits pending file transfer and delivers attachment correctly in A2A SendMessage", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.start();

      const messageCallback = jest.fn();
      ch.onMessage(messageCallback);

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("sender-peer-123");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      // 1. Send file header
      incomingConn.emit("data", {
        type: "__file_header",
        id: "tx-full-flow",
        name: "document.pdf",
        mimeType: "application/pdf",
        size: 5,
        totalChunks: 1,
        chunkSize: 10,
        groupId: "peer:my-id",
      });

      // 2. Send file chunk
      incomingConn.emit("data", {
        type: "__file_chunk",
        id: "tx-full-flow",
        name: "document.pdf",
        index: 0,
        totalChunks: 1,
        data: new Uint8Array([11, 22, 33, 44, 55]).buffer,
      });

      // 3. Send A2A SendMessage
      incomingConn.emit("data", {
        jsonrpc: "2.0",
        id: "rpc-msg-1",
        method: "message/send",
        params: {
          message: {
            messageId: "msg-123",
            role: "agent",
            parts: [
              {
                kind: "file",
                name: "document.pdf",
                mimeType: "application/pdf",
                size: 5,
              },
              {
                kind: "text",
                text: "Here is the document",
              },
            ],
          },
        },
      });

      await flushMicrotasks();

      expect(writeGroupFileBytes).toHaveBeenCalledWith(
        expect.anything(),
        "peer:sender-peer-123",
        "document.pdf",
        new Uint8Array([11, 22, 33, 44, 55]),
      );

      expect(messageCallback).toHaveBeenCalledWith(
        expect.objectContaining({
          groupId: "peer:sender-peer-123",
          sender: "sender-peer-123",
          senderPeerId: "sender-peer-123",
          content: "Here is the document",
          attachments: [
            {
              fileName: "document.pdf",
              mimeType: "application/pdf",
              path: "document.pdf",
              size: 5,
            },
          ],
        }),
      );
    });

    it("setMyAlias updates local AgentCard name and peerCardsVersionSignal increments on card receipt", async () => {
      const ch = new PeerJsChannel();
      ch.configure("my-id", []);
      ch.setMyAlias("edge");
      ch.start();

      await flushMicrotasks();

      const incomingConn = new MockDataConnection("remote-peer");
      lastPeerInstance!.emit("connection", incomingConn);
      incomingConn.emit("open");

      incomingConn.emit("data", {
        jsonrpc: "2.0",
        id: "req-card-1",
        method: "GetAgentCard",
      });
      expect(incomingConn.send).toHaveBeenCalledWith(
        expect.objectContaining({
          jsonrpc: "2.0",
          id: "req-card-1",
          result: expect.objectContaining({
            name: "edge",
          }),
        }),
      );

      // Update alias after start
      ch.setMyAlias("edge-renamed");
      incomingConn.emit("data", {
        jsonrpc: "2.0",
        id: "req-card-2",
        method: "GetAgentCard",
      });
      expect(incomingConn.send).toHaveBeenCalledWith(
        expect.objectContaining({
          jsonrpc: "2.0",
          id: "req-card-2",
          result: expect.objectContaining({
            name: "edge-renamed",
          }),
        }),
      );

      // Incoming AgentCard response bumps peerCardsVersionSignal
      const initialVersion = ch.peerCardsVersionSignal.get();
      const outgoingCardReq = incomingConn.send.mock.calls
        .map((c: any[]) => c[0])
        .find((m: any) => m?.method === "GetAgentCard");
      expect(outgoingCardReq).toBeDefined();

      incomingConn.emit("data", {
        jsonrpc: "2.0",
        id: outgoingCardReq.id,
        result: { name: "chrome", version: "1.0.0" },
      });

      expect(ch.peerCards.get("remote-peer")?.name).toBe("chrome");
      expect(ch.peerCardsVersionSignal.get()).toBeGreaterThan(initialVersion);
    });
  });

  describe("mutual-acceptance invite tokens", () => {
    it("admits an untrusted peer presenting a valid invite token and rejects invalid tokens", () => {
      const ch = new PeerJsChannel();
      ch.configure("host-peer", ["already-trusted"]);
      const onTrusted = jest.fn();
      ch.onPeerTrustedByToken = onTrusted;

      const issued = ch.inviteTokens.issueToken({
        scope: "peer",
        targetId: "host-peer",
      });

      const badConn = new MockDataConnection("stranger-1");
      const badClose = jest.spyOn(badConn, "close");
      (badConn as any).metadata = { inviteToken: "wrong-token" };
      (ch as any)._handleIncomingConnection(badConn);
      expect(badClose).toHaveBeenCalled();
      expect(ch.connections.has("stranger-1")).toBe(false);

      const goodConn = new MockDataConnection("invited-1");
      const goodClose = jest.spyOn(goodConn, "close");
      (goodConn as any).metadata = { inviteToken: issued.token };
      (ch as any)._handleIncomingConnection(goodConn);
      expect(goodClose).not.toHaveBeenCalled();
      expect(ch.connections.has("invited-1")).toBe(true);
      expect(ch.trustedPeerIds.has("invited-1")).toBe(true);
      expect(onTrusted).toHaveBeenCalledWith("invited-1");

      // Single-use token is exhausted for a second peer
      const replayConn = new MockDataConnection("stranger-2");
      const replayClose = jest.spyOn(replayConn, "close");
      (replayConn as any).metadata = { inviteToken: issued.token };
      (ch as any)._handleIncomingConnection(replayConn);
      expect(replayClose).toHaveBeenCalled();
      expect(ch.connections.has("stranger-2")).toBe(false);
    });

    it("attaches and consumes pending invite token on outbound connect", () => {
      const ch = new PeerJsChannel();
      const connectMock = jest.fn(() => new MockDataConnection("target-peer"));
      (ch as any).peer = { connect: connectMock };
      ch.setPendingInviteToken("target-peer", "one-shot-tok");

      (ch as any)._getOrOpenConnection("target-peer");
      expect(connectMock).toHaveBeenCalledWith("target-peer", {
        reliable: true,
        serialization: "binary",
        metadata: { inviteToken: "one-shot-tok" },
      });

      // Subsequent connect after removing connection does not reuse the token
      ch.connections.delete("target-peer");
      (ch as any)._getOrOpenConnection("target-peer");
      expect(connectMock).toHaveBeenLastCalledWith("target-peer", {
        reliable: true,
        serialization: "binary",
      });
    });
  });

  describe("mesh/signal-relay gossip forwarding", () => {
    it("delivers relays targeted at local peer and deduplicates repeated relayIds", () => {
      const ch = new PeerJsChannel();
      ch.configure("peer-b", []);
      const handler = jest.fn();
      ch.onMeshSignalRelay = handler;

      const relay = {
        relayId: "rly-1",
        fromPeerId: "peer-a",
        targetPeerId: "peer-b",
        signalKind: "offer" as const,
        payload: { sdp: "v=0" },
        ttl: 2,
      };
      (ch as any)._handleMeshSignalRelay("peer-a", relay);
      (ch as any)._handleMeshSignalRelay("peer-a", relay);

      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith("peer-a", relay);
    });

    it("forwards relays to trusted connected targets with decremented TTL and stops at TTL=1", () => {
      const ch = new PeerJsChannel();
      ch.configure("peer-b", ["peer-a", "peer-c"]);

      const connC = new MockDataConnection("peer-c");
      ch.connections.set("peer-c", connC as any);

      (ch as any)._handleMeshSignalRelay("peer-a", {
        relayId: "rly-fwd-1",
        fromPeerId: "peer-a",
        targetPeerId: "peer-c",
        signalKind: "offer",
        payload: { sdp: "v=0" },
        ttl: 3,
      });
      expect(connC.send).toHaveBeenCalledWith({
        jsonrpc: "2.0",
        method: "mesh/signal-relay",
        params: expect.objectContaining({
          relayId: "rly-fwd-1",
          targetPeerId: "peer-c",
          ttl: 2,
        }),
      });

      connC.send.mockClear();
      (ch as any)._handleMeshSignalRelay("peer-a", {
        relayId: "rly-ttl-1",
        fromPeerId: "peer-a",
        targetPeerId: "peer-c",
        signalKind: "candidate",
        payload: {},
        ttl: 1,
      });
      expect(connC.send).not.toHaveBeenCalled();

      // Untrusted target is not forwarded
      const connStranger = new MockDataConnection("stranger-x");
      ch.connections.set("stranger-x", connStranger as any);
      (ch as any)._handleMeshSignalRelay("peer-a", {
        relayId: "rly-untrusted",
        fromPeerId: "peer-a",
        targetPeerId: "stranger-x",
        signalKind: "offer",
        payload: {},
        ttl: 3,
      });
      expect(connStranger.send).not.toHaveBeenCalled();
    });
  });

  describe("folder/* notification routing", () => {
    it("routes trusted folder/* notifications and ignores untrusted senders", () => {
      const ch = new PeerJsChannel();
      ch.configure("me", ["peer-ok"]);
      const handler = jest.fn();
      ch.setFolderNotificationHandler(handler);

      const connOk = new MockDataConnection("peer-ok");
      ch.connections.set("peer-ok", connOk as any);
      expect(
        ch.sendFolderNotification("peer-ok", "folder/manifest", {
          folderId: "f1",
        }),
      ).toBe(true);
      expect(connOk.send).toHaveBeenCalledWith({
        jsonrpc: "2.0",
        method: "folder/manifest",
        params: { folderId: "f1" },
      });

      (ch as any)._handleA2AJsonRpc("peer-ok", {
        jsonrpc: "2.0",
        method: "folder/manifest",
        params: { folderId: "f1" },
      });
      expect(handler).toHaveBeenCalledWith("peer-ok", "folder/manifest", {
        folderId: "f1",
      });

      (ch as any)._handleA2AJsonRpc("peer-bad", {
        jsonrpc: "2.0",
        method: "folder/manifest",
        params: { folderId: "f1" },
      });
      expect(handler).toHaveBeenCalledTimes(1);
    });
  });

  describe("call/* and MediaConnection hooks", () => {
    it("routes trusted call/* and room/call-* notifications and drops untrusted senders", () => {
      const ch = new PeerJsChannel();
      ch.configure("me", ["peer-ok"]);
      const callHandler = jest.fn();
      const roomHandler = jest.fn();
      ch.setCallNotificationHandler(callHandler);
      ch.setRoomNotificationHandler(roomHandler);

      const connOk = new MockDataConnection("peer-ok");
      ch.connections.set("peer-ok", connOk as any);
      expect(
        ch.sendCallNotification("peer-ok", "call/invite", { callId: "c1" }),
      ).toBe(true);
      expect(connOk.send).toHaveBeenCalledWith({
        jsonrpc: "2.0",
        method: "call/invite",
        params: { callId: "c1" },
      });

      (ch as any)._handleA2AJsonRpc("peer-ok", {
        jsonrpc: "2.0",
        method: "call/invite",
        params: { callId: "c1" },
      });
      (ch as any)._handleA2AJsonRpc("peer-ok", {
        jsonrpc: "2.0",
        method: "room/call-join",
        params: { callId: "c1", roomId: "r1", peerId: "peer-ok" },
      });
      expect(callHandler).toHaveBeenCalledTimes(2);
      expect(roomHandler).not.toHaveBeenCalled();

      (ch as any)._handleA2AJsonRpc("peer-bad", {
        jsonrpc: "2.0",
        method: "call/invite",
        params: { callId: "c2" },
      });
      expect(callHandler).toHaveBeenCalledTimes(2);
    });

    it("never auto-answers incoming MediaConnections and closes untrusted calls", async () => {
      const ch = new PeerJsChannel();
      ch.configure("me", ["peer-ok"]);
      ch.start();
      await new Promise((r) => setTimeout(r, 0));
      expect(lastPeerInstance).not.toBeNull();

      const closeUntrusted = jest.fn();
      const answerUntrusted = jest.fn();
      lastPeerInstance?.emit("call", {
        peer: "peer-bad",
        close: closeUntrusted,
        answer: answerUntrusted,
      });
      expect(closeUntrusted).toHaveBeenCalledTimes(1);
      expect(answerUntrusted).not.toHaveBeenCalled();

      const closeNoHandler = jest.fn();
      lastPeerInstance?.emit("call", {
        peer: "peer-ok",
        close: closeNoHandler,
        answer: jest.fn(),
      });
      expect(closeNoHandler).toHaveBeenCalledTimes(1);

      const incoming = jest.fn();
      ch.setIncomingMediaCallHandler(incoming);
      const trustedCall = {
        peer: "peer-ok",
        close: jest.fn(),
        answer: jest.fn(),
      };
      lastPeerInstance?.emit("call", trustedCall);
      expect(incoming).toHaveBeenCalledWith(trustedCall);
      expect(trustedCall.answer).not.toHaveBeenCalled();
      expect(trustedCall.close).not.toHaveBeenCalled();

      await ch.stop();
    });
  });

  describe("dht/* browser-edge bridge routing", () => {
    it("routes trusted dht/* notifications and drops untrusted senders", () => {
      const ch = new PeerJsChannel();
      ch.configure("me", ["super-peer"]);
      const handler = jest.fn();
      ch.setDhtNotificationHandler(handler);

      const conn = new MockDataConnection("super-peer");
      ch.connections.set("super-peer", conn as any);
      expect(
        ch.sendDhtNotification("super-peer", "dht/find-providers", {
          requestId: "r1",
          sha256: "a".repeat(64),
        }),
      ).toBe(true);
      expect(conn.send).toHaveBeenCalledWith({
        jsonrpc: "2.0",
        method: "dht/find-providers",
        params: { requestId: "r1", sha256: "a".repeat(64) },
      });

      (ch as any)._handleA2AJsonRpc("super-peer", {
        jsonrpc: "2.0",
        method: "dht/providers-result",
        params: { requestId: "r1", providers: [] },
      });
      (ch as any)._handleA2AJsonRpc("untrusted", {
        jsonrpc: "2.0",
        method: "dht/providers-result",
        params: { requestId: "r1", providers: [] },
      });
      expect(handler).toHaveBeenCalledTimes(1);
    });
  });

  describe("multi-rendezvous and network roaming fallback", () => {
    it("stays peerjs-only by default and resolves community defaults when enabled", () => {
      const ch = new PeerJsChannel();
      ch.configure("me", []);

      expect(ch.getMultiRendezvousConfig()).toEqual({
        enabled: false,
        trackers: [],
        relays: [],
        usingDefaults: false,
      });
      expect(ch.rendezvousStateSignal.get().active).toBe(false);
      expect(ch.rendezvousStateSignal.get().mode).toBe("peerjs-only");

      ch.configureMultiRendezvous({ enabled: true });
      const effective = ch.getMultiRendezvousConfig();
      expect(effective.enabled).toBe(true);
      expect(effective.usingDefaults).toBe(true);
      expect(effective.trackers.length).toBeGreaterThan(0);
      expect(effective.relays.length).toBeGreaterThan(0);
      expect(ch.rendezvousStateSignal.get().mode).toBe("multi-rendezvous");

      ch.configureMultiRendezvous({ enabled: false });
      expect(ch.rendezvousStateSignal.get().mode).toBe("peerjs-only");
    });

    it("tracks and exposes swarm bootstrap peers excluding self", () => {
      const ch = new PeerJsChannel();
      ch.configure("me", []);
      ch.addSwarmBootstrapPeers(["me", "peer-b", "peer-c", "peer-b"]);
      expect(ch.getSwarmBootstrapPeers(6)).toEqual(["peer-b", "peer-c"]);

      ch.connections.set(
        "peer-live",
        new MockDataConnection("peer-live") as any,
      );
      expect(ch.getSwarmBootstrapPeers(6)[0]).toBe("peer-live");
    });

    it("falls back in-memory to public PeerJS after repeated custom server failures", async () => {
      const ch = new PeerJsChannel();
      const roamingEvents: CustomEvent[] = [];
      const onRoaming = (ev: Event) => roamingEvents.push(ev as CustomEvent);
      window.addEventListener("shadow-claw-peer-roaming", onRoaming);

      try {
        ch.configure("roam-peer-1", [], {
          host: "192.168.1.50",
          port: 9000,
          path: "/peerjs",
          secure: false,
        });
        ch.start();
        await new Promise((r) => setTimeout(r, 0));

        expect(ch.isUsingPublicPeerJsFallback()).toBe(false);
        (ch as any)._scheduleReconnect();
        expect(ch.isUsingPublicPeerJsFallback()).toBe(false);
        // Simulate first reconnect timer expiring before the second disconnect
        clearTimeout((ch as any)._reconnectTimer);
        (ch as any)._reconnectTimer = null;
        (ch as any)._scheduleReconnect();
        await new Promise((r) => setTimeout(r, 0));

        expect(ch.isUsingPublicPeerJsFallback()).toBe(true);
        expect(ch.myPeerId).toBe("roam-peer-1");
        expect(ch.rendezvousStateSignal.get().usingPublicPeerJsFallback).toBe(
          true,
        );
        expect(ch.rendezvousStateSignal.get().mode).toBe("public-fallback");
        expect(roamingEvents).toHaveLength(1);
      } finally {
        window.removeEventListener("shadow-claw-peer-roaming", onRoaming);
        ch.stop();
      }
    });

    it("recovers on browser online event and cleans up listener on stop", async () => {
      const ch = new PeerJsChannel();
      ch.configure("net-peer-1", []);
      const ensureSpy = jest.spyOn(ch, "ensureConnected");
      ch.start();
      await new Promise((r) => setTimeout(r, 0));

      window.dispatchEvent(new Event("online"));
      expect(ensureSpy).toHaveBeenCalledWith(true);

      ensureSpy.mockClear();
      ch.stop();
      window.dispatchEvent(new Event("online"));
      expect(ensureSpy).not.toHaveBeenCalled();
    });
  });

  describe("mandatory identity-fingerprint handshake", () => {
    it("verifies both peers, persists TOFU trust store, and flushes buffered messages", async () => {
      const { generatePeerIdentityKeyPair } =
        await import("../../security/peer-identity.js");
      const idA = await generatePeerIdentityKeyPair("ecdsa-p384");
      const idB = await generatePeerIdentityKeyPair("ecdsa-p384");

      const chA = new PeerJsChannel();
      const chB = new PeerJsChannel();
      const trustUpdatesA: any[] = [];
      chA.configure("peer-a", []);
      chB.configure("peer-b", []);
      chA.setIdentityBindingOptions({
        mandatory: true,
        identityProvider: async () => idA,
        onTrustStoreUpdated: (s) => trustUpdatesA.push(s),
      });
      chB.setIdentityBindingOptions({
        mandatory: true,
        identityProvider: async () => idB,
      });

      const connA = new MockDataConnection("peer-b");
      const connB = new MockDataConnection("peer-a");
      connA.send.mockImplementation((msg: any) =>
        (chB as any)._handleInboundData("peer-a", msg),
      );
      connB.send.mockImplementation((msg: any) =>
        (chA as any)._handleInboundData("peer-b", msg),
      );

      const receivedRoomMsgs: any[] = [];
      chA.setRoomNotificationHandler((from, method, params) => {
        receivedRoomMsgs.push({ from, method, params });
      });

      (chA as any)._handleIncomingConnection(connA);
      (chB as any)._handleIncomingConnection(connB);

      // Buffer an application notification before verification completes
      (chA as any)._handleInboundData("peer-b", {
        jsonrpc: "2.0",
        method: "room/message",
        params: {
          roomId: "r1",
          messageId: "m1",
          senderPeerId: "peer-b",
          text: "hi",
        },
      });
      expect(receivedRoomMsgs).toHaveLength(0);

      connA.emit("open");
      connB.emit("open");
      await new Promise((r) => setTimeout(r, 30));

      expect(chA.isPeerIdentityVerified("peer-b")).toBe(true);
      expect(chA.getVerifiedPeerFingerprint("peer-b")).toBe(idB.fingerprint);
      expect(chB.getVerifiedPeerFingerprint("peer-a")).toBe(idA.fingerprint);
      expect(trustUpdatesA.at(-1)?.["peer-b"]?.fingerprint).toBe(
        idB.fingerprint,
      );
      expect(receivedRoomMsgs).toHaveLength(1);
    });

    it("rejects mismatched pinned fingerprint and never delivers pre-auth messages", async () => {
      const { generatePeerIdentityKeyPair } =
        await import("../../security/peer-identity.js");
      const idA = await generatePeerIdentityKeyPair("ecdsa-p384");
      const idExpected = await generatePeerIdentityKeyPair("ecdsa-p384");
      const idAttacker = await generatePeerIdentityKeyPair("ecdsa-p384");

      const chA = new PeerJsChannel();
      const chEvil = new PeerJsChannel();
      const onMismatch = jest.fn();
      chA.configure("peer-a", []);
      chEvil.configure("peer-b", []);
      chA.setIdentityBindingOptions({
        mandatory: true,
        identityProvider: async () => idA,
        onIdentityMismatch: onMismatch,
      });
      chA.pinPeerFingerprint("peer-b", idExpected.fingerprint);
      chEvil.setIdentityBindingOptions({
        mandatory: true,
        identityProvider: async () => idAttacker,
      });

      const connA = new MockDataConnection("peer-b");
      const connEvil = new MockDataConnection("peer-a");
      const closeSpy = jest.spyOn(connA, "close");
      connA.send.mockImplementation((msg: any) =>
        (chEvil as any)._handleInboundData("peer-a", msg),
      );
      connEvil.send.mockImplementation((msg: any) =>
        (chA as any)._handleInboundData("peer-b", msg),
      );

      const delivered: any[] = [];
      chA.setRoomNotificationHandler((_f, _m, p) => delivered.push(p));

      (chA as any)._handleIncomingConnection(connA);
      (chEvil as any)._handleIncomingConnection(connEvil);

      (chA as any)._handleInboundData("peer-b", {
        jsonrpc: "2.0",
        method: "room/message",
        params: { roomId: "r1", messageId: "m-evil", text: "spoofed" },
      });

      connA.emit("open");
      connEvil.emit("open");
      await new Promise((r) => setTimeout(r, 30));

      expect(chA.isPeerIdentityVerified("peer-b")).toBe(false);
      expect(onMismatch).toHaveBeenCalledWith({
        peerId: "peer-b",
        expectedFingerprint: idExpected.fingerprint,
        actualFingerprint: idAttacker.fingerprint,
      });
      expect(closeSpy).toHaveBeenCalled();
      expect(delivered).toHaveLength(0);
    });

    it("verifies 1-on-1 session key HMAC proof, encrypts calls/folders via peer/encrypted, and drops plaintext spoofs", async () => {
      const { generatePeerIdentityKeyPair } =
        await import("../../security/peer-identity.js");
      const { computePeerInviteKeyId, derivePeerSessionKey } =
        await import("../../security/room-crypto.js");

      const idHost = await generatePeerIdentityKeyPair("ecdsa-p384");
      const idGuest = await generatePeerIdentityKeyPair("ecdsa-p384");
      const inviteKey = "k-1on1-secret-123456789012345678901234567890";
      const keyId = await computePeerInviteKeyId(inviteKey);
      const sessionKey = await derivePeerSessionKey({
        hostPeerId: "host-p",
        inviteKey,
        passphrase: "shared-1on1-password",
        pbkdf2Iterations: 1_000,
      });

      const host = new PeerJsChannel();
      const guest = new PeerJsChannel();
      host.configure("host-p", []);
      guest.configure("guest-p", []);
      host.setIdentityBindingOptions({
        mandatory: true,
        identityProvider: async () => idHost,
      });
      guest.setIdentityBindingOptions({
        mandatory: true,
        identityProvider: async () => idGuest,
      });
      host.registerPendingInviteSessionKey(keyId, sessionKey, {
        hasPassphrase: true,
        requireKey: true,
      });
      guest.setPeerSessionKey("host-p", sessionKey, { keyId });

      const wireSentFromHost: any[] = [];
      const connHost = new MockDataConnection("guest-p");
      const connGuest = new MockDataConnection("host-p");
      connHost.send.mockImplementation((msg: any) => {
        wireSentFromHost.push(msg);
        (guest as any)._handleInboundData("host-p", msg);
      });
      connGuest.send.mockImplementation((msg: any) => {
        (host as any)._handleInboundData("guest-p", msg);
      });

      const guestCalls: any[] = [];
      guest.setCallNotificationHandler((from, method, params) => {
        guestCalls.push({ from, method, params });
      });

      (host as any)._handleIncomingConnection(connHost);
      (guest as any)._handleIncomingConnection(connGuest);
      connHost.emit("open");
      connGuest.emit("open");
      await new Promise((r) => setTimeout(r, 40));

      expect(host.isPeerIdentityVerified("guest-p")).toBe(true);
      expect(guest.isPeerIdentityVerified("host-p")).toBe(true);
      expect(host.hasPeerSessionKey("guest-p")).toBe(true);

      // Encrypted call notification hides plaintext on wire and decrypts on guest
      wireSentFromHost.length = 0;
      expect(
        host.sendCallNotification("guest-p", "call/invite", {
          callId: "c-secret",
          scope: "peer:host-p",
          kind: "video",
          callerAlias: "SecretCaller",
        }),
      ).toBe(true);
      await new Promise((r) => setTimeout(r, 30));

      expect(wireSentFromHost[0].method).toBe("peer/encrypted");
      expect(JSON.stringify(wireSentFromHost[0])).not.toContain("SecretCaller");
      expect(guestCalls).toHaveLength(1);
      expect(guestCalls[0].params.callerAlias).toBe("SecretCaller");

      // Unencrypted spoofed call/invite is dropped while session key is active
      (guest as any)._handleInboundData("host-p", {
        jsonrpc: "2.0",
        method: "call/invite",
        params: { callId: "spoof", scope: "peer:host-p", kind: "audio" },
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(guestCalls).toHaveLength(1);
    });

    it("rejects 1-on-1 peer with wrong passphrase / missing session key proof", async () => {
      const { generatePeerIdentityKeyPair } =
        await import("../../security/peer-identity.js");
      const { computePeerInviteKeyId, derivePeerSessionKey } =
        await import("../../security/room-crypto.js");

      const idHost = await generatePeerIdentityKeyPair("ecdsa-p384");
      const idBad = await generatePeerIdentityKeyPair("ecdsa-p384");
      const inviteKey = "k-1on1-lock-123456789012345678901234567890";
      const keyId = await computePeerInviteKeyId(inviteKey);
      const rightKey = await derivePeerSessionKey({
        hostPeerId: "host-lock",
        inviteKey,
        passphrase: "right-password",
        pbkdf2Iterations: 1_000,
      });
      const wrongKey = await derivePeerSessionKey({
        hostPeerId: "host-lock",
        inviteKey,
        passphrase: "wrong-password",
        pbkdf2Iterations: 1_000,
      });

      const host = new PeerJsChannel();
      const bad = new PeerJsChannel();
      host.configure("host-lock", []);
      bad.configure("bad-p", []);
      host.setIdentityBindingOptions({
        mandatory: true,
        identityProvider: async () => idHost,
      });
      bad.setIdentityBindingOptions({
        mandatory: true,
        identityProvider: async () => idBad,
      });
      host.registerPendingInviteSessionKey(keyId, rightKey, {
        hasPassphrase: true,
        requireKey: true,
      });
      bad.setPeerSessionKey("host-lock", wrongKey, { keyId });

      const connHost = new MockDataConnection("bad-p");
      const connBad = new MockDataConnection("host-lock");
      const closeSpy = jest.spyOn(connHost, "close");
      connHost.send.mockImplementation((msg: any) =>
        (bad as any)._handleInboundData("host-lock", msg),
      );
      connBad.send.mockImplementation((msg: any) =>
        (host as any)._handleInboundData("bad-p", msg),
      );

      (host as any)._handleIncomingConnection(connHost);
      (bad as any)._handleIncomingConnection(connBad);
      connHost.emit("open");
      connBad.emit("open");
      await new Promise((r) => setTimeout(r, 40));

      expect(host.isPeerIdentityVerified("bad-p")).toBe(false);
      expect(closeSpy).toHaveBeenCalled();
    });

    it("notifies onPeerReady listeners and queues connectPeer targets while peer is not yet open", async () => {
      const { generatePeerIdentityKeyPair } =
        await import("../../security/peer-identity.js");
      const idA = await generatePeerIdentityKeyPair("ecdsa-p384");
      const idB = await generatePeerIdentityKeyPair("ecdsa-p384");
      const chA = new PeerJsChannel();
      const chB = new PeerJsChannel();
      chA.configure("ready-a", []);
      chB.configure("ready-b", []);
      chA.setIdentityBindingOptions({
        mandatory: true,
        identityProvider: async () => idA,
      });
      chB.setIdentityBindingOptions({
        mandatory: true,
        identityProvider: async () => idB,
      });

      const readyPeers: string[] = [];
      const unsub = chA.onPeerReady((p) => readyPeers.push(p));

      // Calling connectPeer while peer is not open queues into _knownSwarmPeers
      (chA as any).peer = { open: false, connect: jest.fn() };
      chA.connectPeer("later-peer");
      expect((chA as any)._knownSwarmPeers.has("later-peer")).toBe(true);
      expect((chA as any).peer.connect).not.toHaveBeenCalled();

      const connA = new MockDataConnection("ready-b");
      const connB = new MockDataConnection("ready-a");
      connA.send.mockImplementation((msg: any) =>
        (chB as any)._handleInboundData("ready-a", msg),
      );
      connB.send.mockImplementation((msg: any) =>
        (chA as any)._handleInboundData("ready-b", msg),
      );

      (chA as any)._handleIncomingConnection(connA);
      (chB as any)._handleIncomingConnection(connB);
      connA.emit("open");
      connB.emit("open");
      await new Promise((r) => setTimeout(r, 40));

      expect(readyPeers).toEqual(["ready-b"]);
      unsub();
    });
  });
});

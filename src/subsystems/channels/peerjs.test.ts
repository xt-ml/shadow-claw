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
});

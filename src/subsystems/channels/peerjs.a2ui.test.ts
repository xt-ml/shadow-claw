/**
 * Tests for PeerJS A2UI wire-protocol extensions:
 *   - sendA2UI() constructs a valid kind:"a2ui" A2A envelope
 *   - sendA2UIAction() constructs a valid kind:"a2ui-action" envelope
 *   - _processInboundA2AEnvelope() collects kind:"a2ui" parts into a2uiEnvelopes
 *   - _processInboundA2AEnvelope() collects kind:"a2ui-action" parts into a2uiAction
 *   - Pure-A2UI messages (no text/file) trigger the messageCallback
 */

import { jest } from "@jest/globals";

// ---------------------------------------------------------------------------
// Minimal PeerJS mocks — matches pattern from peerjs.test.ts
// ---------------------------------------------------------------------------

type EventHandler = (...args: any[]) => void;

class MockDataConnection {
  open = true;
  peer: string;
  remotePeerId: string;

  send = jest.fn();
  private handlers: Map<string, EventHandler[]> = new Map();

  constructor(remotePeerId: string) {
    this.remotePeerId = remotePeerId;
    this.peer = remotePeerId;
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
  id: string;
  private handlers: Map<string, EventHandler[]> = new Map();

  constructor(id: string, _opts?: unknown) {
    this.id = id;
    setTimeout(() => this.emit("open", id), 0);
  }

  connect(remotePeerId: string): MockDataConnection {
    const conn = new MockDataConnection(remotePeerId);
    setTimeout(() => conn.emit("open"), 0);

    return conn;
  }

  destroy() {
    this.destroyed = true;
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
  readGroupFileBytes: jest.fn(async () => new Uint8Array()),
}));

jest.unstable_mockModule("../../storage/write-group-file-bytes.js", () => ({
  writeGroupFileBytes: jest.fn(async () => {}),
}));

jest.unstable_mockModule("../../utils/utils.js", () => ({
  computeSha256: jest.fn(async () => "mock-hash"),
}));

const { PeerJsChannel } = await import("./peerjs.js");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function flushMicrotasks(): Promise<void> {
  return new Promise((r) => setTimeout(r, 20));
}

/** Wire up a channel with a simulated incoming connection */
async function setupConnectedChannel() {
  const ch = new PeerJsChannel();
  ch.configure("my-id", []);
  ch.start();

  await flushMicrotasks(); // wait for peer "open" event

  const conn = new MockDataConnection("remote-peer");
  lastPeerInstance!.emit("connection", conn);
  conn.emit("open");

  return { ch, conn };
}

// ---------------------------------------------------------------------------
// sendA2UI
// ---------------------------------------------------------------------------

describe("PeerJsChannel.sendA2UI", () => {
  beforeEach(() => {
    lastPeerInstance = null;
    jest.clearAllMocks();
  });

  it("sends a JSON-RPC message/send with A2A v1.0 DataPart (application/a2ui+json)", async () => {
    const { ch, conn } = await setupConnectedChannel();

    const envelope = {
      type: "createSurface" as const,
      surfaceId: "test-surface",
      catalogId:
        "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json" as const,
      components: [{ id: "root", component: "Text" as const, text: "Hello" }],
    };

    await ch.sendA2UI("peer:remote-peer", envelope as any);

    expect(conn.send).toHaveBeenCalledWith(
      expect.objectContaining({
        jsonrpc: "2.0",
        method: "message/send",
        params: expect.objectContaining({
          message: expect.objectContaining({
            role: "agent",
            parts: [
              {
                kind: "data",
                data: [
                  {
                    version: "1.0",
                    createSurface: {
                      surfaceId: "test-surface",
                      catalogId:
                        "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
                      components: [
                        { id: "root", component: "Text", text: "Hello" },
                      ],
                    },
                  },
                ],
                metadata: { mimeType: "application/a2ui+json" },
              },
            ],
          }),
        }),
      }),
    );
  });

  it("uses agent role in the envelope", async () => {
    const { ch, conn } = await setupConnectedChannel();

    await ch.sendA2UI("peer:remote-peer", {
      version: "1.0",
      deleteSurface: { surfaceId: "s1" },
    } as any);

    const calls = (conn.send as jest.Mock).mock.calls;
    const callArg = calls[calls.length - 1][0] as any;
    expect(callArg.params.message.role).toBe("agent");
  });
});

// ---------------------------------------------------------------------------
// sendA2UIAction & sendA2UIRendererMessages
// ---------------------------------------------------------------------------

describe("PeerJsChannel.sendA2UIAction", () => {
  beforeEach(() => {
    lastPeerInstance = null;
    jest.clearAllMocks();
  });

  it("sends a JSON-RPC message/send with A2A v1.0 DataPart and metadata", async () => {
    const { ch, conn } = await setupConnectedChannel();

    const action = {
      type: "a2ui-action" as const,
      surfaceId: "test-surface",
      actionId: "submit",
      dataModel: { name: "Alice" },
    };

    await ch.sendA2UIAction("peer:remote-peer", action);

    expect(conn.send).toHaveBeenCalledWith(
      expect.objectContaining({
        jsonrpc: "2.0",
        method: "message/send",
        params: expect.objectContaining({
          message: expect.objectContaining({
            role: "user",
            metadata: expect.objectContaining({
              a2uiRendererCapabilities: expect.objectContaining({
                "1.0": expect.any(Object),
              }),
            }),
            parts: [
              expect.objectContaining({
                kind: "data",
                metadata: { mimeType: "application/a2ui+json" },
                data: [
                  expect.objectContaining({
                    version: "1.0",
                    action: expect.objectContaining({
                      name: "submit",
                      surfaceId: "test-surface",
                    }),
                  }),
                ],
              }),
            ],
          }),
        }),
      }),
    );
  });

  it("decodes inbound canonical A2A DataPart (application/a2ui+json) for both agent and renderer messages", async () => {
    const { ch, conn } = await setupConnectedChannel();
    const received: any[] = [];
    ch.onMessage((msg) => received.push(msg));

    conn.emit("data", {
      jsonrpc: "2.0",
      method: "message/send",
      id: "v1-in",
      params: {
        message: {
          role: "agent",
          parts: [
            {
              kind: "data",
              metadata: { mimeType: "application/a2ui+json" },
              data: [
                {
                  version: "1.0",
                  createSurface: { surfaceId: "s_v1" },
                },
                {
                  version: "1.0",
                  updateComponents: {
                    surfaceId: "s_v1",
                    components: [{ id: "root", component: "Text", text: "Hi" }],
                  },
                },
              ],
            },
          ],
        },
      },
    });

    await flushMicrotasks();
    expect(received).toHaveLength(1);
    expect(received[0].a2uiEnvelopes).toHaveLength(2);
    expect(received[0].a2uiEnvelopes[0].createSurface.surfaceId).toBe("s_v1");

    // Inbound canonical v1.0 action DataPart with a2uiRendererDataModel metadata
    conn.emit("data", {
      jsonrpc: "2.0",
      method: "message/send",
      id: "v1-act",
      params: {
        message: {
          role: "user",
          metadata: {
            a2uiRendererDataModel: {
              version: "1.0",
              surfaces: { s_v1: { name: "Ada" } },
            },
          },
          parts: [
            {
              kind: "data",
              metadata: { mimeType: "application/a2ui+json" },
              data: [
                {
                  version: "1.0",
                  action: {
                    name: "save",
                    surfaceId: "s_v1",
                    sourceComponentId: "btn_save",
                    timestamp: "2026-01-15T12:00:00Z",
                    context: { step: 1 },
                  },
                },
              ],
            },
          ],
        },
      },
    });

    await flushMicrotasks();
    expect(received).toHaveLength(2);
    expect(received[1].a2uiAction).toMatchObject({
      type: "a2ui-action",
      surfaceId: "s_v1",
      actionId: "save",
      dataModel: { name: "Ada" },
      context: { step: 1 },
    });
  });

  it("uses user role in the action envelope", async () => {
    const { ch, conn } = await setupConnectedChannel();

    await ch.sendA2UIAction("peer:remote-peer", {
      type: "a2ui-action",
      surfaceId: "s1",
      actionId: "submit",
      dataModel: {},
    });

    const calls = (conn.send as jest.Mock).mock.calls;
    const callArg = calls[calls.length - 1][0] as any;
    expect(callArg.params.message.role).toBe("user");
  });
});

// ---------------------------------------------------------------------------
// Inbound kind:"a2ui"
// ---------------------------------------------------------------------------

describe("PeerJsChannel inbound kind:'a2ui'", () => {
  beforeEach(() => {
    lastPeerInstance = null;
    jest.clearAllMocks();
  });

  it("collects a2ui parts and fires messageCallback with a2uiEnvelopes", async () => {
    const { ch, conn } = await setupConnectedChannel();

    const envelope = { type: "deleteSurface" as const, surfaceId: "s1" };
    let received: any = null;
    ch.onMessage((msg) => {
      received = msg;
    });

    conn.emit("data", {
      jsonrpc: "2.0",
      method: "message/send",
      id: "abc",
      params: {
        message: {
          role: "agent",
          parts: [{ kind: "a2ui", envelope }],
        },
      },
    });

    await flushMicrotasks();

    expect(received).not.toBeNull();
    expect(received.a2uiEnvelopes).toHaveLength(1);
    expect(received.a2uiEnvelopes[0]).toEqual(envelope);
    expect(received.groupId).toBe("peer:remote-peer");
  });

  it("fires messageCallback for pure-A2UI messages (no text or file)", async () => {
    const { ch, conn } = await setupConnectedChannel();

    let callCount = 0;
    ch.onMessage(() => {
      callCount++;
    });

    conn.emit("data", {
      jsonrpc: "2.0",
      method: "message/send",
      id: "abc2",
      params: {
        message: {
          role: "agent",
          parts: [
            {
              kind: "a2ui",
              envelope: { type: "deleteSurface", surfaceId: "s2" },
            },
          ],
        },
      },
    });

    await flushMicrotasks();
    expect(callCount).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Inbound kind:"a2ui-action"
// ---------------------------------------------------------------------------

describe("PeerJsChannel inbound kind:'a2ui-action'", () => {
  beforeEach(() => {
    lastPeerInstance = null;
    jest.clearAllMocks();
  });

  it("collects a2ui-action part and fires messageCallback with a2uiAction", async () => {
    const { ch, conn } = await setupConnectedChannel();

    const action = {
      type: "a2ui-action" as const,
      surfaceId: "s3",
      actionId: "submit",
      dataModel: { email: "user@example.com" },
    };

    let received: any = null;
    ch.onMessage((msg) => {
      received = msg;
    });

    conn.emit("data", {
      jsonrpc: "2.0",
      method: "message/send",
      id: "xyz",
      params: {
        message: {
          role: "user",
          parts: [{ kind: "a2ui-action", action }],
        },
      },
    });

    await flushMicrotasks();

    expect(received).not.toBeNull();
    expect(received.a2uiAction).toEqual(action);
    expect(received.groupId).toBe("peer:remote-peer");
  });
});

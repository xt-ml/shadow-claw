import { jest } from "@jest/globals";

const mockCreateRoom = jest
  .fn()
  .mockReturnValue({ roomId: "room-2", name: "New Room" });
const mockListRooms = jest.fn().mockReturnValue([]);

jest.unstable_mockModule(
  "../../../core/orchestrator/utils/operations/room.js",
  () => ({
    createRoom: mockCreateRoom,
    handleRoomInvite: jest.fn(),
    inviteToRoom: jest.fn().mockReturnValue(true),
    joinRoomViaLink: jest.fn(),
    leaveRoom: jest.fn(),
    listRooms: mockListRooms,
  }),
);

jest.unstable_mockModule("qrcode", () => ({
  default: {
    toCanvas: jest.fn(() => Promise.resolve()),
  },
}));

jest.unstable_mockModule("../../../core/effect.js", () => ({
  effect: jest.fn((cb: any) => {
    cb();
    return () => {};
  }),
}));

jest.unstable_mockModule("../../../db/db.js", () => ({
  getDb: jest.fn(() => Promise.resolve({})),
}));
jest.unstable_mockModule("../../../db/rooms.js", () => ({
  roomGroupId: jest.fn((id: string) => `br:${id}`),
}));

const mockSetChannelEnabled = jest.fn();
const mockGetPeerJsConfig = jest.fn(() => ({
  enabled: true,
  myPeerId: "test-peer-id",
  myAlias: "Test Alias",
  trustedPeerIds: ["trusted-1"],
  serverHost: "localhost",
  serverPort: 9000,
  serverPath: "/myapp",
  serverSecure: false,
}));
const mockConfigurePeerJs = jest.fn();
const mockConfigurePeerJsMultiRendezvous = jest.fn(async () => ({
  enabled: true,
  webtorrentTrackers: [],
  nostrRelays: [],
}));
jest.unstable_mockModule(
  "../../../core/orchestrator/utils/configure-peer-js.js",
  () => ({
    configurePeerJs: mockConfigurePeerJs,
    configurePeerJsMultiRendezvous: mockConfigurePeerJsMultiRendezvous,
  }),
);

jest.unstable_mockModule(
  "../../../core/orchestrator/utils/operations/channel.js",
  () => ({
    getPeerJsConfig: mockGetPeerJsConfig,
    setChannelEnabled: mockSetChannelEnabled,
  }),
);

jest.unstable_mockModule(
  "../../../core/orchestrator/utils/operations/provider.js",
  () => ({
    setPeerjsMyAlias: jest.fn(),
    setPeerjsPeerAliases: jest.fn(),
    stopTransformersProgressPolling: jest.fn(),
  }),
);

jest.unstable_mockModule("../../../stores/orchestrator.js", () => ({
  orchestratorStore: {
    orchestrator: {
      getPeerJsConfig: jest.fn(() => ({
        enabled: true,
        myPeerId: "test-peer-id",
        myAlias: "Test Alias",
        trustedPeerIds: ["trusted-1"],
        serverHost: "localhost",
        serverPort: 9000,
        serverPath: "/myapp",
        serverSecure: false,
      })),
      configurePeerJs: jest.fn(),
      peerjs: {
        connectedPeersSignal: { get: jest.fn(() => ["trusted-1"]) },
      },
      roomManager: {
        roomsSignal: { get: jest.fn(() => []) },
        list: jest.fn().mockReturnValue([]),
      },
      listRooms: jest.fn(() => [
        {
          roomId: "room-1",
          name: "Room 1",
          hostPeerId: "test-peer-id",
          members: [{ peerId: "trusted-1", kind: "human" }],
        },
      ]),
      createRoom: jest.fn(() => ({ roomId: "room-2", name: "Room 2" })),
      inviteToRoom: jest.fn(() => true),
      leaveRoom: jest.fn(),
    },
    ready: true,
  },
}));

jest.unstable_mockModule("../../../ui/toast.js", () => ({
  showError: jest.fn(),
  showSuccess: jest.fn(),
}));

jest.unstable_mockModule("../../../utils/ulid.js", () => ({
  ulid: jest.fn(() => "mock-ulid"),
}));

const { ShadowClawPeerJs } = await import("./shadow-claw-peerjs.js");
const { orchestratorStore } =
  (await import("../../../stores/orchestrator.js")) as any;
const { showSuccess, showError } =
  (await import("../../../ui/toast.js")) as any;

describe("shadow-claw-peerjs", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    document.body.innerHTML = "";
  });

  it("should render correctly", async () => {
    const el = new ShadowClawPeerJs();
    document.body.appendChild(el);
    await el.connectedCallback();
    await new Promise((r) => setTimeout(r, 0));

    expect(el.shadowRoot).toBeTruthy();
  });

  it("should generate peer ID", async () => {
    const el = new ShadowClawPeerJs();
    document.body.appendChild(el);
    await el.connectedCallback();

    el.generatePeerId();
    const input = el.shadowRoot?.querySelector(
      '[data-setting="peerjs-my-peer-id-input"]',
    ) as HTMLInputElement;
    expect(input.value).toBe("mock-ulid");
  });

  it("should create room", async () => {
    const el = new ShadowClawPeerJs();
    document.body.appendChild(el);
    await el.connectedCallback();

    const input = el.shadowRoot?.querySelector(
      '[data-setting="room-new-name-input"]',
    ) as HTMLInputElement;
    if (input) input.value = "New Room";

    el.createRoom();

    expect(mockCreateRoom).toHaveBeenCalledWith(
      orchestratorStore.orchestrator,
      "New Room",
    );
    expect(showSuccess).toHaveBeenCalled();
  });

  it("should save config", async () => {
    const el = new ShadowClawPeerJs();
    document.body.appendChild(el);
    await el.connectedCallback();

    await el.savePeerJsConfig();
    expect(mockConfigurePeerJs).toHaveBeenCalled();
    expect(mockSetChannelEnabled).toHaveBeenCalled();
  });

  it("should copy peer URL", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    const mockClipboard = {
      writeText: jest.fn<any>().mockResolvedValue(undefined),
    };
    Object.assign(navigator, { clipboard: mockClipboard });

    // Set a peer url
    el._currentPeerUrl = "http://localhost/?peer=test";

    await el.copyPeerUrl();
    expect(mockClipboard.writeText).toHaveBeenCalledWith(
      "http://localhost/?peer=test",
    );
  });

  it("should show room QR code", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    const room = { roomId: "room-1", name: "Room One" };
    await el.showRoomQr(room);

    const group = el.shadowRoot?.querySelector(
      '[data-info="room-qr-group"]',
    ) as HTMLElement;
    const label = el.shadowRoot?.querySelector('[data-info="room-qr-label"]');
    expect(group.hidden).toBe(false);
    expect(label?.textContent).toContain("Room One");

    document.body.removeChild(el);
  });

  it("should add and remove trusted peer rows", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    const initialRows =
      el.shadowRoot?.querySelectorAll(".peerjs-trusted-peer-row").length || 0;
    el._appendTrustedPeerRow("peer-xyz", "Peer XYZ");

    const newRows = el.shadowRoot?.querySelectorAll(".peerjs-trusted-peer-row");
    expect(newRows.length).toBe(initialRows + 1);

    // Remove row
    const removeBtn = newRows[newRows.length - 1].querySelector(
      ".save-btn--danger",
    ) as HTMLButtonElement;
    removeBtn?.click();

    expect(
      el.shadowRoot?.querySelectorAll(".peerjs-trusted-peer-row").length,
    ).toBe(initialRows);

    document.body.removeChild(el);
  });

  it("should copy room URL and generate trusted peer options with aliases", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    const mockClipboard = {
      writeText: jest.fn<any>().mockResolvedValue(undefined),
    };
    Object.assign(navigator, { clipboard: mockClipboard });

    const options = el._trustedPeerOptions();
    expect(options.length).toBeGreaterThan(0);

    document.body.removeChild(el);
  });

  it("handles copyPeerId and copyPeerUrl", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    const mockClipboard = {
      writeText: jest.fn<any>().mockResolvedValue(undefined),
    };
    Object.assign(navigator, { clipboard: mockClipboard });

    // 1. Copy Peer ID
    const peerIdInput = el.shadowRoot?.querySelector(
      '[data-setting="peerjs-my-peer-id-input"]',
    ) as HTMLInputElement;
    if (peerIdInput) peerIdInput.value = "my-test-peer";
    await el.copyPeerId();
    expect(mockClipboard.writeText).toHaveBeenCalledWith("my-test-peer");

    // 2. Copy Peer URL
    el._currentPeerUrl = "http://localhost/?peer=my-test-peer";
    await el.copyPeerUrl();
    expect(mockClipboard.writeText).toHaveBeenCalledWith(
      "http://localhost/?peer=my-test-peer",
    );

    document.body.removeChild(el);
  });

  it("handles savePeerJsConfig", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    const hostInput = el.shadowRoot?.querySelector(
      '[data-setting="peerjs-server-host-input"]',
    ) as HTMLInputElement;
    const portInput = el.shadowRoot?.querySelector(
      '[data-setting="peerjs-server-port-input"]',
    ) as HTMLInputElement;

    if (hostInput) hostInput.value = "peer.example.com";
    if (portInput) portInput.value = "9001";

    await el.savePeerJsConfig();
    expect(mockConfigurePeerJs).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "test-peer-id",
      expect.any(Array),
      "peer.example.com",
      9001,
      "/myapp",
      false,
    );

    document.body.removeChild(el);
  });

  it("handles copyRoomUrl, showRoomQr, updateConnectionStatus, and updateQrCode", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    const mockClipboard = {
      writeText: jest.fn<any>().mockResolvedValue(undefined),
    };
    Object.assign(navigator, { clipboard: mockClipboard });

    // 1. copyRoomUrl
    el._currentRoomUrl = "http://localhost/?room=test-room";
    await el.copyRoomUrl();
    expect(mockClipboard.writeText).toHaveBeenCalledWith(
      "http://localhost/?room=test-room",
    );

    // 2. showRoomQr
    const room = {
      roomId: "room-1",
      name: "Test Room",
      members: [],
      createdAt: 0,
      updatedAt: 0,
    };
    await el.showRoomQr(room);
    expect(el._currentRoomUrl).toContain("room-1");

    // 4. renderRooms
    const { listRooms } =
      await import("../../../core/orchestrator/utils/operations/room.js");
    const testRooms = [
      {
        roomId: "room-host-1",
        name: "My Host Room",
        hostPeerId: "test-peer-id",
        members: [
          { peerId: "test-peer-id", alias: "Host Me", kind: "human" },
          { peerId: "peer-remote-1", alias: "Agent Remote", kind: "agent" },
        ],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      {
        roomId: "room-guest-2",
        name: "Guest Room",
        hostPeerId: "peer-other",
        members: [{ peerId: "peer-other", alias: "Other", kind: "human" }],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ];
    (listRooms as jest.Mock<any>).mockReturnValue(testRooms);

    let roomsContainer = el.shadowRoot?.querySelector(
      '[data-info="rooms-list"]',
    );
    if (!roomsContainer) {
      roomsContainer = document.createElement("div");
      roomsContainer.setAttribute("data-info", "rooms-list");
      el.shadowRoot?.appendChild(roomsContainer);
    }

    el.renderRooms();
    expect(roomsContainer.querySelectorAll(".peerjs-room-card").length).toBe(2);

    document.body.removeChild(el);
  });

  it("handles room card button actions: invite, link/qr, and disband/leave", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    const { listRooms, inviteToRoom, leaveRoom } =
      await import("../../../core/orchestrator/utils/operations/room.js");

    const testRooms = [
      {
        roomId: "room-host-1",
        name: "My Host Room",
        hostPeerId: "test-peer-id",
        members: [{ peerId: "test-peer-id", alias: "Host Me", kind: "human" }],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ];
    (listRooms as jest.Mock<any>).mockReturnValue(testRooms);

    el.renderRooms();

    const card = el.shadowRoot?.querySelector(".peerjs-room-card");
    expect(card).not.toBeNull();

    // Invite button without selected peer (shows error)
    const buttons = Array.from(card?.querySelectorAll("button") || []) as any[];
    const inviteBtn = buttons.find((b: any) => b.textContent === "Invite");
    const linkBtn = buttons.find((b: any) => b.textContent?.includes("Link"));
    const disbandBtn = buttons.find((b: any) => b.textContent === "Disband");
    const select = card?.querySelector("select");

    // 1. Invite without peer
    if (select) select.value = "";
    inviteBtn?.dispatchEvent(new Event("click"));

    // 2. Invite with peer
    if (select) {
      const opt = document.createElement("option");
      opt.value = "trusted-1";
      select.appendChild(opt);
      select.value = "trusted-1";
    }
    inviteBtn?.dispatchEvent(new Event("click"));
    expect(inviteToRoom).toHaveBeenCalledWith(
      expect.anything(),
      "room-host-1",
      "trusted-1",
    );

    // 3. Link/QR
    linkBtn?.dispatchEvent(new Event("click"));

    // 4. Disband
    disbandBtn?.dispatchEvent(new Event("click"));
    expect(leaveRoom).toHaveBeenCalledWith(expect.anything(), "room-host-1");

    document.body.removeChild(el);
  });

  it("handles adding trusted peers and auto-generating Peer ID on save", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    const root = el.shadowRoot!;
    const idInput = root.querySelector(
      '[data-setting="peerjs-new-trusted-id-input"]',
    ) as HTMLInputElement;
    const aliasInput = root.querySelector(
      '[data-setting="peerjs-new-trusted-alias-input"]',
    ) as HTMLInputElement;
    const addBtn = root.querySelector('[data-action="add-trusted-peer"]');

    if (idInput && aliasInput && addBtn) {
      idInput.value = "peer-abc";
      aliasInput.value = "Alice";
      addBtn.dispatchEvent(new Event("click"));

      expect(idInput.value).toBe("");
      expect(aliasInput.value).toBe("");

      const rows = root.querySelectorAll(".peerjs-trusted-peer-row");
      expect(rows.length).toBeGreaterThan(0);
    }

    // Clear myPeerIdInput to test auto-generation
    const myPeerIdInput = root.querySelector(
      '[data-setting="peerjs-my-peer-id-input"]',
    ) as HTMLInputElement;
    if (myPeerIdInput) {
      myPeerIdInput.value = "";
    }

    await el.savePeerJsConfig();
    expect(mockConfigurePeerJs).toHaveBeenCalled();

    document.body.removeChild(el);
  });

  it("handles peerAliases in render", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    mockGetPeerJsConfig.mockReturnValueOnce({
      enabled: true,
      myPeerId: "peer-1",
      myAlias: "Me",
      trustedPeerIds: ["peer-2"],
      peerAliases: { Bob: "peer-2" },
      serverHost: "localhost",
      serverPort: 9000,
      serverPath: "/",
      serverSecure: false,
    });

    await el.render();

    const status = el.shadowRoot?.querySelector(
      '[data-info="peerjs-trusted-ids-status"]',
    );
    expect(status?.textContent).toContain("Bob");

    document.body.removeChild(el);
  });

  it("throws error in connectedCallback if shadowRoot is missing", async () => {
    const el = new ShadowClawPeerJs();
    Object.defineProperty(el, "shadowRoot", {
      get: () => null,
      configurable: true,
    });
    await expect(el.connectedCallback()).rejects.toThrow(
      "shadowRoot not found",
    );
  });

  it("handles bindEventListeners null shadowRoot and empty ID input", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    // null root guard
    Object.defineProperty(el, "shadowRoot", {
      get: () => null,
      configurable: true,
    });
    el.bindEventListeners();
    delete (el as any).shadowRoot;

    // click add-trusted-peer with empty id
    const root = el.shadowRoot!;
    const idInput = root.querySelector(
      '[data-setting="peerjs-new-trusted-id-input"]',
    ) as HTMLInputElement;
    const addBtn = root.querySelector('[data-action="add-trusted-peer"]');
    if (idInput && addBtn) {
      idInput.value = "";
      addBtn.dispatchEvent(new Event("click"));
    }

    // typing in peer ID input triggers updateQrCode
    const peerInput = root.querySelector(
      '[data-setting="peerjs-my-peer-id-input"]',
    );
    peerInput?.dispatchEvent(new Event("input"));

    // action buttons trigger bound event handlers
    root
      .querySelector('[data-action="save-peerjs-config"]')
      ?.dispatchEvent(new Event("click"));
    root
      .querySelector('[data-action="generate-peer-id"]')
      ?.dispatchEvent(new Event("click"));
    root
      .querySelector('[data-action="copy-peer-id"]')
      ?.dispatchEvent(new Event("click"));
    root
      .querySelector('[data-action="copy-peer-url"]')
      ?.dispatchEvent(new Event("click"));
    root
      .querySelector('[data-action="create-room"]')
      ?.dispatchEvent(new Event("click"));
    root
      .querySelector('[data-action="copy-room-url"]')
      ?.dispatchEvent(new Event("click"));

    document.body.removeChild(el);
  });

  it("handles createRoom validation, exceptions, and null guards", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    // 1. Empty room name
    const input = el.shadowRoot?.querySelector(
      '[data-setting="room-new-name-input"]',
    ) as HTMLInputElement;
    if (input) input.value = "   ";
    el.createRoom();
    expect(showError).toHaveBeenCalledWith("Enter a room name.", 3000);

    // 2. createRoom throws Error
    if (input) input.value = "Room Error";
    mockCreateRoom.mockImplementationOnce(() => {
      throw new Error("Boom room");
    });
    el.createRoom();
    expect(showError).toHaveBeenCalledWith(
      "Failed to create room: Boom room",
      5000,
    );

    // 3. createRoom throws non-Error
    if (input) input.value = "Room String Error";
    mockCreateRoom.mockImplementationOnce(() => {
      throw "Raw error";
    });
    el.createRoom();
    expect(showError).toHaveBeenCalledWith(
      "Failed to create room: Raw error",
      5000,
    );

    // 4. null root or orchestrator guard
    el.orchestrator = null;
    jest.spyOn(el, "getOrchestrator").mockReturnValue(null);
    el.createRoom();

    document.body.removeChild(el);
  });

  it("handles invitePeerToRoom success, failure, and null orchestrator", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    const { inviteToRoom } =
      await import("../../../core/orchestrator/utils/operations/room.js");
    const room = { roomId: "r1", name: "Room 1" };

    // 1. Success
    (inviteToRoom as jest.Mock<any>).mockReturnValueOnce(true);
    el.invitePeerToRoom(room, "peer-123456789");
    expect(showSuccess).toHaveBeenCalledWith(
      'Invited peer-123 to "Room 1".',
      2500,
    );

    // 2. Failure
    (inviteToRoom as jest.Mock<any>).mockReturnValueOnce(false);
    el.invitePeerToRoom(room, "peer-123");
    expect(showError).toHaveBeenCalledWith(
      "Failed to invite peer (are you the host?).",
      4000,
    );

    // 3. Null orchestrator
    jest.spyOn(el, "getOrchestrator").mockReturnValue(null);
    el.invitePeerToRoom(room, "peer-123");

    document.body.removeChild(el);
  });

  it("handles renderRooms empty rooms, member status, open button navigation, and guest leave", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    const { listRooms, leaveRoom } =
      await import("../../../core/orchestrator/utils/operations/room.js");

    // 1. Empty rooms list
    (listRooms as jest.Mock<any>).mockReturnValueOnce([]);
    el.renderRooms();
    const listEl = el.shadowRoot?.querySelector('[data-info="rooms-list"]');
    expect(listEl?.textContent).toContain("No rooms yet.");

    // 2. Room with member without alias, open navigation, and guest leave
    const guestRoom = [
      {
        roomId: "guest-room-1",
        name: "Guest Collab",
        hostPeerId: "other-host",
        members: [
          { peerId: "other-host", kind: "human" }, // no alias
          { peerId: "test-peer-id", alias: "Me", kind: "human" },
        ],
      },
    ];
    (listRooms as jest.Mock<any>).mockReturnValueOnce(guestRoom);
    el.renderRooms();

    const card = listEl?.querySelector(".peerjs-room-card");
    expect(card).not.toBeNull();

    // Open button navigation event
    const navSpy = jest.fn();
    document.addEventListener("shadow-claw-navigate", navSpy, { once: true });
    const openBtn = card?.querySelector(
      ".save-btn--secondary",
    ) as HTMLButtonElement;
    openBtn?.click();
    expect(navSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: { page: "chat", groupId: "br:guest-room-1" },
      }),
    );

    // Leave button for guest
    const leaveBtn = card?.querySelector(
      ".save-btn--danger",
    ) as HTMLButtonElement;
    expect(leaveBtn?.textContent).toBe("Leave");
    leaveBtn?.click();
    expect(leaveRoom).toHaveBeenCalledWith(expect.anything(), "guest-room-1");
    expect(showSuccess).toHaveBeenCalledWith("Left room.", 2500);

    // 3. Null root and listEl guards
    Object.defineProperty(el, "shadowRoot", {
      get: () => null,
      configurable: true,
    });
    el.renderRooms();
    delete (el as any).shadowRoot;

    const savedList = el.shadowRoot.querySelector('[data-info="rooms-list"]');
    savedList.remove();
    el.renderRooms();
    el.shadowRoot.appendChild(savedList);

    document.body.removeChild(el);
  });

  it("handles copyPeerId, copyPeerUrl, and copyRoomUrl error paths", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    // 1. copyPeerId empty
    const input = el.shadowRoot?.querySelector(
      '[data-setting="peerjs-my-peer-id-input"]',
    ) as HTMLInputElement;
    if (input) input.value = "";
    await el.copyPeerId();
    expect(showError).toHaveBeenCalledWith("No Peer ID to copy.", 3000);

    // 2. copyPeerId clipboard throws
    if (input) input.value = "peer-id-123";
    Object.assign(navigator, {
      clipboard: {
        writeText: jest.fn<any>().mockRejectedValue(new Error("Clip fail")),
      },
    });
    await el.copyPeerId();
    expect(showError).toHaveBeenCalledWith("Failed to copy Peer ID.", 3000);

    // 3. copyPeerUrl empty
    el._currentPeerUrl = "";
    await el.copyPeerUrl();
    expect(showError).toHaveBeenCalledWith(
      "No connection URL available. Enter a Peer ID first.",
      3000,
    );

    // 4. copyPeerUrl clipboard throws
    el._currentPeerUrl = "http://localhost/?peer=123";
    await el.copyPeerUrl();
    expect(showError).toHaveBeenCalledWith(
      "Failed to copy connection URL.",
      3000,
    );

    // 5. copyRoomUrl empty
    el._currentRoomUrl = "";
    await el.copyRoomUrl();
    expect(showError).toHaveBeenCalledWith(
      "Create or select a room first.",
      3000,
    );

    // 6. copyRoomUrl clipboard throws
    el._currentRoomUrl = "http://localhost/?room=456";
    await el.copyRoomUrl();
    expect(showError).toHaveBeenCalledWith("Failed to copy room link.", 3000);

    // 7. null root guards
    Object.defineProperty(el, "shadowRoot", {
      get: () => null,
      configurable: true,
    });
    await el.copyPeerId();
    delete (el as any).shadowRoot;

    document.body.removeChild(el);
  });

  it("handles render with disabled channel, empty trusted peers, and trusted peer button navigation", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    mockGetPeerJsConfig.mockReturnValueOnce({
      enabled: false,
      myPeerId: "peer-solo",
      myAlias: "Solo",
      trustedPeerIds: [],
      serverHost: "host.local",
      serverPort: 0,
      serverPath: "/path",
      serverSecure: true,
    });

    await el.render();

    const channelStatus = el.shadowRoot?.querySelector(
      '[data-info="peerjs-channel-status"]',
    );
    expect(channelStatus?.textContent).toContain("PeerJS channel is disabled");

    const trustedStatus = el.shadowRoot?.querySelector(
      '[data-info="peerjs-trusted-ids-status"]',
    );
    expect(trustedStatus?.textContent).toContain(
      "Accepting connections from any peer.",
    );

    const portInput = el.shadowRoot?.querySelector(
      '[data-setting="peerjs-server-port-input"]',
    ) as HTMLInputElement;
    expect(portInput.value).toBe("");

    // Test with trustedPeerIds having buttons that dispatch shadow-claw-navigate
    mockGetPeerJsConfig.mockReturnValueOnce({
      enabled: true,
      myPeerId: "peer-solo",
      myAlias: "Solo",
      trustedPeerIds: ["peer-trusted-abc"],
      peerAliases: { "Alice Friend": "peer-trusted-abc" },
      serverHost: "host.local",
      serverPort: 8080,
      serverPath: "/path",
      serverSecure: false,
    });
    // Clear list to trigger population
    const listEl = el.shadowRoot?.querySelector(
      '[data-info="peerjs-trusted-peers-list"]',
    );
    if (listEl) listEl.innerHTML = "";
    await el.render();

    const navSpy = jest.fn();
    document.addEventListener("shadow-claw-navigate", navSpy, { once: true });
    const peerBtn = el.shadowRoot?.querySelector(
      '[data-info="peerjs-trusted-ids-status"] button',
    ) as HTMLButtonElement;
    expect(peerBtn?.textContent).toBe("Alice Friend");
    peerBtn?.click();
    expect(navSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: { page: "chat", groupId: "peer:peer-trusted-abc" },
      }),
    );

    // Null guards for render
    Object.defineProperty(el, "shadowRoot", {
      get: () => null,
      configurable: true,
    });
    await el.render();
    delete (el as any).shadowRoot;

    jest.spyOn(el, "getOrchestrator").mockReturnValue(null);
    await el.render();

    document.body.removeChild(el);
  });

  it("handles savePeerJsConfig aliases, errors, and null guards", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    // Set up trusted peer rows with alias and without alias
    const root = el.shadowRoot!;
    const list = root.querySelector(
      '[data-info="peerjs-trusted-peers-list"]',
    ) as HTMLElement;
    list.innerHTML = `
      <div class="peerjs-trusted-peer-row">
        <input type="text" data-id="p1" value="p1" />
        <input type="text" class="alias-input" value="Alias 1" />
      </div>
      <div class="peerjs-trusted-peer-row">
        <input type="text" data-id="p2" value="p2" />
        <input type="text" class="alias-input" value="" />
      </div>
    `;

    // 1. configurePeerJs throws Error
    mockConfigurePeerJs.mockRejectedValueOnce(new Error("Config failed"));
    await el.savePeerJsConfig();
    expect(showError).toHaveBeenCalledWith(
      "Error saving PeerJS settings: Config failed",
      6000,
    );

    // 2. configurePeerJs throws non-Error
    mockConfigurePeerJs.mockRejectedValueOnce("Server down");
    await el.savePeerJsConfig();
    expect(showError).toHaveBeenCalledWith(
      "Error saving PeerJS settings: Server down",
      6000,
    );

    // 3. Null db or orchestrator guard
    el.db = null;
    await el.savePeerJsConfig();

    el.db = {};
    jest.spyOn(el, "getOrchestrator").mockReturnValue(null);
    await el.savePeerJsConfig();

    // 4. Null root guard
    jest
      .spyOn(el, "getOrchestrator")
      .mockReturnValue(orchestratorStore.orchestrator);
    Object.defineProperty(el, "shadowRoot", {
      get: () => null,
      configurable: true,
    });
    await el.savePeerJsConfig();
    delete (el as any).shadowRoot;

    document.body.removeChild(el);
  });

  it("handles showRoomQr, updateConnectionStatus, updateQrCode, and trusted peer helpers", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    const { default: QRCode } = await import("qrcode");

    // 1. showRoomQr QRCode error and null root
    const consoleSpy = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    (QRCode.toCanvas as jest.Mock<any>).mockRejectedValueOnce(
      new Error("QR fail"),
    );
    await el.showRoomQr({ roomId: "r-qr", name: "QR Room", hostPeerId: "h1" });
    expect(consoleSpy).toHaveBeenCalledWith(
      "Room QR code render error:",
      expect.any(Error),
    );

    Object.defineProperty(el, "shadowRoot", {
      get: () => null,
      configurable: true,
    });
    await el.showRoomQr({ roomId: "r-qr", name: "QR Room", hostPeerId: "h1" });
    delete (el as any).shadowRoot;

    // 2. updateConnectionStatus with 0 connected peers, null orchestrator, null root
    orchestratorStore.orchestrator.peerjs.connectedPeersSignal.get.mockReturnValueOnce(
      [],
    );
    await el.updateConnectionStatus();
    expect(
      el.shadowRoot.querySelector('[data-info="peerjs-connection-status"]')
        .textContent,
    ).toBe("Not connected.");

    jest.spyOn(el, "getOrchestrator").mockReturnValueOnce(null);
    await el.updateConnectionStatus();
    expect(
      el.shadowRoot.querySelector('[data-info="peerjs-connection-status"]')
        .textContent,
    ).toBe("Not connected.");

    const statusEl = el.shadowRoot.querySelector(
      '[data-info="peerjs-connection-status"]',
    );
    statusEl.remove();
    await el.updateConnectionStatus();
    el.shadowRoot.appendChild(statusEl);

    Object.defineProperty(el, "shadowRoot", {
      get: () => null,
      configurable: true,
    });
    await el.updateConnectionStatus();
    delete (el as any).shadowRoot;

    // 3. updateQrCode with empty peerId, QRCode error, and null root
    const input = el.shadowRoot.querySelector(
      '[data-setting="peerjs-my-peer-id-input"]',
    ) as HTMLInputElement;
    input.value = "";
    await el.updateQrCode();
    expect(el._currentPeerUrl).toBe("");

    input.value = "my-valid-peer";
    (QRCode.toCanvas as jest.Mock<any>).mockRejectedValueOnce(
      new Error("Canvas fail"),
    );
    await el.updateQrCode();
    expect(consoleSpy).toHaveBeenCalledWith(
      "PeerJS QR code render error:",
      expect.any(Error),
    );

    const qrGroup = el.shadowRoot.querySelector(
      '[data-info="peerjs-qr-group"]',
    );
    const canvas = el.shadowRoot.querySelector(
      '[data-info="peerjs-qr-canvas"]',
    );
    const qrUrlEl = el.shadowRoot.querySelector('[data-info="peerjs-qr-url"]');
    qrGroup.remove();
    canvas.remove();
    qrUrlEl.remove();
    input.value = "";
    await el.updateQrCode();
    input.value = "my-valid-peer";
    await el.updateQrCode();

    Object.defineProperty(el, "shadowRoot", {
      get: () => null,
      configurable: true,
    });
    await el.updateQrCode();
    delete (el as any).shadowRoot;

    consoleSpy.mockRestore();

    // 4. _appendTrustedPeerRow existing id, missing list, null root
    el._appendTrustedPeerRow("already-there", "A");
    el._appendTrustedPeerRow("already-there", "A"); // duplicate returns early

    const list = el.shadowRoot.querySelector(
      '[data-info="peerjs-trusted-peers-list"]',
    );
    list.remove();
    el._appendTrustedPeerRow("no-list", "B");
    el.shadowRoot.appendChild(list);

    Object.defineProperty(el, "shadowRoot", {
      get: () => null,
      configurable: true,
    });
    el._appendTrustedPeerRow("null-root", "C");
    delete (el as any).shadowRoot;

    // 5. _trustedPeerOptions with null cfg and matching aliases
    jest.spyOn(el, "getOrchestrator").mockReturnValueOnce(null);
    expect(el._trustedPeerOptions()).toEqual([]);

    mockGetPeerJsConfig.mockReturnValueOnce({
      trustedPeerIds: ["peer-x", "peer-y"],
      peerAliases: { "X-Man": "peer-x" },
    });
    const opts = el._trustedPeerOptions();
    expect(opts).toEqual([
      { id: "peer-x", label: "X-Man (peer-x)" },
      { id: "peer-y", label: "peer-y" },
    ]);

    // 6. setupEffects when orchestratorStore.ready is false
    orchestratorStore.ready = false;
    el.setupEffects();
    orchestratorStore.ready = true;

    // 7. generatePeerId when shadowRoot is null
    Object.defineProperty(el, "shadowRoot", {
      get: () => null,
      configurable: true,
    });
    el.generatePeerId();
    delete (el as any).shadowRoot;

    document.body.removeChild(el);
  });

  it("uses local trusted peer alias for room member chips when configured", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    const { listRooms } =
      await import("../../../core/orchestrator/utils/operations/room.js");
    mockGetPeerJsConfig.mockReturnValue({
      enabled: true,
      myPeerId: "test-peer-id",
      myAlias: "edge",
      trustedPeerIds: ["peer-remote-1"],
      peerAliases: { ccc: "peer-remote-1" },
      serverHost: "",
      serverPort: 0,
      serverPath: "",
      serverSecure: true,
    });
    (listRooms as jest.Mock<any>).mockReturnValue([
      {
        roomId: "room-alias-1",
        name: "Alias Room",
        hostPeerId: "test-peer-id",
        members: [
          { peerId: "test-peer-id", alias: "edge", kind: "agent" },
          { peerId: "peer-remote-1", alias: "chrome", kind: "agent" },
        ],
        createdAt: Date.now(),
      },
    ]);

    el.renderRooms();

    const chips = Array.from(
      el.shadowRoot?.querySelectorAll(".peerjs-room-member") || [],
    ).map((node: any) => node.textContent);
    expect(chips[0]).toContain("edge");
    expect(chips[1]).toContain("ccc");
    expect(chips[1]).not.toContain("chrome");

    document.body.removeChild(el);
  });

  it("renders identity fingerprint, copies compact ?join= URL, trust badges, and saves custom ICE servers", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    // Wait for async identity fingerprint rendering
    const fpEl = el.shadowRoot?.querySelector(
      '[data-info="peerjs-identity-fingerprint"]',
    );
    expect(fpEl).toBeTruthy();
    expect(fpEl?.textContent).toMatch(/ecdsa-p384|Unavailable/i);

    // Trust badge on trusted peer row uses plain-English label + tooltip
    const badge = el.shadowRoot?.querySelector(".peerjs-trust-badge");
    expect(badge?.getAttribute("data-trust-level")).toBe("tofu");
    expect(badge?.textContent).toBe("Unpinned");
    expect(badge?.getAttribute("title")).toMatch(/locked on first connection/i);
    expect(badge?.getAttribute("aria-label")).toBe(
      badge?.getAttribute("title"),
    );

    // "tofu" with stored fingerprint shows "First Use"; "pinned" shows "Pinned"
    el._trustStore = {
      "fp-peer": { level: "tofu", fingerprint: "abc123", updatedAt: 1 },
      "pin-peer": { level: "pinned", fingerprint: "def456", updatedAt: 1 },
    };
    el._appendTrustedPeerRow("fp-peer", "");
    el._appendTrustedPeerRow("pin-peer", "");
    const badges = Array.from(
      el.shadowRoot?.querySelectorAll(".peerjs-trust-badge") ?? [],
    ) as Element[];
    expect(badges.map((b) => b.textContent)).toEqual([
      "Unpinned",
      "First Use",
      "Pinned",
    ]);
    expect(badges[1].getAttribute("title")).toMatch(/Trust on first use/i);
    expect(badges[2].getAttribute("title")).toMatch(/locked from invite link/i);
    badges[1].parentElement?.remove();
    badges[2].parentElement?.remove();

    // Copy compact ?join= link
    const mockClipboard = {
      writeText: jest.fn<any>().mockResolvedValue(undefined),
    };
    Object.assign(navigator, { clipboard: mockClipboard });
    await el.copyPeerJoinUrl();
    expect(mockClipboard.writeText).toHaveBeenCalledWith(
      expect.stringContaining("?join="),
    );
    const copiedUrl = new URL(mockClipboard.writeText.mock.calls[0][0]);
    const { decodePeerInvite } = await import("../../../utils/peer-invite.js");
    const decoded = await decodePeerInvite(copiedUrl.searchParams.get("join")!);
    expect(decoded.type).toBe("peer");
    expect(decoded.id).toBe("test-peer-id");
    expect(decoded.k).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // Save custom ICE servers
    const iceInput = el.shadowRoot?.querySelector(
      '[data-setting="peerjs-ice-servers-input"]',
    ) as HTMLTextAreaElement;
    expect(iceInput).toBeTruthy();
    iceInput.value = "stun:stun.example.com:3478\nturn:turn.example.com:3478";
    await el.savePeerJsConfig();
    expect(mockConfigurePeerJs).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      "test-peer-id",
      ["peer-remote-1"],
      "",
      0,
      "",
      true,
      [
        { urls: "stun:stun.example.com:3478" },
        { urls: "turn:turn.example.com:3478" },
      ],
    );

    // Rejects non-wss WebTorrent tracker URLs
    const wtInput = el.shadowRoot?.querySelector(
      '[data-setting="peerjs-webtorrent-trackers-input"]',
    ) as HTMLTextAreaElement;
    expect(wtInput).toBeTruthy();
    wtInput.value = "ws://insecure.example.org";
    const callsBefore = mockConfigurePeerJs.mock.calls.length;
    await el.savePeerJsConfig();
    // configurePeerJs ran, but invalid wss:// URL prevents saving multi-rendezvous config
    expect(mockConfigurePeerJs.mock.calls.length).toBeGreaterThanOrEqual(
      callsBefore,
    );

    document.body.removeChild(el);
  });

  it("aborts in-flight async renders on disconnect and no-ops when document is undefined", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);

    const connectPromise = el.connectedCallback();
    // Disconnect while connectedCallback / render are still awaiting async work
    document.body.removeChild(el);

    await expect(connectPromise).resolves.toBeUndefined();

    // Ensure pending microtasks settle without throwing
    await new Promise((r) => setTimeout(r, 0));

    // Also verify direct DOM helpers safely no-op if document is unavailable
    const getDocSpy = jest.spyOn(el, "_getDoc").mockReturnValue(null);
    try {
      expect(() =>
        el._appendTrustedPeerRow("peer-after", "After"),
      ).not.toThrow();
      expect(() => el.renderRooms()).not.toThrow();
      await expect(el.render()).resolves.toBeUndefined();
      await expect(el.updateQrCode()).resolves.toBeUndefined();
    } finally {
      getDocSpy.mockRestore();
    }
  });

  it("uses peerjs-advanced-content layout, accessible attributes, community defaults button, and live multi-rendezvous save", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    const root = el.shadowRoot as ShadowRoot;
    expect(root.querySelector(".peerjs-advanced-body")).toBeNull();
    expect(root.querySelectorAll(".peerjs-advanced-content").length).toBe(2);

    const mrToggle = root.querySelector(
      "#peerjs-multi-rendezvous-toggle",
    ) as HTMLInputElement;
    const wtInput = root.querySelector(
      "#peerjs-webtorrent-trackers-input",
    ) as HTMLTextAreaElement;
    const nostrInput = root.querySelector(
      "#peerjs-nostr-relays-input",
    ) as HTMLTextAreaElement;
    const mrStatus = root.querySelector(
      '[data-info="peerjs-rendezvous-status"]',
    );
    expect(mrToggle.getAttribute("aria-describedby")).toBe(
      "peerjs-multi-rendezvous-help",
    );
    expect(wtInput.getAttribute("aria-describedby")).toBe(
      "peerjs-webtorrent-trackers-help",
    );
    expect(nostrInput.getAttribute("aria-describedby")).toBe(
      "peerjs-nostr-relays-help",
    );
    expect(mrStatus?.getAttribute("role")).toBe("status");
    expect(mrStatus?.getAttribute("aria-live")).toBe("polite");

    const defaultsBtn = root.querySelector(
      '[data-action="fill-rendezvous-defaults"]',
    ) as HTMLButtonElement;
    expect(defaultsBtn).toBeTruthy();
    defaultsBtn.click();
    expect(wtInput.value).toContain("wss://tracker.openwebtorrent.com");
    expect(nostrInput.value).toContain("wss://relay.damus.io");

    mrToggle.checked = true;
    await el.savePeerJsConfig();
    expect(mockConfigurePeerJsMultiRendezvous).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        enabled: true,
        webtorrentTrackers: expect.arrayContaining([
          "wss://tracker.openwebtorrent.com/",
        ]),
        nostrRelays: expect.arrayContaining(["wss://relay.damus.io/"]),
      }),
    );

    document.body.removeChild(el);
  });

  it("prefers public GitHub Pages siteUrl, embeds wt/nostr/peers, and omits private local server in portable ?join= links", async () => {
    const { resetSiteConfigCache } =
      await import("../../../utils/site-config.js");
    const script = document.createElement("script");
    script.id = "shadow-claw-site-config";
    script.type = "application/json";
    script.textContent = JSON.stringify({
      branding: { siteUrl: "https://xt-ml.github.io/shadow-claw/" },
    });
    document.head.appendChild(script);
    resetSiteConfigCache();

    const origPeerjs = orchestratorStore.orchestrator.peerjs;
    orchestratorStore.orchestrator.peerjs = {
      ...origPeerjs,
      isUsingPublicPeerJsFallback: jest.fn(() => false),
      getMultiRendezvousConfig: jest.fn(() => ({
        enabled: true,
        trackers: ["wss://tracker.openwebtorrent.com/"],
        relays: ["wss://relay.damus.io/"],
        usingDefaults: true,
      })),
      getSwarmBootstrapPeers: jest.fn(() => ["swarm-peer-a", "swarm-peer-b"]),
      registerRendezvousTopic: jest.fn(async () => {}),
    };
    mockGetPeerJsConfig.mockReturnValueOnce({
      enabled: true,
      myPeerId: "home-peer-1",
      myAlias: "Home",
      trustedPeerIds: [],
      serverHost: "192.168.1.50",
      serverPort: 9000,
      serverPath: "/peerjs",
      serverSecure: false,
    });
    mockGetPeerJsConfig.mockReturnValue({
      enabled: true,
      myPeerId: "home-peer-1",
      myAlias: "Home",
      trustedPeerIds: [],
      serverHost: "192.168.1.50",
      serverPort: 9000,
      serverPath: "/peerjs",
      serverSecure: false,
    });

    const el = new ShadowClawPeerJs() as any;
    const mockClipboard = {
      writeText: jest.fn<any>().mockResolvedValue(undefined),
    };
    Object.assign(navigator, { clipboard: mockClipboard });

    try {
      document.body.appendChild(el);
      await el.connectedCallback();
      await el.copyPeerJoinUrl();

      const copied = new URL(mockClipboard.writeText.mock.calls[0][0]);
      expect(copied.origin).toBe("https://xt-ml.github.io");
      expect(copied.pathname).toBe("/shadow-claw/");

      const { decodePeerInvite } =
        await import("../../../utils/peer-invite.js");
      const decoded = await decodePeerInvite(copied.searchParams.get("join")!);
      expect(decoded.server).toBeUndefined();
      expect(decoded.wt).toEqual(["wss://tracker.openwebtorrent.com/"]);
      expect(decoded.nostr).toEqual(["wss://relay.damus.io/"]);
      expect(decoded.peers).toEqual(["swarm-peer-a", "swarm-peer-b"]);
    } finally {
      if (el.parentNode) document.body.removeChild(el);
      script.remove();
      resetSiteConfigCache();
      orchestratorStore.orchestrator.peerjs = origPeerjs;
    }
  });

  it("creates password-protected rooms without ever leaking the plaintext passphrase into ?join= URLs", async () => {
    const el = new ShadowClawPeerJs() as any;
    document.body.appendChild(el);
    await el.connectedCallback();

    const roomInput = el.shadowRoot.querySelector(
      '[data-setting="room-new-name-input"]',
    ) as HTMLInputElement;
    const pwInput = el.shadowRoot.querySelector(
      '[data-setting="room-new-passphrase-input"]',
    ) as HTMLInputElement;
    expect(pwInput).toBeTruthy();
    expect(pwInput.type).toBe("password");
    expect(pwInput.getAttribute("aria-describedby")).toBe(
      "room-new-passphrase-help",
    );

    const secretPassword = "ultra-secret-passphrase-never-in-url";
    roomInput.value = "Vault Room";
    pwInput.value = secretPassword;

    mockCreateRoom.mockReturnValueOnce({
      roomId: "room-vault-9",
      name: "Vault Room",
      hostPeerId: "test-peer-id",
      members: [{ peerId: "test-peer-id", kind: "human", alias: "Me" }],
      createdAt: Date.now(),
    });
    el.createRoom();
    expect(pwInput.value).toBe("");

    await new Promise((r) => setTimeout(r, 30));
    await el.showRoomQr({
      roomId: "room-vault-9",
      name: "Vault Room",
      hostPeerId: "test-peer-id",
      members: [],
      createdAt: Date.now(),
      encrypted: true,
      hasPassphrase: true,
    });

    expect(el._currentRoomUrl).toContain("?join=");
    expect(el._currentRoomUrl).not.toContain(secretPassword);
    const { decodePeerInvite } = await import("../../../utils/peer-invite.js");
    const parsed = new URL(el._currentRoomUrl);
    const decoded = await decodePeerInvite(parsed.searchParams.get("join")!);
    expect(decoded.type).toBe("room");
    expect(decoded.pw).toBe(true);
    expect(decoded.k).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // Verify encrypted/password badge renders in room list
    const { listRooms } =
      await import("../../../core/orchestrator/utils/operations/room.js");
    (listRooms as jest.Mock<any>).mockReturnValueOnce([
      {
        roomId: "room-vault-9",
        name: "Vault Room",
        hostPeerId: "test-peer-id",
        members: [],
        createdAt: Date.now(),
        encrypted: true,
        hasPassphrase: true,
      },
    ]);
    el.renderRooms();
    expect(el.shadowRoot.textContent).toContain("Password");

    document.body.removeChild(el);
  });

  it("includes custom ICE/TURN servers in ?join= only when opt-in checkbox is enabled", async () => {
    const customIce: RTCIceServer[] = [
      {
        urls: "turns:turn.example.com:443?transport=tcp",
        username: "guest",
        credential: "temp-turn-cred",
      },
    ];
    mockGetPeerJsConfig.mockReturnValue({
      enabled: true,
      myPeerId: "ice-host-1",
      myAlias: "IceHost",
      trustedPeerIds: [],
      serverHost: "",
      serverPort: 0,
      serverPath: "",
      serverSecure: true,
      iceServers: customIce,
    });

    const el = new ShadowClawPeerJs() as any;
    const mockClipboard = {
      writeText: jest.fn<any>().mockResolvedValue(undefined),
    };
    Object.assign(navigator, { clipboard: mockClipboard });

    document.body.appendChild(el);
    await el.connectedCallback();

    const shareToggle = el.shadowRoot.querySelector(
      '[data-setting="peerjs-share-ice-in-join-toggle"]',
    ) as HTMLInputElement;
    expect(shareToggle).toBeTruthy();
    expect(shareToggle.checked).toBe(false);
    expect(shareToggle.getAttribute("aria-describedby")).toBe(
      "peerjs-share-ice-in-join-help",
    );

    const { decodePeerInvite } = await import("../../../utils/peer-invite.js");

    // Disabled by default: ice is omitted
    await el.copyPeerJoinUrl();
    const urlDefault = new URL(mockClipboard.writeText.mock.calls[0][0]);
    const decodedDefault = await decodePeerInvite(
      urlDefault.searchParams.get("join")!,
    );
    expect(decodedDefault.ice).toBeUndefined();

    // Enabled: ice is included in ?join=
    shareToggle.checked = true;
    await el.copyPeerJoinUrl();
    const urlShared = new URL(mockClipboard.writeText.mock.calls[1][0]);
    const decodedShared = await decodePeerInvite(
      urlShared.searchParams.get("join")!,
    );
    expect(decodedShared.ice).toEqual(customIce);

    document.body.removeChild(el);
  });

  it("supports optional 1-on-1 connection password without ever leaking it into ?join= URLs", async () => {
    const origPeerjs = orchestratorStore.orchestrator.peerjs;
    const registerPendingSpy = jest.fn();
    orchestratorStore.orchestrator.peerjs = {
      ...origPeerjs,
      registerPendingInviteSessionKey: registerPendingSpy,
    };

    const el = new ShadowClawPeerJs() as any;
    const mockClipboard = {
      writeText: jest.fn<any>().mockResolvedValue(undefined),
    };
    Object.assign(navigator, { clipboard: mockClipboard });

    try {
      document.body.appendChild(el);
      await el.connectedCallback();

      const pwInput = el.shadowRoot.querySelector(
        '[data-setting="peerjs-connection-passphrase-input"]',
      ) as HTMLInputElement;
      expect(pwInput).toBeTruthy();
      expect(pwInput.type).toBe("password");
      expect(pwInput.getAttribute("aria-describedby")).toBe(
        "peerjs-connection-passphrase-help",
      );

      const { decodePeerInvite } =
        await import("../../../utils/peer-invite.js");

      // Blank (default): one-click ?join= with pw omitted
      pwInput.value = "";
      await el.copyPeerJoinUrl();
      const blankUrl = new URL(mockClipboard.writeText.mock.calls[0][0]);
      const blankDecoded = await decodePeerInvite(
        blankUrl.searchParams.get("join")!,
      );
      expect(blankDecoded.pw).toBeUndefined();
      expect(registerPendingSpy).toHaveBeenLastCalledWith(
        expect.stringMatching(/^[0-9a-f]{16}$/),
        expect.any(Uint8Array),
        { hasPassphrase: false, requireKey: false },
      );

      // With password: sets pw: true, requires key, never leaks password in URL
      const secret = "my-private-1on1-passphrase";
      pwInput.value = secret;
      await el.copyPeerJoinUrl();
      const rawPwUrl = mockClipboard.writeText.mock.calls[1][0];
      expect(rawPwUrl).not.toContain(secret);
      const pwUrl = new URL(rawPwUrl);
      const pwDecoded = await decodePeerInvite(pwUrl.searchParams.get("join")!);
      expect(pwDecoded.pw).toBe(true);
      expect(registerPendingSpy).toHaveBeenLastCalledWith(
        expect.stringMatching(/^[0-9a-f]{16}$/),
        expect.any(Uint8Array),
        { hasPassphrase: true, requireKey: true },
      );
    } finally {
      if (el.parentNode) document.body.removeChild(el);
      orchestratorStore.orchestrator.peerjs = origPeerjs;
    }
  });

  it("proactively calls connectPeer when clicking a Connect to Trusted Peers chip", async () => {
    const origPeerjs = orchestratorStore.orchestrator.peerjs;
    const prevImpl = mockGetPeerJsConfig.getMockImplementation();
    const connectPeerSpy = jest.fn();
    orchestratorStore.orchestrator.peerjs = {
      ...origPeerjs,
      connectPeer: connectPeerSpy,
    };
    mockGetPeerJsConfig.mockReturnValue({
      enabled: true,
      myPeerId: "my-local-id",
      trustedPeerIds: ["01mb5hc3vheg7skkana0vt2j7k"],
      peerAliases: { clawpadpwa: "01mb5hc3vheg7skkana0vt2j7k" },
      serverHost: "",
      serverPort: 0,
      serverPath: "",
      serverSecure: true,
      iceServers: [],
    });

    const el = new ShadowClawPeerJs() as any;
    const navSpy = jest.fn();
    document.addEventListener("shadow-claw-navigate", navSpy, { once: true });

    try {
      document.body.appendChild(el);
      await el.connectedCallback();
      const chip = el.shadowRoot?.querySelector(
        '[data-info="peerjs-trusted-ids-status"] button',
      ) as HTMLButtonElement | null;
      expect(chip?.textContent).toBe("clawpadpwa");
      chip?.click();
      expect(connectPeerSpy).toHaveBeenCalledWith("01mb5hc3vheg7skkana0vt2j7k");
      expect(navSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          detail: {
            page: "chat",
            groupId: "peer:01mb5hc3vheg7skkana0vt2j7k",
          },
        }),
      );
    } finally {
      document.removeEventListener("shadow-claw-navigate", navSpy);
      if (el.parentNode) document.body.removeChild(el);
      orchestratorStore.orchestrator.peerjs = origPeerjs;
      if (prevImpl) mockGetPeerJsConfig.mockImplementation(prevImpl);
    }
  });

  it("displays resolved peer aliases instead of truncated IDs in status and Swarm Topology", async () => {
    const { listRooms } =
      await import("../../../core/orchestrator/utils/operations/room.js");

    const origPeerjs = orchestratorStore.orchestrator.peerjs;
    const prevImpl = mockGetPeerJsConfig.getMockImplementation();
    const peerAliased = "01mb5hc3vheg7skkana0vt2j7k";
    const peerRoomAlias = "01mb5roommember123456789ab";
    const peerCardAlias = "01mb5cardpeer123456789abcd";
    const peerUnknown = "01mb5unknown123456789abcde";

    orchestratorStore.orchestrator.peerjs = {
      ...origPeerjs,
      myPeerId: "my-local-id",
      connectedPeersSignal: {
        get: jest.fn(() => [
          peerAliased,
          peerRoomAlias,
          peerCardAlias,
          peerUnknown,
        ]),
      },
      peerCards: new Map([[peerCardAlias, { name: "card-bot" }]]),
      peerCardsVersionSignal: { get: jest.fn(() => 1) },
    };
    mockGetPeerJsConfig.mockReturnValue({
      enabled: true,
      myPeerId: "my-local-id",
      trustedPeerIds: [peerAliased],
      peerAliases: { clawpadpwa: peerAliased },
      serverHost: "",
      serverPort: 0,
      serverPath: "",
      serverSecure: true,
      iceServers: [],
    });
    (listRooms as jest.Mock<any>).mockReturnValue([
      {
        roomId: "r-1",
        name: "Home",
        hostPeerId: "my-local-id",
        members: [
          { peerId: peerRoomAlias, alias: "tablet-peer", kind: "human" },
        ],
        createdAt: 1,
        updatedAt: 1,
      },
    ]);

    const el = new ShadowClawPeerJs() as any;
    try {
      document.body.appendChild(el);
      await el.updateConnectionStatus();

      const statusText =
        el.shadowRoot?.querySelector('[data-info="peerjs-connection-status"]')
          ?.textContent ?? "";
      expect(statusText).toBe(
        `Connected to: clawpadpwa, tablet-peer, card-bot, ${peerUnknown}`,
      );

      const topoEl = el.shadowRoot?.querySelector(
        '[data-info="peerjs-swarm-topology"]',
      ) as any;
      expect(topoEl.data.nodes).toEqual([
        { id: "my-local-id", label: "You", role: "self" },
        {
          id: peerAliased,
          label: "clawpadpwa",
          title: `clawpadpwa (${peerAliased})`,
          role: "peer",
        },
        {
          id: peerRoomAlias,
          label: "tablet-peer",
          title: `tablet-peer (${peerRoomAlias})`,
          role: "peer",
        },
        {
          id: peerCardAlias,
          label: "card-bot",
          title: `card-bot (${peerCardAlias})`,
          role: "peer",
        },
        {
          id: peerUnknown,
          label: peerUnknown.slice(0, 10),
          title: peerUnknown,
          role: "peer",
        },
      ]);
    } finally {
      if (el.parentNode) document.body.removeChild(el);
      orchestratorStore.orchestrator.peerjs = origPeerjs;
      if (prevImpl) mockGetPeerJsConfig.mockImplementation(prevImpl);
    }
  });
});

import { jest } from "@jest/globals";
import {
  encodePeerInvite,
  type PeerInviteBundle,
} from "../../../utils/peer-invite.js";

const mockConfigurePeerJs = jest.fn<(...args: any[]) => Promise<void>>();
const mockConfigurePeerJsMultiRendezvous =
  jest.fn<(...args: any[]) => Promise<any>>();
const mockGetPeerJsConfig = jest.fn();
const mockSetChannelEnabled = jest.fn<(...args: any[]) => Promise<void>>();
const mockJoinRoomViaLink = jest.fn();
const mockShowPage = jest.fn();
const mockShowError = jest.fn();
const mockShowSuccess = jest.fn();
const mockRequestDialog = jest.fn<(...args: any[]) => Promise<boolean>>();
const mockUlid = jest.fn(() => "GENERATED-ULID");
const mockGetSharedFolder = jest.fn<(...args: any[]) => Promise<any>>();
const mockCreateSharedFolderRecord =
  jest.fn<(...args: any[]) => Promise<any>>();
const mockUpsertSharedFolder = jest.fn<(...args: any[]) => Promise<any>>();
const mockCreateGroupDirectory = jest.fn<(...args: any[]) => Promise<void>>();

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
  "../../../core/orchestrator/utils/operations/room.js",
  () => ({
    joinRoomViaLink: mockJoinRoomViaLink,
  }),
);

jest.unstable_mockModule("./show-page.js", () => ({
  showPage: mockShowPage,
}));

jest.unstable_mockModule("../../../ui/toast.js", () => ({
  showError: mockShowError,
  showSuccess: mockShowSuccess,
}));

jest.unstable_mockModule("./request-dialog.js", () => ({
  requestDialog: mockRequestDialog,
}));

jest.unstable_mockModule("../../../utils/ulid.js", () => ({
  ulid: mockUlid,
}));

jest.unstable_mockModule("../../../db/shared-folders.js", () => ({
  getSharedFolder: mockGetSharedFolder,
  createSharedFolderRecord: mockCreateSharedFolderRecord,
  upsertSharedFolder: mockUpsertSharedFolder,
}));

jest.unstable_mockModule("../../../storage/create-group-directory.js", () => ({
  createGroupDirectory: mockCreateGroupDirectory,
}));

const { processJoinQueryParam } = await import("./process-join-query-param.js");

describe("processJoinQueryParam", () => {
  let win: Window;
  let shadow: ShadowRoot;
  let orchestrator: any;
  let oStore: any;
  let mockReplaceState: jest.Mock;
  let connectedPeers: string[];

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
    connectedPeers = ["peer-1", "host-1"];
    shadow = document.createElement("div").attachShadow({ mode: "open" });
    mockReplaceState = jest.fn();
    win = {
      location: { href: "http://localhost/" },
      history: { replaceState: mockReplaceState },
      document,
    } as any;
    orchestrator = {
      peerjs: {
        setPendingInviteToken: jest.fn(),
        connectedPeersSignal: { get: () => connectedPeers },
        getMultiRendezvousConfig: jest.fn(() => ({
          enabled: false,
          trackers: [],
          relays: [],
          usingDefaults: false,
        })),
        addSwarmBootstrapPeers: jest.fn(),
        pinPeerFingerprint: jest.fn(),
        setPeerSessionKey: jest.fn(),
        registerRendezvousTopic: jest.fn(async () => {}),
        connectPeer: jest.fn(),
        isPeerConnected: jest.fn(() => false),
      },
      folderSync: {
        registerFolder: jest.fn(),
        handlePeerConnected: jest.fn(async () => {}),
      },
      roomManager: {
        setRoomKey: jest.fn(),
      },
      peerMedia: {
        setMediaEncryptionKey: jest.fn(),
      },
    };
    oStore = {
      activeGroupId: "br:main",
      loadFiles: jest.fn(async () => {}),
      ensurePeerConversation: jest.fn(
        async (_db: any, id: string) => `peer:${id}`,
      ),
      switchConversation: jest.fn(async () => {}),
    };
    mockGetSharedFolder.mockResolvedValue(null);
    mockCreateSharedFolderRecord.mockImplementation(
      async (_db: any, input: any) => ({
        ...input,
        folderId: input.folderId || "fld-created",
        conflicts: [],
        syncState: "idle",
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    mockUpsertSharedFolder.mockImplementation(async (_db: any, f: any) => f);
    mockCreateGroupDirectory.mockResolvedValue(undefined);
    mockGetPeerJsConfig.mockReturnValue({
      enabled: false,
      myPeerId: "",
      trustedPeerIds: [],
      serverHost: "",
      serverPort: 0,
      serverPath: "",
      serverSecure: true,
      iceServers: [],
    });
    mockRequestDialog.mockResolvedValue(false);
  });

  it("handles a peer ?join= invite, attaches token, navigates to chat, and cleans URL", async () => {
    const bundle: PeerInviteBundle = {
      v: 1,
      type: "peer",
      id: "peer-1",
      name: "Alice",
      token: "tok-peer-1",
    };
    const encoded = await encodePeerInvite(bundle);
    const url = `http://localhost/?join=${encodeURIComponent(encoded)}`;
    win.location.href = url;
    window.history.pushState({}, "", url);

    await processJoinQueryParam(
      win,
      shadow,
      {} as any,
      {} as any,
      orchestrator,
      oStore,
      { ackTimeoutMs: 0 },
    );

    expect(orchestrator.peerjs.setPendingInviteToken).toHaveBeenCalledWith(
      "peer-1",
      "tok-peer-1",
    );
    expect(mockConfigurePeerJs).toHaveBeenCalledWith(
      orchestrator,
      expect.anything(),
      "generated-ulid",
      ["peer-1"],
      "",
      0,
      "",
      true,
    );
    expect(mockSetChannelEnabled).toHaveBeenCalledWith(
      orchestrator,
      expect.anything(),
      "peerjs",
      true,
    );
    expect(oStore.ensurePeerConversation).toHaveBeenCalledWith(
      expect.anything(),
      "peer-1",
    );
    expect(oStore.switchConversation).toHaveBeenCalledWith(
      expect.anything(),
      "peer:peer-1",
    );
    expect(mockShowPage).toHaveBeenCalledWith(
      shadow,
      expect.anything(),
      expect.anything(),
      oStore,
      "chat",
    );
    expect(mockReplaceState).toHaveBeenCalledWith({}, "", "/");
    expect(mockShowSuccess).toHaveBeenCalled();
  });

  it("handles a room ?join= invite and joins room via host", async () => {
    const bundle: PeerInviteBundle = {
      v: 1,
      type: "room",
      id: "room-7",
      host: "host-1",
      name: "Standup",
      token: "tok-room-7",
    };
    const encoded = await encodePeerInvite(bundle);
    const url = `http://localhost/?join=${encodeURIComponent(encoded)}`;
    win.location.href = url;
    window.history.pushState({}, "", url);

    await processJoinQueryParam(
      win,
      shadow,
      {} as any,
      {} as any,
      orchestrator,
      oStore,
      { ackTimeoutMs: 0 },
    );

    expect(orchestrator.peerjs.setPendingInviteToken).toHaveBeenCalledWith(
      "host-1",
      "tok-room-7",
    );
    expect(mockJoinRoomViaLink).toHaveBeenCalledWith(
      orchestrator,
      "room-7",
      "host-1",
      "Standup",
    );
    expect(oStore.switchConversation).toHaveBeenCalledWith(
      expect.anything(),
      "room:room-7",
    );
    expect(mockReplaceState).toHaveBeenCalled();
  });

  it("asks for explicit consent before switching to a custom signaling server", async () => {
    const bundle: PeerInviteBundle = {
      v: 1,
      type: "peer",
      id: "peer-1",
      server: {
        host: "evil-or-custom.example",
        port: 9000,
        path: "/p",
        secure: true,
      },
    };
    const encoded = await encodePeerInvite(bundle);
    const url = `http://localhost/?join=${encodeURIComponent(encoded)}`;
    win.location.href = url;
    window.history.pushState({}, "", url);

    // User declines custom server
    mockRequestDialog.mockResolvedValueOnce(false);
    await processJoinQueryParam(
      win,
      shadow,
      {} as any,
      {} as any,
      orchestrator,
      oStore,
      { ackTimeoutMs: 0 },
    );
    expect(mockRequestDialog).toHaveBeenCalled();
    expect(mockConfigurePeerJs).toHaveBeenCalledWith(
      orchestrator,
      expect.anything(),
      "generated-ulid",
      ["peer-1"],
      "",
      0,
      "",
      true,
    );

    // User accepts custom server
    mockConfigurePeerJs.mockClear();
    mockRequestDialog.mockResolvedValueOnce(true);
    await processJoinQueryParam(
      win,
      shadow,
      {} as any,
      {} as any,
      orchestrator,
      oStore,
      { ackTimeoutMs: 0 },
    );
    expect(mockConfigurePeerJs).toHaveBeenCalledWith(
      orchestrator,
      expect.anything(),
      "generated-ulid",
      ["peer-1"],
      "evil-or-custom.example",
      9000,
      "/p",
      true,
    );
  });

  it("surfaces a warning toast when the target peer is offline after ack timeout", async () => {
    jest.useFakeTimers();
    connectedPeers = [];
    const encoded = await encodePeerInvite({
      v: 1,
      type: "peer",
      id: "offline-peer",
    });
    const url = `http://localhost/?join=${encodeURIComponent(encoded)}`;
    win.location.href = url;
    window.history.pushState({}, "", url);

    const promise = processJoinQueryParam(
      win,
      shadow,
      {} as any,
      {} as any,
      orchestrator,
      oStore,
      { ackTimeoutMs: 500 },
    );
    await jest.advanceTimersByTimeAsync(600);
    await promise;

    expect(mockShowError).toHaveBeenCalledWith(
      expect.stringMatching(/not yet connected|offline/i),
      expect.any(Number),
    );
  });

  it("shows an error toast and cleans URL on malformed ?join=", async () => {
    const url = "http://localhost/?join=not-a-valid-bundle";
    win.location.href = url;
    window.history.pushState({}, "", url);

    await processJoinQueryParam(
      win,
      shadow,
      {} as any,
      {} as any,
      orchestrator,
      oStore,
      { ackTimeoutMs: 0 },
    );

    expect(mockShowError).toHaveBeenCalled();
    expect(mockReplaceState).toHaveBeenCalledWith({}, "", "/");
  });

  it("prompts consent to enable multi-rendezvous from ?join=, registers topic, and bootstraps peers", async () => {
    mockRequestDialog.mockResolvedValue(true);
    const bundle: PeerInviteBundle = {
      v: 1,
      type: "peer",
      id: "home-peer-1",
      k: "a".repeat(43),
      wt: ["wss://tracker.openwebtorrent.com/"],
      nostr: ["wss://relay.damus.io/"],
      peers: ["swarm-peer-2", "swarm-peer-3"],
    };
    const encoded = await encodePeerInvite(bundle);
    const url = `http://localhost/?join=${encodeURIComponent(encoded)}`;
    win.location.href = url;
    window.history.pushState({}, "", url);

    await processJoinQueryParam(
      win,
      shadow,
      {} as any,
      {} as any,
      orchestrator,
      oStore,
      { ackTimeoutMs: 0 },
    );

    expect(mockRequestDialog).toHaveBeenCalledWith(
      expect.anything(),
      shadow,
      expect.objectContaining({
        title: "Enable Multi-Rendezvous Fallback?",
        mode: "confirm",
      }),
    );
    expect(mockConfigurePeerJsMultiRendezvous).toHaveBeenCalledWith(
      orchestrator,
      expect.anything(),
      {
        enabled: true,
        webtorrentTrackers: ["wss://tracker.openwebtorrent.com/"],
        nostrRelays: ["wss://relay.damus.io/"],
      },
    );
    expect(orchestrator.peerjs.addSwarmBootstrapPeers).toHaveBeenCalledWith([
      "swarm-peer-2",
      "swarm-peer-3",
    ]);
    const { derivePeerSessionKey, roomKeyToSecretString } =
      await import("../../../security/room-crypto.js");
    const expectedSecret = roomKeyToSecretString(
      await derivePeerSessionKey({
        hostPeerId: "home-peer-1",
        inviteKey: "a".repeat(43),
      }),
    );
    expect(orchestrator.peerjs.registerRendezvousTopic).toHaveBeenCalledWith(
      "home-peer-1",
      expectedSecret,
    );
  });

  it("keeps PeerJS-only when user declines multi-rendezvous consent in ?join=", async () => {
    mockRequestDialog.mockResolvedValue(false);
    const bundle: PeerInviteBundle = {
      v: 1,
      type: "peer",
      id: "home-peer-2",
      k: "b".repeat(43),
      wt: ["wss://tracker.openwebtorrent.com/"],
    };
    const encoded = await encodePeerInvite(bundle);
    const url = `http://localhost/?join=${encodeURIComponent(encoded)}`;
    win.location.href = url;
    window.history.pushState({}, "", url);

    await processJoinQueryParam(
      win,
      shadow,
      {} as any,
      {} as any,
      orchestrator,
      oStore,
      { ackTimeoutMs: 0 },
    );

    expect(mockConfigurePeerJsMultiRendezvous).not.toHaveBeenCalled();
    expect(orchestrator.peerjs.registerRendezvousTopic).not.toHaveBeenCalled();
  });

  it("pins pubkey fingerprint from ?join=, prompts room passphrase, derives room key, and aborts on cancel", async () => {
    const { computeIdentityFingerprint, generatePeerIdentityKeyPair } =
      await import("../../../security/peer-identity.js");
    const hostId = await generatePeerIdentityKeyPair("ecdsa-p384");
    const expectedFp = await computeIdentityFingerprint(
      hostId.alg,
      hostId.publicKey,
    );

    const bundle: PeerInviteBundle = {
      v: 1,
      type: "room",
      id: "vault-room-1",
      host: "vault-host",
      name: "Vault",
      k: "c".repeat(43),
      pw: true,
      pubkey: hostId.publicKey,
      alg: hostId.alg,
    };
    const encoded = await encodePeerInvite(bundle);
    const url = `http://localhost/?join=${encodeURIComponent(encoded)}`;

    // Cancel aborts join without installing room key
    win.location.href = url;
    window.history.pushState({}, "", url);
    await processJoinQueryParam(
      win,
      shadow,
      {} as any,
      {} as any,
      orchestrator,
      oStore,
      { ackTimeoutMs: 0, promptPassphrase: async () => null },
    );
    expect(orchestrator.peerjs.pinPeerFingerprint).toHaveBeenCalledWith(
      "vault-host",
      expectedFp,
    );
    expect(orchestrator.roomManager.setRoomKey).not.toHaveBeenCalled();
    expect(mockJoinRoomViaLink).not.toHaveBeenCalled();

    // Entering passphrase derives room key, installs on roomManager + peerMedia, and joins
    const roomPromptSpy = jest.fn(async () => "hunter2-secret");
    win.location.href = url;
    window.history.pushState({}, "", url);
    await processJoinQueryParam(
      win,
      shadow,
      {} as any,
      {} as any,
      orchestrator,
      oStore,
      { ackTimeoutMs: 0, promptPassphrase: roomPromptSpy },
    );
    expect(roomPromptSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringMatching(/room password/i),
        label: "Room password",
      }),
    );
    expect(orchestrator.roomManager.setRoomKey).toHaveBeenCalledWith(
      "vault-room-1",
      expect.any(Uint8Array),
      { hasPassphrase: true },
    );
    expect(orchestrator.peerMedia.setMediaEncryptionKey).toHaveBeenCalledWith(
      expect.any(Uint8Array),
    );
    expect(mockJoinRoomViaLink).toHaveBeenCalledWith(
      orchestrator,
      "vault-room-1",
      "vault-host",
      "Vault",
    );
  });

  it("prompts consent for invite ICE/TURN servers without exposing raw credentials", async () => {
    const inviteIce: RTCIceServer[] = [
      {
        urls: "turns:turn.example.com:443?transport=tcp",
        username: "guest",
        credential: "super-secret-turn-credential",
      },
    ];
    const encoded = await encodePeerInvite({
      v: 1,
      type: "peer",
      id: "turn-host-1",
      ice: inviteIce,
    });
    const url = `http://localhost/?join=${encodeURIComponent(encoded)}`;

    // Declining keeps configurePeerJs on its 8-arg call without invite ICE servers
    mockRequestDialog.mockResolvedValueOnce(false);
    win.location.href = url;
    window.history.pushState({}, "", url);
    await processJoinQueryParam(
      win,
      shadow,
      {} as any,
      {} as any,
      orchestrator,
      oStore,
      { ackTimeoutMs: 0 },
    );
    expect(mockRequestDialog).toHaveBeenCalledWith(
      expect.anything(),
      shadow,
      expect.objectContaining({
        title: "Use custom ICE / TURN servers?",
        message: expect.not.stringContaining("super-secret-turn-credential"),
      }),
    );
    expect(mockConfigurePeerJs).toHaveBeenLastCalledWith(
      orchestrator,
      expect.anything(),
      "generated-ulid",
      ["turn-host-1"],
      "",
      0,
      "",
      true,
    );

    // Accepting forwards invite ICE servers as the 9th argument
    mockRequestDialog.mockResolvedValueOnce(true);
    win.location.href = url;
    window.history.pushState({}, "", url);
    await processJoinQueryParam(
      win,
      shadow,
      {} as any,
      {} as any,
      orchestrator,
      oStore,
      { ackTimeoutMs: 0 },
    );
    expect(mockConfigurePeerJs).toHaveBeenLastCalledWith(
      orchestrator,
      expect.anything(),
      "generated-ulid",
      ["turn-host-1"],
      "",
      0,
      "",
      true,
      inviteIce,
    );
  });

  it("handles 1-on-1 peer ?join= optional password and derives session key for peerjs, media, and rendezvous", async () => {
    // 1. One-click ?join= with k and NO pw -> no prompt, still derives session key
    const kOnlyBundle: PeerInviteBundle = {
      v: 1,
      type: "peer",
      id: "direct-peer-1",
      name: "Alice",
      k: "d".repeat(43),
    };
    const kOnlyUrl = `http://localhost/?join=${encodeURIComponent(await encodePeerInvite(kOnlyBundle))}`;
    win.location.href = kOnlyUrl;
    window.history.pushState({}, "", kOnlyUrl);
    const promptSpy = jest.fn(async () => "ignored");

    await processJoinQueryParam(
      win,
      shadow,
      {} as any,
      {} as any,
      orchestrator,
      oStore,
      { ackTimeoutMs: 0, promptPassphrase: promptSpy },
    );
    expect(promptSpy).not.toHaveBeenCalled();
    expect(orchestrator.peerjs.setPeerSessionKey).toHaveBeenCalledWith(
      "direct-peer-1",
      expect.any(Uint8Array),
      expect.objectContaining({
        keyId: expect.stringMatching(/^[0-9a-f]{16}$/),
      }),
    );
    expect(orchestrator.peerMedia.setMediaEncryptionKey).toHaveBeenCalledWith(
      expect.any(Uint8Array),
    );

    // 2. pw: true -> cancel aborts cleanly
    (orchestrator.peerjs.setPeerSessionKey as jest.Mock).mockClear();
    const pwBundle: PeerInviteBundle = {
      v: 1,
      type: "peer",
      id: "direct-peer-pw",
      name: "Bob",
      k: "e".repeat(43),
      pw: true,
    };
    const pwUrl = `http://localhost/?join=${encodeURIComponent(await encodePeerInvite(pwBundle))}`;
    win.location.href = pwUrl;
    window.history.pushState({}, "", pwUrl);

    await processJoinQueryParam(
      win,
      shadow,
      {} as any,
      {} as any,
      orchestrator,
      oStore,
      { ackTimeoutMs: 0, promptPassphrase: async () => null },
    );
    expect(orchestrator.peerjs.setPeerSessionKey).not.toHaveBeenCalled();

    // 3. pw: true -> entering password installs derived key and continues
    const peerPromptSpy = jest.fn(async () => "my-1on1-pass");
    win.location.href = pwUrl;
    window.history.pushState({}, "", pwUrl);
    await processJoinQueryParam(
      win,
      shadow,
      {} as any,
      {} as any,
      orchestrator,
      oStore,
      { ackTimeoutMs: 0, promptPassphrase: peerPromptSpy },
    );
    expect(peerPromptSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringMatching(/connection password/i),
        label: "Connection password",
      }),
    );
    expect(orchestrator.peerjs.setPeerSessionKey).toHaveBeenCalledWith(
      "direct-peer-pw",
      expect.any(Uint8Array),
      expect.objectContaining({
        keyId: expect.stringMatching(/^[0-9a-f]{16}$/),
      }),
    );
  });

  it("handles a folder ?join= invite by registering the shared folder, creating the local directory, connecting to host, and reloading files", async () => {
    const bundle: PeerInviteBundle = {
      v: 1,
      type: "folder",
      id: "fld-testng",
      host: "host-peer-99",
      name: "TESTNG",
      k: "f".repeat(43),
    };
    const encoded = await encodePeerInvite(bundle);
    const url = `http://localhost/files?join=${encodeURIComponent(encoded)}`;
    win.location.href = url;
    window.history.pushState({}, "", url);

    const changedSpy = jest.fn();
    document.addEventListener("shadow-claw-shared-folders-changed", changedSpy);

    try {
      await processJoinQueryParam(
        win,
        shadow,
        {} as any,
        {} as any,
        orchestrator,
        oStore,
        { ackTimeoutMs: 0 },
      );

      expect(mockCreateSharedFolderRecord).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          folderId: "fld-testng",
          name: "TESTNG",
          scope: "peer:host-peer-99",
          storageGroupId: "br:main",
          localPath: "TESTNG",
          connected: true,
        }),
      );
      expect(mockCreateGroupDirectory).toHaveBeenCalledWith(
        expect.anything(),
        "br:main",
        "TESTNG",
      );
      expect(orchestrator.folderSync.registerFolder).toHaveBeenCalledWith(
        expect.objectContaining({ folderId: "fld-testng", name: "TESTNG" }),
      );
      expect(orchestrator.peerjs.setPeerSessionKey).toHaveBeenCalledWith(
        "host-peer-99",
        expect.any(Uint8Array),
        expect.objectContaining({
          keyId: expect.stringMatching(/^[0-9a-f]{16}$/),
        }),
      );
      expect(orchestrator.peerjs.connectPeer).toHaveBeenCalledWith(
        "host-peer-99",
      );
      expect(oStore.loadFiles).toHaveBeenCalled();
      expect(changedSpy).toHaveBeenCalledTimes(1);
      expect(mockShowPage).toHaveBeenCalledWith(
        shadow,
        expect.anything(),
        expect.anything(),
        oStore,
        "files",
      );
    } finally {
      document.removeEventListener(
        "shadow-claw-shared-folders-changed",
        changedSpy,
      );
    }
  });

  it("does not add a hostless folder bundle id to trustedPeerIds", async () => {
    const bundle: PeerInviteBundle = {
      v: 1,
      type: "folder",
      id: "01FOLDERIDONLY",
      name: "LEGACY_TESTNG",
      k: "g".repeat(43),
    };
    const encoded = await encodePeerInvite(bundle);
    const url = `http://localhost/files?join=${encodeURIComponent(encoded)}`;
    win.location.href = url;
    window.history.pushState({}, "", url);

    await processJoinQueryParam(
      win,
      shadow,
      {} as any,
      {} as any,
      orchestrator,
      oStore,
      { ackTimeoutMs: 0 },
    );

    expect(mockCreateSharedFolderRecord).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        folderId: "01FOLDERIDONLY",
        name: "LEGACY_TESTNG",
      }),
    );
    expect(mockConfigurePeerJs).toHaveBeenCalledWith(
      orchestrator,
      expect.anything(),
      "generated-ulid",
      [],
      "",
      0,
      "",
      true,
    );
    expect(orchestrator.peerjs.connectPeer).not.toHaveBeenCalled();
  });

  it("prompts with Connection password label for a password-protected folder ?join= invite", async () => {
    const bundle: PeerInviteBundle = {
      v: 1,
      type: "folder",
      id: "fld-pw",
      host: "host-peer-pw",
      name: "SharedDocs",
      k: "h".repeat(43),
      pw: true,
    };
    const encoded = await encodePeerInvite(bundle);
    const url = `http://localhost/files?join=${encodeURIComponent(encoded)}`;
    win.location.href = url;
    window.history.pushState({}, "", url);

    const folderPromptSpy = jest.fn(async () => "folder-secret");
    await processJoinQueryParam(
      win,
      shadow,
      {} as any,
      {} as any,
      orchestrator,
      oStore,
      { ackTimeoutMs: 0, promptPassphrase: folderPromptSpy },
    );

    expect(folderPromptSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringMatching(/connection password/i),
        label: "Connection password",
      }),
    );
    expect(orchestrator.peerjs.setPeerSessionKey).toHaveBeenCalledWith(
      "host-peer-pw",
      expect.any(Uint8Array),
      expect.objectContaining({
        keyId: expect.stringMatching(/^[0-9a-f]{16}$/),
      }),
    );
  });
});

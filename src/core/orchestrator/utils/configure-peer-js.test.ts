import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockSetConfig = jest.fn() as any;
const mockNormalizeStringList = jest.fn() as any;

jest.unstable_mockModule("./operations/room.js", () => ({
  createRoom: jest.fn(),
  handleRoomInvite: jest.fn(),
  inviteToRoom: jest.fn(),
  joinRoomViaLink: jest.fn(),
  leaveRoom: jest.fn(),
  listRooms: jest.fn(),
}));

jest.unstable_mockModule("./operations/room.js", () => ({
  createRoom: jest.fn(),
  handleRoomInvite: jest.fn(),
  inviteToRoom: jest.fn(),
  joinRoomViaLink: jest.fn(),
  leaveRoom: jest.fn(),
  listRooms: jest.fn(),
}));

jest.unstable_mockModule("../../../db/set-config.js", () => ({
  setConfig: mockSetConfig,
}));

jest.unstable_mockModule("../../../utils/normalize-string-list.js", () => ({
  normalizeStringList: mockNormalizeStringList,
}));

const mockConfig = {
  getProvider: jest.fn(),
  GENERAL_ACCOUNT_PROVIDER_CAPABILITIES: [],
  getGeneralAccountProviderCapabilities: jest.fn(),
  getProviderTokenAuthScheme: jest.fn(),
  DEFAULT_DEV_HOST: "http://localhost:8888",
  DEFAULT_DEV_PORT: 8888,
  DEFAULT_TASK_SERVER_URL: "http://localhost:8888/schedule",
  TASK_SERVER_ENABLED: false,
  BASH_DEFAULT_TIMEOUT_SEC: 60,
  BASH_MAX_TIMEOUT_SEC: 300,
  DEFAULT_VM_NETWORK_RELAY_URL: "",
  DEFAULT_SUBAGENT_MAX_PARALLEL: 5,
  DEFAULT_SUBAGENT_WORKSPACE_MODE: "automatic",
  DEFAULT_PROMPT_API_FALLBACK_MODEL: "onnx-community/Qwen3-0.6B-ONNX",
  FETCH_MAX_RESPONSE: 50 * 1024 * 1024,
  ASSISTANT_NAME: "Assistant",
  PROVIDERS: {},
  OAUTH_PROVIDER_DEFINITIONS: {},
  getProviderApiKeyConfigKey: jest.fn(),
  CONFIG_KEYS: {
    PEERJS_MY_PEER_ID: "PEERJS_MY_PEER_ID",
    PEERJS_TRUSTED_PEER_IDS: "PEERJS_TRUSTED_PEER_IDS",
    PEERJS_SERVER_HOST: "PEERJS_SERVER_HOST",
    PEERJS_SERVER_PORT: "PEERJS_SERVER_PORT",
    PEERJS_SERVER_PATH: "PEERJS_SERVER_PATH",
    PEERJS_SERVER_SECURE: "PEERJS_SERVER_SECURE",
    PEERJS_ICE_SERVERS: "PEERJS_ICE_SERVERS",
    PEERJS_MULTI_RENDEZVOUS_ENABLED: "PEERJS_MULTI_RENDEZVOUS_ENABLED",
    PEERJS_WEBTORRENT_TRACKERS: "PEERJS_WEBTORRENT_TRACKERS",
    PEERJS_NOSTR_RELAYS: "PEERJS_NOSTR_RELAYS",
    VM_ENGINE: "vm_engine",
    VM_UNKERNEL_ASSET_BASE_URL: "vm_unkernel_asset_base_url",
  },
  getModelMaxTokens: jest.fn().mockReturnValue(128000),
  buildTriggerPattern: jest.fn().mockReturnValue(new RegExp("")),
  DEFAULT_GROUP_ID: "br:main",
  DEFAULT_CONTROL_PLANE_ENABLED: false,
  DEFAULT_CONTROL_PLANE_TRANSPORT: "http",
  DEFAULT_VM_BOOT_HOST: "https://xt-ml.github.io/v86/",
  DEFAULT_VM_BOOT_MODE: "auto",
  DEFAULT_VM_ENGINE: "unkernel",
  WEBVM_DISABLED_MESSAGE:
    "WebVM is disabled. Enable it in Settings to use WebVM.",
  OPFS_ROOT: "shadowclaw",
  LLAMAFILE_PROXY_URL: "/proxy/llamafile",
};

jest.unstable_mockModule("../../../config/config.js", () => mockConfig);

const { configurePeerJs, configurePeerJsMultiRendezvous } =
  await import("./configure-peer-js.js");

describe("configurePeerJs", () => {
  let mockOrchestrator: any;
  let mockDb: any;

  beforeEach(() => {
    jest.clearAllMocks();

    mockDb = {};
    mockOrchestrator = {
      peerjs: {
        stop: jest.fn(),
        configure: jest.fn(),
        configureMultiRendezvous: jest.fn(),
        start: jest.fn(),
      },
      channelEnabledByType: { peerjs: true },
      getChannelEnabled: jest.fn(),
    };

    mockNormalizeStringList.mockReturnValue(["trusted-1", "trusted-2"]);
  });

  it("should normalize and set peerjs configuration", async () => {
    mockOrchestrator.getChannelEnabled.mockReturnValue(true);

    await configurePeerJs(
      mockOrchestrator,
      mockDb,
      " my-peer ",
      ["trusted-1", "trusted-2"],
      " host.com ",
      9000.5,
      " /path ",
      false,
    );

    expect(mockOrchestrator.peerjsMyPeerId).toBe("my-peer");
    expect(mockOrchestrator.peerjsTrustedPeerIds).toEqual([
      "trusted-1",
      "trusted-2",
    ]);
    expect(mockOrchestrator.peerjsServerHost).toBe("host.com");
    expect(mockOrchestrator.peerjsServerPort).toBe(9000);
    expect(mockOrchestrator.peerjsServerPath).toBe("/path");
    expect(mockOrchestrator.peerjsServerSecure).toBe(false);

    expect(mockSetConfig).toHaveBeenCalledWith(
      mockDb,
      "PEERJS_MY_PEER_ID",
      "my-peer",
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      mockDb,
      "PEERJS_TRUSTED_PEER_IDS",
      JSON.stringify(["trusted-1", "trusted-2"]),
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      mockDb,
      "PEERJS_SERVER_HOST",
      "host.com",
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      mockDb,
      "PEERJS_SERVER_PORT",
      "9000",
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      mockDb,
      "PEERJS_SERVER_PATH",
      "/path",
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      mockDb,
      "PEERJS_SERVER_SECURE",
      "false",
    );

    expect(mockOrchestrator.peerjs.stop).toHaveBeenCalled();
    expect(mockOrchestrator.peerjs.configure).toHaveBeenCalledWith(
      "my-peer",
      ["trusted-1", "trusted-2"],
      {
        host: "host.com",
        path: "/path",
        port: 9000,
        secure: false,
      },
    );
    expect(mockOrchestrator.peerjs.start).toHaveBeenCalled();
  });

  it("should handle empty server host and defaults", async () => {
    mockOrchestrator.getChannelEnabled.mockReturnValue(false);

    await configurePeerJs(mockOrchestrator, mockDb, "", []);

    expect(mockOrchestrator.peerjsServerHost).toBe("");
    expect(mockOrchestrator.peerjsServerPort).toBe(0);
    expect(mockOrchestrator.peerjsServerPath).toBe("");
    expect(mockOrchestrator.peerjsServerSecure).toBe(true);

    expect(mockSetConfig).toHaveBeenCalledWith(
      mockDb,
      "PEERJS_SERVER_PORT",
      "",
    );
    expect(mockSetConfig).toHaveBeenCalledWith(
      mockDb,
      "PEERJS_SERVER_SECURE",
      "true",
    );

    expect(mockOrchestrator.peerjs.configure).toHaveBeenCalledWith(
      "",
      ["trusted-1", "trusted-2"],
      {},
    );
    expect(mockOrchestrator.peerjs.start).not.toHaveBeenCalled();
  });

  it("should not start peerjs if channel is disabled", async () => {
    mockOrchestrator.channelEnabledByType = { peerjs: false };

    await configurePeerJs(mockOrchestrator, mockDb, "my-peer", []);

    expect(mockOrchestrator.peerjs.start).not.toHaveBeenCalled();
  });

  it("should not start peerjs if peer id is empty", async () => {
    mockOrchestrator.getChannelEnabled.mockReturnValue(true);

    await configurePeerJs(mockOrchestrator, mockDb, "  ", []);

    expect(mockOrchestrator.peerjs.start).not.toHaveBeenCalled();
  });

  it("should handle non-finite port and empty path/port when serverHost is provided", async () => {
    mockOrchestrator.getChannelEnabled.mockReturnValue(true);

    await configurePeerJs(
      mockOrchestrator,
      mockDb,
      "my-peer",
      [],
      "host.com",
      NaN,
      "",
      true,
    );

    expect(mockOrchestrator.peerjsServerPort).toBe(0);
    expect(mockOrchestrator.peerjs.configure).toHaveBeenCalledWith(
      "my-peer",
      ["trusted-1", "trusted-2"],
      {
        host: "host.com",
        path: undefined,
        port: undefined,
        secure: true,
      },
    );
  });

  it("persists and forwards custom iceServers even with default signaling host", async () => {
    mockOrchestrator.getChannelEnabled.mockReturnValue(true);
    const iceServers: RTCIceServer[] = [
      { urls: "stun:stun.example.com:3478" },
      { urls: "turns:turn.example.com:5349", username: "u", credential: "p" },
    ];

    await configurePeerJs(
      mockOrchestrator,
      mockDb,
      "my-peer",
      ["trusted-1"],
      "",
      0,
      "",
      true,
      iceServers,
    );

    expect(mockOrchestrator.peerjsIceServers).toEqual(iceServers);
    expect(mockSetConfig).toHaveBeenCalledWith(
      mockDb,
      "PEERJS_ICE_SERVERS",
      JSON.stringify(iceServers),
    );
    expect(mockOrchestrator.peerjs.configure).toHaveBeenCalledWith(
      "my-peer",
      ["trusted-1", "trusted-2"],
      { iceServers },
    );
  });

  it("configurePeerJsMultiRendezvous validates wss:// URLs, persists, and configures PeerJsChannel", async () => {
    const res = await configurePeerJsMultiRendezvous(mockOrchestrator, mockDb, {
      enabled: true,
      webtorrentTrackers: "wss://tracker.openwebtorrent.com",
      nostrRelays: ["wss://relay.damus.io"],
    });

    expect(res).toEqual({
      enabled: true,
      webtorrentTrackers: ["wss://tracker.openwebtorrent.com/"],
      nostrRelays: ["wss://relay.damus.io/"],
    });
    expect(mockOrchestrator.peerjsMultiRendezvousEnabled).toBe(true);
    expect(mockSetConfig).toHaveBeenCalledWith(
      mockDb,
      "PEERJS_MULTI_RENDEZVOUS_ENABLED",
      "true",
    );
    expect(
      mockOrchestrator.peerjs.configureMultiRendezvous,
    ).toHaveBeenCalledWith({
      enabled: true,
      webtorrentTrackers: ["wss://tracker.openwebtorrent.com/"],
      nostrRelays: ["wss://relay.damus.io/"],
    });

    await expect(
      configurePeerJsMultiRendezvous(mockOrchestrator, mockDb, {
        enabled: true,
        webtorrentTrackers: "ws://insecure.example.org",
      }),
    ).rejects.toThrow(/wss:\/\//);
  });
});

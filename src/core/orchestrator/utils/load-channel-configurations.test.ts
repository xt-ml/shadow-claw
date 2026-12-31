import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockGetConfig = jest.fn() as any;
const mockSetConfig = jest.fn<any>().mockResolvedValue(undefined);
const mockInferAttachmentMimeType = jest.fn() as any;
const mockReadGroupFileBytes = jest.fn() as any;
const mockParseStoredStringList = jest.fn() as any;

jest.unstable_mockModule("../../../config/config.js", () => ({
  CONFIG_KEYS: {
    TELEGRAM_BOT_TOKEN: "TELEGRAM_BOT_TOKEN",
    TELEGRAM_CHAT_IDS: "TELEGRAM_CHAT_IDS",
    TELEGRAM_USE_PROXY: "TELEGRAM_USE_PROXY",
    IMESSAGE_SERVER_URL: "IMESSAGE_SERVER_URL",
    IMESSAGE_API_KEY: "IMESSAGE_API_KEY",
    IMESSAGE_CHAT_IDS: "IMESSAGE_CHAT_IDS",
    PEERJS_MY_PEER_ID: "PEERJS_MY_PEER_ID",
    PEERJS_TRUSTED_PEER_IDS: "PEERJS_TRUSTED_PEER_IDS",
    PEERJS_SERVER_HOST: "PEERJS_SERVER_HOST",
    PEERJS_SERVER_PORT: "PEERJS_SERVER_PORT",
    PEERJS_SERVER_PATH: "PEERJS_SERVER_PATH",
    PEERJS_SERVER_SECURE: "PEERJS_SERVER_SECURE",
    PEERJS_PEER_ALIASES: "PEERJS_PEER_ALIASES",
    PEERJS_MY_ALIAS: "PEERJS_MY_ALIAS",
    PEERJS_ICE_SERVERS: "PEERJS_ICE_SERVERS",
    PEERJS_MULTI_RENDEZVOUS_ENABLED: "PEERJS_MULTI_RENDEZVOUS_ENABLED",
    PEERJS_WEBTORRENT_TRACKERS: "PEERJS_WEBTORRENT_TRACKERS",
    PEERJS_NOSTR_RELAYS: "PEERJS_NOSTR_RELAYS",
    PEERJS_TRUST_STORE: "PEERJS_TRUST_STORE",
  },
  getModelMaxTokens: jest.fn(),
}));

jest.unstable_mockModule("./operations/channel.js", () => ({
  loadChannelEnabled: jest.fn<any>().mockResolvedValue(true),
}));

jest.unstable_mockModule("../../../content/message-attachments.js", () => ({
  inferAttachmentMimeType: mockInferAttachmentMimeType,
}));

jest.unstable_mockModule("../../../db/get-config.js", () => ({
  getConfig: mockGetConfig,
}));

jest.unstable_mockModule("../../../db/set-config.js", () => ({
  setConfig: mockSetConfig,
}));

jest.unstable_mockModule("../../../storage/read-group-file-bytes.js", () => ({
  readGroupFileBytes: mockReadGroupFileBytes,
}));

jest.unstable_mockModule("../../../utils/parse-stored-string-list.js", () => ({
  parseStoredStringList: mockParseStoredStringList,
}));

const { loadChannelConfigurations } =
  await import("./load-channel-configurations.js");
const { loadChannelEnabled } = await import("./operations/channel.js");

describe("loadChannelConfigurations", () => {
  let mockOrchestrator: any;
  let mockDb: any;

  beforeEach(() => {
    jest.clearAllMocks();
    mockDb = {};
    mockOrchestrator = {
      channelEnabledByType: { telegram: false, imessage: false, peerjs: false },
      loadSecretConfig: (jest.fn() as any).mockResolvedValue("secret"),
      telegram: { configure: jest.fn(), fileReader: null },
      imessage: { configure: jest.fn(), fileReader: null },
      peerjs: { configure: jest.fn(), setIdentityBindingOptions: jest.fn() },
    };

    mockGetConfig.mockImplementation(async (_db: any, key: string) => {
      const config: Record<string, string> = {
        TELEGRAM_USE_PROXY: "true",
        IMESSAGE_SERVER_URL: "http://imessage  ",
        PEERJS_MY_PEER_ID: " peer1 ",
        PEERJS_SERVER_HOST: " host ",
        PEERJS_SERVER_PORT: " 9000 ",
        PEERJS_SERVER_PATH: " /path ",
        PEERJS_SERVER_SECURE: "false",
        PEERJS_PEER_ALIASES: '{"peer2":"alias2"}',
        PEERJS_MY_ALIAS: " myalias ",
      };
      return config[key] || null;
    });

    mockParseStoredStringList.mockReturnValue(["id1", "id2"]);
    mockInferAttachmentMimeType.mockReturnValue("image/png");
    mockReadGroupFileBytes.mockResolvedValue(new Uint8Array([1, 2, 3]));
  });

  it("should configure telegram and imessage correctly", async () => {
    await loadChannelConfigurations(mockOrchestrator, mockDb);

    expect(loadChannelEnabled).toHaveBeenCalledWith("telegram", mockDb);
    expect(loadChannelEnabled).toHaveBeenCalledWith("imessage", mockDb);
    expect(mockOrchestrator.channelEnabledByType.telegram).toBe(true);
    expect(mockOrchestrator.channelEnabledByType.imessage).toBe(true);

    expect(mockOrchestrator.telegramBotToken).toBe("secret");
    expect(mockOrchestrator.telegramChatIds).toEqual(["id1", "id2"]);
    expect(mockOrchestrator.telegramUseProxy).toBe(true);
    expect(mockOrchestrator.telegram.configure).toHaveBeenCalledWith(
      "secret",
      ["id1", "id2"],
      true,
    );

    expect(mockOrchestrator.imessageServerUrl).toBe("http://imessage");
    expect(mockOrchestrator.imessageApiKey).toBe("secret");
    expect(mockOrchestrator.imessageChatIds).toEqual(["id1", "id2"]);
    expect(mockOrchestrator.imessage.configure).toHaveBeenCalledWith(
      "http://imessage",
      "secret",
      ["id1", "id2"],
    );
  });

  it("should configure peerjs correctly", async () => {
    await loadChannelConfigurations(mockOrchestrator, mockDb);

    expect(mockOrchestrator.channelEnabledByType.peerjs).toBe(true);
    expect(mockOrchestrator.peerjsMyPeerId).toBe("peer1");
    expect(mockOrchestrator.peerjsTrustedPeerIds).toEqual(["id1", "id2"]);
    expect(mockOrchestrator.peerjsMyAlias).toBe("myalias");
    expect(mockOrchestrator.peerjsPeerAliases).toEqual({ peer2: "alias2" });
    expect(mockOrchestrator.peerjsServerHost).toBe("host");
    expect(mockOrchestrator.peerjsServerPort).toBe(9000);
    expect(mockOrchestrator.peerjsServerPath).toBe("/path");
    expect(mockOrchestrator.peerjsServerSecure).toBe(false);

    expect(mockOrchestrator.peerjs.configure).toHaveBeenCalledWith(
      "peer1",
      ["id1", "id2"],
      {
        host: "host",
        port: 9000,
        path: "/path",
        secure: false,
      },
    );
  });

  it("should handle invalid peerjs aliases json", async () => {
    const consoleWarn = jest
      .spyOn(console, "warn")
      .mockImplementation(() => {});
    mockGetConfig.mockImplementation(async (_db: any, key: string) => {
      if (key === "PEERJS_PEER_ALIASES") return "{ invalid }";
      return null;
    });

    await loadChannelConfigurations(mockOrchestrator, mockDb);

    expect(consoleWarn).toHaveBeenCalledWith(
      "Failed to parse peerjs_peer_aliases",
      expect.any(Error),
    );
    expect(mockOrchestrator.peerjsPeerAliases).toEqual({});

    consoleWarn.mockRestore();
  });

  it("should provide fileReader that reads file as blob", async () => {
    await loadChannelConfigurations(mockOrchestrator, mockDb);

    const fileReader = mockOrchestrator.telegram.fileReader;
    expect(fileReader).toBeDefined();

    const blob = await fileReader("group1", "test.png");

    expect(mockReadGroupFileBytes).toHaveBeenCalledWith(
      mockDb,
      "group1",
      "test.png",
    );
    expect(mockInferAttachmentMimeType).toHaveBeenCalledWith("test.png");
    expect(blob).toBeInstanceOf(Blob);
    expect(blob!.type).toBe("image/png");

    // Check blob size directly since JSDOM Blob might not have arrayBuffer
    expect(blob!.size).toBe(3);
  });

  it("should provide fileReader that returns null on error", async () => {
    mockReadGroupFileBytes.mockRejectedValue(new Error("File not found"));
    const consoleWarn = jest
      .spyOn(console, "warn")
      .mockImplementation(() => {});

    await loadChannelConfigurations(mockOrchestrator, mockDb);

    const fileReader = mockOrchestrator.telegram.fileReader;
    const blob = await fileReader("group1", "test.png");

    expect(blob).toBeNull();
    expect(consoleWarn).toHaveBeenCalledWith(
      "Orchestrator: channel fileReader failed for test.png:",
      expect.any(Error),
    );

    consoleWarn.mockRestore();
  });

  it("should configure empty peerjs server config when host is empty", async () => {
    mockGetConfig.mockImplementation(async (_db: any, key: string) => {
      if (key === "PEERJS_SERVER_HOST") return "";
      if (key === "PEERJS_SERVER_PORT") return "not-a-number";
      if (key === "PEERJS_PEER_ALIASES") return null;
      return null;
    });

    await loadChannelConfigurations(mockOrchestrator, mockDb);

    expect(mockOrchestrator.peerjsServerPort).toBe(0);
    expect(mockOrchestrator.peerjsPeerAliases).toEqual({});
    expect(mockOrchestrator.peerjs.configure).toHaveBeenCalledWith(
      "",
      ["id1", "id2"],
      {},
    );
  });

  it("should omit port and path when they are zero or empty and host is set", async () => {
    mockGetConfig.mockImplementation(async (_db: any, key: string) => {
      if (key === "PEERJS_SERVER_HOST") return "custom-host";
      if (key === "PEERJS_SERVER_PORT") return "0";
      if (key === "PEERJS_SERVER_PATH") return "";
      return null;
    });

    await loadChannelConfigurations(mockOrchestrator, mockDb);

    expect(mockOrchestrator.peerjs.configure).toHaveBeenCalledWith(
      "",
      ["id1", "id2"],
      {
        host: "custom-host",
        port: undefined,
        path: undefined,
        secure: true,
      },
    );
  });

  it("should evaluate fallback path in fileReader when path is empty string", async () => {
    await loadChannelConfigurations(mockOrchestrator, mockDb);

    const fileReader = mockOrchestrator.telegram.fileReader;
    const blob = await fileReader("group1", "");

    expect(blob).toBeInstanceOf(Blob);
  });

  it("should hydrate multi-rendezvous config only when enabled", async () => {
    mockGetConfig.mockImplementation(async (_db: any, key: string) => {
      if (key === "PEERJS_MULTI_RENDEZVOUS_ENABLED") return "true";
      if (key === "PEERJS_WEBTORRENT_TRACKERS")
        return "wss://tracker.openwebtorrent.com";
      if (key === "PEERJS_NOSTR_RELAYS") return "wss://relay.damus.io";
      return null;
    });

    await loadChannelConfigurations(mockOrchestrator, mockDb);

    expect(mockOrchestrator.peerjsMultiRendezvousEnabled).toBe(true);
    expect(mockOrchestrator.peerjs.configure).toHaveBeenCalledWith(
      "",
      ["id1", "id2"],
      {
        multiRendezvous: {
          enabled: true,
          webtorrentTrackers: ["wss://tracker.openwebtorrent.com/"],
          nostrRelays: ["wss://relay.damus.io/"],
        },
      },
    );
  });

  it("enables mandatory identity-fingerprint binding with persisted trustStore", async () => {
    const storedTrust = {
      "peer-alice": {
        level: "pinned",
        fingerprint: "fp-alice",
        updatedAt: 123,
      },
    };
    mockGetConfig.mockImplementation(async (_db: any, key: string) => {
      if (key === "PEERJS_TRUST_STORE") return JSON.stringify(storedTrust);
      return null;
    });

    await loadChannelConfigurations(mockOrchestrator, mockDb);

    expect(
      mockOrchestrator.peerjs.setIdentityBindingOptions,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        mandatory: true,
        trustStore: storedTrust,
        onTrustStoreUpdated: expect.any(Function),
      }),
    );

    const opts =
      mockOrchestrator.peerjs.setIdentityBindingOptions.mock.calls[0][0];
    opts.onTrustStoreUpdated(storedTrust);
    expect(mockSetConfig).toHaveBeenCalledWith(
      mockDb,
      "PEERJS_TRUST_STORE",
      JSON.stringify(storedTrust),
    );
  });

  it("persists token-admitted peers via onPeerTrustedByToken without duplicates", async () => {
    await loadChannelConfigurations(mockOrchestrator, mockDb);

    expect(typeof mockOrchestrator.peerjs.onPeerTrustedByToken).toBe(
      "function",
    );
    mockSetConfig.mockClear();

    // "id1" is already in the mocked allowlist ["id1", "id2"]
    mockOrchestrator.peerjs.onPeerTrustedByToken("id1");
    expect(mockSetConfig).not.toHaveBeenCalled();

    mockOrchestrator.peerjs.onPeerTrustedByToken("new-token-peer");
    expect(mockOrchestrator.peerjsTrustedPeerIds).toEqual([
      "id1",
      "id2",
      "new-token-peer",
    ]);
    expect(mockSetConfig).toHaveBeenCalledWith(
      mockDb,
      "PEERJS_TRUSTED_PEER_IDS",
      JSON.stringify(["id1", "id2", "new-token-peer"]),
    );
  });
});

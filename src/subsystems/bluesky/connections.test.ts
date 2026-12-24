import { jest } from "@jest/globals";

let listBlueskyConnections: any;
let upsertBlueskyConnection: any;
let getBlueskyConnection: any;
let bindBlueskyCredentialRef: any;
let deleteBlueskyConnection: any;
const keyName = "INTEGRATION_CONNECTIONS";
const keyValue = "integration_connections";

describe("bluesky connections", () => {
  let mockGetConfig: any;
  let mockSetConfig: any;

  beforeEach(async () => {
    jest.resetModules();

    mockGetConfig = jest.fn();
    mockSetConfig = jest.fn();

    jest.unstable_mockModule("../../config/config.js", () => ({
      CONFIG_KEYS: {
        [keyName]: keyValue,
      },
    }));

    jest.unstable_mockModule("../../db/get-config.js", () => ({
      getConfig: mockGetConfig,
    }));

    jest.unstable_mockModule("../../db/set-config.js", () => ({
      setConfig: mockSetConfig,
    }));

    jest.unstable_mockModule("../../utils/ulid.js", () => ({
      ulid: jest.fn(() => "bsky-conn-1"),
    }));

    const module = await import("./connections.js");
    listBlueskyConnections = module.listBlueskyConnections;
    upsertBlueskyConnection = module.upsertBlueskyConnection;
    getBlueskyConnection = module.getBlueskyConnection;
    bindBlueskyCredentialRef = module.bindBlueskyCredentialRef;
    deleteBlueskyConnection = module.deleteBlueskyConnection;
  });

  it("creates a Bluesky connection while preserving existing email connections", async () => {
    const emailRecord = {
      id: "imap-1",
      label: "Work IMAP",
      pluginId: "imap",
      enabled: true,
      config: { host: "imap.example.com" },
      credentialRef: null,
      createdAt: 1,
      updatedAt: 1,
    };
    mockGetConfig.mockResolvedValue([emailRecord]);

    const created = await upsertBlueskyConnection({} as any, {
      label: "infinitym.ca",
      config: {
        handle: "infinitym.ca",
        pdsUrl: "https://bsky.social",
        appViewUrl: "https://public.api.bsky.app",
      },
    });

    expect(created.id).toBe("bsky-conn-1");
    expect(created.pluginId).toBe("atproto");
    expect(mockSetConfig).toHaveBeenCalledWith(
      {} as any,
      keyValue,
      expect.arrayContaining([
        emailRecord,
        expect.objectContaining({ id: "bsky-conn-1", pluginId: "atproto" }),
      ]),
    );
  });

  it("rejects unknown plugin ids", async () => {
    mockGetConfig.mockResolvedValueOnce([]);

    await expect(
      upsertBlueskyConnection({} as any, {
        label: "Bad",
        pluginId: "imap",
      }),
    ).rejects.toThrow("Unknown Bluesky plugin: imap");
  });

  it("binds credential refs and preserves non-Bluesky records on delete", async () => {
    const emailRecord = {
      id: "imap-1",
      label: "Work IMAP",
      pluginId: "imap",
      enabled: true,
      config: {},
      credentialRef: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const bskyRecord = {
      id: "bsky-2",
      label: "Main Bluesky",
      pluginId: "atproto",
      enabled: true,
      config: { handle: "infinitym.ca" },
      credentialRef: null,
      createdAt: 2,
      updatedAt: 2,
    };
    mockGetConfig.mockResolvedValue([emailRecord, bskyRecord]);

    const listed = await listBlueskyConnections({} as any);
    expect(listed).toHaveLength(1);
    expect(listed[0].id).toBe("bsky-2");

    const byLabel = await getBlueskyConnection({} as any, "main bluesky");
    expect(byLabel?.id).toBe("bsky-2");

    const bound = await bindBlueskyCredentialRef({} as any, "bsky-2", {
      serviceType: "http_api",
      authType: "basic_userpass",
      username: "infinitym.ca",
      encryptedSecret: "enc:secret",
    });
    expect(bound?.credentialRef?.encryptedSecret).toBe("enc:secret");

    const deleted = await deleteBlueskyConnection({} as any, "bsky-2");
    expect(deleted).toBe(true);
    expect(mockSetConfig).toHaveBeenLastCalledWith({} as any, keyValue, [
      emailRecord,
    ]);
  });
});

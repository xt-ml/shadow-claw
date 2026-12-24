import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { resetSiteConfigCache } from "../../../utils/site-config.js";

const mockListConnections = jest.fn<any>();
const mockUpsertConnection = jest.fn<any>();
const mockBindCredentialRef = jest.fn<any>();
const mockDeleteConnection = jest.fn<any>();
const mockEncryptValue = jest.fn(async (v: string) => `enc:${v}`);
const mockDecryptValue = jest.fn(async (v: string) => v.replace(/^enc:/, ""));
const mockShowSuccess = jest.fn();
const mockShowError = jest.fn();

jest.unstable_mockModule("../../../db/db.js", () => ({
  getDb: jest.fn(async () => ({})),
}));
jest.unstable_mockModule("../../../security/crypto.js", () => ({
  encryptValue: mockEncryptValue,
  decryptValue: mockDecryptValue,
}));
jest.unstable_mockModule("../../../subsystems/bluesky/connections.js", () => ({
  listBlueskyConnections: mockListConnections,
  upsertBlueskyConnection: mockUpsertConnection,
  bindBlueskyCredentialRef: mockBindCredentialRef,
  deleteBlueskyConnection: mockDeleteConnection,
}));
jest.unstable_mockModule("../../../ui/toast.js", () => ({
  showSuccess: mockShowSuccess,
  showError: mockShowError,
}));

const { ShadowClawBluesky } = await import("./shadow-claw-bluesky.js");

describe("shadow-claw-bluesky", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    mockListConnections.mockResolvedValue([]);
    document.getElementById("shadow-claw-site-config")?.remove();
    resetSiteConfigCache();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    document.getElementById("shadow-claw-site-config")?.remove();
    resetSiteConfigCache();
    document.body.replaceChildren();
  });

  it("shows opt-in hint when site config disables Bluesky", async () => {
    const el = new ShadowClawBluesky();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 10));

    expect(el.shadowRoot?.textContent).toContain(
      "Site-level Bluesky integration is disabled",
    );
  });

  it("shows site identity when Bluesky is enabled in site config", async () => {
    const script = document.createElement("script");
    script.id = "shadow-claw-site-config";
    script.type = "application/json";
    script.textContent = JSON.stringify({
      bluesky: {
        enabled: true,
        handle: "infinitym.ca",
        did: "",
        comments: { enabled: true, autoAppend: true },
      },
    });
    document.head.appendChild(script);
    resetSiteConfigCache();

    const el = new ShadowClawBluesky();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 10));

    expect(el.shadowRoot?.textContent).toContain("Handle: infinitym.ca");
    expect(el.shadowRoot?.textContent).toContain(
      "set bluesky.did or BLUESKY_DID",
    );
  });

  it("saves an account with encrypted app password and tests connection", async () => {
    const savedRecord = {
      id: "bsky-1",
      label: "infinitym.ca",
      pluginId: "atproto",
      enabled: true,
      config: { handle: "infinitym.ca", pdsUrl: "https://bsky.social" },
      credentialRef: {
        serviceType: "http_api",
        authType: "basic_userpass",
        username: "infinitym.ca",
        encryptedSecret: "enc:abcd-efgh",
      },
      createdAt: 1,
      updatedAt: 1,
    };
    mockUpsertConnection.mockResolvedValue(savedRecord);
    mockBindCredentialRef.mockResolvedValue(savedRecord);

    const el = new ShadowClawBluesky();
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 10));

    await el.saveForm({
      label: "infinitym.ca",
      handle: "infinitym.ca",
      pdsUrl: "https://bsky.social",
      appViewUrl: "https://public.api.bsky.app",
      did: "",
      appPassword: "abcd-efgh",
    });

    expect(mockEncryptValue).toHaveBeenCalledWith("abcd-efgh");
    expect(mockBindCredentialRef).toHaveBeenCalledWith(
      expect.anything(),
      "bsky-1",
      expect.objectContaining({ encryptedSecret: "enc:abcd-efgh" }),
    );

    globalThis.fetch = jest.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          did: "did:plc:ewvi7nxzyoun6zhxrhs64oiz",
          handle: "infinitym.ca",
          accessJwt: "jwt",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    await el.testConnection(savedRecord as any);
    expect(mockShowSuccess).toHaveBeenCalledWith(
      expect.stringContaining("did:plc:ewvi7nxzyoun6zhxrhs64oiz"),
      4500,
    );
  });
});

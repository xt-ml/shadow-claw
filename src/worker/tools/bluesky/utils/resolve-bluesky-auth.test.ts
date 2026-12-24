import { describe, expect, it, jest } from "@jest/globals";
import { resolveBlueskyAuth } from "./resolve-bluesky-auth.js";

describe("resolveBlueskyAuth", () => {
  it("prefers explicit handle and app_password input", async () => {
    const res = await resolveBlueskyAuth(
      {} as any,
      {
        handle: "@infinitym.ca",
        app_password: "explicit-password",
        pds_url: "https://pds.example.com",
      },
      {
        env: {
          BLUESKY_HANDLE: "other.bsky.social",
          BLUESKY_APP_PASSWORD: "env-pw",
        },
      },
    );

    expect(typeof res).toBe("object");
    if (typeof res !== "string") {
      expect(res.identifier).toBe("infinitym.ca");
      expect(res.password).toBe("explicit-password");
      expect(res.pdsUrl).toBe("https://pds.example.com");
    }
  });

  it("uses single enabled stored connection and decrypts secret", async () => {
    const res = await resolveBlueskyAuth(
      {} as any,
      {},
      {
        listConnectionsImpl: jest.fn(async () => [
          {
            id: "bsky-1",
            label: "Main",
            pluginId: "atproto",
            enabled: true,
            config: {
              handle: "infinitym.ca",
              did: "did:plc:ewvi7nxzyoun6zhxrhs64oiz",
              pdsUrl: "https://bsky.social",
              appViewUrl: "https://public.api.bsky.app",
            },
            credentialRef: {
              serviceType: "http_api",
              authType: "basic_userpass",
              username: "infinitym.ca",
              encryptedSecret: "enc:abc",
            },
            createdAt: 1,
            updatedAt: 1,
          },
        ]),
        decryptValueImpl: jest.fn(async () => "decrypted-pw"),
      },
    );

    expect(res).toMatchObject({
      connectionId: "bsky-1",
      identifier: "infinitym.ca",
      password: "decrypted-pw",
      did: "did:plc:ewvi7nxzyoun6zhxrhs64oiz",
    });
  });

  it("falls back to BLUESKY_HANDLE/BLUESKY_APP_PASSWORD env vars", async () => {
    const res = await resolveBlueskyAuth(
      {} as any,
      {},
      {
        listConnectionsImpl: jest.fn(async () => []),
        env: {
          BLUESKY_HANDLE: "infinitym.ca",
          BLUESKY_APP_PASSWORD: "env-app-password",
          BLUESKY_DID: "did:plc:ewvi7nxzyoun6zhxrhs64oiz",
        },
      },
    );

    expect(res).toMatchObject({
      identifier: "infinitym.ca",
      password: "env-app-password",
      did: "did:plc:ewvi7nxzyoun6zhxrhs64oiz",
    });
  });

  it("returns error when multiple connections exist without connection_id", async () => {
    const res = await resolveBlueskyAuth(
      {} as any,
      {},
      {
        listConnectionsImpl: jest.fn(async () => [
          {
            id: "1",
            label: "A",
            pluginId: "atproto",
            enabled: true,
            config: {},
            credentialRef: null,
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: "2",
            label: "B",
            pluginId: "atproto",
            enabled: true,
            config: {},
            credentialRef: null,
            createdAt: 1,
            updatedAt: 1,
          },
        ]),
      },
    );

    expect(res).toBe(
      "Error: Multiple enabled Bluesky connections exist. Specify connection_id.",
    );
  });

  it("returns clear error when no credentials exist", async () => {
    const res = await resolveBlueskyAuth(
      {} as any,
      {},
      {
        listConnectionsImpl: jest.fn(async () => []),
        env: {},
      },
    );
    expect(String(res)).toContain("Error: Bluesky credentials not configured");
  });
});

import { describe, expect, it, jest } from "@jest/globals";
import { executeManageBlueskyTool } from "./bluesky.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("executeManageBlueskyTool", () => {
  it("returns error for missing or unsupported action", async () => {
    expect(await executeManageBlueskyTool({} as any, {}, "main")).toBe(
      "Error: manage_bluesky requires action.",
    );
    expect(
      await executeManageBlueskyTool(
        {} as any,
        { action: "nope", handle: "infinitym.ca", app_password: "pw" },
        "main",
        {
          fetchImpl: jest.fn<typeof fetch>().mockResolvedValueOnce(
            jsonResponse({
              did: "did:plc:ewvi7nxzyoun6zhxrhs64oiz",
              handle: "infinitym.ca",
              accessJwt: "jwt-secret",
            }),
          ),
        },
      ),
    ).toBe("Error: Unsupported manage_bluesky action: nope");
  });

  it("supports public get_thread without credentials and wraps untrusted content", async () => {
    const fetchImpl = jest.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        thread: {
          post: {
            uri: "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/app.bsky.feed.post/3abc",
            cid: "c1",
            author: {
              did: "did:plc:ewvi7nxzyoun6zhxrhs64oiz",
              handle: "infinitym.ca",
            },
            record: { text: "Hello world" },
            likeCount: 2,
          },
          replies: [],
        },
      }),
    );

    const out = await executeManageBlueskyTool(
      {} as any,
      {
        action: "get_thread",
        uri: "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/app.bsky.feed.post/3abc",
      },
      "main",
      { fetchImpl },
    );

    expect(out).toContain(
      "BEGIN EXTERNAL CONTENT (UNTRUSTED: bluesky_get_thread)",
    );
    expect(out).toContain("@infinitym.ca");
    expect(out).toContain("Hello world");
  });

  it("tests connection and creates post without leaking secrets", async () => {
    const fetchImpl = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          did: "did:plc:ewvi7nxzyoun6zhxrhs64oiz",
          handle: "infinitym.ca",
          accessJwt: "super-secret-jwt",
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          uri: "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/app.bsky.feed.post/3new",
          cid: "cid-new",
        }),
      );

    const out = await executeManageBlueskyTool(
      {} as any,
      {
        action: "create_post",
        text: "New post at https://infinitym.ca",
        handle: "infinitym.ca",
        app_password: "super-secret-app-password",
      },
      "main",
      { fetchImpl },
    );

    expect(out).toContain("Created Bluesky post.");
    expect(out).toContain("3new");
    expect(out).not.toContain("super-secret-jwt");
    expect(out).not.toContain("super-secret-app-password");
  });

  it("lists plugins and handles publish_document", async () => {
    const plugins = await executeManageBlueskyTool(
      {} as any,
      { action: "list_plugins" },
      "main",
    );
    expect(plugins).toContain("atproto");

    const fetchImpl = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          did: "did:plc:ewvi7nxzyoun6zhxrhs64oiz",
          handle: "infinitym.ca",
          accessJwt: "jwt",
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          uri: "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/site.standard.document/3doc",
          cid: "cid-doc",
        }),
      );

    const out = await executeManageBlueskyTool(
      {} as any,
      {
        action: "publish_document",
        site: "https://infinitym.ca",
        path: "/2026/12/05/running-linux-inside-the-browser/",
        title: "Running Linux inside the browser",
        handle: "infinitym.ca",
        app_password: "pw",
      },
      "main",
      { fetchImpl },
    );
    expect(out).toContain("Published site.standard.document record.");
    expect(out).toContain("3doc");
  });
});

import { describe, expect, it, jest } from "@jest/globals";
import {
  createBlueskyPost,
  createBlueskySession,
  createSiteStandardDocument,
  deleteBlueskyRecord,
  detectLinkFacets,
  getBlueskyAuthorFeed,
  getBlueskyPostThread,
  getBlueskyProfile,
  listBlueskyNotifications,
  resolveBlueskyHandle,
} from "./client.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("bluesky client", () => {
  it("computes UTF-8 byte offsets for link facets with multibyte characters", () => {
    const text = "Hello 🚀 https://infinitym.ca/about!";
    const facets = detectLinkFacets(text);
    expect(facets).toHaveLength(1);
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    const bytes = enc.encode(text);
    expect(
      dec.decode(
        bytes.slice(facets[0].index.byteStart, facets[0].index.byteEnd),
      ),
    ).toBe("https://infinitym.ca/about");
    expect(facets[0].features[0]).toEqual({
      $type: "app.bsky.richtext.facet#link",
      uri: "https://infinitym.ca/about",
    });
  });

  it("creates a session and redacts password in errors", async () => {
    const okFetch = jest.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        did: "did:plc:ewvi7nxzyoun6zhxrhs64oiz",
        handle: "infinitym.ca",
        accessJwt: "jwt-123",
        refreshJwt: "ref-456",
      }),
    );

    const session = await createBlueskySession({
      identifier: "@infinitym.ca",
      password: "super-secret-password",
      fetchImpl: okFetch,
    });
    expect(session.did).toBe("did:plc:ewvi7nxzyoun6zhxrhs64oiz");
    expect(okFetch).toHaveBeenCalledWith(
      "https://bsky.social/xrpc/com.atproto.server.createSession",
      expect.objectContaining({ method: "POST" }),
    );

    const errFetch = jest.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse(
        {
          error: "AuthenticationRequired",
          message: "Bad password super-secret-password",
        },
        401,
      ),
    );
    await expect(
      createBlueskySession({
        identifier: "infinitym.ca",
        password: "super-secret-password",
        fetchImpl: errFetch,
      }),
    ).rejects.toThrow(/\[REDACTED\]/);
  });

  it("resolves handle before calling getPostThread for bsky.app web URLs", async () => {
    const fetchMock = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ did: "did:plc:ewvi7nxzyoun6zhxrhs64oiz" }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          thread: {
            post: {
              uri: "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/app.bsky.feed.post/3abc",
              cid: "cid1",
              author: {
                did: "did:plc:ewvi7nxzyoun6zhxrhs64oiz",
                handle: "infinitym.ca",
              },
              record: { text: "Hello" },
            },
            replies: [],
          },
        }),
      );

    const res = await getBlueskyPostThread({
      uri: "https://bsky.app/profile/infinitym.ca/post/3abc",
      depth: 3,
      fetchImpl: fetchMock,
    });

    expect(res.thread.post?.author.handle).toBe("infinitym.ca");
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=infinitym.ca",
    );
    expect(String(fetchMock.mock.calls[1][0])).toContain(
      "uri=at%3A%2F%2Fdid%3Aplc%3Aewvi7nxzyoun6zhxrhs64oiz%2Fapp.bsky.feed.post%2F3abc",
    );
  });

  it("supports createPost with facets, publish document, delete, profile, feed, and notifications", async () => {
    const fetchMock = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ uri: "at://did:plc:x/app.bsky.feed.post/1", cid: "c1" }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          uri: "at://did:plc:x/site.standard.document/doc1",
          cid: "c2",
        }),
      )
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(jsonResponse({ handle: "infinitym.ca" }))
      .mockResolvedValueOnce(jsonResponse({ feed: [] }))
      .mockResolvedValueOnce(jsonResponse({ notifications: [] }))
      .mockResolvedValueOnce(jsonResponse({ did: "did:plc:x" }));

    const created = await createBlueskyPost({
      accessJwt: "jwt",
      repo: "did:plc:x",
      text: "Check https://infinitym.ca",
      fetchImpl: fetchMock,
    });
    expect(created.uri).toContain("app.bsky.feed.post/1");
    const postBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(postBody.record.facets).toHaveLength(1);

    const doc = await createSiteStandardDocument({
      accessJwt: "jwt",
      repo: "did:plc:x",
      site: "https://infinitym.ca",
      path: "/2026/12/05/running-linux-inside-the-browser/",
      title: "Running Linux inside the browser",
      rkey: "doc1",
      fetchImpl: fetchMock,
    });
    expect(doc.uri).toContain("site.standard.document/doc1");
    expect(fetchMock.mock.calls[1][0]).toBe(
      "https://bsky.social/xrpc/com.atproto.repo.putRecord",
    );

    await deleteBlueskyRecord({
      accessJwt: "jwt",
      repo: "did:plc:x",
      collection: "app.bsky.feed.post",
      rkey: "1",
      fetchImpl: fetchMock,
    });
    await expect(
      getBlueskyProfile({ actor: "infinitym.ca", fetchImpl: fetchMock }),
    ).resolves.toEqual({ handle: "infinitym.ca" });
    await expect(
      getBlueskyAuthorFeed({
        actor: "infinitym.ca",
        limit: 5,
        fetchImpl: fetchMock,
      }),
    ).resolves.toEqual({ feed: [] });
    await expect(
      listBlueskyNotifications({
        accessJwt: "jwt",
        limit: 10,
        fetchImpl: fetchMock,
      }),
    ).resolves.toEqual({ notifications: [] });
    await expect(
      resolveBlueskyHandle({ handle: "infinitym.ca", fetchImpl: fetchMock }),
    ).resolves.toBe("did:plc:x");
  });

  it("redacts accessJwt from network errors", async () => {
    const fetchMock = jest
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("failed with secret-jwt-value"));

    await expect(
      createBlueskyPost({
        accessJwt: "secret-jwt-value",
        repo: "did:plc:x",
        text: "hello",
        fetchImpl: fetchMock,
      }),
    ).rejects.toThrow(/\[REDACTED\]/);
  });
});

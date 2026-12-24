import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { resetSiteConfigCache } from "../../utils/site-config.js";
import { ShadowClawBlueskyThread } from "./shadow-claw-bluesky-thread.js";

function setSiteConfig(cfg: unknown): void {
  const existing = document.getElementById("shadow-claw-site-config");
  if (existing) {
    existing.remove();
  }
  const el = document.createElement("script");
  el.id = "shadow-claw-site-config";
  el.type = "application/json";
  el.textContent = JSON.stringify(cfg);
  document.head.appendChild(el);
  resetSiteConfigCache();
}

describe("shadow-claw-bluesky-thread", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetSiteConfigCache();
    document.getElementById("shadow-claw-site-config")?.remove();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    document.getElementById("shadow-claw-site-config")?.remove();
    resetSiteConfigCache();
    document.body.replaceChildren();
  });

  it("stays inert with zero network fetches when site config disables Bluesky", async () => {
    const mockFetch = jest.fn<typeof fetch>();
    globalThis.fetch = mockFetch;
    setSiteConfig({ site: { title: "Disabled" } });

    const el = new ShadowClawBlueskyThread();
    el.setAttribute(
      "uri",
      "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/app.bsky.feed.post/3abc",
    );
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 10));

    expect(el.hidden).toBe(true);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("fetches and safely renders nested replies when enabled", async () => {
    setSiteConfig({
      bluesky: {
        enabled: true,
        handle: "infinitym.ca",
        comments: { enabled: true },
      },
    });

    const mockFetch = jest.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          thread: {
            post: {
              uri: "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/app.bsky.feed.post/3abc",
              cid: "c0",
              author: {
                did: "did:plc:ewvi7nxzyoun6zhxrhs64oiz",
                handle: "infinitym.ca",
              },
              record: { text: "Root post" },
              replyCount: 2,
              repostCount: 1,
              likeCount: 5,
            },
            replies: [
              {
                post: {
                  uri: "at://did:plc:other/app.bsky.feed.post/r1",
                  cid: "c1",
                  author: {
                    did: "did:plc:other",
                    handle: "reader.bsky.social",
                    displayName: "Reader",
                    avatar: "javascript:alert(1)",
                  },
                  record: {
                    text: "<script>alert(1)</script> Great post!",
                    createdAt: "2026-12-06T12:00:00Z",
                  },
                  likeCount: 3,
                  replyCount: 1,
                },
                replies: [
                  {
                    post: {
                      uri: "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/app.bsky.feed.post/r2",
                      cid: "c2",
                      author: {
                        did: "did:plc:ewvi7nxzyoun6zhxrhs64oiz",
                        handle: "infinitym.ca",
                        avatar: "https://cdn.bsky.app/avatar.jpg",
                      },
                      record: {
                        text: "Thanks!",
                        createdAt: "2026-12-06T12:05:00Z",
                      },
                    },
                  },
                ],
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    globalThis.fetch = mockFetch;

    const el = new ShadowClawBlueskyThread();
    el.setAttribute(
      "uri",
      "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/app.bsky.feed.post/3abc",
    );
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 20));

    expect(el.hidden).toBe(false);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(el.shadowRoot?.textContent).toContain(
      "2 replies · 1 repost · 5 likes",
    );
    expect(el.shadowRoot?.textContent).toContain("Reader");
    expect(el.shadowRoot?.textContent).toContain(
      "<script>alert(1)</script> Great post!",
    );
    expect(el.shadowRoot?.querySelector("script")).toBeNull();
    // Only https avatar rendered
    const imgs = el.shadowRoot?.querySelectorAll("img") || [];
    expect(imgs).toHaveLength(1);
    expect(imgs[0].getAttribute("src")).toBe("https://cdn.bsky.app/avatar.jpg");
  });

  it("shows empty state when post has no replies", async () => {
    setSiteConfig({ bluesky: { enabled: true } });
    globalThis.fetch = jest.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          thread: {
            post: {
              uri: "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/app.bsky.feed.post/3abc",
              cid: "c0",
              author: { did: "did:plc:x", handle: "infinitym.ca" },
              record: { text: "Solo" },
            },
            replies: [],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const el = new ShadowClawBlueskyThread();
    el.setAttribute(
      "uri",
      "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/app.bsky.feed.post/3abc",
    );
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 20));

    expect(el.shadowRoot?.textContent).toContain(
      "No replies yet. Join the conversation on Bluesky.",
    );
  });

  it("shows error state with retry button on failure", async () => {
    setSiteConfig({ bluesky: { enabled: true } });
    globalThis.fetch = jest
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("Network down"));

    const el = new ShadowClawBlueskyThread();
    el.setAttribute(
      "uri",
      "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/app.bsky.feed.post/3abc",
    );
    document.body.appendChild(el);
    await new Promise((r) => setTimeout(r, 20));

    expect(el.shadowRoot?.textContent).toContain("Network down");
    expect(el.shadowRoot?.querySelector(".bsky-thread__retry")).not.toBeNull();
  });
});

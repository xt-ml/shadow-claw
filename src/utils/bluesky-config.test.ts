import { describe, expect, it } from "@jest/globals";
import {
  atUriToBskyWebUrl,
  bskyWebUrlToAtUri,
  DEFAULT_BLUESKY_APPVIEW_URL,
  DEFAULT_BLUESKY_PDS_URL,
  extractBlueskyPostRefFromFrontmatter,
  extractSiteStandardDocumentUri,
  isBlueskySiteEnabled,
  isValidAtprotoDid,
  normalizeBlueskyHandle,
  normalizeBlueskyPostUri,
  normalizeBlueskyServiceUrl,
  normalizeBlueskySiteConfig,
  parseAtUri,
} from "./bluesky-config.js";

describe("bluesky-config", () => {
  describe("isValidAtprotoDid", () => {
    it("accepts valid did:plc and did:web identifiers", () => {
      expect(isValidAtprotoDid("did:plc:abcdefghijklmnopqrstuvwx")).toBe(true);
      expect(isValidAtprotoDid("did:plc:ewvi7nxzyoun6zhxrhs64oiz")).toBe(true);
      expect(isValidAtprotoDid("did:web:infinitym.ca")).toBe(true);
      expect(isValidAtprotoDid("  did:web:example.com:user  ")).toBe(true);
    });

    it("rejects malformed DIDs", () => {
      expect(isValidAtprotoDid("")).toBe(false);
      expect(isValidAtprotoDid("did:plc:short")).toBe(false);
      expect(isValidAtprotoDid("did:plc:123456789012345678901234")).toBe(false); // '0','1','8','9' invalid base32
      expect(isValidAtprotoDid("did:key:z123")).toBe(false);
      expect(isValidAtprotoDid("https://bsky.app")).toBe(false);
      expect(isValidAtprotoDid(null)).toBe(false);
    });
  });

  describe("normalizeBlueskyHandle", () => {
    it("strips leading @, trims, and lowercases valid handles", () => {
      expect(normalizeBlueskyHandle(" @InfinityM.ca ")).toBe("infinitym.ca");
      expect(normalizeBlueskyHandle("alice.bsky.social")).toBe(
        "alice.bsky.social",
      );
    });

    it("returns empty string for invalid handles", () => {
      expect(normalizeBlueskyHandle("")).toBe("");
      expect(normalizeBlueskyHandle("not a handle")).toBe("");
      expect(normalizeBlueskyHandle("localhost")).toBe("");
      expect(normalizeBlueskyHandle("bad/handle.com")).toBe("");
    });
  });

  describe("normalizeBlueskyServiceUrl", () => {
    it("allows https origins and localhost http origins", () => {
      expect(
        normalizeBlueskyServiceUrl(
          "https://bsky.social/",
          DEFAULT_BLUESKY_PDS_URL,
        ),
      ).toBe("https://bsky.social");
      expect(
        normalizeBlueskyServiceUrl(
          "http://localhost:2583/",
          DEFAULT_BLUESKY_PDS_URL,
        ),
      ).toBe("http://localhost:2583");
    });

    it("falls back on insecure or invalid URLs", () => {
      expect(
        normalizeBlueskyServiceUrl(
          "http://evil.example.com",
          DEFAULT_BLUESKY_PDS_URL,
        ),
      ).toBe(DEFAULT_BLUESKY_PDS_URL);
      expect(
        normalizeBlueskyServiceUrl(
          "javascript:alert(1)",
          DEFAULT_BLUESKY_APPVIEW_URL,
        ),
      ).toBe(DEFAULT_BLUESKY_APPVIEW_URL);
    });
  });

  describe("normalizeBlueskySiteConfig", () => {
    it("is strictly disabled when omitted, false, or enabled: false", () => {
      expect(normalizeBlueskySiteConfig(undefined).enabled).toBe(false);
      expect(normalizeBlueskySiteConfig(null).enabled).toBe(false);
      expect(normalizeBlueskySiteConfig(false).enabled).toBe(false);
      expect(
        normalizeBlueskySiteConfig({ enabled: false, handle: "infinitym.ca" })
          .enabled,
      ).toBe(false);
      expect(isBlueskySiteEnabled({})).toBe(false);
      expect(isBlueskySiteEnabled({ bluesky: false })).toBe(false);
      expect(isBlueskySiteEnabled({ bluesky: { enabled: false } })).toBe(false);
    });

    it("normalizes enabled config with defaults and env overrides", () => {
      const normalized = normalizeBlueskySiteConfig(
        {
          enabled: true,
          handle: "@infinitym.ca",
          did: "",
          comments: {
            enabled: true,
            autoAppend: true,
          },
        },
        { envDid: "did:plc:ewvi7nxzyoun6zhxrhs64oiz" },
      );

      expect(normalized.enabled).toBe(true);
      expect(normalized.handle).toBe("infinitym.ca");
      expect(normalized.did).toBe("did:plc:ewvi7nxzyoun6zhxrhs64oiz");
      expect(normalized.pdsUrl).toBe(DEFAULT_BLUESKY_PDS_URL);
      expect(normalized.appViewUrl).toBe(DEFAULT_BLUESKY_APPVIEW_URL);
      expect(normalized.profileUrl).toBe(
        "https://bsky.app/profile/infinitym.ca",
      );
      expect(normalized.emitAtprotoDid).toBe(true);
      expect(normalized.emitProfileLink).toBe(true);
      expect(normalized.comments).toEqual({
        enabled: true,
        autoAppend: true,
        appViewUrl: DEFAULT_BLUESKY_APPVIEW_URL,
        maxDepth: 4,
        maxReplies: 50,
        heading: "Discussion on Bluesky",
        sort: "oldest",
      });
    });

    it("allows envDid to override config did", () => {
      const normalized = normalizeBlueskySiteConfig(
        { enabled: true, did: "did:web:old.example" },
        { envDid: "did:web:new.example" },
      );
      expect(normalized.did).toBe("did:web:new.example");
    });

    it("keeps comments autoAppend false when comments are disabled", () => {
      const normalized = normalizeBlueskySiteConfig({
        enabled: true,
        comments: { enabled: false, autoAppend: true },
      });
      expect(normalized.comments.enabled).toBe(false);
      expect(normalized.comments.autoAppend).toBe(false);
    });
  });

  describe("AT URI and Bluesky URL conversion", () => {
    it("parses valid AT URIs", () => {
      expect(
        parseAtUri(
          "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/app.bsky.feed.post/3k2yihcrp6f2c",
        ),
      ).toEqual({
        repo: "did:plc:ewvi7nxzyoun6zhxrhs64oiz",
        collection: "app.bsky.feed.post",
        rkey: "3k2yihcrp6f2c",
      });
      expect(parseAtUri("https://bsky.app")).toBeNull();
      expect(parseAtUri("at://only-two/parts")).toBeNull();
    });

    it("converts bsky.app URLs to AT URIs and back", () => {
      const url = "https://bsky.app/profile/infinitym.ca/post/3k2yihcrp6f2c";
      const uri = bskyWebUrlToAtUri(url);
      expect(uri).toBe("at://infinitym.ca/app.bsky.feed.post/3k2yihcrp6f2c");
      expect(normalizeBlueskyPostUri(url)).toBe(uri);
      expect(normalizeBlueskyPostUri(uri!)).toBe(uri);
      expect(atUriToBskyWebUrl(uri!)).toBe(url);
      expect(atUriToBskyWebUrl(uri!, "did:plc:ewvi7nxzyoun6zhxrhs64oiz")).toBe(
        "https://bsky.app/profile/did%3Aplc%3Aewvi7nxzyoun6zhxrhs64oiz/post/3k2yihcrp6f2c",
      );
      expect(
        bskyWebUrlToAtUri("https://example.com/profile/a/post/b"),
      ).toBeNull();
    });
  });

  describe("frontmatter extraction", () => {
    it("recognizes opt-out flags", () => {
      expect(extractBlueskyPostRefFromFrontmatter({ bluesky: false })).toEqual({
        disabled: true,
      });
      expect(extractBlueskyPostRefFromFrontmatter({ comments: false })).toEqual(
        {
          disabled: true,
        },
      );
      expect(
        extractBlueskyPostRefFromFrontmatter({ bluesky: { comments: false } }),
      ).toEqual({ disabled: true });
    });

    it("extracts post refs from supported frontmatter keys", () => {
      const uri =
        "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/app.bsky.feed.post/3abc";
      expect(
        extractBlueskyPostRefFromFrontmatter({ blueskyUri: uri }).uri,
      ).toBe(uri);
      expect(extractBlueskyPostRefFromFrontmatter({ bsky_uri: uri }).uri).toBe(
        uri,
      );
      expect(
        extractBlueskyPostRefFromFrontmatter({
          bluesky: "https://bsky.app/profile/infinitym.ca/post/3abc",
        }),
      ).toEqual({
        uri: "at://infinitym.ca/app.bsky.feed.post/3abc",
        url: "https://bsky.app/profile/infinitym.ca/post/3abc",
      });
      expect(
        extractBlueskyPostRefFromFrontmatter({
          bluesky: {
            uri,
            url: "https://bsky.app/profile/infinitym.ca/post/3abc",
          },
        }),
      ).toEqual({
        uri,
        url: "https://bsky.app/profile/infinitym.ca/post/3abc",
      });
    });

    it("extracts site.standard.document AT URIs", () => {
      const docUri =
        "at://did:plc:ewvi7nxzyoun6zhxrhs64oiz/site.standard.document/3doc";
      expect(
        extractSiteStandardDocumentUri({ siteStandardDocument: docUri }),
      ).toBe(docUri);
      expect(
        extractSiteStandardDocumentUri({ site_standard_document: docUri }),
      ).toBe(docUri);
      expect(
        extractSiteStandardDocumentUri({ bluesky: { documentUri: docUri } }),
      ).toBe(docUri);
      expect(
        extractSiteStandardDocumentUri({
          siteStandardDocument: "https://infinitym.ca/not-an-at-uri",
        }),
      ).toBeNull();
    });
  });
});

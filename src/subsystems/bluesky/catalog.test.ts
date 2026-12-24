import { describe, expect, it } from "@jest/globals";
import {
  getBlueskyPluginManifest,
  listBlueskyPluginManifests,
} from "./catalog.js";

describe("bluesky catalog", () => {
  it("includes only supported atproto manifest", () => {
    const manifests = listBlueskyPluginManifests();
    const ids = new Set(manifests.map((manifest) => manifest.id));

    expect(manifests).toHaveLength(1);
    expect(ids.has("atproto")).toBe(true);
  });

  it("returns null for unknown manifest id", () => {
    expect(getBlueskyPluginManifest("does-not-exist")).toBeNull();
    expect(getBlueskyPluginManifest("")).toBeNull();
  });

  it("returns manifest for atproto id", () => {
    const manifest = getBlueskyPluginManifest("atproto");

    expect(manifest).toBeDefined();
    expect(manifest?.protocol).toBe("atproto");
    expect(manifest?.authTypes).toEqual(["basic_userpass"]);
    expect(manifest?.actions).toEqual(
      expect.arrayContaining([
        "profile.read",
        "post.create",
        "post.delete",
        "document.publish",
        "thread.read",
        "feed.read",
        "notifications.read",
      ]),
    );
    expect(manifest?.configurableFields).toEqual([
      "pdsUrl",
      "appViewUrl",
      "handle",
      "did",
    ]);
  });
});

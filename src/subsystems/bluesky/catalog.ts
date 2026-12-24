import type { AuthType, ServiceType } from "../../config/config.js";

export interface BlueskyPluginManifest {
  id: string;
  name: string;
  protocol: string;
  description: string;
  version: string;
  actions: string[];
  authTypes: AuthType[];
  serviceTypes: ServiceType[];
  configurableFields: string[];
}

export const BLUESKY_PLUGIN_MANIFESTS: BlueskyPluginManifest[] = [
  {
    id: "atproto",
    name: "Bluesky (AT Protocol)",
    protocol: "atproto",
    description:
      "Verify custom domain identity, publish posts and site.standard.document records, and read threads/feeds/notifications over XRPC.",
    version: "0.1.0",
    actions: [
      "profile.read",
      "post.create",
      "post.delete",
      "document.publish",
      "thread.read",
      "feed.read",
      "notifications.read",
    ],
    authTypes: ["basic_userpass"],
    serviceTypes: ["http_api"],
    configurableFields: ["pdsUrl", "appViewUrl", "handle", "did"],
  },
];

export function listBlueskyPluginManifests(): BlueskyPluginManifest[] {
  return [...BLUESKY_PLUGIN_MANIFESTS].sort((a, b) => a.id.localeCompare(b.id));
}

export function getBlueskyPluginManifest(
  id: string,
): BlueskyPluginManifest | null {
  if (!id) {
    return null;
  }

  return BLUESKY_PLUGIN_MANIFESTS.find((item) => item.id === id) || null;
}

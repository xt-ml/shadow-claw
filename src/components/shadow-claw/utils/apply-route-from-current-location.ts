import { DEFAULT_GROUP_ID } from "../../../config/config.js";
import {
  applyBasePath,
  getAppBasePath,
  parseRouteFromUrlAsync,
  resolveDefaultPinnedPageRef,
  resolveRouteToPrettyPathAsync,
  type ShadowClawAppRoute,
  type ShadowClawPageRoute,
} from "../../../core/app-routes.js";
import { getSiteConfigDefaultPinnedPage } from "../../../storage/static-main-site.js";
import { applyFileUrlParam } from "./apply-file-url-param.js";
import { applyRoute } from "./apply-route.js";
import { resolvePageForVisibility } from "./resolve-page-for-visibility.js";

import type { ShadowClawDatabase } from "../../../db/types.js";
import type { FileViewerStore } from "../../../stores/file-viewer.js";
import type { OrchestratorStore } from "../../../stores/orchestrator.js";
import type { ShadowClaw } from "../shadow-claw.js";

export async function applyRouteFromCurrentLocation(
  shadow: ShadowRoot | null,
  shadowClaw: ShadowClaw,
  db: ShadowClawDatabase | null,
  fStore: FileViewerStore,
  oStore: OrchestratorStore,
  url: URL,
): Promise<void> {
  const historyState =
    typeof history !== "undefined" ? (history as any).state : null;
  const isFeedPresent =
    typeof document !== "undefined" &&
    (!!document.getElementById("postsFeed") ||
      !!shadow?.querySelector("#postsFeed") ||
      !!(
        shadow?.querySelector("shadow-claw-pages") as any
      )?.shadowRoot?.querySelector("#postsFeed") ||
      !!document
        .querySelector("shadow-claw")
        ?.shadowRoot?.querySelector("#postsFeed") ||
      !!(
        document
          .querySelector("shadow-claw")
          ?.shadowRoot?.querySelector("shadow-claw-pages") as any
      )?.shadowRoot?.querySelector("#postsFeed") ||
      !!(
        document.querySelector("shadow-claw-pages") as any
      )?.shadowRoot?.querySelector("#postsFeed"));

  if (
    (historyState?.inFeedScroll ||
      historyState?.scrollSpy ||
      historyState?.suppressRouter) &&
    isFeedPresent
  ) {
    return;
  }

  let pathname = url.pathname;
  const basePath = getAppBasePath();
  if (basePath !== "/" && pathname.startsWith(basePath)) {
    pathname = "/" + pathname.slice(basePath.length);
  }
  const parts = pathname.split("/").filter(Boolean);
  const isRoot =
    parts.length === 0 || (parts.length === 1 && parts[0] === "index.html");

  const explicitDefaultPinned =
    oStore.defaultPinnedPage ||
    resolveDefaultPinnedPageRef(getSiteConfigDefaultPinnedPage());
  const defaultPinned = explicitDefaultPinned || oStore.effectiveDefaultPage;

  if (isRoot) {
    const targetGroup =
      defaultPinned?.groupId || oStore.activeGroupId || DEFAULT_GROUP_ID;
    const rootPage = (
      defaultPinned?.path
        ? "pages"
        : resolvePageForVisibility(
            oStore,
            "pages",
            Boolean(shadowClaw.pagesSidebarHidden),
            shadowClaw,
          )
    ) as ShadowClawPageRoute;
    const defaultRoute: ShadowClawAppRoute = {
      page: rootPage,
      groupId: targetGroup,
      path: rootPage === "pages" ? defaultPinned?.path : undefined,
    };

    if (explicitDefaultPinned) {
      const prettyPath = await resolveRouteToPrettyPathAsync(defaultRoute);
      if (
        prettyPath &&
        prettyPath !== "/" &&
        typeof window !== "undefined" &&
        window.history
      ) {
        const targetUrl = applyBasePath(prettyPath);
        window.history.replaceState(
          null,
          "",
          `${targetUrl}${url.search}${url.hash}`,
        );
      }
    }

    await applyRoute(shadow, shadowClaw, db, fStore, oStore, defaultRoute);
    await applyFileUrlParam(shadow, fStore, url);
    return;
  }

  const parsed = await parseRouteFromUrlAsync(url, oStore.activeGroupId);
  if (!parsed) {
    await applyFileUrlParam(shadow, fStore, url);
    return;
  }

  await applyRoute(shadow, shadowClaw, db, fStore, oStore, parsed);
  await applyFileUrlParam(shadow, fStore, url);
}

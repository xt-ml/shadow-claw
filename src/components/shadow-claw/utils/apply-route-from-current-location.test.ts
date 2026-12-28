import { jest } from "@jest/globals";

import type { ShadowClawDatabase } from "../../../db/types.js";
import type { FileViewerStore } from "../../../stores/file-viewer.js";
import type { OrchestratorStore } from "../../../stores/orchestrator.js";
import type { ShadowClaw } from "../shadow-claw.js";

describe("applyRouteFromCurrentLocation", () => {
  let applyRouteFromCurrentLocation: any;
  let shadow: ShadowRoot | null;
  let shadowClaw: ShadowClaw;
  let db: ShadowClawDatabase | null;
  let fStore: FileViewerStore;
  let oStore: OrchestratorStore;
  let url: URL;

  let mockParseRouteFromUrlAsync: jest.Mock<any>;
  let mockApplyRoute: jest.Mock<any>;

  beforeEach(async () => {
    jest.resetModules();
    jest.clearAllMocks();

    jest.unstable_mockModule("../../../core/app-routes.js", () => ({
      parseRouteFromUrl: jest.fn(),
      parseRouteFromUrlAsync: jest.fn(),
      getAppBasePath: jest.fn(() => "/"),
      applyBasePath: jest.fn((p: string) => p),
      getDeploymentNamespace: jest.fn(() => ""),
      resolveDefaultPinnedPageRef: jest.fn((v: any) =>
        typeof v === "object" ? v : null,
      ),
      resolveRouteToPrettyPathAsync: jest.fn(),
    }));
    jest.unstable_mockModule("../../../storage/static-routing.js", () => ({
      resolveRouteToPrettyPathAsync: jest.fn(),
    }));
    jest.unstable_mockModule("./apply-route.js", () => ({
      applyRoute: jest.fn(),
    }));

    const appRoutes = await import("../../../core/app-routes.js");
    mockParseRouteFromUrlAsync =
      appRoutes.parseRouteFromUrlAsync as jest.Mock<any>;

    const staticRouting = await import("../../../storage/static-routing.js");
    const mockResolveRouteToPrettyPathAsync =
      staticRouting.resolveRouteToPrettyPathAsync as jest.Mock<any>;
    mockResolveRouteToPrettyPathAsync.mockResolvedValue("/");

    const applyRouteModule = await import("./apply-route.js");
    mockApplyRoute = applyRouteModule.applyRoute as jest.Mock<any>;

    const module = await import("./apply-route-from-current-location.js");
    applyRouteFromCurrentLocation = module.applyRouteFromCurrentLocation;

    shadow = {
      querySelector: jest.fn(),
    } as unknown as ShadowRoot;
    shadowClaw = {} as ShadowClaw;
    db = {} as ShadowClawDatabase;
    fStore = {
      closeFile: jest.fn(),
      openFile: jest.fn(),
      file: undefined,
    } as any;
    oStore = {
      activeGroupId: "group1",
      switchConversation: jest.fn(),
      loadHistory: jest.fn(),
      loadFiles: jest.fn(),
      setCurrentPath: jest.fn(),
    } as any;
    url = new URL("https://example.com/test?group=group1");

    mockParseRouteFromUrlAsync.mockResolvedValue({
      page: "files",
      groupId: "group1",
      path: "/test/path",
      anchor: undefined,
    });
    mockApplyRoute.mockResolvedValue(undefined as any);
  });

  it("should return early if parseRouteFromUrlAsync returns null", async () => {
    mockParseRouteFromUrlAsync.mockResolvedValue(null);

    await applyRouteFromCurrentLocation(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      url,
    );

    expect(mockParseRouteFromUrlAsync).toHaveBeenCalledWith(
      url,
      oStore.activeGroupId,
    );
    expect(mockApplyRoute).not.toHaveBeenCalled();
  });

  it("routes to defaultPinnedPage when browsing to root URL instead of last visited page", async () => {
    mockParseRouteFromUrlAsync.mockResolvedValue(null);
    (oStore as any).defaultPinnedPage = {
      groupId: "br:main",
      path: "index.html",
    };
    const rootUrl = new URL("http://localhost:8888/");

    await applyRouteFromCurrentLocation(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      rootUrl,
    );

    expect(mockApplyRoute).toHaveBeenCalledWith(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      {
        page: "pages",
        groupId: "br:main",
        path: "index.html",
      },
    );
  });

  it("routes to effectiveDefaultPage on root URL when defaultPinnedPage is null without rewriting URL history", async () => {
    mockParseRouteFromUrlAsync.mockResolvedValue(null);
    const replaceStateSpy = jest.spyOn(window.history, "replaceState");
    (oStore as any).defaultPinnedPage = null;
    (oStore as any).effectiveDefaultPage = {
      groupId: "br:main",
      path: "index.html",
    };
    const rootUrl = new URL("http://localhost:8888/");

    await applyRouteFromCurrentLocation(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      rootUrl,
    );

    expect(replaceStateSpy).not.toHaveBeenCalled();
    expect(mockApplyRoute).toHaveBeenCalledWith(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      {
        page: "pages",
        groupId: "br:main",
        path: "index.html",
      },
    );

    replaceStateSpy.mockRestore();
  });

  it("routes to default pages route on root URL when both defaultPinnedPage and effectiveDefaultPage are null", async () => {
    mockParseRouteFromUrlAsync.mockResolvedValue(null);
    (oStore as any).defaultPinnedPage = null;
    (oStore as any).effectiveDefaultPage = null;
    const rootUrl = new URL("http://localhost:8888/");

    await applyRouteFromCurrentLocation(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      rootUrl,
    );

    expect(mockApplyRoute).toHaveBeenCalledWith(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      {
        page: "pages",
        groupId: "group1",
        path: undefined,
      },
    );
  });

  it("replaces history state when defaultPinnedPage has a non-root pretty path", async () => {
    const appRoutes = await import("../../../core/app-routes.js");
    (
      appRoutes.resolveRouteToPrettyPathAsync as jest.Mock<any>
    ).mockResolvedValue("/portfolio/");

    const replaceStateSpy = jest.spyOn(window.history, "replaceState");

    (oStore as any).defaultPinnedPage = {
      groupId: "br:main",
      path: "portfolio.html",
    };
    const rootUrl = new URL("http://localhost:8888/");

    await applyRouteFromCurrentLocation(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      rootUrl,
    );

    expect(replaceStateSpy).toHaveBeenCalledWith(null, "", "/portfolio/");
    expect(mockApplyRoute).toHaveBeenCalledWith(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      {
        page: "pages",
        groupId: "br:main",
        path: "portfolio.html",
      },
    );

    replaceStateSpy.mockRestore();
  });

  it("preserves search and hash params when replacing history state for defaultPinnedPage", async () => {
    const appRoutes = await import("../../../core/app-routes.js");
    (
      appRoutes.resolveRouteToPrettyPathAsync as jest.Mock<any>
    ).mockResolvedValue("/main/");

    const replaceStateSpy = jest.spyOn(window.history, "replaceState");

    (oStore as any).defaultPinnedPage = {
      groupId: "br:main",
      path: "index.html",
    };
    const rootUrl = new URL("http://localhost:8888/?foo=1#file=abc123");

    await applyRouteFromCurrentLocation(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      rootUrl,
    );

    expect(replaceStateSpy).toHaveBeenCalledWith(
      null,
      "",
      "/main/?foo=1#file=abc123",
    );

    replaceStateSpy.mockRestore();
  });

  it("does not override with defaultPinnedPage when browsing to non-root page URL", async () => {
    (oStore as any).defaultPinnedPage = {
      groupId: "br:main",
      path: "index.html",
    };
    const aboutUrl = new URL("http://localhost:8888/about");
    mockParseRouteFromUrlAsync.mockResolvedValue({
      page: "pages",
      groupId: "br:main",
      path: "about.md",
    });

    await applyRouteFromCurrentLocation(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      aboutUrl,
    );

    expect(mockApplyRoute).toHaveBeenCalledWith(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      {
        page: "pages",
        groupId: "br:main",
        path: "about.md",
      },
    );
  });

  it("should call applyRoute with parsed route", async () => {
    await applyRouteFromCurrentLocation(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      url,
    );

    expect(mockParseRouteFromUrlAsync).toHaveBeenCalledWith(
      url,
      oStore.activeGroupId,
    );
    expect(mockApplyRoute).toHaveBeenCalledWith(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      {
        page: "files",
        groupId: "group1",
        path: "/test/path",
        anchor: undefined,
      },
    );
  });

  it("should pass through db as null", async () => {
    db = null;

    await applyRouteFromCurrentLocation(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      url,
    );

    expect(mockApplyRoute).toHaveBeenCalledWith(
      shadow,
      shadowClaw,
      null,
      fStore,
      oStore,
      {
        page: "files",
        groupId: "group1",
        path: "/test/path",
        anchor: undefined,
      },
    );
  });

  it("should await applyRoute", async () => {
    const mockApplyRoutePromise = Promise.resolve();
    mockApplyRoute.mockReturnValue(mockApplyRoutePromise);

    const promise = applyRouteFromCurrentLocation(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      url,
    );
    await Promise.resolve(); // Let the microtask queue settle
    expect(mockApplyRoute).toHaveBeenCalled();
    await promise;
  });

  it("should bypass routing when history.state has inFeedScroll and #postsFeed is present in the DOM", async () => {
    const feedEl = document.createElement("div");
    feedEl.id = "postsFeed";
    document.body.appendChild(feedEl);

    window.history.replaceState(
      { inFeedScroll: true },
      "",
      "/2024/12/24/declarative-shadow-dom/",
    );

    await applyRouteFromCurrentLocation(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      new URL("http://localhost:8888/2024/12/24/declarative-shadow-dom/"),
    );

    expect(mockApplyRoute).not.toHaveBeenCalled();
    expect(mockParseRouteFromUrlAsync).not.toHaveBeenCalled();

    feedEl.remove();
    window.history.replaceState(null, "", "/");
  });

  it("should bypass routing when history.state has inFeedScroll and #postsFeed is inside shadow-claw-pages shadow root", async () => {
    const mockFeedEl = document.createElement("div");
    mockFeedEl.id = "postsFeed";

    const mockPages = {
      shadowRoot: {
        querySelector: (sel: string) =>
          sel === "#postsFeed" ? mockFeedEl : null,
      },
    };

    const shadowWithPages = {
      querySelector: (sel: string) => {
        if (sel === "shadow-claw-pages") return mockPages;
        return null;
      },
    } as unknown as ShadowRoot;

    window.history.replaceState(
      { inFeedScroll: true },
      "",
      "/2024/12/24/declarative-shadow-dom/",
    );

    await applyRouteFromCurrentLocation(
      shadowWithPages,
      shadowClaw,
      db,
      fStore,
      oStore,
      new URL("http://localhost:8888/2024/12/24/declarative-shadow-dom/"),
    );

    expect(mockApplyRoute).not.toHaveBeenCalled();
    expect(mockParseRouteFromUrlAsync).not.toHaveBeenCalled();

    window.history.replaceState(null, "", "/");
  });

  it("should proceed with routing when history.state has inFeedScroll but #postsFeed is NOT in the DOM (e.g. reload of individual post)", async () => {
    window.history.replaceState(
      { inFeedScroll: true },
      "",
      "/2024/12/24/declarative-shadow-dom/",
    );

    await applyRouteFromCurrentLocation(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      url,
    );

    expect(mockParseRouteFromUrlAsync).toHaveBeenCalledWith(
      url,
      oStore.activeGroupId,
    );
    expect(mockApplyRoute).toHaveBeenCalled();

    window.history.replaceState(null, "", "/");
  });

  it("keeps page as 'pages' for explicit non-root page URLs even when pagesSidebarHidden is true", async () => {
    (shadowClaw as any).pagesSidebarHidden = true;
    (oStore as any).sidebarDefaultPage = "files";
    const articleUrl = new URL("http://localhost:8888/posts/article/");
    mockParseRouteFromUrlAsync.mockResolvedValue({
      page: "pages",
      groupId: "group1",
      path: "posts/article.md",
    });

    await applyRouteFromCurrentLocation(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      articleUrl,
    );

    expect(mockApplyRoute).toHaveBeenCalledWith(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      {
        page: "pages",
        groupId: "group1",
        path: "posts/article.md",
      },
    );
  });

  it("keeps root route on 'pages' when defaultPinnedPage is set even if pagesSidebarHidden is true", async () => {
    (shadowClaw as any).pagesSidebarHidden = true;
    (oStore as any).sidebarDefaultPage = "files";
    (oStore as any).defaultPinnedPage = {
      groupId: "br:main",
      path: "index.html",
    };
    const rootUrl = new URL("http://localhost:8888/");

    await applyRouteFromCurrentLocation(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      rootUrl,
    );

    expect(mockApplyRoute).toHaveBeenCalledWith(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      {
        page: "pages",
        groupId: "br:main",
        path: "index.html",
      },
    );
  });

  it("falls back via resolvePageForVisibility on root URL when pagesSidebarHidden is true and no page is configured", async () => {
    (shadowClaw as any).pagesSidebarHidden = true;
    (oStore as any).sidebarDefaultPage = "files";
    (oStore as any).defaultPinnedPage = null;
    (oStore as any).effectiveDefaultPage = null;
    const rootUrl = new URL("http://localhost:8888/");

    await applyRouteFromCurrentLocation(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      rootUrl,
    );

    expect(mockApplyRoute).toHaveBeenCalledWith(
      shadow,
      shadowClaw,
      db,
      fStore,
      oStore,
      {
        page: "files",
        groupId: "group1",
        path: undefined,
      },
    );
  });
});

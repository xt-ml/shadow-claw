import { jest } from "@jest/globals";

describe("applyRoute", () => {
  let applyRoute: any;
  let shadow: ShadowRoot | null;
  let shadowClaw: any;
  let db: IDBDatabase | null;
  let fStore: any;
  let oStore: any;
  let route: any;
  let mockApplyBasePath: jest.Mock<any>;
  let mockBuildRoutePath: jest.Mock<any>;
  let mockApplyAnchorWithRetry: jest.Mock<any>;

  let mockShowPage: jest.Mock<any>;

  beforeEach(async () => {
    jest.resetModules();

    jest.unstable_mockModule("../../../core/app-routes.js", () => ({
      applyBasePath: jest.fn(),
      buildRoutePath: jest.fn(),
      parseRouteFromUrl: jest.fn(),
      getAppBasePath: jest.fn(),
      getDeploymentNamespace: jest.fn(() => ""),
      resolveHrefAgainstRoute: jest.fn(),
      getFileRouteDirPath: jest.fn(),
      getWorkspaceRouteRequestPath: jest.fn(),
    }));

    jest.unstable_mockModule("./apply-anchor-with-retry.js", () => ({
      applyAnchorWithRetry: jest.fn(),
    }));

    jest.unstable_mockModule("./show-page.js", () => ({
      showPage: jest.fn(),
    }));

    jest.unstable_mockModule("./load-component.js", () => ({
      ensureComponentLoaded: jest.fn<any>().mockResolvedValue(undefined),
    }));

    const appRoutes = await import("../../../core/app-routes.js");
    mockApplyBasePath = appRoutes.applyBasePath as jest.Mock<any>;
    mockBuildRoutePath = appRoutes.buildRoutePath as jest.Mock<any>;

    const anchorModule = await import("./apply-anchor-with-retry.js");
    mockApplyAnchorWithRetry =
      anchorModule.applyAnchorWithRetry as jest.Mock<any>;

    const showPageModule = await import("./show-page.js");
    mockShowPage = showPageModule.showPage as jest.Mock<any>;

    const module = await import("./apply-route.js");
    applyRoute = module.applyRoute;

    // Set up common mocks
    shadow = {
      querySelector: jest.fn(),
    } as any;

    shadowClaw = {};
    db = {} as IDBDatabase;

    fStore = {
      closeFile: jest.fn(),
      openFile: jest.fn(),
      file: undefined,
    };

    oStore = {
      switchConversation: jest.fn(),
      loadHistory: jest.fn(),
      loadFiles: jest.fn(),
      setCurrentPath: jest.fn(),
      setActivePinnedPage: jest.fn(),
      activeGroupId: "group1",
    };

    route = {
      page: "",
      groupId: undefined,
      path: undefined,
      anchor: undefined,
    };

    // Default mock implementations
    mockBuildRoutePath.mockReturnValue("/test");
    mockApplyBasePath.mockImplementation((path: any) => path);
    mockApplyAnchorWithRetry.mockResolvedValue(true as any);
    mockShowPage.mockResolvedValue(undefined as any);
    // customElements.whenDefined resolves to the constructor in real browsers.
    // Stub it via spyOn so tests don't hang waiting for a definition event.
    jest
      .spyOn(globalThis.customElements, "whenDefined")
      .mockResolvedValue(HTMLElement as any);
  });

  describe("when db is null", () => {
    it("should return early", async () => {
      const result = await applyRoute(
        shadow,
        shadowClaw,
        null,
        fStore,
        oStore,
        route,
      );
      expect(result).toBeUndefined();

      // Ensure no further processing
      expect(mockShowPage).not.toHaveBeenCalled();
    });
  });

  it("applies a settings anchor after loading the settings component", async () => {
    route.page = "settings";
    route.anchor = "webvm";
    shadowClaw.currentPage = "settings";
    const settings = {
      handleAnchorNavigation: jest.fn().mockReturnValue(true),
    };
    (shadow?.querySelector as jest.Mock<any>).mockReturnValue(settings);
    mockApplyAnchorWithRetry.mockImplementation(async (fn: () => boolean) => {
      fn();
    });

    await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);
    const { ensureComponentLoaded } = await import("./load-component.js");
    expect(ensureComponentLoaded).toHaveBeenCalledWith("settings");
    expect(settings.handleAnchorNavigation).toHaveBeenCalledWith("webvm");
  });

  describe("file viewer logic", () => {
    beforeEach(() => {
      route.page = "files";
      fStore.file = { path: "/old/file.txt" };
    });

    it("should close file viewer when navigating to a different file", async () => {
      route.path = "/new/file.txt";
      route.groupId = "group1";

      await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);

      expect(fStore.closeFile).toHaveBeenCalled();
    });

    it("should not close file viewer when navigating to the same file", async () => {
      route.path = "/old/file.txt";
      route.groupId = "group1";

      await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);

      expect(fStore.closeFile).not.toHaveBeenCalled();
    });

    it("should close file viewer when groupId differs", async () => {
      route.path = "/old/file.txt";
      route.groupId = "group2";

      await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);

      expect(fStore.closeFile).toHaveBeenCalled();
    });
  });

  describe("group switching", () => {
    it("should switch conversation when groupId differs and db exists", async () => {
      route.page = "chat";
      route.groupId = "group2";
      oStore.activeGroupId = "group1";

      await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);

      expect(oStore.switchConversation).toHaveBeenCalledWith(
        db,
        "group2",
        true,
      );
    });

    it("should load history when groupId matches active group", async () => {
      route.page = "tasks";
      route.groupId = "group1";
      oStore.activeGroupId = "group1";

      await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);

      expect(oStore.loadHistory).toHaveBeenCalled();
    });

    it("should load files for tasks or pages when groupId matches", async () => {
      route.page = "tasks";
      route.groupId = "group1";
      oStore.activeGroupId = "group1";

      await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);

      expect(oStore.loadFiles).toHaveBeenCalledWith(db);
    });
  });

  describe("page display", () => {
    it("should call showPage when page is set", async () => {
      route.page = "files";

      await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);

      expect(mockShowPage).toHaveBeenCalledWith(
        shadow,
        shadowClaw,
        db,
        oStore,
        "files",
      );
    });

    it("should not call showPage when page is empty", async () => {
      route.page = "";

      await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);

      expect(mockShowPage).not.toHaveBeenCalled();
    });
  });

  describe("file opening logic", () => {
    beforeEach(() => {
      route.page = "files";
    });

    it("should open file when path has extension", async () => {
      route.path = "/file.pdf";

      await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);

      expect(fStore.openFile).toHaveBeenCalledWith(db, "/file.pdf", "group1");
    });

    it("should apply anchor when file opened successfully", async () => {
      route.path = "/file.pdf#section";
      route.anchor = "section";

      await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);

      expect(mockApplyAnchorWithRetry).toHaveBeenCalled();
    });

    it("should set current path when path has no extension", async () => {
      route.path = "/folder";

      await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);

      expect(oStore.setCurrentPath).toHaveBeenCalledWith(db, "/folder");
    });

    it("should close file when opening folder", async () => {
      route.path = "/folder";

      await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);

      expect(fStore.closeFile).toHaveBeenCalled();
    });
  });

  describe("pages logic", () => {
    let pagesComp: any;
    beforeEach(() => {
      route.page = "pages";
      route.path = "/test-page";
      pagesComp = {
        beginPageLoad: jest.fn(),
        clearPendingPageLoad: jest.fn(),
        renderSelectedPage: jest.fn<any>().mockResolvedValue(undefined),
        handleAnchorNavigation: jest.fn().mockReturnValue(true),
      };

      if (shadow) {
        shadow.querySelector = jest.fn().mockImplementation((selector: any) => {
          if (selector === "shadow-claw-pages") {
            return pagesComp;
          }

          return null;
        });
      }
    });

    it("calls beginPageLoad before showPage and clearPendingPageLoad after completion", async () => {
      const order: string[] = [];
      pagesComp.beginPageLoad.mockImplementation(() => order.push("begin"));
      mockShowPage.mockImplementation(() => order.push("showPage"));
      pagesComp.clearPendingPageLoad.mockImplementation(() =>
        order.push("clear"),
      );

      await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);

      expect(pagesComp.beginPageLoad).toHaveBeenCalledWith({
        groupId: "group1",
        path: "/test-page",
      });
      expect(pagesComp.clearPendingPageLoad).toHaveBeenCalledWith({
        groupId: "group1",
        path: "/test-page",
      });
      expect(order).toEqual(["begin", "showPage", "clear"]);
    });

    it("calls clearPendingPageLoad even when setActivePinnedPage rejects", async () => {
      oStore.setActivePinnedPage.mockRejectedValue(new Error("DB error"));

      await expect(
        applyRoute(shadow, shadowClaw, db, fStore, oStore, route),
      ).rejects.toThrow("DB error");

      expect(pagesComp.beginPageLoad).toHaveBeenCalledWith({
        groupId: "group1",
        path: "/test-page",
      });
      expect(pagesComp.clearPendingPageLoad).toHaveBeenCalledWith({
        groupId: "group1",
        path: "/test-page",
      });
    });

    it("calls beginPageLoad with effectiveDefaultPage before showPage when route.path is omitted", async () => {
      route.path = undefined;
      oStore.effectiveDefaultPage = { groupId: "group1", path: "index.html" };
      const order: string[] = [];
      pagesComp.beginPageLoad.mockImplementation(() => order.push("begin"));
      mockShowPage.mockImplementation(() => order.push("showPage"));

      await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);

      expect(pagesComp.beginPageLoad).toHaveBeenCalledWith({
        groupId: "group1",
        path: "index.html",
      });
      expect(order).toEqual(["begin", "showPage"]);
    });

    it("should call setActivePinnedPage and render when pages component exists", async () => {
      await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);

      expect(oStore.setActivePinnedPage).toHaveBeenCalledWith(db, {
        groupId: "group1",
        path: "/test-page",
      });

      expect(pagesComp.renderSelectedPage).toHaveBeenCalled();
    });

    it("awaits customElements.whenDefined before querying pages component", async () => {
      // Simulate the lazy-load race: whenDefined resolves after a microtask.
      // renderSelectedPage should still be called, proving applyRoute waited.
      let resolveWhenDefined!: () => void;
      jest.spyOn(globalThis.customElements, "whenDefined").mockReturnValue(
        new Promise<CustomElementConstructor>((resolve) => {
          resolveWhenDefined = () => resolve(HTMLElement as any);
        }),
      );

      const routePromise = applyRoute(
        shadow,
        shadowClaw,
        db,
        fStore,
        oStore,
        route,
      );

      // Pages component not yet accessible — renderSelectedPage not called yet
      expect(pagesComp.renderSelectedPage).not.toHaveBeenCalled();

      // Simulate dynamic import completing and element becoming defined
      resolveWhenDefined();
      await routePromise;

      expect(pagesComp.renderSelectedPage).toHaveBeenCalled();
    });

    it("awaits whenDefined and sets active pinned page to effective default page when route has no path (e.g. /pages)", async () => {
      route.path = undefined;
      oStore.effectiveDefaultPage = { groupId: "group1", path: "MEMORY.md" };

      const whenDefinedSpy = jest.spyOn(
        globalThis.customElements,
        "whenDefined",
      );

      await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);

      expect(whenDefinedSpy).toHaveBeenCalledWith("shadow-claw-pages");
      expect(oStore.setActivePinnedPage).toHaveBeenCalledWith(db, {
        groupId: "group1",
        path: "MEMORY.md",
      });
      expect(pagesComp.renderSelectedPage).toHaveBeenCalled();
    });

    it("should apply anchor when pages component exists and has handler", async () => {
      route.anchor = "top";

      mockApplyAnchorWithRetry.mockImplementation(async (fn: Function) => {
        return fn();
      });

      await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);

      expect(pagesComp.handleAnchorNavigation).toHaveBeenCalledWith("top");
      expect(mockApplyAnchorWithRetry).toHaveBeenCalled();
    });

    it("falls back to default page when requested route path is not allowed", async () => {
      route.path = "sidebar.html";
      oStore.isPageAllowed = jest.fn().mockReturnValue(false);
      oStore.effectiveDefaultPage = { groupId: "group1", path: "index.html" };

      await applyRoute(shadow, shadowClaw, db, fStore, oStore, route);

      expect(oStore.isPageAllowed).toHaveBeenCalledWith(
        "sidebar.html",
        "group1",
      );
      expect(oStore.setActivePinnedPage).toHaveBeenCalledWith(db, {
        groupId: "group1",
        path: "index.html",
      });
    });
  });
});

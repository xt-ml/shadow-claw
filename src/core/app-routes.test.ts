import {
  applyBasePath,
  buildRoutePath,
  decodePathSegment,
  getAppBasePath,
  getDeploymentNamespace,
  getFileRouteDirPath,
  getWorkspaceRouteRequestPath,
  isFeedRoute,
  isPossibleAppRoute,
  parseRouteFromUrl,
  parseRouteFromUrlAsync,
  resolveHrefAgainstRoute,
} from "./app-routes.js";

describe("app-routes", () => {
  it("builds requested restful route examples", () => {
    expect(buildRoutePath({ page: "pages" })).toBe("/pages");
    expect(buildRoutePath({ page: "pages", path: "example.html" })).toBe(
      "/pages/example.html",
    );
    expect(
      buildRoutePath({
        page: "pages",
        groupId: "br:main",
        path: "MEMORY.md",
      }),
    ).toBe("/pages/main/MEMORY.md");

    expect(buildRoutePath({ page: "chat" })).toBe("/chat");
    expect(buildRoutePath({ page: "chat", groupId: "br:main" })).toBe(
      "/chat/main/",
    );

    expect(buildRoutePath({ page: "files" })).toBe("/files");
    expect(buildRoutePath({ page: "files", groupId: "br:main" })).toBe(
      "/files/main/",
    );
    expect(
      buildRoutePath({
        page: "files",
        groupId: "group-1",
        path: "path/to/file.md",
      }),
    ).toBe("/files/group-1/path/to/file.md");
    expect(
      buildRoutePath({
        page: "files",
        groupId: "group-1",
        path: "folder-of-files",
      }),
    ).toBe("/files/group-1/folder-of-files");

    expect(buildRoutePath({ page: "tasks" })).toBe("/tasks");
    expect(buildRoutePath({ page: "tasks", groupId: "group-1" })).toBe(
      "/tasks/group-1/",
    );

    expect(buildRoutePath({ page: "settings" })).toBe("/settings");
    expect(buildRoutePath({ page: "tools" })).toBe(
      "/settings/tool-configuration",
    );
  });

  it("parses route paths", () => {
    expect(
      parseRouteFromUrl(
        new URL("http://localhost/chat/br-01KT4NGEM3T94M0FGHJYVNGS7M"),
      ),
    ).toEqual({
      page: "chat",
      groupId: "br:01KT4NGEM3T94M0FGHJYVNGS7M",
      anchor: undefined,
    });

    expect(
      parseRouteFromUrl(
        new URL("http://localhost/files/group-1/docs/notes.md"),
      ),
    ).toEqual({
      page: "files",
      groupId: "group-1",
      path: "docs/notes.md",
      anchor: undefined,
    });

    expect(
      parseRouteFromUrl(
        new URL("http://localhost/pages/group-1/README.md#overview"),
      ),
    ).toEqual({
      page: "pages",
      groupId: "group-1",
      path: "README.md",
      anchor: "overview",
    });

    expect(
      parseRouteFromUrl(
        new URL("http://localhost/settings/tool-configuration"),
      ),
    ).toEqual({ page: "tools", anchor: undefined });

    expect(parseRouteFromUrl(new URL("http://localhost/"), "group-1")).toEqual({
      page: "pages",
      groupId: "group-1",
      anchor: undefined,
    });

    expect(
      parseRouteFromUrl(new URL("http://localhost/index.html"), "group-1"),
    ).toEqual({
      page: "pages",
      groupId: "group-1",
      anchor: undefined,
    });
  });

  it("resolves href against route base", () => {
    const resolved = resolveHrefAgainstRoute(
      "../img/logo.png",
      "/files/group-1/docs/guides/",
      "http://localhost",
    );

    expect(resolved?.pathname).toBe("/files/group-1/docs/img/logo.png");
  });

  it("creates file route directory base path", () => {
    expect(getFileRouteDirPath("group-1", "docs/guide.md")).toBe(
      "/files/group-1/docs/",
    );
  });

  it("extracts workspace fetch target from files routes", () => {
    expect(
      getWorkspaceRouteRequestPath("/files/group-1/assets/logo.png"),
    ).toEqual({
      groupId: "group-1",
      path: "assets/logo.png",
    });

    expect(getWorkspaceRouteRequestPath("/pages/group-1/assets/logo.png")).toBe(
      null,
    );
  });

  it("normalizes main and br-main groupId aliases in getWorkspaceRouteRequestPath", () => {
    // /files/main/... should resolve to the canonical br:main groupId
    expect(
      getWorkspaceRouteRequestPath("/files/main/posts/2003-08-27.md"),
    ).toEqual({
      groupId: "br:main",
      path: "posts/2003-08-27.md",
    });

    // /files/br-main/... (legacy URL form) should also normalize to br:main
    expect(
      getWorkspaceRouteRequestPath("/files/br-main/posts/2003-08-27.md"),
    ).toEqual({
      groupId: "br:main",
      path: "posts/2003-08-27.md",
    });
  });

  it("decodes percent-encoded segments in getWorkspaceRouteRequestPath", () => {
    expect(
      getWorkspaceRouteRequestPath(
        "/files/main/My%20File%20With%20Spaces%20In%20The%20Name.md",
      ),
    ).toEqual({
      groupId: "br:main",
      path: "My File With Spaces In The Name.md",
    });

    expect(
      getWorkspaceRouteRequestPath(
        "/files/main/sub%20folder/My%20File%20With%20Spaces%20In%20The%20Name.md",
      ),
    ).toEqual({
      groupId: "br:main",
      path: "sub folder/My File With Spaces In The Name.md",
    });
  });

  describe("decodePathSegment", () => {
    it("decodes percent-encoded strings", () => {
      expect(decodePathSegment("My%20File.md")).toBe("My File.md");
      expect(decodePathSegment("folder%20name")).toBe("folder name");
    });

    it("leaves unencoded strings untouched", () => {
      expect(decodePathSegment("simple.md")).toBe("simple.md");
      expect(decodePathSegment("already has spaces.md")).toBe(
        "already has spaces.md",
      );
    });

    it("safely handles malformed percent encoding without throwing", () => {
      expect(decodePathSegment("100%real")).toBe("100%real");
    });
  });

  it("parses route URLs with spaces in filenames and subfolders", () => {
    const route = parseRouteFromUrl(
      new URL(
        "http://localhost:8888/files/main/My%20File%20With%20Spaces%20In%20The%20Name.md",
      ),
    );
    expect(route).toEqual({
      page: "files",
      groupId: "br:main",
      path: "My File With Spaces In The Name.md",
      anchor: undefined,
    });

    const nestedRoute = parseRouteFromUrl(
      new URL(
        "http://localhost:8888/files/main/sub%20folder/My%20File%20With%20Spaces%20In%20The%20Name.md",
      ),
    );
    expect(nestedRoute).toEqual({
      page: "files",
      groupId: "br:main",
      path: "sub folder/My File With Spaces In The Name.md",
      anchor: undefined,
    });
  });

  describe("applyBasePath", () => {
    // Reset cached base path between tests
    beforeEach(() => {
      document.querySelectorAll("base").forEach((el) => el.remove());
      // Force-reset the module-level cache so each sub-test starts fresh.
      // We do this by temporarily reassigning window.location via jsdom.
      (globalThis as any).__applyBasePathCacheReset?.();
    });

    afterEach(() => {
      document.querySelectorAll("base").forEach((el) => el.remove());
      (globalThis as any).__applyBasePathCacheReset?.();
    });

    it("returns path unchanged when base is root", () => {
      // In jsdom the default base path resolves to "/"
      expect(applyBasePath("/chat")).toBe("/chat");
      expect(applyBasePath("/settings")).toBe("/settings");
    });

    it("does not double-prefix a path already containing the base", () => {
      // Simulate a /shadow-claw/ base by calling resolveHrefAgainstRoute
      // which internally calls applyBasePath. We test the guard directly:
      const base = getAppBasePath(); // "/" in jsdom
      const path = `${base}chat`;
      // Calling applyBasePath on a path that already starts with the base
      // should return the original path unchanged.
      const once = applyBasePath(path);
      const twice = applyBasePath(once);
      expect(once).toBe(twice);
    });

    it("resolves absolute hrefs correctly via resolveHrefAgainstRoute", () => {
      const resolved = resolveHrefAgainstRoute(
        "/settings",
        "/files/group-1/docs/guides/",
        "http://localhost",
      );
      // With root base path in jsdom, /settings stays /settings
      expect(resolved?.pathname).toBe("/settings");
    });

    it("parses subpath-prefixed URLs correctly", () => {
      // Simulate GitHub Pages subpath: /shadow-claw/chat/main
      // parseRouteFromUrl should strip the prefix before parsing.
      // Since jsdom has base "/", this tests the raw parser path.
      expect(parseRouteFromUrl(new URL("http://localhost/chat/main"))).toEqual({
        page: "chat",
        groupId: "br:main",
        anchor: undefined,
      });
    });

    it("handles explicit subpath <base href> tag correctly for all workspace routes", () => {
      document.querySelectorAll("base").forEach((el) => el.remove());
      const baseEl = document.createElement("base");
      baseEl.setAttribute("href", "/shadow-claw/");
      document.head.appendChild(baseEl);
      (globalThis as any).__applyBasePathCacheReset?.();

      try {
        expect(getAppBasePath()).toBe("/shadow-claw/");

        // Workspace file route extraction with subpath prefix
        expect(
          getWorkspaceRouteRequestPath(
            "/shadow-claw/files/main/01M1A1R4Y708YJNPGV2NHQKYF7-IMG_0233.jpeg",
          ),
        ).toEqual({
          groupId: "br:main",
          path: "01M1A1R4Y708YJNPGV2NHQKYF7-IMG_0233.jpeg",
        });

        // isPossibleAppRoute validation
        expect(
          isPossibleAppRoute(
            "/shadow-claw/files/main/01M1A1R4Y708YJNPGV2NHQKYF7-IMG_0233.jpeg",
          ),
        ).toBe(true);

        // Path without base prefix should NOT match app routes
        expect(
          isPossibleAppRoute(
            "/files/main/01M1A1R4Y708YJNPGV2NHQKYF7-IMG_0233.jpeg",
          ),
        ).toBe(false);

        // resolveHrefAgainstRoute with subpath routeDir
        const resolved = resolveHrefAgainstRoute(
          "01M1A1R4Y708YJNPGV2NHQKYF7-IMG_0233.jpeg",
          applyBasePath(getFileRouteDirPath("br:main", "index.md")),
          "http://localhost",
        );
        expect(resolved?.pathname).toBe(
          "/shadow-claw/files/main/01M1A1R4Y708YJNPGV2NHQKYF7-IMG_0233.jpeg",
        );
      } finally {
        baseEl.remove();
        (globalThis as any).__applyBasePathCacheReset?.();
      }
    });
  });

  describe("pretty path routing", () => {
    beforeEach(() => {
      document
        .querySelectorAll("script#shadow-claw-static-routing")
        .forEach((el) => el.remove());
    });

    afterEach(() => {
      document
        .querySelectorAll("script#shadow-claw-static-routing")
        .forEach((el) => el.remove());
    });

    it("parses pretty path URL when static routing manifest is present", () => {
      const script = document.createElement("script");
      script.id = "shadow-claw-static-routing";
      script.type = "application/json";
      script.textContent = JSON.stringify({
        routes: {
          "/pages/main/posts/2026-07-01_03-37-38.md": {
            prettyPath: "/2026/06/30/on-developing-loops/",
          },
        },
      });
      document.head.appendChild(script);

      expect(
        parseRouteFromUrl(
          new URL("http://localhost/2026/06/30/on-developing-loops/"),
        ),
      ).toEqual({
        page: "pages",
        groupId: "br:main",
        path: "posts/2026-07-01_03-37-38.md",
        anchor: undefined,
      });

      // With anchor
      expect(
        parseRouteFromUrl(
          new URL("http://localhost/2026/06/30/on-developing-loops/#video"),
        ),
      ).toEqual({
        page: "pages",
        groupId: "br:main",
        path: "posts/2026-07-01_03-37-38.md",
        anchor: "video",
      });
    });

    it("builds pretty path URL when static route is configured", () => {
      const script = document.createElement("script");
      script.id = "shadow-claw-static-routing";
      script.type = "application/json";
      script.textContent = JSON.stringify({
        routes: {
          "/pages/main/posts/2026-07-01_03-37-38.md": {
            prettyPath: "/2026/06/30/on-developing-loops/",
          },
        },
      });
      document.head.appendChild(script);

      expect(
        buildRoutePath({
          page: "pages",
          groupId: "br:main",
          path: "posts/2026-07-01_03-37-38.md",
        }),
      ).toBe("/2026/06/30/on-developing-loops/");

      // With anchor
      expect(
        buildRoutePath({
          page: "pages",
          groupId: "br:main",
          path: "posts/2026-07-01_03-37-38.md",
          anchor: "section-1",
        }),
      ).toBe("/2026/06/30/on-developing-loops/#section-1");
    });

    it("maintains root base path and correctly routes to /files from a pretty URL", () => {
      const script = document.createElement("script");
      script.id = "shadow-claw-static-routing";
      script.type = "application/json";
      script.textContent = JSON.stringify({
        routes: {
          "/pages/main/posts/2026-07-01_03-37-38.md": {
            prettyPath: "/2026/06/30/on-developing-loops/",
          },
        },
      });
      document.head.appendChild(script);

      // Simulate being on the pretty URL in browser
      window.history.pushState({}, "", "/2026/06/30/on-developing-loops/");
      (globalThis as any).__applyBasePathCacheReset?.();

      expect(getAppBasePath()).toBe("/");

      // Navigating to files must yield /files/main/ or /files, NOT /2026/06/30/on-developing-loops/files/main/
      const filesRoutePath = buildRoutePath({
        page: "files",
        groupId: "br:main",
      });
      expect(filesRoutePath).toBe("/files/main/");
      expect(applyBasePath(filesRoutePath)).toBe("/files/main/");

      const filesPagePath = buildRoutePath({ page: "files" });
      expect(filesPagePath).toBe("/files");
      expect(applyBasePath(filesPagePath)).toBe("/files");

      // Navigating back to the pretty URL (with and without trailing slash) parses correctly
      expect(
        parseRouteFromUrl(
          new URL("http://localhost/2026/06/30/on-developing-loops/"),
        ),
      ).toEqual({
        page: "pages",
        groupId: "br:main",
        path: "posts/2026-07-01_03-37-38.md",
        anchor: undefined,
      });

      expect(
        parseRouteFromUrl(
          new URL("http://localhost/2026/06/30/on-developing-loops"),
        ),
      ).toEqual({
        page: "pages",
        groupId: "br:main",
        path: "posts/2026-07-01_03-37-38.md",
        anchor: undefined,
      });
    });

    it("returns null when parsing invalid nested subpaths under pretty URLs", () => {
      const script = document.createElement("script");
      script.id = "shadow-claw-static-routing";
      script.type = "application/json";
      script.textContent = JSON.stringify({
        routes: {
          "/pages/main/posts/2026-07-01_03-37-38.md": {
            prettyPath: "/2026/06/30/on-developing-loops/",
          },
        },
      });
      document.head.appendChild(script);

      // Deep linked invalid nested subpaths should not resolve to routes
      expect(
        parseRouteFromUrl(
          new URL(
            "http://localhost/2026/06/30/on-developing-loops/files/main/",
          ),
        ),
      ).toBeNull();

      expect(
        parseRouteFromUrl(
          new URL("http://localhost/2026/06/30/on-developing-loops/chat"),
        ),
      ).toBeNull();
    });

    it("respects explicit <base href> tag for subpath deployments", () => {
      const baseEl = document.createElement("base");
      baseEl.setAttribute("href", "/subpath/");
      document.head.appendChild(baseEl);

      const script = document.createElement("script");
      script.id = "shadow-claw-static-routing";
      script.type = "application/json";
      script.textContent = JSON.stringify({
        routes: {
          "/pages/main/posts/2026-07-01_03-37-38.md": {
            prettyPath: "/2026/06/30/on-developing-loops/",
          },
        },
      });
      document.head.appendChild(script);

      window.history.pushState(
        {},
        "",
        "/subpath/2026/06/30/on-developing-loops/",
      );
      (globalThis as any).__applyBasePathCacheReset?.();

      expect(getAppBasePath()).toBe("/subpath/");

      const filesRoutePath = buildRoutePath({
        page: "files",
        groupId: "br:main",
      });
      expect(applyBasePath(filesRoutePath)).toBe("/subpath/files/main/");

      expect(
        parseRouteFromUrl(
          new URL("http://localhost/subpath/2026/06/30/on-developing-loops/"),
        ),
      ).toEqual({
        page: "pages",
        groupId: "br:main",
        path: "posts/2026-07-01_03-37-38.md",
        anchor: undefined,
      });

      baseEl.remove();
    });
  });

  describe("getDeploymentNamespace", () => {
    beforeEach(() => {
      (globalThis as any).__applyBasePathCacheReset?.();
      delete (window as any).__SHADOWCLAW_DEPLOY_ID__;
      delete (globalThis as any).__SHADOWCLAW_DEPLOY_ID__;
      delete (globalThis as any).__SHADOWCLAW_BASE_PATH__;
      delete process.env.SHADOWCLAW_DEPLOY_ID;
    });

    afterEach(() => {
      delete (window as any).__SHADOWCLAW_DEPLOY_ID__;
      delete (globalThis as any).__SHADOWCLAW_DEPLOY_ID__;
      delete (globalThis as any).__SHADOWCLAW_BASE_PATH__;
      delete process.env.SHADOWCLAW_DEPLOY_ID;
      (globalThis as any).__applyBasePathCacheReset?.();
    });

    it("returns empty string when base path is root", () => {
      expect(getDeploymentNamespace()).toBe("");
    });

    it("derives clean namespace from subpath base path", () => {
      const baseEl = document.createElement("base");
      baseEl.setAttribute("href", "/shadow-claw-deploy-1/");
      document.head.appendChild(baseEl);
      (globalThis as any).__applyBasePathCacheReset?.();

      expect(getDeploymentNamespace()).toBe("shadow-claw-deploy-1");

      baseEl.remove();
    });

    it("respects explicit window.__SHADOWCLAW_DEPLOY_ID__ override", () => {
      (window as any).__SHADOWCLAW_DEPLOY_ID__ = "deploy-custom-1";
      expect(getDeploymentNamespace()).toBe("deploy-custom-1");
    });

    it("respects process.env.SHADOWCLAW_DEPLOY_ID override when window override is absent", () => {
      process.env.SHADOWCLAW_DEPLOY_ID = "deploy-env-2";
      expect(getDeploymentNamespace()).toBe("deploy-env-2");
    });

    it("derives subpath deployment namespace when running in Web Worker context", () => {
      const originalSelf = (globalThis as any).self;
      class MockWorkerGlobalScope {}
      (globalThis as any).WorkerGlobalScope = MockWorkerGlobalScope;
      try {
        const mockWorkerSelf = Object.create(MockWorkerGlobalScope.prototype);
        mockWorkerSelf.location = new URL(
          "http://localhost/shadow-claw/assets/agent.worker.js",
        );
        (globalThis as any).self = mockWorkerSelf;
        (globalThis as any).__applyBasePathCacheReset?.();

        expect(getDeploymentNamespace()).toBe("shadow-claw");
      } finally {
        delete (globalThis as any).WorkerGlobalScope;
        (globalThis as any).self = originalSelf;
        (globalThis as any).__applyBasePathCacheReset?.();
      }
    });

    it("returns empty namespace when running in Web Worker context at root domain", () => {
      const originalSelf = (globalThis as any).self;
      class MockWorkerGlobalScope {}
      (globalThis as any).WorkerGlobalScope = MockWorkerGlobalScope;
      try {
        const mockWorkerSelf = Object.create(MockWorkerGlobalScope.prototype);
        mockWorkerSelf.location = new URL(
          "http://localhost:8888/agent.worker.js",
        );
        (globalThis as any).self = mockWorkerSelf;
        (globalThis as any).__applyBasePathCacheReset?.();

        expect(getDeploymentNamespace()).toBe("");
      } finally {
        delete (globalThis as any).WorkerGlobalScope;
        (globalThis as any).self = originalSelf;
        (globalThis as any).__applyBasePathCacheReset?.();
      }
    });

    it("returns empty namespace when running in Web Worker context at root domain service-worker folder", () => {
      const originalSelf = (globalThis as any).self;
      class MockWorkerGlobalScope {}
      (globalThis as any).WorkerGlobalScope = MockWorkerGlobalScope;
      try {
        const mockWorkerSelf = Object.create(MockWorkerGlobalScope.prototype);
        mockWorkerSelf.location = new URL(
          "http://localhost:8888/service-worker/init.js",
        );
        (globalThis as any).self = mockWorkerSelf;
        (globalThis as any).__applyBasePathCacheReset?.();

        expect(getDeploymentNamespace()).toBe("");
      } finally {
        delete (globalThis as any).WorkerGlobalScope;
        (globalThis as any).self = originalSelf;
        (globalThis as any).__applyBasePathCacheReset?.();
      }
    });

    it("returns root base path and empty namespace for blob: worker URLs without injected base path", () => {
      const originalSelf = (globalThis as any).self;
      class MockWorkerGlobalScope {}
      (globalThis as any).WorkerGlobalScope = MockWorkerGlobalScope;
      try {
        const mockWorkerSelf = Object.create(MockWorkerGlobalScope.prototype);
        mockWorkerSelf.location = new URL(
          "blob:https://xt-ml.github.io/550e8400-e29b-41d4-a716-446655440000",
        );
        (globalThis as any).self = mockWorkerSelf;
        (globalThis as any).__applyBasePathCacheReset?.();

        expect(getAppBasePath()).toBe("/");
        expect(getDeploymentNamespace()).toBe("");
      } finally {
        delete (globalThis as any).WorkerGlobalScope;
        (globalThis as any).self = originalSelf;
        (globalThis as any).__applyBasePathCacheReset?.();
      }
    });

    it("returns root base path and empty namespace for data: worker URLs without injected base path", () => {
      const originalSelf = (globalThis as any).self;
      class MockWorkerGlobalScope {}
      (globalThis as any).WorkerGlobalScope = MockWorkerGlobalScope;
      try {
        const mockWorkerSelf = Object.create(MockWorkerGlobalScope.prototype);
        mockWorkerSelf.location = new URL(
          "data:application/javascript,import%20'https://unpkg.com/a.js'",
        );
        (globalThis as any).self = mockWorkerSelf;
        (globalThis as any).__applyBasePathCacheReset?.();

        expect(getAppBasePath()).toBe("/");
        expect(getDeploymentNamespace()).toBe("");
      } finally {
        delete (globalThis as any).WorkerGlobalScope;
        (globalThis as any).self = originalSelf;
        (globalThis as any).__applyBasePathCacheReset?.();
      }
    });

    it("uses injected __SHADOWCLAW_BASE_PATH__ inside blob: workers for subpath deployments", () => {
      const originalSelf = (globalThis as any).self;
      class MockWorkerGlobalScope {}
      (globalThis as any).WorkerGlobalScope = MockWorkerGlobalScope;
      try {
        const mockWorkerSelf = Object.create(MockWorkerGlobalScope.prototype);
        mockWorkerSelf.location = new URL(
          "blob:https://xt-ml.github.io/550e8400-e29b-41d4-a716-446655440000",
        );
        mockWorkerSelf.__SHADOWCLAW_BASE_PATH__ = "/shadow-claw-single-file/";
        (globalThis as any).self = mockWorkerSelf;
        (globalThis as any).__applyBasePathCacheReset?.();

        expect(getAppBasePath()).toBe("/shadow-claw-single-file/");
        expect(getDeploymentNamespace()).toBe("shadow-claw-single-file");
      } finally {
        delete (globalThis as any).WorkerGlobalScope;
        (globalThis as any).self = originalSelf;
        (globalThis as any).__applyBasePathCacheReset?.();
      }
    });

    it("normalizes injected __SHADOWCLAW_BASE_PATH__ slashes and preserves root '/'", () => {
      const originalSelf = (globalThis as any).self;
      class MockWorkerGlobalScope {}
      (globalThis as any).WorkerGlobalScope = MockWorkerGlobalScope;
      try {
        const mockWorkerSelf = Object.create(MockWorkerGlobalScope.prototype);
        mockWorkerSelf.location = new URL(
          "blob:https://xt-ml.github.io/550e8400-e29b-41d4-a716-446655440000",
        );
        mockWorkerSelf.__SHADOWCLAW_BASE_PATH__ = "shadow-claw-single-file";
        (globalThis as any).self = mockWorkerSelf;
        (globalThis as any).__applyBasePathCacheReset?.();

        expect(getAppBasePath()).toBe("/shadow-claw-single-file/");
        expect(getDeploymentNamespace()).toBe("shadow-claw-single-file");

        mockWorkerSelf.__SHADOWCLAW_BASE_PATH__ = "/";
        (globalThis as any).__applyBasePathCacheReset?.();

        expect(getAppBasePath()).toBe("/");
        expect(getDeploymentNamespace()).toBe("");
      } finally {
        delete (globalThis as any).WorkerGlobalScope;
        (globalThis as any).self = originalSelf;
        (globalThis as any).__applyBasePathCacheReset?.();
      }
    });

    it("uses injected __SHADOWCLAW_DEPLOY_ID__ inside blob: workers", () => {
      const originalSelf = (globalThis as any).self;
      class MockWorkerGlobalScope {}
      (globalThis as any).WorkerGlobalScope = MockWorkerGlobalScope;
      try {
        const mockWorkerSelf = Object.create(MockWorkerGlobalScope.prototype);
        mockWorkerSelf.location = new URL(
          "blob:https://xt-ml.github.io/550e8400-e29b-41d4-a716-446655440000",
        );
        mockWorkerSelf.__SHADOWCLAW_DEPLOY_ID__ = "custom-worker-ns";
        (globalThis as any).self = mockWorkerSelf;
        (globalThis as any).__applyBasePathCacheReset?.();

        expect(getDeploymentNamespace()).toBe("custom-worker-ns");
      } finally {
        delete (globalThis as any).WorkerGlobalScope;
        (globalThis as any).self = originalSelf;
        (globalThis as any).__applyBasePathCacheReset?.();
      }
    });
  });

  describe("pages asset and non-page route filtering", () => {
    it("excludes asset directories and non-page extensions from pages routing in isPossibleAppRoute", () => {
      // Asset subdirectories should never be treated as app routes
      expect(
        isPossibleAppRoute(
          "/pages/main/assets/uploads/2021/04/haiku-r1-beta2-screenshot.png",
        ),
      ).toBe(false);
      expect(
        isPossibleAppRoute(
          "/pages/main/assets/uploads/2020/05/fast-traxx-pi-controller-wiring.jpg",
        ),
      ).toBe(false);
      expect(isPossibleAppRoute("/pages/main/assets/style.css")).toBe(false);
      expect(isPossibleAppRoute("/pages/assets/logo.svg")).toBe(false);

      // Non-page file extensions should not be treated as page routes
      expect(isPossibleAppRoute("/pages/main/photo.png")).toBe(false);
      expect(isPossibleAppRoute("/pages/main/document.pdf")).toBe(false);
      expect(isPossibleAppRoute("/pages/main/media.mp4")).toBe(false);
      expect(isPossibleAppRoute("/pages/main/archive.zip")).toBe(false);

      // Valid pages routes should still match
      expect(isPossibleAppRoute("/pages")).toBe(true);
      expect(isPossibleAppRoute("/pages/main")).toBe(true);
      expect(isPossibleAppRoute("/pages/main/index.html")).toBe(true);
      expect(
        isPossibleAppRoute("/pages/main/posts/2021-04-18-using-open.md"),
      ).toBe(true);
      expect(
        isPossibleAppRoute("/pages/br:main/posts/fast-traxx-pi.markdown"),
      ).toBe(true);
    });

    it("returns null in parseRouteFromUrl for asset directories and non-page extensions under pages", () => {
      expect(
        parseRouteFromUrl(
          new URL(
            "http://localhost:8888/pages/main/assets/uploads/2021/04/haiku-r1-beta2-screenshot.png",
          ),
        ),
      ).toBeNull();

      expect(
        parseRouteFromUrl(
          new URL("http://localhost:8888/pages/main/photo.png"),
        ),
      ).toBeNull();

      expect(
        parseRouteFromUrl(
          new URL("http://localhost:8888/pages/main/document.pdf"),
        ),
      ).toBeNull();

      // Valid page route returns proper ShadowClawAppRoute
      expect(
        parseRouteFromUrl(
          new URL("http://localhost:8888/pages/main/index.html"),
        ),
      ).toEqual({
        page: "pages",
        groupId: "br:main",
        path: "index.html",
        anchor: undefined,
      });

      expect(
        parseRouteFromUrl(
          new URL(
            "http://localhost:8888/pages/main/posts/2021-04-18-using-open.md",
          ),
        ),
      ).toEqual({
        page: "pages",
        groupId: "br:main",
        path: "posts/2021-04-18-using-open.md",
        anchor: undefined,
      });
    });
  });

  describe("feed routes and syndication endpoints", () => {
    it("identifies feed routes and syndication endpoints in isFeedRoute", () => {
      expect(isFeedRoute("/feed")).toBe(true);
      expect(isFeedRoute("/feed/")).toBe(true);
      expect(isFeedRoute("/feed/rss.xml")).toBe(true);
      expect(isFeedRoute("/feed/index.xml")).toBe(true);
      expect(isFeedRoute("/feed/index.html")).toBe(true);
      expect(isFeedRoute("/feed/atom")).toBe(true);
      expect(isFeedRoute("/feed/atom/")).toBe(true);
      expect(isFeedRoute("/feed/atom/atom.xml")).toBe(true);
      expect(isFeedRoute("/feed/atom/index.xml")).toBe(true);
      expect(isFeedRoute("/feed/rdf")).toBe(true);
      expect(isFeedRoute("/feed/rdf/")).toBe(true);
      expect(isFeedRoute("/feed/rdf/index.xml")).toBe(true);
      expect(isFeedRoute("/sitemap.xml")).toBe(true);
      expect(isFeedRoute("/feed.xml")).toBe(true);
      expect(isFeedRoute("/atom.xml")).toBe(true);
      expect(isFeedRoute("/rss.xml")).toBe(true);

      // Non-feed routes
      expect(isFeedRoute("/")).toBe(false);
      expect(isFeedRoute("/about")).toBe(false);
      expect(isFeedRoute("/portfolio")).toBe(false);
      expect(isFeedRoute("/2026/06/30/on-developing-loops/")).toBe(false);
      expect(isFeedRoute("/pages/main/about.md")).toBe(false);
      expect(isFeedRoute(undefined)).toBe(false);
    });

    it("excludes feed routes from isPossibleAppRoute", () => {
      expect(isPossibleAppRoute("/feed")).toBe(false);
      expect(isPossibleAppRoute("/feed/")).toBe(false);
      expect(isPossibleAppRoute("/feed/rss.xml")).toBe(false);
      expect(isPossibleAppRoute("/feed/atom/")).toBe(false);
      expect(isPossibleAppRoute("/feed/atom/atom.xml")).toBe(false);
      expect(isPossibleAppRoute("/feed/rdf/")).toBe(false);
      expect(isPossibleAppRoute("/feed/rdf/index.xml")).toBe(false);
      expect(isPossibleAppRoute("/sitemap.xml")).toBe(false);
    });

    it("returns null in parseRouteFromUrl and parseRouteFromUrlAsync for feed URLs", async () => {
      expect(
        parseRouteFromUrl(new URL("http://localhost:8888/feed/")),
      ).toBeNull();
      expect(
        parseRouteFromUrl(new URL("http://localhost:8888/feed/rss.xml")),
      ).toBeNull();
      expect(
        parseRouteFromUrl(new URL("http://localhost:8888/feed/atom/")),
      ).toBeNull();
      expect(
        parseRouteFromUrl(new URL("http://localhost:8888/feed/rdf/")),
      ).toBeNull();

      expect(
        await parseRouteFromUrlAsync(new URL("http://localhost:8888/feed/")),
      ).toBeNull();
      expect(
        await parseRouteFromUrlAsync(
          new URL("http://localhost:8888/feed/rss.xml"),
        ),
      ).toBeNull();
      expect(
        await parseRouteFromUrlAsync(
          new URL("http://localhost:8888/feed/atom/atom.xml"),
        ),
      ).toBeNull();
      expect(
        await parseRouteFromUrlAsync(
          new URL("http://localhost:8888/feed/rdf/index.xml"),
        ),
      ).toBeNull();
    });
  });
});

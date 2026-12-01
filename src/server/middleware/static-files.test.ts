import { jest } from "@jest/globals";

describe("static-files-middleware", () => {
  let app: any;
  let rootPath: string;
  let fsMock: any;
  let rewriteMock: any;
  let expressMock: any;

  beforeEach(async () => {
    jest.resetModules();

    app = { use: jest.fn() };
    rootPath = "/root";

    fsMock = {
      stat: jest.fn(),
      access: jest.fn(),
      existsSync: jest.fn(() => false),
      statSync: jest.fn(() => ({
        isFile: () => false,
        isDirectory: () => false,
      })),
      constants: { F_OK: 0 },
    };
    rewriteMock = jest.fn(() => (_req: any, _res: any, next: any) => next());
    expressMock = {
      static: jest.fn(() => (_req: any, _res: any, next: any) => next()),
    };

    jest.unstable_mockModule("node:fs", () => ({ default: fsMock, ...fsMock }));
    jest.unstable_mockModule("express-urlrewrite", () => ({
      default: rewriteMock,
    }));
    jest.unstable_mockModule("express", () => ({ default: expressMock }));
  });

  async function register() {
    const { registerStaticFilesMiddleware } = await import("./static-files.js");
    registerStaticFilesMiddleware(app, rootPath);
  }

  it("registers urlrewrite and static middleware", async () => {
    await register();
    expect(rewriteMock).toHaveBeenCalledWith(
      expect.any(RegExp),
      expect.any(String),
    );
    expect(expressMock.static).toHaveBeenCalledWith(
      rootPath,
      expect.any(Object),
    );
    expect(app.use).toHaveBeenCalled();
  });

  it("sets long cache for WebVM assets", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0]; // The custom middleware

    const req = {
      originalUrl: "/assets/v86.ext2/disk.img",
      url: "/assets/v86.ext2/disk.img",
    };
    const res = { setHeader: jest.fn(), sendFile: jest.fn() };
    const next = jest.fn();

    fsMock.stat.mockImplementation((_path: string, cb: any) =>
      cb(null, { isDirectory: () => false }),
    );

    middleware(req, res, next);
    expect(res.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "public, max-age=31536000, immutable",
    );

    const unkernelReq = {
      originalUrl: "/assets/unkernel/unkernel.wasm",
      url: "/assets/unkernel/unkernel.wasm",
    };
    const unkernelRes = { setHeader: jest.fn(), sendFile: jest.fn() };
    middleware(unkernelReq, unkernelRes, next);
    expect(unkernelRes.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "public, max-age=31536000, immutable",
    );

    const releaseUnkernelReq = {
      originalUrl: "/assets/v0.3.0-261130-3ef745b/unkernel.wasm",
      url: "/assets/v0.3.0-261130-3ef745b/unkernel.wasm",
    };
    const releaseUnkernelRes = { setHeader: jest.fn(), sendFile: jest.fn() };
    middleware(releaseUnkernelReq, releaseUnkernelRes, next);
    expect(releaseUnkernelRes.setHeader).toHaveBeenCalledWith(
      "Cache-Control",
      "public, max-age=31536000, immutable",
    );
  });

  it("sets no-cache for non-WebVM assets", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    const req = { originalUrl: "/index.html", url: "/index.html" };
    const res = { setHeader: jest.fn(), sendFile: jest.fn() };
    const next = jest.fn();

    fsMock.stat.mockImplementation((_path: string, cb: any) =>
      cb(null, { isDirectory: () => false }),
    );

    middleware(req, res, next);
    expect(res.setHeader).toHaveBeenCalledWith(
      "Access-Control-Allow-Origin",
      "*",
    );
    expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-cache");
  });

  it("serves files via res.sendFile", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    const req = { originalUrl: "/test.txt", url: "/test.txt" };
    const res = { setHeader: jest.fn(), sendFile: jest.fn() };
    const next = jest.fn();

    fsMock.stat.mockImplementation((_path: string, cb: any) =>
      cb(null, { isDirectory: () => false }),
    );

    middleware(req, res, next);
    expect(res.sendFile).toHaveBeenCalledWith(
      expect.stringContaining("/root/test.txt"),
    );
  });

  it("serves index.html for directories if it exists", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    const req = { originalUrl: "/", url: "/" };
    const res = { setHeader: jest.fn(), sendFile: jest.fn() };
    const next = jest.fn();

    fsMock.stat.mockImplementation((_path: string, cb: any) =>
      cb(null, { isDirectory: () => true }),
    );
    fsMock.access.mockImplementation((_path: string, _mode: any, cb: any) =>
      cb(null),
    );

    middleware(req, res, next);
    expect(res.sendFile).toHaveBeenCalledWith(
      expect.stringContaining("/root/index.html"),
    );
  });

  it("serves SPA shell index for all first-load app route paths", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    const appPaths = [
      "/chat",
      "/chat/main/",
      "/files",
      "/files/group-1/docs/notes.md",
      "/files/group-1/folder-of-files",
      "/pages",
      "/pages/example.html",
      "/tasks",
      "/tasks/group-1/",
      "/settings",
      "/settings/tool-configuration",
    ];

    for (const appPath of appPaths) {
      const req = {
        method: "GET",
        headers: { accept: "text/html" },
        originalUrl: appPath,
        url: appPath,
      };
      const res = { setHeader: jest.fn(), sendFile: jest.fn() };
      const next = jest.fn();

      fsMock.stat.mockImplementation((_path: string, cb: any) =>
        cb(new Error()),
      );

      middleware(req, res, next);

      expect(res.sendFile).toHaveBeenCalledWith(
        expect.stringContaining("/root/index.html"),
      );
      expect(next).not.toHaveBeenCalled();
    }
  });

  it("serves SPA shell for app routes even when route directory exists on disk", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    for (const appPath of ["/files", "/files/", "/pages", "/pages/"]) {
      const req = {
        method: "GET",
        headers: {
          accept: "text/html",
          "sec-fetch-dest": "document",
          "sec-fetch-mode": "navigate",
        },
        originalUrl: appPath,
        url: appPath,
      };
      const res = { setHeader: jest.fn(), sendFile: jest.fn() };
      const next = jest.fn();

      fsMock.stat.mockImplementation((_targetPath: string, cb: any) => {
        cb(null, { isFile: () => false, isDirectory: () => true });
      });
      fsMock.access.mockImplementation(
        (_targetPath: string, _mode: any, cb: any) => {
          cb(new Error("ENOENT"));
        },
      );

      middleware(req, res, next);

      expect(res.sendFile).toHaveBeenCalledWith(
        expect.stringContaining("/root/index.html"),
      );
      expect(next).not.toHaveBeenCalled();
    }
  });

  it("serves SPA shell for subpath-prefixed app routes", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    for (const appPath of [
      "/shadow-claw/files",
      "/shadow-claw/chat",
      "/shadow-claw/tasks",
    ]) {
      const req = {
        method: "GET",
        headers: {
          accept: "text/html",
          "sec-fetch-dest": "document",
          "sec-fetch-mode": "navigate",
        },
        originalUrl: appPath,
        url: appPath,
      };
      const res = { setHeader: jest.fn(), sendFile: jest.fn() };
      const next = jest.fn();

      fsMock.stat.mockImplementation((_targetPath: string, cb: any) => {
        cb(new Error("ENOENT"));
      });

      middleware(req, res, next);

      expect(res.sendFile).toHaveBeenCalledWith(
        expect.stringContaining("/root/index.html"),
      );
      expect(next).not.toHaveBeenCalled();
    }
  });

  it("does not serve SPA shell for non-HTML missing requests", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    const req = {
      method: "GET",
      headers: { accept: "application/json" },
      originalUrl: "/tasks",
      url: "/tasks",
    };
    const res = { setHeader: jest.fn(), sendFile: jest.fn() };
    const next = jest.fn();

    fsMock.stat.mockImplementation((_path: string, cb: any) => cb(new Error()));

    middleware(req, res, next);

    expect(res.sendFile).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
  });

  it("serves SPA shell for navigation requests even without text/html accept", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    const req = {
      method: "GET",
      headers: {
        accept: "*/*",
        "sec-fetch-mode": "navigate",
        "sec-fetch-user": "?1",
      },
      originalUrl: "/files/main/README.md",
      url: "/files/main/README.md",
    };
    const res = { setHeader: jest.fn(), sendFile: jest.fn() };
    const next = jest.fn();

    fsMock.stat.mockImplementation((_path: string, cb: any) => cb(new Error()));

    middleware(req, res, next);

    expect(res.sendFile).toHaveBeenCalledWith(
      expect.stringContaining("/root/index.html"),
    );
    expect(next).not.toHaveBeenCalled();
  });

  it("does not serve SPA shell for missing image-like /files requests", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    const req = {
      method: "GET",
      headers: { accept: "image/avif,image/webp,image/*,*/*;q=0.8" },
      originalUrl: "/files/group-1/docs/pic.jpg",
      url: "/files/group-1/docs/pic.jpg",
    };
    const res = { setHeader: jest.fn(), sendFile: jest.fn() };
    const next = jest.fn();

    fsMock.stat.mockImplementation((_path: string, cb: any) => cb(new Error()));

    middleware(req, res, next);

    expect(res.sendFile).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
  });

  it("does not serve SPA shell for /pages/ asset paths even with navigation headers and text/html accept", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    const req = {
      method: "GET",
      headers: {
        accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "sec-fetch-dest": "document",
        "sec-fetch-mode": "navigate",
        "sec-fetch-user": "?1",
      },
      originalUrl:
        "/pages/main/assets/uploads/2021/04/haiku-r1-beta2-screenshot.png",
      url: "/pages/main/assets/uploads/2021/04/haiku-r1-beta2-screenshot.png",
    };
    const res = { setHeader: jest.fn(), sendFile: jest.fn() };
    const next = jest.fn();

    fsMock.stat.mockImplementation((_path: string, cb: any) => cb(new Error()));

    middleware(req, res, next);

    expect(res.sendFile).not.toHaveBeenCalledWith(
      expect.stringContaining("/root/index.html"),
    );
  });

  it("does not serve SPA shell for /pages/ non-page file extensions", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    const req = {
      method: "GET",
      headers: {
        accept: "text/html",
        "sec-fetch-dest": "document",
      },
      originalUrl: "/pages/main/photo.png",
      url: "/pages/main/photo.png",
    };
    const res = { setHeader: jest.fn(), sendFile: jest.fn() };
    const next = jest.fn();

    fsMock.stat.mockImplementation((_path: string, cb: any) => cb(new Error()));

    middleware(req, res, next);

    expect(res.sendFile).not.toHaveBeenCalledWith(
      expect.stringContaining("/root/index.html"),
    );
  });

  it("does not serve SPA shell for missing non-app paths", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    const req = {
      method: "GET",
      headers: { accept: "text/html" },
      originalUrl: "/proxy",
      url: "/proxy",
    };
    const res = { setHeader: jest.fn(), sendFile: jest.fn() };
    const next = jest.fn();

    fsMock.stat.mockImplementation((_path: string, cb: any) => cb(new Error()));

    middleware(req, res, next);

    expect(res.sendFile).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
  });

  it("does not serve SPA shell for invalid nested subpaths under pretty URLs", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    const invalidPaths = [
      "/2026/06/30/on-developing-loops/files/main/",
      "/2026/06/30/on-developing-loops/chat",
      "/2026/06/30/on-developing-loops/tasks/group-1/",
      "/2026/06/30/on-developing-loops/settings",
    ];

    for (const invalidPath of invalidPaths) {
      const req = {
        method: "GET",
        headers: {
          accept: "text/html",
          "sec-fetch-mode": "navigate",
          "sec-fetch-dest": "document",
        },
        originalUrl: invalidPath,
        url: invalidPath,
      };
      const res = { setHeader: jest.fn(), sendFile: jest.fn() };
      const next = jest.fn();

      fsMock.stat.mockImplementation((_path: string, cb: any) =>
        cb(new Error("ENOENT")),
      );

      middleware(req, res, next);

      expect(res.sendFile).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalled();
    }
  });

  it("serves fallback asset from pages/main for missing /files/main/ requests", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    const req = {
      method: "GET",
      headers: { accept: "image/png" },
      originalUrl: "/files/main/posts/2026/07/01/screenshot.png",
      url: "/files/main/posts/2026/07/01/screenshot.png",
    };
    const res = { setHeader: jest.fn(), sendFile: jest.fn() };
    const next = jest.fn();

    fsMock.stat.mockImplementation((targetPath: string, cb: any) => {
      if (targetPath.includes("/root/files/main")) {
        cb(new Error("ENOENT"));
      } else if (
        targetPath.endsWith("pages/main/posts/2026/07/01/screenshot.png")
      ) {
        cb(null, { isFile: () => true, isDirectory: () => false });
      } else {
        cb(new Error("ENOENT"));
      }
    });

    middleware(req, res, next);

    expect(res.sendFile).toHaveBeenCalledWith(
      expect.stringContaining("pages/main/posts/2026/07/01/screenshot.png"),
    );
    expect(next).not.toHaveBeenCalled();
  });

  it("serves fallback asset from pages/main for missing /static-main/ requests", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    const req = {
      method: "GET",
      headers: { accept: "image/png" },
      originalUrl: "/static-main/posts/2026/07/01/screenshot.png",
      url: "/static-main/posts/2026/07/01/screenshot.png",
    };
    const res = { setHeader: jest.fn(), sendFile: jest.fn() };
    const next = jest.fn();

    fsMock.stat.mockImplementation((targetPath: string, cb: any) => {
      if (targetPath.includes("/root/static-main")) {
        cb(new Error("ENOENT"));
      } else if (
        targetPath.endsWith("pages/main/posts/2026/07/01/screenshot.png")
      ) {
        cb(null, { isFile: () => true, isDirectory: () => false });
      } else {
        cb(new Error("ENOENT"));
      }
    });

    middleware(req, res, next);

    expect(res.sendFile).toHaveBeenCalledWith(
      expect.stringContaining("pages/main/posts/2026/07/01/screenshot.png"),
    );
    expect(next).not.toHaveBeenCalled();
  });

  it("serves .well-known files with dotfiles allow option", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    const req = {
      originalUrl: "/.well-known/agent-skills/index.json",
      url: "/.well-known/agent-skills/index.json",
    };
    const res = { setHeader: jest.fn(), sendFile: jest.fn() };
    const next = jest.fn();

    fsMock.stat.mockImplementation((_path: string, cb: any) =>
      cb(null, { isDirectory: () => false }),
    );

    middleware(req, res, next);

    expect(res.sendFile).toHaveBeenCalledWith(
      expect.stringContaining("/root/.well-known/agent-skills/index.json"),
      { dotfiles: "allow" },
    );
    expect(next).not.toHaveBeenCalled();
  });

  it("serves .agents files with dotfiles allow option", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    const req = {
      originalUrl: "/.agents/skills/main/toast/SKILL.md",
      url: "/.agents/skills/main/toast/SKILL.md",
    };
    const res = { setHeader: jest.fn(), sendFile: jest.fn() };
    const next = jest.fn();

    fsMock.stat.mockImplementation((_path: string, cb: any) =>
      cb(null, { isDirectory: () => false }),
    );

    middleware(req, res, next);

    expect(res.sendFile).toHaveBeenCalledWith(
      expect.stringContaining("/root/.agents/skills/main/toast/SKILL.md"),
      { dotfiles: "allow" },
    );
    expect(next).not.toHaveBeenCalled();
  });

  it("serves index.html in allowed dot directories with dotfiles allow option", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    const req = {
      originalUrl: "/.well-known/agent-skills/",
      url: "/.well-known/agent-skills/",
    };
    const res = { setHeader: jest.fn(), sendFile: jest.fn() };
    const next = jest.fn();

    fsMock.stat.mockImplementation((_path: string, cb: any) =>
      cb(null, { isDirectory: () => true }),
    );
    fsMock.access.mockImplementation((_path: string, _mode: any, cb: any) =>
      cb(null),
    );

    middleware(req, res, next);

    expect(res.sendFile).toHaveBeenCalledWith(
      expect.stringContaining("/root/.well-known/agent-skills/index.html"),
      { dotfiles: "allow" },
    );
    expect(next).not.toHaveBeenCalled();
  });

  it("serves allowed dotfiles with subpath prefix and dotfiles allow option", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    const req = {
      originalUrl: "/shadow-claw/.well-known/agent-skills/index.json",
      url: "/shadow-claw/.well-known/agent-skills/index.json",
    };
    const res = { setHeader: jest.fn(), sendFile: jest.fn() };
    const next = jest.fn();

    // The direct stat under /root/shadow-claw/... will fail (ENOENT), but stripped subpath stat succeeds
    fsMock.stat.mockImplementation((targetPath: string, cb: any) => {
      if (targetPath.includes("/root/shadow-claw/")) {
        cb(new Error("ENOENT"));
      } else {
        cb(null, { isFile: () => true, isDirectory: () => false });
      }
    });

    fsMock.existsSync.mockImplementation((p: string) =>
      p.includes(".well-known"),
    );
    fsMock.statSync.mockImplementation(() => ({ isFile: () => true }));

    middleware(req, res, next);

    expect(res.sendFile).toHaveBeenCalledWith(
      expect.stringContaining("/root/.well-known/agent-skills/index.json"),
      { dotfiles: "allow" },
    );
    expect(next).not.toHaveBeenCalled();
  });

  it("blocks disallowed dotfiles from being served", async () => {
    await register();
    const middleware = app.use.mock.calls[1][0];

    const disallowedPaths = [
      "/.git/config",
      "/.env",
      "/.cache/db.sqlite",
      "/.well-known/.env",
      "/.agents/.git",
      "/pages/.secret.txt",
    ];

    for (const disallowedPath of disallowedPaths) {
      const req = {
        originalUrl: disallowedPath,
        url: disallowedPath,
      };
      const res = { setHeader: jest.fn(), sendFile: jest.fn() };
      const next = jest.fn();

      middleware(req, res, next);

      expect(res.sendFile).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalled();
    }
  });

  describe("feed serving", () => {
    it("serves /feed/ with application/rss+xml Content-Type when rss.xml exists", async () => {
      await register();
      const middleware = app.use.mock.calls[1][0];

      const req = { originalUrl: "/feed/", url: "/feed/" };
      const res = { setHeader: jest.fn(), sendFile: jest.fn() };
      const next = jest.fn();

      fsMock.stat.mockImplementation((p: string, cb: any) => {
        if (p === "/root/feed" || p === "/root/feed/") {
          cb(null, { isDirectory: () => true });
        } else {
          cb(new Error("ENOENT"));
        }
      });
      fsMock.existsSync.mockImplementation((p: string) =>
        p.endsWith("/feed/rss.xml"),
      );

      middleware(req, res, next);

      expect(res.setHeader).toHaveBeenCalledWith(
        "Content-Type",
        "application/rss+xml; charset=UTF-8",
      );
      expect(res.sendFile).toHaveBeenCalledWith(
        expect.stringContaining("/root/feed/rss.xml"),
      );
      expect(next).not.toHaveBeenCalled();
    });

    it("serves /feed/atom/ with application/atom+xml Content-Type when atom.xml exists", async () => {
      await register();
      const middleware = app.use.mock.calls[1][0];

      const req = { originalUrl: "/feed/atom/", url: "/feed/atom/" };
      const res = { setHeader: jest.fn(), sendFile: jest.fn() };
      const next = jest.fn();

      fsMock.stat.mockImplementation((p: string, cb: any) => {
        if (p === "/root/feed/atom" || p === "/root/feed/atom/") {
          cb(null, { isDirectory: () => true });
        } else {
          cb(new Error("ENOENT"));
        }
      });
      fsMock.existsSync.mockImplementation((p: string) =>
        p.endsWith("/feed/atom/atom.xml"),
      );

      middleware(req, res, next);

      expect(res.setHeader).toHaveBeenCalledWith(
        "Content-Type",
        "application/atom+xml; charset=UTF-8",
      );
      expect(res.sendFile).toHaveBeenCalledWith(
        expect.stringContaining("/root/feed/atom/atom.xml"),
      );
      expect(next).not.toHaveBeenCalled();
    });

    it("serves /feed/rdf/ with application/rdf+xml Content-Type when index.xml exists", async () => {
      await register();
      const middleware = app.use.mock.calls[1][0];

      const req = { originalUrl: "/feed/rdf/", url: "/feed/rdf/" };
      const res = { setHeader: jest.fn(), sendFile: jest.fn() };
      const next = jest.fn();

      fsMock.stat.mockImplementation((p: string, cb: any) => {
        if (p === "/root/feed/rdf" || p === "/root/feed/rdf/") {
          cb(null, { isDirectory: () => true });
        } else {
          cb(new Error("ENOENT"));
        }
      });
      fsMock.existsSync.mockImplementation((p: string) =>
        p.endsWith("/feed/rdf/index.xml"),
      );

      middleware(req, res, next);

      expect(res.setHeader).toHaveBeenCalledWith(
        "Content-Type",
        "application/rdf+xml; charset=UTF-8",
      );
      expect(res.sendFile).toHaveBeenCalledWith(
        expect.stringContaining("/root/feed/rdf/index.xml"),
      );
      expect(next).not.toHaveBeenCalled();
    });

    it("serves explicit /feed/rss.xml request with application/rss+xml Content-Type", async () => {
      await register();
      const middleware = app.use.mock.calls[1][0];

      const req = { originalUrl: "/feed/rss.xml", url: "/feed/rss.xml" };
      const res = { setHeader: jest.fn(), sendFile: jest.fn() };
      const next = jest.fn();

      fsMock.stat.mockImplementation((_p: string, cb: any) => {
        cb(null, { isDirectory: () => false });
      });

      middleware(req, res, next);

      expect(res.setHeader).toHaveBeenCalledWith(
        "Content-Type",
        "application/rss+xml; charset=UTF-8",
      );
      expect(res.sendFile).toHaveBeenCalledWith(
        expect.stringContaining("/root/feed/rss.xml"),
      );
      expect(next).not.toHaveBeenCalled();
    });
  });
});

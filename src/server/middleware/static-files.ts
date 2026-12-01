import fs from "node:fs";
import path from "node:path";
import express from "express";
import expressUrlrewrite from "express-urlrewrite";
import type { Request, Response, NextFunction, Express } from "express";
import { isNonPageFilePath } from "../../core/app-routes.js";

const SPA_ROUTE_PREFIXES = new Set([
  "chat",
  "files",
  "pages",
  "tasks",
  "settings",
  "tools",
  "channels",
]);

function isSpaShellRequest(req: Request, pathname: string): boolean {
  const method = (req.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") {
    return false;
  }

  const headers = req.headers || {};
  const fetchDest = String(headers["sec-fetch-dest"] || "").toLowerCase();
  if (fetchDest && fetchDest !== "document") {
    return false;
  }

  const fetchMode = String(headers["sec-fetch-mode"] || "").toLowerCase();
  const fetchUser = String(headers["sec-fetch-user"] || "").toLowerCase();
  const isNavigationFetch =
    fetchDest === "document" || fetchMode === "navigate" || fetchUser === "?1";

  const accept = String(headers.accept || "");
  if (!isNavigationFetch && !accept.includes("text/html")) {
    return false;
  }

  const normalized = pathname.replace(/^\/+|\/+$/g, "");
  if (!normalized) {
    return false;
  }

  const parts = normalized.split("/").filter(Boolean);
  let firstSegment = parts[0] || "";
  let relevantParts = parts;

  // If deployed under a subpath (e.g. /shadow-claw/files or /shadow-claw-template/chat), strip the subpath prefix
  if (
    !SPA_ROUTE_PREFIXES.has(firstSegment) &&
    parts.length > 1 &&
    SPA_ROUTE_PREFIXES.has(parts[1])
  ) {
    firstSegment = parts[1];
    relevantParts = parts.slice(1);
  }

  // Also support the subpath root itself if deployed under a known base path or when stripped segment is a route
  if (!SPA_ROUTE_PREFIXES.has(firstSegment)) {
    return false;
  }

  if (firstSegment === "pages") {
    if (
      relevantParts.includes("assets") ||
      isNonPageFilePath(relevantParts[relevantParts.length - 1])
    ) {
      return false;
    }
  }

  return true;
}

const ALLOWED_ROOT_DOT_DIRS = new Set([".well-known", ".agents"]);

function isAllowedDotFileRequest(pathname: string): boolean {
  const segments = pathname.split("/").filter(Boolean);
  const dotSegments = segments.filter(
    (segment) => segment.length > 0 && segment.startsWith("."),
  );

  if (dotSegments.length === 0) {
    return true;
  }

  if (dotSegments.length !== 1) {
    return false;
  }

  const singleDot = dotSegments[0];
  if (!ALLOWED_ROOT_DOT_DIRS.has(singleDot)) {
    return false;
  }

  return segments[0] === singleDot || segments[1] === singleDot;
}

function hasAllowedDotSegment(pathname: string): boolean {
  const segments = pathname.split("/").filter(Boolean);
  return (
    (segments.length > 0 && ALLOWED_ROOT_DOT_DIRS.has(segments[0])) ||
    (segments.length > 1 && ALLOWED_ROOT_DOT_DIRS.has(segments[1]))
  );
}

export function registerStaticFilesMiddleware(app: Express, rootPath: string) {
  app.use(expressUrlrewrite(/^(.+)\/index\.html$/, "$1/"));

  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
    // Opt the page into an origin-keyed agent cluster. Chrome does this
    // automatically for HTTPS origins; Firefox >= 138 requires an explicit
    // header. Without it, globalThis.originAgentCluster === false in Firefox,
    // which causes the @mcp-b/webmcp-polyfill to throw SecurityError on every
    // registerTool() call and prevents WebMCP tool registration entirely.
    res.setHeader("Origin-Agent-Cluster", "?1");

    const requestPath = new URL(req.originalUrl, "http://localhost").pathname;
    if (!isAllowedDotFileRequest(requestPath)) {
      next();
      return;
    }

    const sendFileOptions = hasAllowedDotSegment(requestPath)
      ? { dotfiles: "allow" as const }
      : undefined;

    const isWebVMAsset =
      requestPath.startsWith("/assets/v86.9pfs/") ||
      requestPath.startsWith("/assets/v86.ext2/") ||
      requestPath.startsWith("/assets/unkernel/") ||
      requestPath.startsWith("/assets/v0.3.0-261130-3ef745b/");

    if (isWebVMAsset) {
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    } else {
      res.setHeader("Cache-Control", "no-cache");
    }

    const urlPathname = new URL(req.url || "/", "http://localhost").pathname;
    if (
      isSpaShellRequest(req, requestPath) ||
      isSpaShellRequest(req, urlPathname)
    ) {
      res.sendFile(path.join(rootPath, "index.html"));

      return;
    }

    const filePath = path.join(rootPath, urlPathname);
    fs.stat(filePath, (err, stats) => {
      if (err || !stats) {
        // Check if request has a subpath prefix matching a root file (e.g. /shadow-claw/index.js -> /index.js)
        const strippedSegmentPath = requestPath.replace(/^\/[^/]+/, "");
        if (strippedSegmentPath) {
          const strippedFilePath = path.join(rootPath, strippedSegmentPath);
          try {
            if (
              fs.existsSync(strippedFilePath) &&
              fs.statSync(strippedFilePath).isFile()
            ) {
              const strippedOptions = hasAllowedDotSegment(strippedSegmentPath)
                ? { dotfiles: "allow" as const }
                : undefined;
              if (strippedOptions) {
                res.sendFile(strippedFilePath, strippedOptions);
              } else {
                res.sendFile(strippedFilePath);
              }

              return;
            }
          } catch {}
        }

        if (requestPath.startsWith("/files/main/")) {
          const fallbackPath = path.resolve(
            "pages/main",
            requestPath.slice("/files/main/".length),
          );
          fs.stat(fallbackPath, (fallbackErr, fallbackStats) => {
            if (!fallbackErr && fallbackStats && fallbackStats.isFile()) {
              res.sendFile(fallbackPath);

              return;
            }

            next();
          });

          return;
        }

        if (requestPath.startsWith("/static-main/")) {
          const fallbackPath = path.resolve(
            "pages/main",
            requestPath.slice("/static-main/".length),
          );
          fs.stat(fallbackPath, (fallbackErr, fallbackStats) => {
            if (!fallbackErr && fallbackStats && fallbackStats.isFile()) {
              res.sendFile(fallbackPath);

              return;
            }

            next();
          });

          return;
        }

        if (requestPath.startsWith("/pages/")) {
          const fallbackPath = path.resolve(
            "pages",
            requestPath.slice("/pages/".length),
          );
          fs.stat(fallbackPath, (fallbackErr, fallbackStats) => {
            if (!fallbackErr && fallbackStats && fallbackStats.isFile()) {
              res.sendFile(fallbackPath);

              return;
            }

            next();
          });

          return;
        }

        next();

        return;
      }

      if (stats.isDirectory()) {
        const checkFeedDir = (relDir: string) => {
          const norm = relDir.replace(/^\/+|\/+$/g, "");
          if (norm === "feed") {
            const feedFile = path.join(filePath, "rss.xml");
            if (fs.existsSync(feedFile)) {
              return {
                file: feedFile,
                type: "application/rss+xml; charset=UTF-8",
              };
            }
          } else if (norm === "feed/atom") {
            const feedFile = path.join(filePath, "atom.xml");
            if (fs.existsSync(feedFile)) {
              return {
                file: feedFile,
                type: "application/atom+xml; charset=UTF-8",
              };
            }
          } else if (norm === "feed/rdf") {
            const feedFile = path.join(filePath, "index.xml");
            if (fs.existsSync(feedFile)) {
              return {
                file: feedFile,
                type: "application/rdf+xml; charset=UTF-8",
              };
            }
          }
          return null;
        };

        const feedDirMatch =
          checkFeedDir(urlPathname) ||
          checkFeedDir(requestPath) ||
          checkFeedDir(requestPath.replace(/^\/[^/]+/, ""));

        if (feedDirMatch) {
          res.setHeader("Content-Type", feedDirMatch.type);
          if (sendFileOptions) {
            res.sendFile(feedDirMatch.file, sendFileOptions);
          } else {
            res.sendFile(feedDirMatch.file);
          }
          return;
        }

        const indexPath = path.join(filePath, "index.html");
        fs.access(indexPath, fs.constants.F_OK, (err2) => {
          if (!err2) {
            if (sendFileOptions) {
              res.sendFile(indexPath, sendFileOptions);
            } else {
              res.sendFile(indexPath);
            }
          } else if (
            isSpaShellRequest(req, requestPath) ||
            isSpaShellRequest(req, urlPathname)
          ) {
            res.sendFile(path.join(rootPath, "index.html"));
          } else {
            next();
          }
        });
      } else {
        if (filePath.endsWith("rss.xml") || filePath.endsWith("feed.xml")) {
          res.setHeader("Content-Type", "application/rss+xml; charset=UTF-8");
        } else if (filePath.endsWith("atom.xml")) {
          res.setHeader("Content-Type", "application/atom+xml; charset=UTF-8");
        } else if (
          filePath.endsWith("rdf/index.xml") ||
          filePath.endsWith("rdf.xml")
        ) {
          res.setHeader("Content-Type", "application/rdf+xml; charset=UTF-8");
        }

        if (sendFileOptions) {
          res.sendFile(filePath, sendFileOptions);
        } else {
          res.sendFile(filePath);
        }
      }
    });
  });

  app.use(express.static(rootPath, { etag: true }));
}

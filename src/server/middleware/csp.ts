import type { NextFunction, Request, Response } from "express";

import {
  buildCspReportOnlyValue,
  loadWorkspaceConfigSync,
  type CspOptions,
} from "../../security/csp.js";

function shouldIncludeTrustedTypes(userAgent: string): boolean {
  return !/\bfirefox\//i.test(userAgent);
}

/**
 * Determine whether the incoming request targets a Web Worker script bundle.
 */
export function isWorkerScriptRequest(
  req: Pick<Request, "path" | "url">,
): boolean {
  const rawPath =
    typeof req.path === "string"
      ? req.path
      : typeof req.url === "string"
        ? req.url.split("?")[0]
        : "";
  return /\.worker\.[cm]?js$/i.test(rawPath);
}

export interface CspMiddlewareOptions extends CspOptions {
  rootPath?: string;
  config?: any;
}

export function createCspReportOnlyMiddleware(
  options: CspMiddlewareOptions = {},
) {
  const resolvedConfig =
    options.config !== undefined
      ? options.config
      : loadWorkspaceConfigSync(options.rootPath);

  const chromiumCsp = buildCspReportOnlyValue({
    ...options,
    config: resolvedConfig,
    includeTrustedTypes: options.includeTrustedTypes ?? true,
    isWorkerScript: false,
  });
  const firefoxCsp = buildCspReportOnlyValue({
    ...options,
    config: resolvedConfig,
    includeTrustedTypes: false,
    isWorkerScript: false,
  });
  const chromiumWorkerCsp = buildCspReportOnlyValue({
    ...options,
    config: resolvedConfig,
    includeTrustedTypes: options.includeTrustedTypes ?? true,
    isWorkerScript: true,
  });
  const firefoxWorkerCsp = buildCspReportOnlyValue({
    ...options,
    config: resolvedConfig,
    includeTrustedTypes: false,
    isWorkerScript: true,
  });

  return (req: Request, res: Response, next: NextFunction): void => {
    const userAgent = req.get("user-agent") ?? "";
    const isFirefox = !shouldIncludeTrustedTypes(userAgent);
    const isWorker = isWorkerScriptRequest(req);

    const cspValue = isWorker
      ? isFirefox
        ? firefoxWorkerCsp
        : chromiumWorkerCsp
      : isFirefox
        ? firefoxCsp
        : chromiumCsp;

    res.setHeader("Content-Security-Policy-Report-Only", cspValue);
    res.setHeader("Origin-Agent-Cluster", "?1");

    next();
  };
}

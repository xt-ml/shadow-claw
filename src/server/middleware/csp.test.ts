/** @jest-environment node */
import { jest } from "@jest/globals";

import { createCspReportOnlyMiddleware, isWorkerScriptRequest } from "./csp.js";

describe("csp-middleware", () => {
  it("detects worker script requests by pathname without matching maps or service workers", () => {
    expect(isWorkerScriptRequest({ path: "/agent.worker.js" } as any)).toBe(
      true,
    );
    expect(
      isWorkerScriptRequest({ path: "/libreoffice/agent.worker.js" } as any),
    ).toBe(true);
    expect(
      isWorkerScriptRequest({ url: "/transformers-js.worker.js?v=1" } as any),
    ).toBe(true);
    expect(isWorkerScriptRequest({ path: "/pdf.worker.mjs" } as any)).toBe(
      true,
    );

    expect(isWorkerScriptRequest({ path: "/main/" } as any)).toBe(false);
    expect(isWorkerScriptRequest({ path: "/service-worker.js" } as any)).toBe(
      false,
    );
    expect(isWorkerScriptRequest({ path: "/agent.worker.js.map" } as any)).toBe(
      false,
    );
    expect(isWorkerScriptRequest({} as any)).toBe(false);
  });

  it("omits Trusted Types directives for Firefox user agents", () => {
    const middleware = createCspReportOnlyMiddleware();
    const req = {
      get: (name: string) =>
        name.toLowerCase() === "user-agent"
          ? "Mozilla/5.0 Firefox/126.0"
          : undefined,
    } as any;
    const res = {
      setHeader: jest.fn(),
    } as any;
    const next = jest.fn();

    middleware(req, res, next);

    const cspValue = res.setHeader.mock.calls[0][1] as string;
    expect(cspValue).not.toContain("trusted-types ");
    expect(cspValue).not.toContain("require-trusted-types-for 'script'");
    expect(res.setHeader).toHaveBeenCalledWith("Origin-Agent-Cluster", "?1");
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("keeps Trusted Types directives for Chromium user agents", () => {
    const middleware = createCspReportOnlyMiddleware();
    const req = {
      get: (name: string) =>
        name.toLowerCase() === "user-agent"
          ? "Mozilla/5.0 Chrome/124.0.0.0 Safari/537.36"
          : undefined,
    } as any;
    const res = {
      setHeader: jest.fn(),
    } as any;
    const next = jest.fn();

    middleware(req, res, next);

    const cspValue = res.setHeader.mock.calls[0][1] as string;
    expect(cspValue).toContain("trusted-types ");
    expect(cspValue).toContain("require-trusted-types-for 'script'");
    expect(res.setHeader).toHaveBeenCalledWith("Origin-Agent-Cluster", "?1");
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("incorporates custom config origins into CSP report-only header", () => {
    const middleware = createCspReportOnlyMiddleware({
      config: {
        customElements: {
          allowedDomains: ["test-custom-domain.org"],
          scripts: ["https://test-script-host.com/main.js"],
        },
      },
    });

    const req = {
      get: () => "Mozilla/5.0 Firefox/126.0",
    } as any;
    const res = {
      setHeader: jest.fn(),
    } as any;
    const next = jest.fn();

    middleware(req, res, next);

    const cspValue = res.setHeader.mock.calls[0][1] as string;
    expect(cspValue).toContain("https://test-custom-domain.org");
    expect(cspValue).toContain("https://test-script-host.com");
    expect(cspValue).toContain("worker-src 'self' blob: data:");
    expect(res.setHeader).toHaveBeenCalledWith("Origin-Agent-Cluster", "?1");
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("applies security.workerScriptSrc only to worker script responses while preserving browser-specific Trusted Types", () => {
    const middleware = createCspReportOnlyMiddleware({
      config: {
        security: {
          workerScriptSrc: ["'wasm-unsafe-eval'", "blob:"],
        },
      },
    });

    const invoke = (path: string, ua: string) => {
      const req = {
        path,
        get: (name: string) =>
          name.toLowerCase() === "user-agent" ? ua : undefined,
      } as any;
      const res = {
        setHeader: jest.fn(),
      } as any;
      const next = jest.fn();
      middleware(req, res, next);
      expect(next).toHaveBeenCalledTimes(1);
      return res.setHeader.mock.calls[0][1] as string;
    };

    const chromeUa = "Mozilla/5.0 Chrome/124.0.0.0 Safari/537.36";
    const firefoxUa = "Mozilla/5.0 Firefox/126.0";

    const mainChromeCsp = invoke("/main/", chromeUa);
    expect(mainChromeCsp).toContain("script-src 'self' 'unsafe-inline';");
    expect(mainChromeCsp).not.toContain("'wasm-unsafe-eval'");
    expect(mainChromeCsp).toContain("require-trusted-types-for 'script'");

    const mainFirefoxCsp = invoke("/main/", firefoxUa);
    expect(mainFirefoxCsp).toContain("script-src 'self' 'unsafe-inline';");
    expect(mainFirefoxCsp).not.toContain("'wasm-unsafe-eval'");
    expect(mainFirefoxCsp).not.toContain("trusted-types ");

    const workerChromeCsp = invoke("/agent.worker.js", chromeUa);
    expect(workerChromeCsp).toContain(
      "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:;",
    );
    expect(workerChromeCsp).toContain("require-trusted-types-for 'script'");

    const baseWorkerFirefoxCsp = invoke(
      "/libreoffice/agent.worker.js",
      firefoxUa,
    );
    expect(baseWorkerFirefoxCsp).toContain(
      "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:;",
    );
    expect(baseWorkerFirefoxCsp).not.toContain("trusted-types ");
  });
});

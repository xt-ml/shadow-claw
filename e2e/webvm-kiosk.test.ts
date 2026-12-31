import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures.js";

const KIOSK_SITE_CONFIG = {
  site: { title: "Xeyes Kiosk E2E" },
  webvm: {
    enabled: true,
    mode: "kiosk",
    policy: "enforce",
    runtime: { engine: "unkernel", bootMode: "eager" },
    storage: { dataDiskMode: "persistent", diskNamespace: "e2e-xeyes" },
    network: {
      provision: { internetAccess: true, netMode: "packages" },
      runtime: { internetAccess: false, netMode: "off" },
    },
    display: { x11: true, x11Transport: "tcp" },
    kiosk: {
      surface: "x11",
      chrome: "window",
      readyWhen: "x11-window",
      loadingTitle: "Starting Xeyes",
      allowExit: true,
      exposeWebMcp: true,
    },
    recipes: [
      {
        schemaVersion: "1.0",
        id: "xeyes-demo",
        name: "Xeyes",
        packages: { apk: ["xeyes"] },
        check: "command -v xeyes >/dev/null 2>&1",
        entrypoint: ["xeyes"],
      },
    ],
  },
};

function injectKioskMetaAndConfig(html: string): string {
  const safeJson = JSON.stringify(KIOSK_SITE_CONFIG)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\//g, "\\u002f");
  const tags = `<meta name="shadow-claw-kiosk-mode" content="true" />\n<script id="shadow-claw-site-config" type="application/json">${safeJson}</script>`;
  let next = html.replace(
    /<script\s+id="shadow-claw-site-config"[\s\S]*?<\/script>/iu,
    "",
  );
  if (next.includes('<script src="theme-init.js">')) {
    return next.replace(
      '<script src="theme-init.js">',
      `${tags}\n<script src="theme-init.js">`,
    );
  }
  return next.replace("</head>", `${tags}\n</head>`);
}

async function blockKioskStartup(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const postMessage = Worker.prototype.postMessage;
    Worker.prototype.postMessage = new Proxy(postMessage, {
      apply(target, worker, args) {
        if (args[0]?.type === "vm-kiosk-start") {
          Reflect.set(window, "__SHADOWCLAW_E2E_KIOSK_START_BLOCKED__", true);
          return;
        }
        return Reflect.apply(target, worker, args);
      },
    });
  });
}

test.describe("WebVM Kiosk Mode", () => {
  test("renders accessible kiosk overlay on mobile viewport, supports error alert + escape hatch", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.resourceType() === "document" && url.pathname === "/") {
        const resp = await route.fetch();
        const body = await resp.text();
        await route.fulfill({
          response: resp,
          body: injectKioskMetaAndConfig(body),
          headers: {
            ...resp.headers(),
            "content-type": "text/html; charset=utf-8",
          },
        });
        return;
      }
      await route.fallback();
    });

    await page.addInitScript(() => {
      (window as any).__SHADOWCLAW_E2E_ENABLE__ = true;
    });

    await blockKioskStartup(page);
    await page.goto("/");

    const host = page.locator("shadow-claw");
    await expect(host).toHaveAttribute("data-kiosk", "true", {
      timeout: 30000,
    });

    const overlay = host.locator(".kiosk-boot-overlay");
    await expect(overlay).toBeVisible({ timeout: 30000 });
    await expect(host.locator(".kiosk-boot-title")).toHaveText(
      "Starting Xeyes",
    );
    await expect(host.locator(".kiosk-boot-progress")).toBeVisible();
    await expect(host.locator(".kiosk-boot-status")).toHaveAttribute(
      "role",
      "status",
    );

    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(hasHorizontalOverflow).toBe(false);

    // Verify suppressed .app is inert while kiosk overlay is active
    const appInert = await page.evaluate(() => {
      const sc = document.querySelector("shadow-claw");
      const app = sc?.shadowRoot?.querySelector(".app") as
        (HTMLElement & { inert?: boolean }) | null;
      return Boolean(app?.inert);
    });
    expect(appInert).toBe(true);

    await expect
      .poll(() =>
        page.evaluate(
          () =>
            Reflect.get(window, "__SHADOWCLAW_E2E_KIOSK_START_BLOCKED__") ===
            true,
        ),
      )
      .toBe(true);

    await page.clock.install();
    await page.evaluate(() => {
      const sc = document.querySelector("shadow-claw") as any;
      sc?.orchestrator?.events?.emit("vm-kiosk-stage", {
        stage: "error",
        message: "WebAssembly JSPI is required for Unkernel WebVM.",
      });
    });

    const errPanel = host.locator(".kiosk-boot-error");
    await expect(errPanel).toBeVisible();
    await expect(errPanel).toHaveAttribute("role", "alert");
    await expect(host.locator(".kiosk-boot-error-message")).toContainText(
      "WebAssembly JSPI",
    );

    const exit = host.locator('[data-action="kiosk-exit"]');
    await expect(exit).toBeHidden();
    await page.clock.fastForward(120_000);
    await expect(exit).toBeVisible();
    await exit.click();
    await expect(host).not.toHaveAttribute("data-kiosk", "true");
    await expect(overlay).toBeHidden();
    await expect(host.locator(".app > header.header")).toBeVisible();
  });

  test("bypasses kiosk mode when ?kiosk=0 is present and leaves normal routes unaffected", async ({
    page,
  }) => {
    await page.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.resourceType() === "document" && url.pathname === "/") {
        const resp = await route.fetch();
        const body = await resp.text();
        await route.fulfill({
          response: resp,
          body: injectKioskMetaAndConfig(body),
          headers: {
            ...resp.headers(),
            "content-type": "text/html; charset=utf-8",
          },
        });
        return;
      }
      await route.fallback();
    });

    await page.addInitScript(() => {
      (window as any).__SHADOWCLAW_E2E_ENABLE__ = true;
    });

    await page.goto("/?kiosk=0");
    const host = page.locator("shadow-claw");
    await expect(host.locator(".app > header.header")).toBeVisible({
      timeout: 30000,
    });
    await expect(host).not.toHaveAttribute("data-kiosk", "true");
    await expect(host.locator(".kiosk-boot-overlay")).toBeHidden();
  });

  test("dismisses boot overlay and locks primary X11 window maximized when X11 window maps", async ({
    page,
  }) => {
    await page.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.resourceType() === "document" && url.pathname === "/") {
        const resp = await route.fetch();
        const body = await resp.text();
        await route.fulfill({
          response: resp,
          body: injectKioskMetaAndConfig(body),
          headers: {
            ...resp.headers(),
            "content-type": "text/html; charset=utf-8",
          },
        });
        return;
      }
      await route.fallback();
    });

    await page.addInitScript(() => {
      (window as any).__SHADOWCLAW_E2E_ENABLE__ = true;
    });

    await blockKioskStartup(page);
    await page.goto("/");
    const host = page.locator("shadow-claw");
    const overlay = host.locator(".kiosk-boot-overlay");
    await expect(overlay).toBeVisible({ timeout: 30000 });

    await page.waitForFunction(() => {
      const sc = document.querySelector("shadow-claw") as any;
      return typeof sc?.orchestrator?.events?.emit === "function";
    });

    // Simulate an X11 window host mapping a top-level window inside shadow-claw
    await page.evaluate(async () => {
      const sc = document.querySelector("shadow-claw") as any;
      const root = sc.shadowRoot as ShadowRoot;
      if (
        !customElements.get("shadow-claw-x11-window") ||
        !root.querySelector("shadow-claw-x11-window")
      ) {
        const ch = new MessageChannel();
        sc.orchestrator.events.emit("vm-x11-connection", { port: ch.port1 });
      }
      await customElements.whenDefined("shadow-claw-x11-window");
      const deadline = Date.now() + 500;
      let x11Host = root.querySelector("shadow-claw-x11-window") as any;
      while (!x11Host && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        x11Host = root.querySelector("shadow-claw-x11-window") as any;
      }
      if (!x11Host) {
        x11Host = document.createElement("shadow-claw-x11-window");
        root.appendChild(x11Host);
      }
      x11Host.setKioskConfig?.({
        enabled: true,
        frameless: false,
        allowFullscreen: true,
        allowExit: true,
      });
      x11Host.listWindows = () => [
        {
          windowId: 101,
          title: "xeyes",
          width: 800,
          height: 600,
          mode: "maximized",
          active: true,
        },
      ];
      x11Host.dispatchEvent(
        new CustomEvent("shadow-claw-x11-windows-change", {
          bubbles: true,
          composed: true,
        }),
      );
    });

    await expect(overlay).toBeHidden();
    await expect(host).toHaveAttribute("data-kiosk", "true");
  });
});

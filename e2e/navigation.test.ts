import { test, expect } from "./fixtures.js";

test.describe("Navigation & Routing", () => {
  test("should load the app and render shadow-claw element", async ({
    app,
  }) => {
    await expect(app.root).toHaveCount(1);
    await expect(app.activePage()).toHaveCount(1);
  });

  test("should navigate between pages (chat, files, tasks)", async ({
    app,
  }) => {
    const defaultPage = await app.currentPageId();

    expect(defaultPage).toBe("pages");

    await app.navigateTo("files");
    let currentPage = await app.currentPageId();

    expect(currentPage).toBe("files");

    await app.navigateTo("tasks");
    currentPage = await app.currentPageId();

    expect(currentPage).toBe("tasks");

    await app.navigateTo("chat");
    currentPage = await app.currentPageId();

    expect(currentPage).toBe("chat");
  });

  test("should have navigation buttons visible", async ({ app }) => {
    const navItems = app.navItems();

    expect(await navItems.count()).toBeGreaterThanOrEqual(3);
  });

  test("should persist current page across reload", async ({ app, page }) => {
    await app.navigateTo("files");
    let currentPage = await app.currentPageId();

    expect(currentPage).toBe("files");

    await page.reload();
    await app.waitForReady();

    currentPage = await app.currentPageId();

    expect(["files", "chat", "tasks"]).toContain(currentPage);
  });

  test("should keep the shared terminal mounted in host shadowRoot across route switches", async ({
    app,
  }) => {
    const terminal = app.root.locator("shadow-claw-terminal");

    await app.navigateTo("chat");
    await expect(terminal).toBeAttached();

    await app.navigateTo("files");
    await expect(terminal).toBeAttached();

    await app.navigateTo("pages");
    await expect(terminal).toBeAttached();

    await app.navigateTo("tasks");
    await expect(terminal).toBeAttached();

    await app.navigateToWithOpenDialog("settings");
    await expect(terminal).toBeAttached();
  });

  test("should toggle activity-log-toggle visibility based on active page", async ({
    app,
  }) => {
    await app.navigateTo("files");
    const activityLogToggle = app.root.locator(".activity-log-toggle");
    await expect(activityLogToggle).toBeHidden();

    await app.navigateTo("chat");
    await expect(activityLogToggle).toBeHidden();
  });

  test("should show webvm-toggle across routes", async ({ app }) => {
    // Navigate to settings via event dispatcher
    await app.navigateToWithOpenDialog("settings");
    await expect(app.activePage()).toHaveAttribute("data-page-id", "settings");

    const webvmToggle = app.root.locator(".webvm-toggle");
    await expect(webvmToggle).toBeVisible();

    await app.navigateTo("files");
    await expect(webvmToggle).toBeVisible();

    await app.navigateTo("chat");
    await expect(webvmToggle).toBeVisible();

    await app.navigateTo("pages");
    await expect(webvmToggle).toBeVisible();

    await app.navigateTo("tasks");
    await expect(webvmToggle).toBeVisible();
  });

  test("shows the disabled WebVM message on the tool configuration route", async ({
    app,
    page,
  }) => {
    await page.goto("/settings/tool-configuration");
    await app.waitForReady();
    await expect(app.activePage()).toHaveAttribute("data-page-id", "tools");
    const webvmToggle = app.root.locator(".webvm-toggle");
    await expect(webvmToggle).toBeVisible();
    await webvmToggle.click();
    await expect(
      app.root.locator('shadow-claw-terminal [data-role="status"]'),
    ).toContainText("Enable it in Settings to use WebVM");
  });

  test("opens and targets WebVM settings from the disabled terminal message", async ({
    app,
    page,
  }) => {
    await page.goto("/settings/tool-configuration");
    await app.waitForReady();
    await app.root.locator(".webvm-toggle").click();

    const status = app.root.locator(
      'shadow-claw-terminal [data-role="status"]',
    );
    const link = status.getByRole("link", {
      name: "Enable it in Settings to use WebVM",
    });
    await expect(link).toBeVisible();
    await expect(link).toHaveCSS("font-weight", "700");
    const colors = await link.evaluate((el) => ({
      link: getComputedStyle(el).color,
      status: getComputedStyle(el.parentElement!).color,
    }));
    expect(colors.link).toBe(colors.status);
    await link.click();

    const section = app.root.locator(
      'shadow-claw-settings [data-settings-section="webvm"]',
    );
    await expect(page).toHaveURL(/\/settings#webvm$/);
    await expect(app.activePage()).toHaveAttribute("data-page-id", "settings");
    await expect(section).toHaveAttribute("open", "");
    await expect(section.locator("summary")).toBeInViewport();
    await expect(
      app.root.locator('shadow-claw-settings [data-tab-target="environment"]'),
    ).toHaveAttribute("aria-selected", "true");

    await section.evaluate((el: HTMLDetailsElement) => (el.open = false));
    await link.click();
    await expect(section).toHaveAttribute("open", "");

    await page.reload();
    await app.waitForReady();
    await expect(section).toHaveAttribute("open", "");
    await expect(section.locator("summary")).toBeInViewport();
  });

  test("opens WebVM settings from the settings page on a narrow screen", async ({
    app,
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 720 });
    await page.goto("/settings");
    await app.waitForReady();
    await app.root.locator(".webvm-toggle").click();
    const link = app.root
      .locator('shadow-claw-terminal [data-role="status"]')
      .getByRole("link", { name: "Enable it in Settings to use WebVM" });
    await expect(link).toBeVisible();
    await link.click();
    const section = app.root.locator(
      'shadow-claw-settings [data-settings-section="webvm"]',
    );
    await expect(page).toHaveURL(/\/settings#webvm$/);
    await expect(section).toHaveAttribute("open", "");
    await expect(section.locator("summary")).toBeInViewport();
  });

  test("should navigate to channels page and back to settings", async ({
    app,
  }) => {
    // Navigate to settings
    await app.navigateToWithOpenDialog("settings");
    await expect(app.activePage()).toHaveAttribute("data-page-id", "settings");

    const settingsComponent = app.root.locator("shadow-claw-settings");

    // Click "Integrations" tab
    await settingsComponent.locator('[data-tab-target="integrations"]').click();

    // Expand "Messaging Channels" section
    const channelsDetails = settingsComponent.locator("details", {
      hasText: "Messaging Channels",
    });
    if ((await channelsDetails.getAttribute("open")) === null) {
      await channelsDetails.locator("summary").click();
    }

    // Click "Configure Channels"
    await settingsComponent
      .locator('[data-action="show-channels-config"]')
      .click();

    // Wait for the channels page to become active
    await expect(app.activePage()).toHaveAttribute("data-page-id", "channels");

    // Click "Back to Settings"
    const channelsComponent = app.root.locator("shadow-claw-channels");
    await channelsComponent.locator('[data-action="back-to-settings"]').click();

    // Wait for the settings page to become active again
    await expect(app.activePage()).toHaveAttribute("data-page-id", "settings");
  });
});

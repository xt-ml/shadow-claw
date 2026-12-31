import { test, expect } from "./fixtures.js";

test.describe("Shared Synced Folders UI", () => {
  test("creates a folder, shares it, toggles connect/disconnect across reload, and opens Peers & Conflicts dialog", async ({
    files,
    page,
  }) => {
    const folderName = "e2e-shared-sync";

    await files.open();

    // Create a new folder via the Files UI dialog
    const newBtn = files.host.locator(".files__new-btn");
    await newBtn.click();

    const nameInput = files.host.locator(".files__new-input");
    await nameInput.fill(folderName);

    const isFolderCheckbox = files.host.locator(".files__new-is-folder");
    await isFolderCheckbox.check();

    const okBtn = files.host.locator(".files__new-ok");
    await okBtn.click();

    // Locate the created folder row and trigger Share synced folder
    const folderRow = files.host.locator(".files__item", {
      hasText: folderName,
    });
    await expect(folderRow).toHaveCount(1);

    const actionsToggle = folderRow.locator(".files__actions-toggle");
    if (await actionsToggle.isVisible()) {
      await actionsToggle.click();
    }

    const shareBtn = folderRow.locator(".files__share-folder");
    await expect(shareBtn).toHaveAttribute(
      "aria-label",
      new RegExp(`Share synced folder ${folderName}`, "i"),
    );
    await shareBtn.click();

    // Verify the Shared Folders panel becomes visible and connected
    const panelRegion = files.host.locator(
      'shadow-claw-shared-folders-panel section[role="region"][aria-label="Shared folders"]',
    );
    await expect(panelRegion).toBeVisible();
    await expect(panelRegion).toContainText(folderName);

    const toggleBtn = panelRegion.locator(
      'button[data-action="toggle-connect"]',
    );
    const syncBtn = panelRegion.locator('button[data-action="sync"]');
    await expect(toggleBtn).toHaveAttribute("aria-pressed", "true");
    await expect(toggleBtn).toContainText("Disconnect");
    await expect(syncBtn).toBeEnabled();

    // Disconnect and verify UI state
    await toggleBtn.click();
    await expect(toggleBtn).toHaveAttribute("aria-pressed", "false");
    await expect(toggleBtn).toContainText("Connect");
    await expect(panelRegion).toContainText("Disconnected");
    await expect(syncBtn).toBeDisabled();

    // Reload and confirm disconnected state persists
    await page.reload();
    await files.open();
    await expect(panelRegion).toBeVisible();
    await expect(panelRegion).toContainText(folderName);
    await expect(toggleBtn).toHaveAttribute("aria-pressed", "false");
    await expect(toggleBtn).toContainText("Connect");
    await expect(syncBtn).toBeDisabled();

    // Reconnect and verify Sync Now re-enables
    await toggleBtn.click();
    await expect(toggleBtn).toHaveAttribute("aria-pressed", "true");
    await expect(toggleBtn).toContainText("Disconnect");
    await expect(syncBtn).toBeEnabled();

    // Open Peers & Conflicts dialog and dismiss with Escape / Close
    const conflictsBtn = panelRegion.locator('button[data-action="conflicts"]');
    await conflictsBtn.click();

    const dialog = panelRegion.locator("dialog.sf-panel__dialog");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    // Also verify explicit Close button works
    await conflictsBtn.click();
    await expect(dialog).toBeVisible();
    await dialog.locator('button[data-action="close-dialog"]').click();
    await expect(dialog).toBeHidden();

    // Unshare flow: cancel keeps it shared, confirm removes it while keeping local folder
    const unshareBtn = panelRegion.locator('button[data-action="unshare"]');
    const appDialog = page
      .locator("shadow-claw")
      .locator("dialog.app-dialog:not(.app-prompt-dialog)");

    await unshareBtn.click();
    await expect(appDialog).toBeVisible();
    await appDialog.locator(".app-dialog__btn--cancel").click();
    await expect(appDialog).toBeHidden();
    await expect(panelRegion).toBeVisible();
    await expect(panelRegion).toContainText(folderName);

    await unshareBtn.click();
    await expect(appDialog).toBeVisible();
    await appDialog.locator(".app-dialog__btn--confirm").click();
    await expect(appDialog).toBeHidden();
    await expect(panelRegion).toBeHidden();
    await expect(folderRow).toHaveCount(1);

    // Reload and verify unshared state persists while local folder remains
    await page.reload();
    await files.open();
    await expect(panelRegion).toBeHidden();
    await expect(folderRow).toHaveCount(1);
  });
});

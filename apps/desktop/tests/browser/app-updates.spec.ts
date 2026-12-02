import { expect, test, type Page } from "@playwright/test";
import { nativeFixture, menuItem } from "./fixtures/native";

async function updaterFixture(page: Page, choice = "Cancel", saveFails = false) {
  await nativeFixture(page);
  await page.addInitScript(({ choice, saveFails }) => {
    const state = window as any;
    state.isTauri = true;
    state.__updateCalls = [];
    const runtime = state.__TAURI_INTERNALS__, original = runtime.invoke;
    runtime.invoke = async (command: string, args: any) => {
      state.__updateCalls.push(command);
      if (command === "app_update_configured") return true;
      if (command === "plugin:updater|check") return { rid: 9876, currentVersion: "0.1.0", version: "1.2.0", body: "A signed fixture update.", rawJson: {} };
      if (command === "plugin:updater|download") return 9877;
      if (command === "plugin:dialog|message") return choice;
      if (command === "plugin:dialog|save") return "/test/Saved.md";
      if (command === "write_markdown_file") {
        if (saveFails) throw new Error("Disk unavailable");
        return { revision: "saved" };
      }
      return original(command, args);
    };
  }, { choice, saveFails });
  await page.goto("/");
}

async function download(page: Page) {
  await menuItem(page, "About Polarbear");
  await page.getByRole("button", { name: "Check for updates", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Version 1.2.0 is available." })).toBeVisible();
  await page.getByRole("button", { name: "Download update", exact: true }).click();
  await expect(page.getByRole("button", { name: "Install and restart", exact: true })).toBeVisible();
}

test("update checks require a click and closing About retains the downloaded package", async ({ page }) => {
  await updaterFixture(page);
  await menuItem(page, "About Polarbear");
  expect(await page.evaluate(() => (window as any).__updateCalls.includes("plugin:updater|check"))).toBe(false);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await download(page);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await menuItem(page, "About Polarbear");
  await expect(page.getByRole("button", { name: "Install and restart", exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/app-update-ready.png" });
});

for (const scenario of ["cancel", "save failure", "save", "discard"]) {
  test(`update installation handles ${scenario} before crossing the native boundary`, async ({ page }) => {
    const choice = scenario === "cancel" ? "Cancel" : scenario === "discard" ? "No" : "Yes";
    await updaterFixture(page, choice, scenario === "save failure");
    const editor = page.locator(".editor-workspace .cm-content").first();
    await editor.click(); await page.keyboard.type("unsaved update test");
    await download(page);
    await page.getByRole("button", { name: "Install and restart", exact: true }).click();
    const installed = scenario === "save" || scenario === "discard";
    if (installed) await expect(page.getByRole("button", { name: "Restart now", exact: true })).toBeVisible();
    else await expect(page.getByRole("button", { name: "Install and restart", exact: true })).toBeVisible();
    const calls = await page.evaluate(() => (window as any).__updateCalls as string[]);
    expect(calls.includes("plugin:updater|install")).toBe(installed);
    expect(calls.includes("plugin:process|restart")).toBe(installed);
    if (installed) expect(calls.indexOf("prepare_app_update")).toBeLessThan(calls.indexOf("plugin:updater|install"));
    if (scenario === "save") expect(calls.indexOf("write_markdown_file")).toBeLessThan(calls.indexOf("prepare_app_update"));
    if (!installed) {
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await expect(editor).toContainText("unsaved update test");
      await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
    }
  });
}

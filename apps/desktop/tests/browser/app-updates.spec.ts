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

async function findUpdate(page: Page) {
  await menuItem(page, "About Polarbear");
  await page.getByRole("button", { name: "Check for updates", exact: true }).click();
  await expect(page.locator(".app-update-trigger")).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
}

async function download(page: Page) {
  await findUpdate(page);
  await page.locator(".app-update-trigger").click();
  await expect(page.getByRole("dialog").getByRole("status").filter({ hasText: "Version 1.2.0 is available." })).toBeVisible();
  await page.getByRole("button", { name: "Download update", exact: true }).click();
  await expect(page.getByRole("button", { name: "Install and restart", exact: true })).toBeVisible();
}

test("update checks require a click and the left rail retains the downloaded package", async ({ page }) => {
  await updaterFixture(page);
  await expect(page.locator(".app-update-trigger")).toHaveCount(0);
  await menuItem(page, "About Polarbear");
  expect(await page.evaluate(() => (window as any).__updateCalls.includes("plugin:updater|check"))).toBe(false);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await download(page);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.locator(".app-update-trigger")).toHaveAccessibleName(/Ready to restart/);
  await page.locator(".app-update-trigger").click();
  await expect(page.getByRole("button", { name: "Install and restart", exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/app-update-ready.png" });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".app-update-trigger")).toBeFocused();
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


test("manual builds offer downloads without claiming an update or contacting the updater", async ({ page }) => {
  await updaterFixture(page);
  await page.evaluate(() => {
    const state = window as any;
    const original = state.__TAURI_INTERNALS__.invoke;
    state.__TAURI_INTERNALS__.invoke = async (command: string, args: any) => {
      if (command === "app_update_configured") return false;
      if (command === "open_external_url") { state.__downloadUrl = args.url; return; }
      return original(command, args);
    };
  });
  await menuItem(page, "About Polarbear");
  await page.getByRole("button", { name: "Check for updates", exact: true }).click();
  await expect(page.getByRole("button", { name: "Download from GitHub", exact: true })).toBeVisible();
  await expect(page.locator(".app-update-trigger")).toHaveCount(0);
  await expect(page.locator(".app-update-dot")).toHaveCount(0);
  await page.getByRole("button", { name: "Download from GitHub", exact: true }).click();
  expect(await page.evaluate(() => (window as any).__downloadUrl)).toBe("https://github.com/smartscity/polarbear/releases/latest");
  expect(await page.evaluate(() => (window as any).__updateCalls.includes("plugin:updater|check"))).toBe(false);
});

test("update notice remains accessible in a narrow Chinese workspace", async ({ page }) => {
  await updaterFixture(page);
  await findUpdate(page);
  await page.setViewportSize({ width: 600, height: 500 });
  await page.getByRole("combobox", { name: "Language", exact: true }).selectOption("zh-CN");
  const trigger = page.locator(".app-update-trigger");
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "应用更新" })).toBeVisible();
  await expect(trigger).toHaveAccessibleName(/有可用更新/);
  const box = await page.getByRole("dialog").boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(600);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(500);
  await page.screenshot({ path: "test-results/app-update-available-zh.png" });
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(page.locator(".app-update-dot")).toBeVisible();
});

test("download progress stays visible in the rail after dismissing the panel", async ({ page }) => {
  await updaterFixture(page);
  await page.evaluate(() => {
    const state = window as any;
    const original = state.__TAURI_INTERNALS__.invoke;
    state.__TAURI_INTERNALS__.invoke = async (command: string, args: any) => {
      if (command === "plugin:updater|download") {
        args.onEvent.onmessage({ event: "Started", data: { contentLength: 100 } });
        args.onEvent.onmessage({ event: "Progress", data: { chunkLength: 50 } });
        return new Promise((resolve) => { state.__finishDownload = () => resolve(9877); });
      }
      return original(command, args);
    };
  });
  await findUpdate(page);
  await page.locator(".app-update-trigger").click();
  await page.getByRole("button", { name: "Download update", exact: true }).click();
  await expect(page.getByRole("progressbar")).toHaveAttribute("value", "50");
  await page.keyboard.press("Escape");
  await expect(page.locator(".app-update-ring")).toBeVisible();
  await page.locator(".app-update-trigger").click();
  await expect(page.getByRole("progressbar")).toHaveAttribute("value", "50");
  await page.evaluate(() => (window as any).__finishDownload());
  await expect(page.getByRole("button", { name: "Install and restart", exact: true })).toBeVisible();
});


for (const result of ["current", "error"]) {
  test(`the rail hides the download icon when the check result is ${result}`, async ({ page }) => {
    await updaterFixture(page);
    await page.evaluate((result) => {
      const state = window as any;
      const original = state.__TAURI_INTERNALS__.invoke;
      state.__TAURI_INTERNALS__.invoke = async (command: string, args: any) => {
        if (command === "plugin:updater|check") {
          if (result === "error") throw new Error("Offline");
          return null;
        }
        return original(command, args);
      };
    }, result);
    await menuItem(page, "About Polarbear");
    await page.getByRole("button", { name: "Check for updates", exact: true }).click();
    await expect(page.getByRole("dialog").getByRole("status")).toContainText(result === "current" ? "You are up to date." : "The update could not be completed.");
    await expect(page.locator(".app-update-trigger")).toHaveCount(0);
  });
}

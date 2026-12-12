import { expect, test, type Page } from "@playwright/test";
import { nativeFixture, menuItem } from "./fixtures/native";

type UpdateOptions = {
  check?: "available" | "current" | "error" | "unconfigured";
  download?: "pause" | "reject";
  choice?: "Cancel" | "No" | "Yes";
  saveFails?: boolean;
  captionActive?: boolean;
};

async function updaterFixture(page: Page, options: UpdateOptions = {}) {
  await nativeFixture(page);
  await page.addInitScript(({ check, download, choice = "Cancel", saveFails, captionActive }) => {
    const state = window as any;
    state.isTauri = true;
    state.__updateCalls = [];
    const runtime = state.__TAURI_INTERNALS__, original = runtime.invoke;
    runtime.invoke = async (command: string, args: any) => {
      state.__updateCalls.push(command);
      if (command === "app_update_configured") return check !== "unconfigured";
      if (command === "plugin:updater|check") {
        if (check === "error") throw new Error("Offline");
        if (check === "current") return null;
        return { rid: 9876, currentVersion: "0.1.0", version: "1.2.0", body: "A signed fixture update.", rawJson: {} };
      }
      if (command === "plugin:updater|download") {
        if (download === "reject") throw new Error("Invalid package signature");
        if (download === "pause") {
          args.onEvent.onmessage({ event: "Started", data: { contentLength: 100 * 1_048_576 } });
          args.onEvent.onmessage({ event: "Progress", data: { chunkLength: 50 * 1_048_576 } });
          return new Promise((resolve) => { state.__finishDownload = () => resolve(9877); });
        }
        return 9877;
      }
      if (command === "prepare_app_update" && captionActive) {
        captionActive = false;
        throw new Error("captionActive");
      }
      if (command === "plugin:updater|install") {
        if (args.updateRid !== 9876 || args.bytesRid !== 9877) throw new Error("Unexpected package");
        return;
      }
      if (command === "open_external_url") { state.__downloadUrl = args.url; return; }
      if (command === "plugin:dialog|message") return choice;
      if (command === "plugin:dialog|save") return "/test/Saved.md";
      if (command === "write_markdown_file") {
        if (saveFails) throw new Error("Disk unavailable");
        return { revision: "saved" };
      }
      return original(command, args);
    };
  }, options);
  await page.goto("/");
  // A cold Vite transform precedes mounting. Measure the update wait from the mounted rail.
  await expect(page.locator(".activity-rail-bottom")).toBeVisible({ timeout: 20_000 });
}

const trigger = (page: Page) => page.locator(".activity-rail-bottom .app-update-trigger");
const calls = (page: Page) => page.evaluate(() => (window as any).__updateCalls as string[]);
const installSequence = ["prepare_app_update", "plugin:updater|install", "plugin:process|restart"];
const updateSequence = ["plugin:updater|check", "plugin:updater|download", ...installSequence];
const operations = async (page: Page) => (await calls(page)).filter((name) => updateSequence.includes(name));

test("startup announces a newer version at bottom left and one click downloads, installs and restarts", async ({ page }) => {
  await updaterFixture(page);
  await expect(trigger(page)).toBeVisible();
  await expect(trigger(page)).toHaveAccessibleName(/1\.2\.0/);
  await expect(trigger(page).locator(".app-update-dot")).toBeVisible();
  const box = await trigger(page).boundingBox();
  expect(box!.x).toBeLessThan(60);
  expect(box!.y).toBeGreaterThan(page.viewportSize()!.height - 120);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await operations(page)).toEqual(["plugin:updater|check"]);
  await trigger(page).click();
  await expect.poll(() => operations(page)).toEqual(updateSequence);
  expect(await calls(page)).not.toContain("open_external_url");
});

test("manual downloads in About stay ready until the user chooses Install and restart", async ({ page }) => {
  await updaterFixture(page);
  await menuItem(page, "About Polarbear");
  await page.getByRole("button", { name: "Check for updates", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("status")).toContainText("Version 1.2.0 is available.");
  await page.getByRole("button", { name: "Download update", exact: true }).click();
  await expect(page.getByRole("button", { name: "Install and restart", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(trigger(page)).toHaveAccessibleName(/Ready to restart/);
  await trigger(page).click();
  await expect(page.getByRole("button", { name: "Install and restart", exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/app-update-ready.png" });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(trigger(page)).toBeFocused();
  expect((await operations(page)).slice(-1)).toEqual(["plugin:updater|download"]);
  await trigger(page).click();
  await page.getByRole("button", { name: "Install and restart", exact: true }).click();
  await expect.poll(async () => (await operations(page)).slice(-3)).toEqual(installSequence);
});

for (const scenario of ["cancel", "save failure", "save", "discard"]) {
  test(`one-click update handles ${scenario} before crossing the native boundary`, async ({ page }) => {
    const choice = scenario === "cancel" ? "Cancel" : scenario === "discard" ? "No" : "Yes";
    await updaterFixture(page, { choice, saveFails: scenario === "save failure" });
    const editor = page.locator(".editor-workspace .cm-content").first();
    await editor.click();
    await page.keyboard.type("unsaved update test");
    await trigger(page).click();
    const installed = scenario === "save" || scenario === "discard";
    if (installed) await expect.poll(() => operations(page)).toEqual(updateSequence);
    else await expect(page.getByRole("button", { name: "Install and restart", exact: true })).toBeVisible();
    const recorded = await calls(page);
    expect(recorded).toContain("plugin:dialog|message");
    if (choice === "Yes") expect(recorded).toContain("write_markdown_file");
    if (scenario === "save") expect(recorded.indexOf("write_markdown_file")).toBeLessThan(recorded.indexOf("prepare_app_update"));
    if (!installed) {
      expect(await operations(page)).toEqual(updateSequence.slice(0, 2));
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await expect(editor).toContainText("unsaved update test");
      await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
    }
  });
}

test("manual builds offer downloads without claiming an update or contacting the updater", async ({ page }) => {
  await updaterFixture(page, { check: "unconfigured" });
  await expect.poll(() => calls(page)).toContain("app_update_configured");
  await menuItem(page, "About Polarbear");
  await expect(page.getByRole("button", { name: "Download from GitHub", exact: true })).toBeVisible();
  await expect(trigger(page)).toHaveCount(0);
  await expect(page.locator(".app-update-dot")).toHaveCount(0);
  await page.getByRole("button", { name: "Download from GitHub", exact: true }).click();
  expect(await page.evaluate(() => (window as any).__downloadUrl)).toBe("https://github.com/smartscity/polarbear/releases/latest");
  expect(await operations(page)).toEqual([]);
});

test("update notice remains accessible in a narrow Chinese workspace", async ({ page }) => {
  await updaterFixture(page, { download: "pause" });
  await page.setViewportSize({ width: 600, height: 500 });
  await page.getByRole("combobox", { name: "Language", exact: true }).selectOption("zh-CN");
  await expect(trigger(page)).toHaveAccessibleName(/1\.2\.0/);
  await page.screenshot({ path: "test-results/app-update-available-zh.png" });
  await trigger(page).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog", { name: "应用更新" })).toBeVisible();
  await expect(page.getByRole("progressbar")).toHaveAttribute("value", String(50 * 1_048_576));
  await page.screenshot({ path: "test-results/app-update-progress-zh.png" });
  const box = await page.getByRole("dialog").boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(600);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(500);
  await page.keyboard.press("Escape");
  await expect(trigger(page)).toBeFocused();
  await expect(page.locator(".app-update-ring")).toBeVisible();
});

test("dismissing and reopening progress preserves the one-click install intent and never doubles the download", async ({ page }) => {
  await updaterFixture(page, { download: "pause" });
  await trigger(page).click();
  await expect(page.getByRole("progressbar")).toHaveAttribute("value", String(50 * 1_048_576));
  await page.keyboard.press("Escape");
  await expect(page.locator(".app-update-ring")).toBeVisible();
  await trigger(page).click();
  await expect(page.getByRole("progressbar")).toHaveAttribute("value", String(50 * 1_048_576));
  expect(await operations(page)).toEqual(updateSequence.slice(0, 2));
  await page.evaluate(() => (window as any).__finishDownload());
  await expect.poll(() => operations(page)).toEqual(updateSequence);
});

test("the install guard sees edits made while the download panel is closed", async ({ page }) => {
  await updaterFixture(page, { download: "pause", choice: "Cancel" });
  await trigger(page).click();
  await expect(page.getByRole("progressbar")).toBeVisible();
  await page.keyboard.press("Escape");
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click();
  await page.keyboard.type("written during download");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
  await page.evaluate(() => (window as any).__finishDownload());
  await expect.poll(() => calls(page)).toContain("plugin:dialog|message");
  await expect(trigger(page)).toHaveAccessibleName(/Ready to restart/);
  expect(await operations(page)).toEqual(updateSequence.slice(0, 2));
  await expect(editor).toContainText("written during download");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
});

test("a rejected package leaves a visible error and never starts installation", async ({ page }) => {
  await updaterFixture(page, { download: "reject" });
  await trigger(page).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("Invalid package signature");
  expect(await operations(page)).toEqual(updateSequence.slice(0, 2));
  await page.keyboard.press("Escape");
  await expect(trigger(page)).toBeVisible();
});

for (const check of ["current", "error"] as const) {
  test(`the rail hides the download icon when the startup check result is ${check}`, async ({ page }) => {
    await updaterFixture(page, { check });
    await expect.poll(() => operations(page)).toEqual(["plugin:updater|check"]);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await menuItem(page, "About Polarbear");
    await expect(page.getByRole("dialog").getByRole("status")).toContainText(check === "current" ? "You are up to date." : "The update could not be completed.");
    await expect(trigger(page)).toHaveCount(0);
  });
}

test("install later keeps a verified package without restarting", async ({ page }) => {
  await updaterFixture(page, { download: "pause" });
  await trigger(page).click();
  await page.getByRole("button", { name: "Install later" }).click();
  await page.evaluate(() => (window as any).__finishDownload());
  await expect(page.getByRole("button", { name: "Install and restart" })).toBeVisible();
  expect(await operations(page)).toEqual(updateSequence.slice(0, 2));
});

test("opting out persists across restart and manual checks still work", async ({ page }) => {
  await updaterFixture(page, { check: "current" });
  await expect.poll(() => operations(page)).toEqual(["plugin:updater|check"]);
  await menuItem(page, "About Polarbear");
  const automatic = page.getByRole("checkbox", { name: "Automatically check GitHub for updates" });
  await automatic.click();
  await expect(automatic).not.toBeChecked();
  await page.reload();
  await menuItem(page, "About Polarbear");
  await expect(automatic).not.toBeChecked();
  await page.waitForTimeout(1300);
  expect(await operations(page)).toEqual([]);
  await page.getByRole("button", { name: "Check for updates", exact: true }).click();
  await expect.poll(() => operations(page)).toEqual(["plugin:updater|check"]);
});

test("installation waits for Live Caption to end without discarding the download", async ({ page }) => {
  await updaterFixture(page, { captionActive: true });
  await trigger(page).click();
  await expect(page.getByRole("alert")).toContainText("Stop Live Caption");
  expect(await operations(page)).toEqual(updateSequence.slice(0, 3));
  await page.getByRole("button", { name: "Install and restart" }).click();
  await expect.poll(() => operations(page)).toEqual([...updateSequence.slice(0, 3), ...installSequence]);
});

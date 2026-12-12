import { expect, test, type Page } from "@playwright/test";
import { menuItem, nativeFixture } from "./fixtures/native";

const editor = (page: Page) => page.locator(".editor-workspace .cm-content").first();
const recover = (page: Page) => page.getByRole("button", { name: "Recover a copy" });
async function ready(page: Page, count = 1) {
  await expect.poll(() => page.evaluate(() => new Promise<number>((resolve, reject) => {
    const req = indexedDB.open("polarbear.drafts");
    req.onupgradeneeded = () => req.transaction?.abort();
    req.onerror = () => req.error?.name === "AbortError" ? resolve(-1) : reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("drafts")) { db.close(); resolve(-1); return; }
      const read = db.transaction("drafts").objectStore("drafts").count();
      read.onsuccess = () => { db.close(); resolve(read.result); };
    };
  }))).toBe(count);
}

test("recovers unsaved text as a separate draft and honors explicit tab discard", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const api = (window as any).__TAURI_INTERNALS__, invoke = api.invoke;
    api.invoke = (command: string, args: unknown) => command === "plugin:dialog|message"
      ? Promise.resolve("No") : invoke(command, args);
  });
  await page.goto("/");
  await editor(page).click();
  await page.keyboard.insertText("Work in progress");
  await ready(page);
  await page.reload();
  await recover(page).click();
  await expect(editor(page)).toHaveText("Work in progress");
  await expect(page.locator(".window-tab.active .window-tab-dirty")).toHaveCount(1);
  await page.keyboard.press("ControlOrMeta+w");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(0);
  await page.reload();
  await expect(editor(page)).toBeVisible();
  await expect(recover(page)).toHaveCount(0);
});

test("keeps recovered edits separate from an externally modified original", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const w = window as any, api = w.__TAURI_INTERNALS__, invoke = api.invoke;
    w.writes = [];
    api.invoke = async (command: string, args: unknown) => {
      if (command === "load_markdown_file") return { markdownContent: "External edit", revision: "external" };
      if (command === "plugin:dialog|save") return "/copies/recovered.md";
      if (command === "write_markdown_file" || command === "save_markdown_file") {
        w.writes.push(args); return { revision: "saved" };
      }
      return invoke(command, args);
    };
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const path = "/src/features/workspace/recentDocuments.ts";
    (await import(path)).recentDocumentStore().record("/test/Original.md", 1);
  });
  await menuItem(page, /Original.md/);
  await editor(page).click();
  await page.keyboard.insertText("My unsaved edit");
  await ready(page);
  await page.reload();
  await page.getByRole("button", { name: "Compare with disk" }).click();
  await expect(page.getByRole("dialog")).toContainText("External edit");
  await recover(page).click();
  await expect(editor(page)).toContainText("My unsaved edit");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => page.evaluate(() => (window as any).writes)).toEqual([
    expect.objectContaining({ filePath: "/copies/recovered.md", markdownContent: expect.stringContaining("My unsaved edit") })]);
  await expect(page.locator(".window-tab-dirty")).toHaveCount(0);
  await page.reload();
  await expect(editor(page)).toBeVisible();
  await expect(recover(page)).toHaveCount(0);
});

test("a recovered clipboard image can be saved with the original bytes", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const w = window as any, api = w.__TAURI_INTERNALS__, invoke = api.invoke;
    api.invoke = async (command: string, args: any) => {
      if (command === "plugin:dialog|save") return "/copies/with-image.md";
      if (command === "save_image_asset") {
        w.bytes = args.imageBytes;
        return { assetRelativePath: "assets/saved.png" };
      }
      if (command === "write_markdown_file") {
        w.saved = args.markdownContent;
        return { revision: "saved" };
      }
      return invoke(command, args);
    };
  });
  await page.goto("/");
  await editor(page).click();
  const bytes = await editor(page).evaluate(element => {
    const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGPUcJP6z8DAwMDEAAUAFrYBixuiJ/sAAAAASUVORK5CYII=";
    const bytes = Uint8Array.from(atob(pixel), char => char.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], "screenshot.png", { type: "image/png" }));
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    return Array.from(bytes);
  });
  await ready(page);
  await page.reload();
  await recover(page).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".window-tab.active .window-tab-dirty")).toHaveCount(1);
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => page.evaluate(() => (window as any).saved)).toContain("./assets/saved.png");
  expect(await page.evaluate(() => (window as any).bytes)).toEqual(bytes);
  await ready(page, 0);
});

for (const choice of ["No", "Cancel"]) test("quit respects the draft decision " + choice, async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(choice => {
    const api = (window as any).__TAURI_INTERNALS__, invoke = api.invoke;
    api.invoke = async (command: string, args: unknown) =>
      command === "plugin:dialog|message" ? choice : invoke(command, args);
  }, choice);
  await page.goto("/");
  await editor(page).click();
  await page.keyboard.insertText("Unsaved text");
  await ready(page);
  await page.keyboard.press("ControlOrMeta+q");
  await expect.poll(() => page.evaluate(() => (window as any).__navigationCalls
    .some((c: any) => c.command === "quit_app"))).toBe(choice === "No");
  await ready(page, choice === "No" ? 0 : 1);
  await page.reload();
  await expect(editor(page)).toBeVisible();
  await expect(recover(page)).toHaveCount(choice === "No" ? 0 : 1);
});

test("deferred drafts survive a new session and require explicit deletion", async ({ page }) => {
  await nativeFixture(page);
  await page.goto("/");
  await editor(page).click();
  await page.keyboard.insertText("Deferred");
  await ready(page);
  await page.reload();
  await page.getByRole("button", { name: "Remind me next time" }).click();
  await editor(page).click();
  await page.keyboard.insertText("Another draft");
  await ready(page, 2);
  await page.reload();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Another draft");
  await dialog.getByRole("button", { name: "Discard" }).click();
  await ready(page, 2);
  await dialog.getByRole("button", { name: "Delete draft" }).click();
  await expect(dialog).toContainText("Deferred");
  await recover(page).click();
  await expect(editor(page)).toHaveText("Deferred");
  await ready(page);
});

test("storage errors are visible and never prevent editing or saving", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const w = window as any, api = w.__TAURI_INTERNALS__, invoke = api.invoke;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, key) {
      if (this.name === "drafts") throw new DOMException("Test storage failure", "QuotaExceededError");
      return put.call(this, value, key);
    };
    api.invoke = async (command: string, args: any) => {
      if (command === "plugin:dialog|save") return "/copies/saved.md";
      if (command === "write_markdown_file") {
        w.saved = args.markdownContent;
        return { revision: "saved" };
      }
      return invoke(command, args);
    };
  });
  await page.goto("/");
  await editor(page).click();
  await page.keyboard.insertText("Text with no storage");
  await expect(page.locator(".workspace-status")).toContainText("Local draft storage failed");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => page.evaluate(() => (window as any).saved)).toBe("Text with no storage");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(0);
});

test("recovery blocks commands on the underlying tab until the copy is ready", async ({ page }) => {
  await nativeFixture(page);
  await page.goto("/");
  await editor(page).click();
  await page.keyboard.insertText("Unfinished");
  await ready(page);
  await page.reload();
  await expect(recover(page)).toBeVisible();
  await page.keyboard.press("ControlOrMeta+s");
  await expect(recover(page)).toBeVisible();
  expect(await page.evaluate(() => (window as any).__navigationCalls.some((call: any) =>
    call.command === "plugin:dialog|save" || call.command === "write_markdown_file"))).toBe(false);
});

test("an edit during saved draft cleanup survives Save As and another restart", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const w = window as any, api = w.__TAURI_INTERNALS__, invoke = api.invoke;
    api.invoke = async (command: string, args: any) => {
      if (command === "plugin:dialog|save") return "/copies/late.md";
      if (command === "write_markdown_file") {
        w.saved = args.markdownContent;
        return { revision: "saved" };
      }
      return invoke(command, args);
    };
    const remove = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function(key) {
      if (this.name === "drafts" && w.saved && !w.cleanupStarted) {
        w.cleanupStarted = true;
        const keepOpen = () => {
          if (!w.canFinish) this.get(key).onsuccess = keepOpen;
        };
        keepOpen();
      }
      return remove.call(this, key);
    };
  });
  await page.goto("/");
  await editor(page).click();
  await page.keyboard.insertText("Earlier");
  await ready(page);
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => page.evaluate(() => (window as any).cleanupStarted)).toBe(true);
  await expect(page.locator(".window-tab.active .window-tab-dirty")).toHaveCount(1);
  await page.keyboard.insertText(" and later");
  await page.evaluate(() => { (window as any).canFinish = true; });
  await expect(page.locator(".window-tab.active")).toContainText("late.md");
  await expect(page.locator(".window-tab.active .window-tab-dirty")).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).saved)).toBe("Earlier");
  await ready(page);
  await page.reload();
  await expect(page.getByRole("dialog")).toContainText("Earlier and later");
  await recover(page).click();
  await expect(editor(page)).toHaveText("Earlier and later");
});

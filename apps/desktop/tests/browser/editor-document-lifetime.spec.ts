import { expect, test, type Page } from "@playwright/test";
import { menuItem, nativeFixture } from "./fixtures/native";

async function openPair(page: Page, source = false, contentRevision = true) {
  await nativeFixture(page);
  await page.addInitScript((revisionSupported) => {
    const w = window as any;
    const api = w.__TAURI_INTERNALS__, invoke = api.invoke;
    const disk: Record<string, string> = { "/a": "Alpha", "/b": "Beta" };
    w.__disk = disk;
    w.__saves = [];
    w.__watched = [];
    const tree = [{ id: "notes.md", name: "notes.md", itemType: "file" }];
    api.invoke = async (command: string, args: any) => {
      if (command === "list_workspace_files") return tree;
      if (command === "open_markdown_file" || command === "load_markdown_file") {
        const workspaceRoot = args.workspaceRoot ?? args.filePath.slice(0, 2);
        const markdownContent = disk[workspaceRoot];
        return { tree, workspaceRoot, relativePath: "notes.md", markdownContent, revision: "rev-" + markdownContent };
      }
      if (command === "get_markdown_file_revision") {
        const value = disk[args.workspaceRoot];
        w.__watched.push(args.workspaceRoot);
        return {
          exists: true, watchToken: revisionSupported ? "constant-metadata" : value,
          revision: args.includeRevision && revisionSupported ? "rev-" + value : undefined,
        };
      }
      if (command === "save_markdown_file") {
        w.__saves.push(args);
        disk[args.workspaceRoot] = args.markdownContent;
        return { revision: "rev-" + args.markdownContent };
      }
      if (command === "plugin:dialog|message") return "No";
      return invoke(command, args);
    };
    localStorage.setItem("polarbear.recentDocuments.v1", JSON.stringify([
      { path: "/a/notes.md", openedAt: 1 }, { path: "/b/notes.md", openedAt: 2 },
    ]));
  }, contentRevision);
  await page.goto("/");
  if (source) await menuItem(page, "Source Code Mode");
  await menuItem(page, "notes.md — /a");
  const editor = page.locator(".editor-workspace .cm-content").first();
  await expect(editor).toHaveText("Alpha");
  return editor;
}

for (const source of [false, true]) {
  test(`${source ? "source" : "live"} undo and redo stay with the original tab across workspaces and editor modes`, async ({ page }) => {
    const editor = await openPair(page, source);
    await editor.click();
    await page.keyboard.press("ControlOrMeta+ArrowRight");
    await page.keyboard.type("1");
    await expect(editor).toHaveText("Alpha1");
    await menuItem(page, "notes.md — /b");
    await expect(editor).toHaveText("Beta");
    await editor.click();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor).toHaveText("Beta");
    await expect(page.locator(".window-tab.active .window-tab-dirty")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => page.evaluate(() => (window as any).__saves.at(-1))).toMatchObject({
      workspaceRoot: "/b", relativePath: "notes.md", markdownContent: "Beta", expectedRevision: "rev-Beta",
    });
    await page.keyboard.press("ControlOrMeta+ArrowRight");
    await page.keyboard.type("2");
    await expect(editor).toHaveText("Beta2");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => page.evaluate(() => (window as any).__saves.at(-1))).toMatchObject({
      workspaceRoot: "/b", relativePath: "notes.md", markdownContent: "Beta2", expectedRevision: "rev-Beta",
    });
    const tabs = page.locator(".window-tab-title").filter({ hasText: "notes.md" });
    await tabs.first().click();
    await expect(editor).toHaveText("Alpha1");
    await menuItem(page, source ? "Live Edit Mode" : "Source Code Mode");
    await editor.click();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor).toHaveText("Alpha");
    await expect(page.locator(".window-tab.active .window-tab-dirty")).toHaveCount(0);
    await tabs.last().click();
    await expect(editor).toHaveText("Beta2");
    await editor.click();
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect(editor).toHaveText("Beta2");
    await menuItem(page, "Undo");
    await expect(editor).toHaveText("Beta");
    await menuItem(page, "Redo");
    await expect(editor).toHaveText("Beta2");
    await expect(page.locator(".window-tab.active .window-tab-dirty")).toHaveCount(0);
    await tabs.first().click();
    await editor.click();
    await page.keyboard.press("ControlOrMeta+y");
    await expect(editor).toHaveText("Alpha1");
    await page.keyboard.press("ControlOrMeta+s");
    await expect.poll(() => page.evaluate(() => (window as any).__saves.at(-1))).toMatchObject({
      workspaceRoot: "/a", relativePath: "notes.md", markdownContent: "Alpha1", expectedRevision: "rev-Alpha",
    });
    await page.locator(".window-tab.active button").last().click();
    await expect(page.locator(".window-tab-title").filter({ hasText: "notes.md" })).toHaveCount(1);
    await menuItem(page, "notes.md — /a");
    await expect(editor).toHaveText("Alpha1");
    await editor.click();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor).toHaveText("Alpha1");
    await expect(page.locator(".window-tab.active .window-tab-dirty")).toHaveCount(0);
  });
}

for (const dirty of [false, true]) {
  test(`returning to a ${dirty ? "dirty" : "clean"} tab checks disk content even if metadata is unchanged`, async ({ page }) => {
    const editor = await openPair(page);
    if (dirty) {
      await editor.click();
      await page.keyboard.insertText("draft");
    }
    await menuItem(page, "notes.md — /b");
    await expect(editor).toHaveText("Beta");
    await page.evaluate(() => { (window as any).__disk["/a"] = "Delta"; });
    await page.locator(".window-tab-title").filter({ hasText: "notes.md" }).first().click();
    if (dirty) {
      await expect(page.getByRole("button", { name: "Reload from Disk", exact: true })).toBeVisible();
      await expect(editor).toContainText("draft");
      await page.getByRole("button", { name: "Reload from Disk", exact: true }).click();
    }
    await expect(editor).toHaveText("Delta");
    await editor.click();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(editor).toHaveText("Delta");
    await expect(page.locator(".window-tab.active .window-tab-dirty")).toHaveCount(0);
  });
}

test("a host without content revisions retains the last metadata token on inactive tabs", async ({ page }) => {
  const editor = await openPair(page, false, false);
  await expect.poll(() => page.evaluate(() => (window as any).__watched)).toContain("/a");
  await menuItem(page, "notes.md — /b");
  await expect(editor).toHaveText("Beta");
  await page.evaluate(() => { (window as any).__disk["/a"] = "Delta"; });
  await page.locator(".window-tab-title").filter({ hasText: "notes.md" }).first().click();
  await expect(editor).toHaveText("Delta");
});

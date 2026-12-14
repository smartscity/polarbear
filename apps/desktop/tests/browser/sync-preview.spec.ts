import { expect, test, type Page } from "@playwright/test";
import { menuItem, nativeFixture } from "./fixtures/native";

async function prepare(page: Page) {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const w = window as any;
    const api = w.__TAURI_INTERNALS__, original = api.invoke;
    const account = { provider: "github", login: "fixture" };
    const binding = (root: string) => ({ workspaceRef: root, provider: "github", owner: "demo",
      repo: root.slice(1), branch: "main", remotePath: "/docs", manifest: {} });
    w.discarded = [];
    w.syncRequests = [];
    w.previews = [];
    api.invoke = async (command: string, args: any) => {
      if (command === "repository_discard_sync_preview") return w.discarded.push(args.planId);
      if (command === "repository_get_account") return account;
      if (command === "repository_get_workspace_binding") return binding(args.workspaceRef);
      if (command === "repository_get_sync_status") {
        const req = args.request;
        w.previews.push(req);
        return { binding: binding(req.workspaceRef), account, planId: "approved-" + w.previews.length,
          localChanges: 1, remoteChanged: true, conflicts: w.conflict ? ["draft.md"] : [],
          changes: w.conflict ? [{ path: "draft.md", action: "conflict" }] :
            [{ path: "assets/notes.pdf", action: "upload" }, { path: "old.md", action: "deleteLocal" }] };
      }
      if (command === "repository_sync_now") {
        w.syncRequests.push(args.request);
        if (w.expired) throw new Error("Sync preview changed. Review the latest changes before syncing.");
        return new Promise((resolve, reject) => {
          w.finishSync = (fail: boolean) => fail ? reject(new Error("late error A"))
            : resolve({ binding: binding("/alpha"), account, conflicts: ["alpha-conflict.md"], remoteChanged: true, changes: [], planId: null });
        });
      }
      if (command === "get_markdown_file_revision") return { exists: true, watchToken: "same", revision: "fixture" };
      return original(command, args);
    };
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const path = "/src/features/workspace/recentDocuments.ts";
    const recent = (await import(path)).recentDocumentStore();
    recent.record("/alpha/First.md", 1);
    recent.record("/beta/Second.md", 2);
  });
  await menuItem(page, /First.md/);
  await expect(page.locator(".window-tab.active")).toContainText("First.md");
}

const syncNow = (page: Page) => page.getByRole("button", { name: "Sync now", exact: true });
const confirmSync = (page: Page) => page.getByRole("dialog").getByRole("button", { name: "Sync", exact: true });

test("reviews all paths, including non-Markdown files, and never runs a cancelled plan", async ({ page }) => {
  await prepare(page);
  await syncNow(page).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("demo/alpha");
  await expect(dialog).toContainText("/alpha");
  await expect(dialog).toContainText("assets/notes.pdf");
  await expect(dialog).toContainText("Delete locally");
  await dialog.getByRole("button", { name: "Close" }).click();
  expect(await page.evaluate(() => (window as any).discarded)).toEqual(["approved-1"]);
  expect(await page.evaluate(() => (window as any).syncRequests)).toEqual([]);
});

for (const fail of [false, true]) test("rejects obsolete sync completions after switching workspaces, failure=" + fail, async ({ page }) => {
  await prepare(page);
  await syncNow(page).click();
  await confirmSync(page).click();
  await expect.poll(() => page.evaluate(() => (window as any).syncRequests.length)).toBe(1);
  await menuItem(page, /Second.md/);
  await expect(page.locator(".window-tab.active")).toContainText("Second.md");
  await page.evaluate((fail) => (window as any).finishSync(fail), fail);
  await expect(syncNow(page)).toBeEnabled();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".workspace-status")).not.toContainText(/late error A|conflict/);
  await syncNow(page).click();
  await expect(page.getByRole("dialog")).toContainText("demo/beta");
  expect(await page.evaluate(() => (window as any).syncRequests)).toEqual([
    expect.objectContaining({ workspaceRef: "/alpha", planId: "approved-1", operationId: expect.any(String) }),
  ]);
});

test("requires another explicit approval after the preview changes", async ({ page }) => {
  await prepare(page);
  await page.evaluate(() => { (window as any).expired = true; });
  await syncNow(page).click();
  await confirmSync(page).click();
  await expect.poll(() => page.evaluate(() => (window as any).previews.length)).toBe(2);
  await expect(page.getByRole("dialog")).toContainText("changed");
  expect(await page.evaluate(() => (window as any).syncRequests.length)).toBe(1);
});

test("conflicts prevent writes and allow a new read-only comparison", async ({ page }) => {
  await prepare(page);
  await page.evaluate(() => { (window as any).conflict = true; });
  await syncNow(page).click();
  await expect(page.getByRole("dialog")).toContainText("draft.md");
  await expect(confirmSync(page)).toHaveCount(0);
  await page.evaluate(() => { (window as any).conflict = false; });
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(confirmSync(page)).toBeEnabled();
  expect(await page.evaluate(() => (window as any).syncRequests)).toEqual([]);
});

test("checking status again leaves unsaved edits in memory until an explicit sync", async ({ page }) => {
  await prepare(page);
  await page.evaluate(async () => {
    const path = "/src/shared/settings/userSettings.ts";
    await (await import(path)).updateUserSettings({ keybindings: { "repository.viewSyncStatus": "Mod+Alt+Shift+S" } });
    const w = window as any, api = w.__TAURI_INTERNALS__, invoke = api.invoke;
    w.writes = 0;
    api.invoke = async (command: string, args: any) => {
      if (command === "save_markdown_file") { w.writes++; return { revision: "saved" }; }
      const result = await invoke(command, args);
      if (command === "repository_get_sync_status" && args.request.dirty) {
        result.planId = null;
        result.conflicts = ["Save current document before syncing."];
      }
      return result;
    };
  });
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click();
  await page.keyboard.type("draft still being edited");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
  await page.keyboard.press("ControlOrMeta+Alt+Shift+S");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Sync paused");
  await dialog.getByRole("button", { name: "Check again" }).click();
  const dirtyFlags = () => page.evaluate(() => (window as any).previews.map((r: any) => r.dirty));
  await expect.poll(async () => (await dirtyFlags()).length).toBe(2);
  expect(await page.evaluate(() => (window as any).writes)).toBe(0);
  expect(await dirtyFlags()).toEqual([true, true]);
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Close" }).click();
  await syncNow(page).click();
  await expect(confirmSync(page)).toBeVisible();
  expect(await dirtyFlags()).toEqual([true, true, false]);
  expect(await page.evaluate(() => (window as any).writes)).toBe(1);
  expect(await page.evaluate(() => (window as any).syncRequests)).toEqual([]);
});

test("returning to the original path does not revive its earlier operation", async ({ page }) => {
  await prepare(page);
  await syncNow(page).click();
  await confirmSync(page).click();
  await expect.poll(() => page.evaluate(() => (window as any).syncRequests.length)).toBe(1);
  await menuItem(page, /Second.md/);
  await expect(page.locator(".window-tab.active")).toContainText("Second.md");
  await page.getByRole("button", { name: "First.md", exact: true }).click();
  await expect(page.locator(".window-tab.active")).toContainText("First.md");
  await syncNow(page).click();
  await expect(confirmSync(page)).toBeVisible();
  await page.evaluate(() => (window as any).finishSync(false));
  await expect(confirmSync(page)).toBeVisible();
  await confirmSync(page).click();
  await expect.poll(() => page.evaluate(() => (window as any).syncRequests.map((req: any) => req.planId)))
    .toEqual(["approved-1", "approved-2"]);
});

test("rebinding the current folder cannot redirect a confirmation", async ({ page }) => {
  await prepare(page);
  await syncNow(page).click();
  await expect(confirmSync(page)).toBeVisible();
  await page.evaluate(() => {
    const api = (window as any).__TAURI_INTERNALS__, invoke = api.invoke;
    api.invoke = async (command: string, args: any) => {
      const result = await invoke(command, args);
      if (command === "repository_get_workspace_binding") result.branch = "new-branch";
      if (command === "repository_get_sync_status") result.binding.branch = "new-branch";
      return result;
    };
  });
  await confirmSync(page).click();
  await expect(page.getByRole("dialog")).toContainText("new-branch");
  expect(await page.evaluate(() => (window as any).syncRequests)).toEqual([]);
});

test("compares Markdown conflicts and keeps a detached remote copy without applying anything", async ({ page }) => {
  await prepare(page);
  await page.evaluate(() => {
    const w = window as any, api = w.__TAURI_INTERNALS__, invoke = api.invoke;
    w.conflict = true;
    api.invoke = async (command: string, args: any) => {
      const value = await invoke(command, args);
      if (command === "repository_get_sync_status") {
        value.planId = null;
        value.excludedPaths = ["private/once-tracked.pdf"];
        value.conflictCopies = [{ path: "draft.md", local: "Local version", remote: "Remote version" }];
      }
      return value;
    };
  });
  await syncNow(page).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/Previously synced/).click();
  await expect(dialog).toContainText("private/once-tracked.pdf");
  await dialog.getByRole("button", { name: "Compare" }).click();
  await expect(dialog).toContainText("Local version");
  await expect(dialog).toContainText("Remote version");
  await dialog.getByRole("button", { name: "Open remote copy" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".editor-workspace .cm-content").first()).toHaveText("Remote version");
  await expect(page.locator(".window-tab.active .window-tab-dirty")).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).syncRequests)).toEqual([]);
});

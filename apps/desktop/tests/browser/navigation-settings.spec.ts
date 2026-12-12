import { expect, test, type Page } from "@playwright/test";

import { nativeFixture, menuItem, recentMenuEntries } from "./fixtures/native";

async function configureShortcuts(page: Page, overrides: Record<string, string> = {}) {
  // Repository commands have no menu accelerators. A visible binding in the same settings
  // commit lets us wait for React to apply the shortcuts after the database write resolves.
  await page.evaluate(async (bindings) => {
    const path = "/src/shared/settings/userSettings.ts";
    await (await import(path)).updateUserSettings({ keybindings: { "view.resetZoom": "Mod+Alt+0", ...bindings } });
  }, overrides);
  await expect.poll(() => page.evaluate(() => {
    const menu = (window as any).__nativeMenu?.items?.find((item: any) => item.id === "view");
    return menu?.items?.find((item: any) => item.id === "view.resetZoom")?.accelerator;
  })).toBe("CmdOrCtrl+Alt+0");
}

async function reloadFixture(page: Page) {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__; const invoke = runtime.invoke;
    Object.assign(window, { __diskVersion: "initial", __reads: [] });
    runtime.invoke = (command: string, args: any) => {
      if (command === "repository_get_account") return Promise.resolve({ provider: "github", login: "fixture" });
      const binding = { provider: "github", workspaceRef: "/test", owner: "fixture", repo: "fixture", branch: "main", remotePath: "/", manifest: {} };
      if (command === "repository_get_workspace_binding") return Promise.resolve({ ...binding, workspaceRef: args.workspaceRef });
      if (command === "repository_get_sync_status") return Promise.resolve({ binding, planId: "reviewed", changes: [{ path: "Reload.md", action: "download" }], conflicts: [] });
      if (command === "repository_sync_now") return Promise.resolve({ binding, changes: [], conflicts: [] });
      if (command === "get_markdown_file_revision") {
        (window as any).__watchStarted = true;
        return Promise.resolve({ exists: true, watchToken: (window as any).__diskVersion });
      }
      if (command === "list_workspace_files") return Promise.resolve([{ id: "Reload.md", name: "Reload.md", itemType: "file" }]);
      if (command === "load_markdown_file") return new Promise((resolve, reject) => {
        (window as any).__reads.push({ resolve: () => resolve({ markdownContent: "# Stale disk response", revision: "stale" }), reject });
      });
      return invoke(command, args);
    };
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const path = "/src/features/workspace/recentDocuments.ts";
    (await import(path)).recentDocumentStore().record("/test/Reload.md", 1);
  });
  await menuItem(page, /Reload.md/);
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__watchStarted))).toBe(true);
}

test("Save As commits the new identity even when refreshing its directory fails", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__, invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => {
      if (command === "plugin:dialog|save") return Promise.resolve("/saved/Committed.md");
      if (command === "write_markdown_file") return Promise.resolve({ revision: "committed" });
      if (command === "list_workspace_files" && args.workspaceRoot === "/saved") return Promise.reject(new Error("Directory unavailable"));
      if (command === "save_markdown_file") (window as any).__subsequentSave = args;
      return invoke(command, args);
    };
  });
  await page.goto("/");
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click(); await page.keyboard.type("durable draft");
  await page.keyboard.press("ControlOrMeta+Shift+s");
  await expect(page.locator(".window-tab.active")).toContainText("Committed.md");
  await expect(page.locator(".workspace-status")).toContainText(/saved.*refresh/i);
  await editor.click(); await page.keyboard.type(" next");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => page.evaluate(() => (window as any).__subsequentSave?.expectedRevision)).toBe("committed");
});

test("cancelling a dirty tab confirmation does not discard the document", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__, invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => command === "plugin:dialog|message"
      ? Promise.resolve("Cancel") : invoke(command, args);
  });
  await page.goto("/");
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click(); await page.keyboard.type("unsaved text");
  await page.getByRole("button", { name: "Close Untitled", exact: true }).click();
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
  await expect(editor).toContainText("unsaved text");
});

for (const edit of ["earlier document", "new document"]) test(`quit preserves edits to a ${edit} while a later save is pending`, async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__, invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => {
      if (command === "plugin:dialog|message") return Promise.resolve("Yes");
      if (command === "save_markdown_file") {
        if (args.relativePath === "B.md") return new Promise((resolve) => { (window as any).__finishB = () => resolve({ revision: "saved-b" }); });
        return Promise.resolve({ revision: "saved-a" });
      }
      return invoke(command, args);
    };
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const path = "/src/features/workspace/recentDocuments.ts", { recentDocumentStore } = await import(path);
    recentDocumentStore().record("/test/A.md", 1);
    recentDocumentStore().record("/test/B.md", 2);
  });
  const editor = page.locator(".editor-workspace .cm-content").first();
  for (const name of ["A.md", "B.md"]) {
    await menuItem(page, new RegExp(name));
    await editor.click(); await page.keyboard.type(" draft");
  }
  await page.keyboard.press("ControlOrMeta+q");
  await expect.poll(() => page.evaluate(() => typeof (window as any).__finishB)).toBe("function");
  await page.keyboard.press("ControlOrMeta+q");
  if (edit === "new document") await page.keyboard.press("ControlOrMeta+n");
  else await page.locator(".window-tab-title").filter({ hasText: "A.md" }).click();
  await editor.click(); await page.keyboard.type(" latest unsaved");
  await page.evaluate(() => (window as any).__finishB());
  await expect(page.locator(".window-tab.active .window-tab-dirty")).toHaveCount(1);
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => (window as any).__navigationCalls.filter((call: any) => call.command === "quit_app"))).toEqual([]);
  expect(await page.evaluate(() => (window as any).__navigationCalls.filter((call: any) => call.command === "plugin:dialog|message").length)).toBeLessThanOrEqual(1);
});

for (const choice of ["Cancel", "No"]) test(`quit honors the explicit ${choice} choice without saving`, async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript((choice) => {
    const runtime = (window as any).__TAURI_INTERNALS__, invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => command === "plugin:dialog|message" ? Promise.resolve(choice) : invoke(command, args);
  }, choice);
  await page.goto("/");
  await page.locator(".editor-workspace .cm-content").first().click();
  await page.keyboard.type("unsaved text");
  await page.keyboard.press("ControlOrMeta+q");
  await page.waitForTimeout(100);
  expect(await page.evaluate(() => (window as any).__navigationCalls.filter((call: any) => call.command === "quit_app").length)).toBe(choice === "No" ? 1 : 0);
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
});

test("renaming keeps file-tree dirty state and image writes on the current path", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const state = window as any, runtime = state.__TAURI_INTERNALS__, invoke = runtime.invoke;
    let renamed = false;
    runtime.invoke = (command: string, args: any) => {
      if (command === "rename_entry") { renamed = true; return Promise.resolve({ oldRelativePath: "Original.md", newRelativePath: "Renamed.md" }); }
      if (command === "list_workspace_files") {
        const name = renamed ? "Renamed.md" : "Original.md";
        return Promise.resolve([{ id: name, name, itemType: "file" }]);
      }
      if (command === "save_image_asset") {
        state.__imageWrite = args;
        return Promise.resolve({ assetRelativePath: "assets/image.png", markdownInsertText: "![image](assets/image.png)", absolutePath: "/test/assets/image.png" });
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
  await page.locator('[data-tree-item-id="Original.md"]').dblclick();
  await page.locator(".rename-input").fill("Renamed.md");
  await page.locator(".rename-input").press("Enter");
  await expect(page.locator(".window-tab.active")).toContainText("Renamed.md");
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click(); await page.keyboard.type(" changed");
  await expect.soft(page.locator('[data-tree-item-id="Renamed.md"] .dirty-dot')).toBeVisible();
  await editor.evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([new Uint8Array([137, 80, 78, 71])], "image.png", { type: "image/png" }));
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  });
  await expect.poll(() => page.evaluate(() => (window as any).__imageWrite?.markdownRelativePath)).toBe("Renamed.md");
});

test("Save As completion keeps the newly selected document and workspace active", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__, invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => {
      if (command === "plugin:dialog|save") return Promise.resolve("/saved/Renamed.md");
      if (command === "write_markdown_file") return new Promise((resolve) => {
        (window as any).__finishSaveAs = () => resolve({ revision: "saved" });
      });
      return invoke(command, args);
    };
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const path = "/src/features/workspace/recentDocuments.ts", { recentDocumentStore } = await import(path);
    recentDocumentStore().record("/first/First.md", 1);
    recentDocumentStore().record("/second/Second.md", 2);
  });
  await menuItem(page, /First.md/);
  await page.keyboard.press("ControlOrMeta+Shift+s");
  await expect.poll(() => page.evaluate(() => typeof (window as any).__finishSaveAs)).toBe("function");
  await menuItem(page, /Second.md/);
  await page.evaluate(() => (window as any).__finishSaveAs());
  await expect(page.locator(".window-tab-title").filter({ hasText: "Renamed.md" })).toBeVisible();
  await expect(page.locator(".window-tab.active")).toContainText("Second.md");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => page.evaluate(() => (window as any).__navigationCalls.filter((c: any) => c.command === "save_markdown_file").at(-1)?.args.workspaceRoot)).toBe("/second");
});

test("closing after a delayed confirmation preserves tabs opened during the prompt", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__, invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => command === "plugin:dialog|message"
      ? new Promise((resolve) => { (window as any).__finishClose = () => resolve("No"); }) : invoke(command, args);
  });
  await page.goto("/");
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click(); await page.keyboard.type("original draft");
  await page.getByRole("button", { name: "Close Untitled", exact: true }).click();
  await expect.poll(() => page.evaluate(() => typeof (window as any).__finishClose)).toBe("function");
  await page.keyboard.press("ControlOrMeta+n");
  await editor.click(); await page.keyboard.type("new draft");
  await page.evaluate(() => (window as any).__finishClose());
  await expect(page.locator(".window-tab-title")).toHaveCount(1);
  await expect(page.locator(".window-tab.active")).toContainText("Untitled 2");
  await expect(editor).toContainText("new draft");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
});

test("reset cancels a queued zoom gesture and keeps the header inside the viewport", async ({ page }) => {
  await nativeFixture(page);
  await page.goto("/");
  await expect(page.locator(".app-zoom-canvas")).toBeVisible();
  await configureShortcuts(page);
  await page.evaluate(() => {
    const target = document.querySelector(".app-zoom-canvas")!;
    target.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -200, clientX: 350, clientY: 200 }));
    window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "0", code: "Digit0", ctrlKey: !navigator.platform.includes("Mac"), metaKey: navigator.platform.includes("Mac"), altKey: true }));
  });
  await page.waitForTimeout(700);
  await expect.poll(() => page.locator(".app-zoom-canvas").evaluate((el) => getComputedStyle(el).transform)).toBe("none");
  const box = await page.locator(".polarbear-root-surface").boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
});

test("delayed close preserves the workspace of a subsequently opened document", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__, invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => {
      if (command === "plugin:dialog|message") return new Promise((resolve) => { (window as any).__finishClose = () => resolve("No"); });
      if (command === "list_workspace_files") {
        const name = args.workspaceRoot === "/second" ? "Second.md" : "First.md";
        return Promise.resolve([{ id: name, name, itemType: "file" }]);
      }
      return invoke(command, args);
    };
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const path = "/src/features/workspace/recentDocuments.ts", { recentDocumentStore } = await import(path);
    recentDocumentStore().record("/first/First.md", 1);
    recentDocumentStore().record("/second/Second.md", 2);
  });
  await menuItem(page, /First.md/);
  await page.locator(".editor-workspace .cm-content").first().click();
  await page.keyboard.type("draft ");
  await page.getByRole("button", { name: "Close First.md", exact: true }).click();
  await expect.poll(() => page.evaluate(() => typeof (window as any).__finishClose)).toBe("function");
  await menuItem(page, /Second.md/);
  await expect(page.locator(".workspace-tree-shell")).toContainText("Second.md");
  await page.evaluate(() => (window as any).__finishClose());
  await expect(page.locator(".window-tab.active")).toContainText("Second.md");
  await expect(page.locator(".workspace-tree-shell")).toContainText("Second.md");
});

test("repository connection retries a secure write failure and preserves the empty repository state", async ({ page }) => {
  await reloadFixture(page);
  await page.evaluate(async () => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const invoke = runtime.invoke;
    let attempts = 0;
    runtime.invoke = (command: string, args: any) => {
      if (command === "repository_connect_provider") {
        if (++attempts === 1) return Promise.reject(JSON.stringify({ code: "repository.secretWriteFailed", message: "private diagnostic" }));
        return Promise.resolve({ provider: "github", login: "connected" });
      }
      if (command === "repository_list_repositories") return Promise.resolve([]);
      return invoke(command, args);
    };
  });
  await configureShortcuts(page, { "repository.connectGithub": "Mod+Alt+Shift+C", "repository.disconnectGithub": "Mod+Alt+Shift+D" });
  await page.keyboard.press("ControlOrMeta+Alt+Shift+D");
  await expect(page.locator(".workspace-status")).toContainText("Disconnected cloud sync");
  await page.keyboard.press("ControlOrMeta+Alt+Shift+C");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("GitHub token", { exact: true }).fill("fixture-only-token");
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(dialog.getByRole("alert")).not.toContainText("private diagnostic");
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByLabel("GitHub token", { exact: true })).toHaveValue("fixture-only-token");
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(dialog).toContainText("No repositories are visible to this token");
  await expect(dialog).toContainText("connected");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".editor-workspace .cm-content").first()).toContainText("Opened document");
});

test("repository status failure stays visible and can be retried without changing the document", async ({ page }) => {
  await reloadFixture(page);
  await page.evaluate(async () => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => command === "repository_get_sync_status"
      ? Promise.reject(new Error("Fixture status unavailable")) : invoke(command, args);
  });
  await configureShortcuts(page, { "repository.viewSyncStatus": "Mod+Alt+Shift+S" });
  await page.keyboard.press("ControlOrMeta+Alt+Shift+S");
  await expect(page.getByRole("dialog")).toContainText("Fixture status unavailable");
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
  await page.keyboard.press("ControlOrMeta+Alt+Shift+S");
  await expect(page.getByRole("dialog")).toContainText("Fixture status unavailable");
  await expect(page.locator(".editor-workspace .cm-content").first()).toContainText("Opened document");
});

test("a repository status response cannot reopen an obsolete workspace dialog", async ({ page }) => {
  await reloadFixture(page);
  await page.evaluate(async () => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => command === "repository_get_sync_status"
      ? new Promise((resolve) => { (window as any).__finishStatus = () => resolve({ localChanges: 0, remoteChanged: false, conflicts: [] }); })
      : invoke(command, args);
    const path = "/src/shared/settings/userSettings.ts";
    await (await import(path)).updateUserSettings({ keybindings: { "repository.viewSyncStatus": "Mod+Alt+Shift+S" } });
    const recent = "/src/features/workspace/recentDocuments.ts";
    (await import(recent)).recentDocumentStore().record("/other/Other.md", 2);
  });
  await page.keyboard.press("ControlOrMeta+Alt+Shift+S");
  await expect.poll(() => page.evaluate(() => typeof (window as any).__finishStatus)).toBe("function");
  await menuItem(page, /Other.md/);
  await expect(page.locator(".window-tab-title").filter({ hasText: "Other.md" })).toHaveCount(1);
  await page.evaluate(() => (window as any).__finishStatus());
  await expect(page.getByRole("button", { name: "Sync now", exact: true })).toBeEnabled();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".workspace-status")).toContainText("Other.md");
});

test("native link failure keeps the document and reports a localized error without browser fallback", async ({ page }) => {
  await reloadFixture(page);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.evaluate(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const invoke = runtime.invoke;
    Object.assign(window, { isTauri: true, __externalDialogs: [], __browserOpens: 0 });
    window.open = () => { (window as any).__browserOpens++; return null; };
    runtime.invoke = (command: string, args: any) => {
      if (command === "open_external_url") return Promise.reject("private launcher diagnostic");
      if (command === "plugin:dialog|message") {
        (window as any).__externalDialogs.push(args);
        return Promise.resolve();
      }
      return invoke(command, args);
    };
  });
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click(); await page.keyboard.type("unsaved link test ");
  const original = page.url();
  await page.locator(".designer-credit").click();
  await expect.poll(() => page.evaluate(() => (window as any).__externalDialogs.length)).toBe(1);
  expect(await page.evaluate(() => JSON.stringify((window as any).__externalDialogs))).toContain("The link could not be opened");
  const zoomSetup = () => page.evaluate(() => (window as any).__navigationCalls.filter((call: any) =>
    call.command === "set_app_zoom" || (call.command === "plugin:event|listen" && call.args.event === "polarbear-native-pinch")));
  const zoomSetupBeforeLanguageChange = await zoomSetup();
  await page.locator(".status-language-select").selectOption("zh-CN");
  await page.locator(".designer-credit").click();
  await expect.poll(() => page.evaluate(() => (window as any).__externalDialogs.length)).toBe(2);
  expect(await page.evaluate(() => JSON.stringify((window as any).__externalDialogs))).toContain("无法打开链接");
  expect(await page.evaluate(() => (window as any).__browserOpens)).toBe(0);
  expect(page.url()).toBe(original);
  await expect(editor).toContainText("unsaved link test");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
  expect(await zoomSetup()).toEqual(zoomSetupBeforeLanguageChange);
  expect(errors).toEqual([]);
});

test("a blocked browser link never replaces the editor page", async ({ page }) => {
  await reloadFixture(page);
  await page.evaluate(() => {
    Object.assign(window, { isTauri: false, __browserOpens: 0 });
    window.open = () => { (window as any).__browserOpens++; return null; };
  });
  const original = page.url();
  await page.locator(".designer-credit").click();
  await expect.poll(() => page.evaluate(() => (window as any).__browserOpens)).toBe(1);
  expect(page.url()).toBe(original);
  await expect(page.locator(".window-tab-title").filter({ hasText: "Reload.md" })).toHaveCount(1);
});

test("failed credential deletion retains the disconnect command and a successful retry clears it", async ({ page }) => {
  await reloadFixture(page);
  await page.evaluate(async () => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const invoke = runtime.invoke;
    Object.assign(window, { __disconnects: 0 });
    runtime.invoke = (command: string, args: any) => {
      if (command === "repository_disconnect_provider") {
        if (++(window as any).__disconnects === 1) return Promise.reject(JSON.stringify({
          code: "repository.secretDeletionFailed", message: "private native details",
        }));
        return Promise.resolve();
      }
      return invoke(command, args);
    };
    const path = "/src/shared/settings/userSettings.ts";
    await (await import(path)).updateUserSettings({ keybindings: { "repository.disconnectGithub": "Mod+Alt+Shift+D" } });
  });
  await page.locator(".editor-workspace .cm-content").first().click();
  await page.keyboard.press("ControlOrMeta+Alt+Shift+D");
  await expect(page.locator(".workspace-status")).toContainText("Some saved credentials could not be removed");
  await expect(page.locator(".workspace-status")).not.toContainText("Disconnected cloud sync");
  await expect(page.locator(".workspace-status")).not.toContainText("private native details");
  await page.keyboard.press("ControlOrMeta+Alt+Shift+D");
  await expect(page.locator(".workspace-status")).toContainText("Disconnected cloud sync");
  expect(await page.evaluate(() => (window as any).__disconnects)).toBe(2);
});

test("reloaded application can finish pending cleanup without an authenticated account", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => {
      if (command === "repository_get_account") {
        return localStorage.getItem("fixture.cleaned") ? Promise.resolve(null) : Promise.reject(JSON.stringify({
          code: "repository.secretDeletionFailed", message: "private native details",
        }));
      }
      if (command === "repository_disconnect_provider") {
        localStorage.setItem("fixture.cleaned", "true");
        return Promise.resolve();
      }
      return invoke(command, args);
    };
  });
  await page.goto("/");
  await expect(page.locator(".workspace-status")).toContainText("Some saved credentials could not be removed");
  await page.evaluate(async () => {
    const path = "/src/shared/settings/userSettings.ts";
    await (await import(path)).updateUserSettings({ keybindings: { "repository.disconnectGithub": "Mod+Alt+Shift+D" } });
  });
  await page.reload();
  await expect(page.locator(".workspace-status")).toContainText("Some saved credentials could not be removed");
  await page.keyboard.press("ControlOrMeta+Alt+Shift+D");
  await expect(page.locator(".workspace-status")).toContainText("Disconnected cloud sync");
  expect(await page.evaluate(() => localStorage.getItem("fixture.cleaned"))).toBe("true");
  await page.reload();
  await expect(page.locator(".editor-workspace .cm-content").first()).toBeVisible();
  await expect(page.locator(".workspace-status")).toHaveCount(0);
});

test("preserves typing during an external reload and offers an explicit conflict choice", async ({ page }) => {
  await reloadFixture(page);
  await page.evaluate(() => { (window as any).__diskVersion = "changed"; });
  await expect.poll(() => page.evaluate(() => (window as any).__reads.length)).toBe(1);
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click(); await page.keyboard.type("new unsaved words ");
  await page.evaluate(() => (window as any).__reads[0].resolve());
  await expect(editor).toContainText("new unsaved words");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Reload from Disk", exact: true })).toBeVisible();
});

async function pendingKnowledgeSource(page: Page) {
  await reloadFixture(page);
  await page.evaluate(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => {
      if (command === "memory_admin_request") {
        if (args.method === "system.hello") return Promise.resolve({
          apiVersion: "1.0", capabilities: ["projects.status", "memories.list", "memories.get",
            "projects.context", "sources.register", "sources.resolve", "knowledge.capture", "knowledge.search", "knowledge.review"],
        });
        if (args.method === "knowledge.search") return Promise.resolve({
          items: [{ card: { id: "source", revision: 1, answer: "Document source", appliesWhen: "Reading", reason: "Evidence" }, decision: "REUSABLE", reasonCodes: [] }],
          reviewNotices: [], excludedCounts: {}, partial: false,
        });
        if (args.method === "sources.resolve") return Promise.resolve({
          decision: "REUSABLE", source: { relativePath: "Reload.md" },
          observedSection: { locator: { startLine: 1, endLine: 1 }, excerpt: "# Stale disk response" },
        });
      }
      return invoke(command, args);
    };
  });
  await page.locator(".activity-rail button").nth(1).click();
  await page.getByRole("button", { name: "Knowledge", exact: true }).click();
  await page.getByRole("textbox", { name: "Related question" }).fill("source");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("button", { name: "Open source", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__reads.length)).toBe(1);
  await page.locator(".activity-rail button").first().click();
}

test("preserves typing while Memory opens the source of an already open document", async ({ page }) => {
  await pendingKnowledgeSource(page);
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click(); await page.keyboard.type("new source edits ");
  await page.evaluate(() => (window as any).__reads[0].resolve());
  await expect(page.getByRole("button", { name: "Reload from Disk", exact: true })).toBeVisible();
  await expect(editor).toContainText("new source edits");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
});

test("does not reopen a closed document when a Memory source read finishes", async ({ page }) => {
  await pendingKnowledgeSource(page);
  await page.getByRole("button", { name: "Close Reload.md", exact: true }).click();
  await page.evaluate(() => (window as any).__reads[0].resolve());
  await expect(page.locator(".workspace-status")).toContainText("Closed");
  await expect(page.locator(".window-tab-title").filter({ hasText: "Reload.md" })).toHaveCount(0);
});

test("refreshes and selects an unchanged Memory source document", async ({ page }) => {
  await pendingKnowledgeSource(page);
  await page.evaluate(() => (window as any).__reads[0].resolve());
  await expect(page.locator(".editor-workspace .cm-content").first()).toContainText("Stale disk response");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toContain("Stale disk response");
});

test("does not apply an old disk read to a closed and reopened document", async ({ page }) => {
  await reloadFixture(page);
  await page.evaluate(() => { (window as any).__diskVersion = "changed"; });
  await expect.poll(() => page.evaluate(() => (window as any).__reads.length)).toBe(1);
  await page.getByRole("button", { name: "Close Reload.md", exact: true }).click();
  await menuItem(page, /Reload.md/);
  await page.evaluate(() => (window as any).__reads[0].resolve());
  await expect(page.locator(".workspace-status")).not.toContainText("Reloaded");
  await expect(page.locator(".editor-workspace .cm-content").first()).toContainText("Opened document");
});

test("cancels a pending explicit reload when the user chooses to keep editing", async ({ page }) => {
  await reloadFixture(page);
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click(); await page.keyboard.type("keep these words ");
  await page.evaluate(() => { (window as any).__diskVersion = "changed"; });
  await page.getByRole("button", { name: "Reload from Disk", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__reads.length)).toBe(1);
  await page.getByRole("button", { name: "Keep Editing", exact: true }).click();
  await page.evaluate(() => (window as any).__reads[0].resolve());
  await expect(editor).toContainText("keep these words");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
});

test("preserves edits made while synchronization reloads a clean document", async ({ page }) => {
  await reloadFixture(page);
  const editor = page.locator(".editor-workspace .cm-content").first();
  await page.getByRole("button", { name: "Sync now", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Sync", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__reads.length)).toBe(1);
  await editor.click(); await page.keyboard.type("typed during reload ");
  await page.evaluate(() => (window as any).__reads[0].resolve());
  await expect(page.locator(".repository-operation-toast")).toHaveCount(0);
  await expect(editor).toContainText("typed during reload");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Reload from Disk", exact: true })).toBeVisible();
  await expect(page.locator(".workspace-status")).toContainText("local edits were kept");
});

test("reloads an accepted dirty snapshot and clears only its dirty marker", async ({ page }) => {
  await reloadFixture(page);
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click(); await page.keyboard.type("discard this snapshot ");
  await page.evaluate(() => { (window as any).__diskVersion = "changed"; });
  await page.getByRole("button", { name: "Reload from Disk", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__reads.length)).toBe(1);
  await page.evaluate(() => (window as any).__reads[0].resolve());
  await expect(page.getByRole("button", { name: "Reload from Disk", exact: true })).toHaveCount(0);
  await expect(editor).toContainText("Stale disk response");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(0);
  await expect(page.locator(".workspace-status")).toContainText("Reloaded Reload.md");
});

test("reports sync reload failures without declaring success or changing the buffer", async ({ page }) => {
  await reloadFixture(page);
  await page.getByRole("button", { name: "Sync now", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Sync", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__reads.length)).toBe(1);
  await page.evaluate(() => (window as any).__reads[0].reject(new Error("Disk read denied")));
  await expect(page.locator(".workspace-status")).toContainText("Disk read denied");
  await expect(page.locator(".repository-operation-toast")).toHaveCount(0);
  await expect(page.locator(".editor-workspace .cm-content").first()).toContainText("Opened document");
});

test("ignores read errors from a closed document", async ({ page }) => {
  await reloadFixture(page);
  await page.evaluate(() => { (window as any).__diskVersion = "changed"; });
  await expect.poll(() => page.evaluate(() => (window as any).__reads.length)).toBe(1);
  await page.getByRole("button", { name: "Close Reload.md", exact: true }).click();
  await page.evaluate(() => (window as any).__reads[0].reject(new Error("Obsolete error")));
  await expect(page.locator(".workspace-status")).toContainText("Closed");
  await expect(page.locator(".workspace-status")).not.toContainText("Obsolete error");
});

test("retains edits made while a document save is pending", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => {
      if (command === "save_markdown_file") return new Promise((resolve) => {
        (window as any).__saveCount = ((window as any).__saveCount ?? 0) + 1;
        (window as any).__pendingSave = { args, resolve: () => resolve({ revision: "saved-first" }) };
      });
      return invoke(command, args);
    };
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const path = "/src/features/workspace/recentDocuments.ts";
    (await import(path)).recentDocumentStore().record("/test/Save.md", 1);
  });
  await menuItem(page, /Save.md/);
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click(); await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" first edit");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => page.evaluate(() => !!(window as any).__pendingSave)).toBe(true);
  await page.keyboard.press("ControlOrMeta+s");
  expect(await page.evaluate(() => (window as any).__saveCount)).toBe(1);
  await page.keyboard.type(" newer unsaved edit");
  await page.evaluate(() => (window as any).__pendingSave.resolve());
  await expect(page.locator(".workspace-status")).toContainText(/Saved|saved/);
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
  await expect(editor).toContainText("newer unsaved edit");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => page.evaluate(() => (window as any).__pendingSave.args.expectedRevision)).toBe("saved-first");
  await page.evaluate(() => (window as any).__pendingSave.resolve());
  await expect(page.locator(".window-tab-dirty")).toHaveCount(0);
});

test("preserves newer text and its dirty state when Save As replaces the document identity", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__; const invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => {
      if (command === "plugin:dialog|save") return Promise.resolve("/test/Renamed.md");
      if (command === "write_markdown_file") return new Promise((resolve) => {
        (window as any).__pendingSaveAs = () => resolve({ revision: "saved-as" });
      });
      return invoke(command, args);
    };
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const path = "/src/features/workspace/recentDocuments.ts";
    (await import(path)).recentDocumentStore().record("/test/Original.md", 1);
  });
  await menuItem(page, /Original.md/);
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click(); await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" before save as");
  await page.keyboard.press("ControlOrMeta+Shift+s");
  await expect.poll(() => page.evaluate(() => !!(window as any).__pendingSaveAs)).toBe(true);
  await page.keyboard.type(" after save as");
  await page.evaluate(() => (window as any).__pendingSaveAs());
  await expect(page.locator(".window-tab-title").filter({ hasText: "Renamed.md" })).toBeVisible();
  await expect(editor).toContainText("after save as");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
});

test("keeps the document open and dirty when saving before close is denied", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__; const invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => {
      if (command === "plugin:dialog|message") return Promise.resolve("Yes");
      if (command === "save_markdown_file") return Promise.reject({ code: "workspace.permissionDenied", message: "EACCES" });
      return invoke(command, args);
    };
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const path = "/src/features/workspace/recentDocuments.ts";
    (await import(path)).recentDocumentStore().record("/test/Private.md", 1);
  });
  await menuItem(page, /Private.md/);
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click(); await page.keyboard.type("pending text ");
  await page.getByRole("button", { name: "Close Private.md", exact: true }).click();
  await expect(page.locator(".workspace-status")).toContainText("not writable");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
  await expect(editor).toContainText("pending text");
});

test("acknowledges a local save with a sync warning and reuses its revision", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__; const invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => {
      if (command === "save_markdown_file") {
        (window as any).__lastSave = args;
        return Promise.resolve({ revision: "locally-committed", warning: "workspace.syncQueueUnavailable" });
      }
      return invoke(command, args);
    };
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const path = "/src/features/workspace/recentDocuments.ts";
    (await import(path)).recentDocumentStore().record("/test/Local.md", 1);
  });
  await menuItem(page, /Local.md/);
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click(); await page.keyboard.type("first edit ");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(0);
  await expect(page.locator(".workspace-status")).toContainText("sync queue");
  await page.keyboard.type("second edit "); await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => page.evaluate(() => (window as any).__lastSave.expectedRevision)).toBe("locally-committed");
  await expect(editor).toContainText("second edit");
});

test("does not start a second save or synchronize while a document save is pending", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__; const invoke = runtime.invoke;
    Object.assign(window, { __saveCount: 0, __remoteSyncCount: 0 });
    runtime.invoke = (command: string, args: any) => {
      if (command === "repository_get_account") return Promise.resolve({ provider: "github", login: "fixture" });
      if (command === "repository_get_workspace_binding") return Promise.resolve({ workspaceRef: args.workspaceRef, provider: "github", owner: "fixture", repo: "fixture", branch: "main", manifest: {} });
      if (command === "repository_sync_now") { (window as any).__remoteSyncCount++; return Promise.resolve({ conflicts: [] }); }
      if (command === "save_markdown_file") {
        (window as any).__saveCount++;
        return new Promise((resolve) => { (window as any).__finishSave = () => resolve({ revision: "saved" }); });
      }
      return invoke(command, args);
    };
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const path = "/src/features/workspace/recentDocuments.ts";
    (await import(path)).recentDocumentStore().record("/test/Sync.md", 1);
  });
  await menuItem(page, /Sync.md/);
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click(); await page.keyboard.type("pending sync edit ");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => page.evaluate(() => (window as any).__saveCount)).toBe(1);
  await page.keyboard.press("ControlOrMeta+Alt+s");
  await expect(page.locator(".workspace-status")).toContainText("Sync paused");
  expect(await page.evaluate(() => (window as any).__saveCount)).toBe(1);
  expect(await page.evaluate(() => (window as any).__remoteSyncCount)).toBe(0);
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
  await page.evaluate(() => (window as any).__finishSave());
  await expect(page.locator(".window-tab-dirty")).toHaveCount(0);
});

test("retains the current document when a file-tree read fails", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__; const invoke = runtime.invoke;
    runtime.invoke = async (command: string, args: any) => {
      if (command === "open_markdown_file") {
        const result = await invoke(command, args);
        result.tree.push({ id: "Unavailable.md", name: "Unavailable.md", itemType: "file" });
        return result;
      }
      if (command === "load_markdown_file") throw new Error("Read permission denied");
      if (command === "list_workspace_files") return [
        { id: "Working.md", name: "Working.md", itemType: "file" },
        { id: "Unavailable.md", name: "Unavailable.md", itemType: "file" },
      ];
      return invoke(command, args);
    };
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const path = "/src/features/workspace/recentDocuments.ts";
    (await import(path)).recentDocumentStore().record("/test/Working.md", 1);
  });
  await menuItem(page, /Working.md/);
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click(); await page.keyboard.type("important unsaved text ");
  await page.locator('[data-tree-item-id="Unavailable.md"]').click();
  await expect(page.locator(".workspace-status")).toContainText("Read permission denied");
  await expect(editor).toContainText("important unsaved text");
  await expect(page.locator(".window-tab-title").filter({ hasText: "Unavailable.md" })).toHaveCount(0);
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
});

test("ignores an old recent-file completion after a new tab is created", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__; const invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => {
      if (command === "open_markdown_file" && args.filePath.endsWith("Slow.md")) {
        return new Promise((resolve) => { (window as any).__finishOpen = async () => resolve(await invoke(command, args)); });
      }
      return invoke(command, args);
    };
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const path = "/src/features/workspace/recentDocuments.ts";
    const store = (await import(path)).recentDocumentStore();
    store.record("/test/Slow.md", 1);
  });
  await menuItem(page, /Slow.md/);
  await expect.poll(() => page.evaluate(() => !!(window as any).__finishOpen)).toBe(true);
  await page.getByRole("button", { name: "New tab", exact: true }).click();
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click(); await page.keyboard.type("newer document text ");
  await page.evaluate(() => (window as any).__finishOpen());
  await expect(editor).toContainText("newer document text");
  await expect(page.locator(".window-tab-title").filter({ hasText: "Slow.md" })).toHaveCount(0);
  await expect(page.locator(".workspace-status")).not.toContainText("Cannot open");
});

test("does not discard unsaved text when opening another workspace", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__; const invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => {
      if (command === "plugin:dialog|open") return Promise.resolve("/next-workspace");
      return invoke(command, args);
    };
  });
  await page.goto("/");
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click(); await page.keyboard.type("unsaved workspace draft");
  await page.locator('.workspace-empty, .workspace-tree-shell').first().click({ button: "right" });
  await page.getByRole("button", { name: "OPEN A FOLDER", exact: true }).click();
  await expect(page.locator(".workspace-status")).toContainText("Save or close");
  await expect(editor).toContainText("unsaved workspace draft");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(1);
});

test("opens Workspace on launch and reload even after visiting Context", async ({ page }) => {
  await nativeFixture(page); await page.goto("/");
  await expect(page.locator(".activity-rail button").first()).toHaveAttribute("aria-pressed", "true", { timeout: 15000 });
  await expect(page.locator(".app-shell")).toBeVisible();
  await page.locator(".activity-rail button").nth(1).click();
  await expect(page.locator(".context-workspace")).toBeVisible();
  await page.reload();
  await expect(page.locator(".activity-rail button").first()).toHaveAttribute("aria-pressed", "true");
});

test("reopens recent documents through the native menu and retains unavailable entries until clear", async ({ page }) => {
  await nativeFixture(page); await page.goto("/");
  await page.evaluate(async () => {
    const path = "/src/features/workspace/recentDocuments.ts";
    const { recentDocumentStore } = await import(path);
    recentDocumentStore().record("/test/Article.md", 1);
    recentDocumentStore().record("/test/missing.md", 2);
  });
  await menuItem(page, /Article.md/);
  await expect(page.locator(".editor-workspace")).toContainText("Opened document");
  await expect.poll(async () => (await recentMenuEntries(page))[0]?.text).toBe("Article.md");
  await page.reload();
  await expect.poll(async () => (await recentMenuEntries(page)).filter((item) => /^file\.recent\.[01]\./.test(item.id)).length).toBe(2);
  await menuItem(page, /missing.md/);
  await expect(page.locator(".workspace-status")).toContainText("File not found");
  await page.screenshot({ path: "test-results/workspace-operation-feedback.png" });
  await expect.poll(async () => (await recentMenuEntries(page)).some((item) => item.text === "missing.md")).toBe(true);
  await menuItem(page, "Clear Recent");
  await page.reload();
  await expect.poll(async () => (await recentMenuEntries(page)).map((item) => [item.text, item.enabled])).toEqual([["No Recent Files", false], ["Clear Recent", false]]);
});

test("keeps Context edits across refresh and persists confirmed settings across remount and reload", async ({ page }) => {
  await nativeFixture(page); await page.goto("/tests/browser/navigation.html");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const save = page.getByRole("button", { name: "Save settings" });
  await expect(save).toBeDisabled();
  const custom = page.getByRole("radio", { name: "Custom", exact: true });
  await expect(custom).toBeEnabled();
  await custom.check();
  await page.getByRole("spinbutton", { name: /Custom/ }).fill("3456");
  await page.getByRole("combobox", { name: "Capture mode" }).selectOption("off");
  await page.getByRole("button", { name: "Refresh Context", exact: true }).click();
  await expect(save).toBeEnabled();
  await expect(page.getByRole("spinbutton", { name: /Custom/ })).toHaveValue("3456");
  await save.click(); await expect(save).toBeDisabled();
  await page.getByRole("button", { name: "Switch surface" }).click();
  await page.getByRole("button", { name: "Switch surface" }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(custom).toBeChecked();
  await expect(page.getByRole("combobox", { name: "Capture mode" })).toHaveValue("off");
  await page.reload(); await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("spinbutton", { name: /Custom/ })).toHaveValue("3456");
});

test("keeps settings aligned, persisted and synchronized with caption state in both themes", async ({ page }) => {
  await nativeFixture(page); await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  const translation = dialog.getByRole("switch", { name: "Selection translation" });
  await translation.click();
  await expect(translation).not.toBeChecked();
  const source = dialog.getByRole("combobox", { name: "Audio source" });
  await expect(source).toBeEnabled(); await source.selectOption("microphone");
  const caption = dialog.getByRole("switch", { name: "Enable Live Caption" });
  await caption.check(); await expect(source).toBeDisabled();
  await caption.uncheck(); await expect(source).toBeEnabled();
  await dialog.getByRole("button", { name: "Caption history", exact: true }).click();
  await expect(caption).not.toBeChecked();
  await page.keyboard.press("Escape"); await page.reload();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(translation).not.toBeChecked(); await expect(source).toHaveValue("microphone");
  await expect(caption).not.toBeChecked();
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate(async (theme) => { const path = "/src/features/theme/themeTokens.ts"; (await import(path)).applyThemeTokens(theme); }, theme);
    for (const width of [1024, 390, 320]) {
      await page.setViewportSize({ width, height: 760 });
      const box = await dialog.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeInViewport();
      await page.screenshot({ path: `test-results/settings-${theme}-${width}.png` });
    }
  }
  await page.evaluate(async () => { const path = "/src/shared/settings/userSettings.ts"; await (await import(path)).updateUserSettings({ language: "zh-CN" }); });
  const localized = page.getByRole("dialog", { name: "设置", exact: true });
  await expect(localized.getByRole("switch", { name: "开启实时字幕" })).toBeVisible();
  expect(await localized.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: "test-results/settings-zh-narrow.png" });
});

test("does not replace system preferences on startup and receives changes from another window", async ({ page, context }) => {
  await nativeFixture(page);
  // Seed the old installation before the one-time transactional import runs.
  await page.addInitScript(() => {
    localStorage.setItem("polarbear.settings", JSON.stringify({ version: 3, theme: "system", language: "system", selectionTranslation: false }));
    localStorage.setItem("polarbear.theme", "dark"); localStorage.setItem("polarbear-language", "zh-CN");
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const translation = page.getByRole("switch", { name: "Selection translation" });
  await expect(translation).not.toBeChecked();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("polarbear.settings")!).theme)).toBe("system");
  const other = await context.newPage();
  await nativeFixture(other); await other.goto("/");
  await other.evaluate(async () => {
    const path = "/src/shared/settings/userSettings.ts";
    await (await import(path)).updateUserSettings({ selectionTranslation: true });
  });
  await expect(translation).toBeChecked();
  await other.close();
});

test("blocks default Context writes when saved configuration cannot be read", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => {
      if (args?.method === "system.hello") return Promise.resolve({ apiVersion: "1.0", capabilities: ["projects.status", "memories.list", "memories.get"] });
      return invoke(command, args);
    };
  });
  await page.goto("/tests/browser/navigation.html");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Project settings are not available");
  await expect(page.getByRole("button", { name: "Save settings" })).toBeDisabled();
  await expect(page.getByRole("radio", { name: "Custom", exact: true })).toBeDisabled();
});

test("retains Context drafts after a rejected save and does not report persistence", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__; const invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => {
      if (args?.method === "projects.config_update") return Promise.reject(new Error("Configuration write failed"));
      return invoke(command, args);
    };
  });
  await page.goto("/tests/browser/navigation.html");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("combobox", { name: "Capture mode" }).selectOption("off");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("alert")).toContainText("Configuration write failed");
  await expect(page.getByRole("combobox", { name: "Capture mode" })).toHaveValue("off");
  await expect(page.getByRole("button", { name: "Save settings" })).toBeEnabled();
  expect(await page.evaluate(() => localStorage.getItem("fixture.context"))).toBeNull();
});

test("rejects an older refresh response after a newer Context save", async ({ page }) => {
  await nativeFixture(page); await page.goto("/tests/browser/navigation.html?probe");
  await expect(page.locator("output")).toContainText('"captureMode":"manual"');
  await page.evaluate(async () => {
    const session = (window as any).__contextSession;
    const refresh = session.refresh();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await session.updateConfig({ ...session.config, captureMode: "off" });
    await refresh;
  });
  await expect(page.locator("output")).toContainText('"captureMode":"off"');
  await page.reload();
  await expect(page.locator("output")).toContainText('"captureMode":"off"');
});

test("discards a pending Context save when switching to another workspace", async ({ page }) => {
  await nativeFixture(page); await page.goto("/tests/browser/navigation.html?probe");
  await expect(page.locator("output")).toContainText('"captureMode":"manual"');
  await page.evaluate(() => {
    const w = window as any;
    const invoke = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = (command: string, args: any) => args?.method === "projects.config_update"
      ? new Promise((resolve) => { w.__finishSave = () => resolve(args.params); }) : invoke(command, args);
    w.__pendingSave = w.__contextSession.updateConfig({ ...w.__contextSession.config, captureMode: "off" });
    w.__selectWorkspace("/test/other");
  });
  await expect(page.locator("output")).toContainText('"loading":false');
  await page.evaluate(async () => { const w = window as any; w.__finishSave(); await w.__pendingSave; });
  await expect(page.locator("output")).toContainText('"captureMode":"manual"');
  await expect(page.locator("output")).toContainText('"mutating":false');
});

test("keeps Context busy until every current operation finishes", async ({ page }) => {
  await nativeFixture(page); await page.goto("/tests/browser/navigation.html?probe");
  await expect(page.locator("output")).toContainText('"captureMode":"manual"');
  await page.evaluate(() => {
    const w = window as any; const invoke = w.__TAURI_INTERNALS__.invoke;
    w.__finishes = [];
    w.__TAURI_INTERNALS__.invoke = (command: string, args: any) => args?.method === "memories.history"
      ? new Promise((resolve) => w.__finishes.push(() => resolve({ items: [] }))) : invoke(command, args);
    w.__first = w.__contextSession.loadMemoryHistory("a");
    w.__second = w.__contextSession.loadMemoryHistory("b");
  });
  await expect(page.locator("output")).toContainText('"mutating":true');
  await page.evaluate(async () => { const w = window as any; w.__finishes[0](); await w.__first; });
  await expect(page.locator("output")).toContainText('"mutating":true');
  await page.evaluate(async () => { const w = window as any; w.__finishes[1](); await w.__second; });
  await expect(page.locator("output")).toContainText('"mutating":false');
});

test("does not carry an unsaved Context draft into a different workspace", async ({ page }) => {
  await nativeFixture(page); await page.goto("/tests/browser/navigation.html");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("combobox", { name: "Capture mode" }).selectOption("off");
  await expect(page.getByRole("button", { name: "Save settings" })).toBeEnabled();
  await page.getByRole("button", { name: "Switch workspace", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Capture mode" })).toBeEnabled();
  await expect(page.getByRole("combobox", { name: "Capture mode" })).toHaveValue("manual");
  await expect(page.getByRole("button", { name: "Save settings" })).toBeDisabled();
});

for (const targetRoot of ["/saved", "/other"]) test(`Save As preserves a late opened dirty target in ${targetRoot}`, async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const runtime = (window as any).__TAURI_INTERNALS__, invoke = runtime.invoke;
    runtime.invoke = (command: string, args: any) => {
      if (command === "plugin:dialog|save") return Promise.resolve("/saved/Target.md");
      if (command === "write_markdown_file") return new Promise((resolve) => {
        (window as any).__finishSaveAs = () => resolve({ revision: "source-saved" });
      });
      return invoke(command, args);
    };
  });
  await page.goto("/");
  await page.evaluate(async (root) => {
    const path = "/src/features/workspace/recentDocuments.ts";
    (await import(path)).recentDocumentStore().record(`${root}/Source.md`, 1);
  }, targetRoot);
  await menuItem(page, /Source.md/);
  const editor = page.locator(".editor-workspace .cm-content").first();
  await editor.click(); await page.keyboard.type("source buffer");
  await page.keyboard.press("ControlOrMeta+Shift+s");
  await expect.poll(() => page.evaluate(() => typeof (window as any).__finishSaveAs)).toBe("function");
  await page.evaluate(async (root) => {
    const path = "/src/features/workspace/recentDocuments.ts";
    (await import(path)).recentDocumentStore().record(`${root}/Target.md`, 1);
  }, targetRoot);
  await menuItem(page, /Target.md/);
  await editor.click(); await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" target unsaved edit");
  await page.evaluate(() => (window as any).__finishSaveAs());
  await expect(editor).toContainText("target unsaved edit");
  await expect(page.locator(".window-tab.active .window-tab-dirty")).toHaveCount(1);
  await expect(page.locator(".window-tab-title").filter({ hasText: "Target.md" })).toHaveCount(2);
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => page.evaluate(() => (window as any).__navigationCalls.filter((c: any) => c.command === "save_markdown_file").at(-1)?.args.workspaceRoot)).toBe(targetRoot);
  const saved = await page.evaluate(() => (window as any).__navigationCalls.filter((c: any) => c.command === "save_markdown_file").at(-1)?.args);
  expect(saved.markdownContent).toContain("target unsaved edit");
  expect(saved.expectedRevision).not.toBe("source-saved");
});

for (const reopen of [false, true]) test(`Save As completion preserves target registration after closing (reopen: ${reopen})`, async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const state = window as any, runtime = state.__TAURI_INTERNALS__, invoke = runtime.invoke;
    state.__writes = 0;
    runtime.invoke = (command: string, args: any) => {
      if (command === "plugin:dialog|save") return Promise.resolve("/saved/Target.md");
      if (command === "write_markdown_file") { state.__writes++; return new Promise((resolve) => { state.__finishSaveAs = () => resolve({ revision: "saved" }); }); }
      return invoke(command, args);
    };
  });
  await page.goto("/tests/browser/navigation.html?documents");
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__documents))).toBe(true);
  const openSavedFile = async (name: string) => {
    await page.evaluate((path) => (window as any).__documents.openMarkdownPath(path), "/saved/" + name);
    await expect.poll(() => page.evaluate(() => (window as any).__documents.activeRelativePath)).toBe(name);
    return page.evaluate(() => (window as any).__documents.activeFileId);
  };
  const source = await openSavedFile("Source.md");
  await page.evaluate(() => { void (window as any).__documents.saveActiveFileAs(); });
  await expect.poll(() => page.evaluate(() => typeof (window as any).__finishSaveAs)).toBe("function");
  await page.evaluate(async (id) => { const s=(window as any).__documents; await s.closeTab(id); await s.saveActiveFileAs(); }, source);
  expect(await page.evaluate(() => (window as any).__writes)).toBe(1);
  expect(await page.evaluate((id) => (window as any).__documents.openFileIds.includes(id), source)).toBe(true);
  const target = await openSavedFile("Target.md");
  await page.evaluate((id) => (window as any).__documents.closeTab(id), target);
  await expect.poll(() => page.evaluate((id) => (window as any).__documents.openFileIds.includes(id), target)).toBe(false);
  if (reopen) {
    await openSavedFile("Target.md");
    await page.evaluate(() => (window as any).__documents.updateActiveDocument("reopened unsaved buffer"));
    await expect.poll(() => page.evaluate(() => (window as any).__documents.markdownContent)).toBe("reopened unsaved buffer");
  }
  await page.evaluate(() => (window as any).__finishSaveAs());
  await expect.poll(() => page.evaluate((id) => (window as any).__documents.openFileIds.includes(id), source)).toBe(false);
  const state = await page.evaluate(() => { const s=(window as any).__documents; return { ids:s.openFileIds, docs:s.documents, revisions:s.documentRevisions, dirty:[...s.dirtyFileIds] }; });
  expect(new Set(state.ids).size).toBe(state.ids.length);
  if (reopen) { expect(Object.values(state.docs)).toContain("reopened unsaved buffer"); expect(state.dirty.length).toBe(1); }
  expect(Object.values(state.revisions)).toContain("saved");
});

test("accepted uploads with pending remote confirmation remain visible and retryable", async ({ page }) => {
  await reloadFixture(page);
  await page.evaluate(() => {
    const runtime=(window as any).__TAURI_INTERNALS__, invoke=runtime.invoke;
    runtime.invoke=(command:string,args:any) => {
      const binding = { provider: "gitlab", workspaceRef: "/test", owner: "fixture", repo: "fixture", branch: "main", remotePath: "/", manifest: {}, hasSynced: true, lastSyncCommitSha: null };
      if (command === "repository_get_workspace_binding") return Promise.resolve(binding);
      if (command === "repository_get_sync_status") return Promise.resolve({ binding, conflicts: [], changes: [{ path: "Reload.md", action: "upload" }], planId: "gitlab" });
      if (command === "repository_sync_now") return Promise.resolve({ conflicts: [], changes: [], planId: null, localChanges: 0, remoteChanged: true, account: { provider: "gitlab", login: "fixture" }, binding });
      if (command === "load_markdown_file") return Promise.resolve({ markdownContent: "# Opened document\n\nContent.", revision: "fixture" });
      return invoke(command,args);
    };
  });
  await page.getByRole("button", { name: "Sync now", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Sync", exact: true }).click();
  await expect(page.locator(".workspace-status")).toContainText("Sync again to check");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sync now", exact: true }).last()).toBeEnabled();
});

test("Save As and a target open completed in one task allocate distinct identities", async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const state=window as any, runtime=state.__TAURI_INTERNALS__, invoke=runtime.invoke;
    runtime.invoke=(command:string,args:any) => {
      if(command === "plugin:dialog|save") return Promise.resolve("/saved/Target.md");
      if(command === "write_markdown_file") return new Promise(resolve=>{state.__finishSaveAs=()=>resolve({revision:"source-saved"});});
      return invoke(command,args);
    };
  });
  await page.goto("/tests/browser/navigation.html?documents");
  await expect.poll(()=>page.evaluate(()=>Boolean((window as any).__documents))).toBe(true);
  await page.evaluate(()=>(window as any).__documents.openMarkdownPath("/saved/Source.md"));
  await page.evaluate(()=>{void (window as any).__documents.saveActiveFileAs();});
  await expect.poll(()=>page.evaluate(()=>typeof (window as any).__finishSaveAs)).toBe("function");
  await page.evaluate(async()=>{
    await (window as any).__documents.openMarkdownPath("/saved/Target.md");
    (window as any).__finishSaveAs();
  });
  await expect.poll(()=>page.evaluate(()=>{
    const s=(window as any).__documents;
    return s.openFileIds.filter((id:string)=>s.documentRelativePaths[id]==="Target.md").length;
  })).toBe(2);
  const ids=await page.evaluate(()=>(window as any).__documents.openFileIds as string[]);
  expect(new Set(ids).size).toBe(ids.length);
});

for (const saveAs of [false, true]) test(`an edit batched with the save receipt stays dirty (Save As: ${saveAs})`, async ({ page }) => {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const state=window as any, runtime=state.__TAURI_INTERNALS__, invoke=runtime.invoke;
    runtime.invoke=(command:string,args:any) => {
      if(command === "plugin:dialog|save") return Promise.resolve("/saved/Target.md");
      if(["write_markdown_file","save_markdown_file"].includes(command)) return new Promise(resolve=>{state.__finishSave=()=>resolve({revision:"saved-snapshot"});});
      return invoke(command,args);
    };
  });
  await page.goto("/tests/browser/navigation.html?documents");
  await expect.poll(()=>page.evaluate(()=>Boolean((window as any).__documents))).toBe(true);
  await page.evaluate(()=>(window as any).__documents.openMarkdownPath("/saved/Source.md"));
  await page.evaluate(()=>(window as any).__documents.updateActiveDocument("saved snapshot"));
  await page.evaluate((saveAs)=>{const s=(window as any).__documents; void (saveAs?s.saveActiveFileAs():s.saveActiveFile());},saveAs);
  await expect.poll(()=>page.evaluate(()=>typeof (window as any).__finishSave)).toBe("function");
  await page.evaluate(()=>{(window as any).__documents.updateActiveDocument("late unsaved edit");(window as any).__finishSave();});
  await expect.poll(()=>page.evaluate(()=>Object.values((window as any).__documents.documentRevisions).includes("saved-snapshot"))).toBe(true);
  const snapshot=await page.evaluate(()=>{const s=(window as any).__documents;return {content:s.documents[s.activeFileId],dirty:s.dirtyFileIds.has(s.activeFileId)};});
  expect(snapshot).toEqual({content:"late unsaved edit",dirty:true});
});

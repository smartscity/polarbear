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

async function beginImageCopy(page: Page) {
  await page.evaluate(() => {
    const w = window as any;
    const api = w.__TAURI_INTERNALS__, invoke = api.invoke;
    api.invoke = (command: string, args: any) => {
      if (command === "plugin:dialog|open") return Promise.resolve("/incoming/chart.png");
      if (command === "copy_image_asset") {
        w.__copyTarget = args;
        return new Promise((resolve) => {
          w.__finishCopy = () => resolve({
            assetRelativePath: "assets/chart.png", markdownInsertText: "![chart](assets/chart.png)",
          });
        });
      }
      return invoke(command, args);
    };
  });
  await menuItem(page, "Insert Image...");
  await expect.poll(() => page.evaluate(() => (window as any).__copyTarget)).toMatchObject({
    workspaceRoot: "/a", markdownRelativePath: "notes.md", sourcePath: "/incoming/chart.png",
  });
}

async function finishWithoutLink(page: Page, unchangedText: string) {
  await page.evaluate(() => (window as any).__finishCopy());
  await expect(page.locator(".workspace-status")).toContainText("assets/chart.png");
  await expect(page.locator(".editor-workspace .cm-content").first()).toHaveText(unchangedText);
  await expect(page.locator(".workspace-status")).toContainText(
    "Image saved to assets/chart.png. The document changed before its link could be inserted.",
  );
}

test("a delayed image copy cannot insert the first tab's link in another workspace", async ({ page }) => {
  const editor = await openPair(page, true);
  await beginImageCopy(page);
  await menuItem(page, "notes.md — /b");
  await expect(editor).toHaveText("Beta");
  await finishWithoutLink(page, "Beta");
  await expect(page.locator(".window-tab-dirty")).toHaveCount(0);
  await menuItem(page, "Save");
  await expect.poll(() => page.evaluate(() => (window as any).__saves)).toMatchObject([
    { workspaceRoot: "/b", relativePath: "notes.md", markdownContent: "Beta", expectedRevision: "rev-Beta" },
  ]);

  // A fresh insertion in B must still work after rejecting A's completion.
  await editor.click();
  await page.keyboard.press("ControlOrMeta+ArrowRight");
  await menuItem(page, "Insert Image...");
  await expect.poll(() => page.evaluate(() => (window as any).__copyTarget.workspaceRoot)).toBe("/b");
  await page.evaluate(() => (window as any).__finishCopy());
  await expect(editor).toHaveText("Beta![chart](assets/chart.png)");
  await expect(page.locator(".window-tab.active .window-tab-dirty")).toHaveCount(1);
});

for (const change of ["selection", "text"] as const) {
  test(`a delayed image copy preserves new ${change} in the same document`, async ({ page }) => {
    const editor = await openPair(page, true);
    await editor.click();
    await page.keyboard.press("ControlOrMeta+ArrowRight");
    await beginImageCopy(page);
    if (change === "selection") {
      await page.keyboard.press("Shift+ArrowLeft");
      await page.keyboard.press("Shift+ArrowLeft");
      await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("ha");
    } else {
      // Restore the original caret offset to isolate the document version check.
      await page.keyboard.insertText("!");
      await page.keyboard.press("ArrowLeft");
      await expect(editor).toHaveText("Alpha!");
    }
    await finishWithoutLink(page, change === "selection" ? "Alpha" : "Alpha!");
    await expect(page.locator(".window-tab.active .window-tab-dirty")).toHaveCount(change === "selection" ? 0 : 1);
    if (change === "selection") {
      await page.keyboard.insertText("HA");
      await expect(editor).toHaveText("AlpHA");
    }
  });
}

test("a single image drop keeps both links in order in the saved Markdown", async ({ page }) => {
  const editor = await openPair(page, true);
  await editor.click();
  await page.keyboard.press("ControlOrMeta+ArrowRight");
  await page.locator(".editor-pane").evaluate((pane) => {
    const api = (window as any).__TAURI_INTERNALS__, invoke = api.invoke;
    api.invoke = (command: string, args: any) => {
      if (command !== "copy_image_asset") return invoke(command, args);
      const name = args.sourcePath.split("/").pop();
      const assetRelativePath = "assets/" + name;
      const asset = { assetRelativePath, markdownInsertText: "![" + name + "](" + assetRelativePath + ")" };
      if (name === "first.png") return new Promise((resolve) => {
        (window as any).__finishFirstCopy = () => resolve(asset);
      });
      return Promise.resolve(asset);
    };
    const dataTransfer = new DataTransfer();
    for (const name of ["first.png", "second.png"]) {
      dataTransfer.items.add(new File(["fixture"], name, { type: "image/png" }));
    }
    for (const file of Array.from(dataTransfer.files)) {
      Object.defineProperty(file, "path", { value: "/incoming/" + file.name });
    }
    pane.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
  });
  // A fast second copy must not overtake a pending first image.
  await page.evaluate(() => (window as any).__finishFirstCopy());
  await expect(editor).toContainText("![first.png](assets/first.png)");
  await expect(editor).toContainText("![second.png](assets/second.png)");
  await menuItem(page, "Save");
  await expect.poll(() => page.evaluate(() => (window as any).__disk["/a"])).toBe(
    "Alpha![first.png](assets/first.png)\n![second.png](assets/second.png)\n",
  );
});

test("menu formatting and save follow each same-named tab's own selection", async ({ page }) => {
  const editor = await openPair(page, true);
  await editor.click();
  await page.keyboard.press("ControlOrMeta+ArrowRight");
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  await menuItem(page, "notes.md — /b");
  await expect(editor).toHaveText("Beta");
  await menuItem(page, "Select All");
  const tabs = page.locator(".window-tab-title").filter({ hasText: "notes.md" });
  await tabs.first().click();
  await expect(editor).toHaveText("Alpha");
  await menuItem(page, "Bold");
  await expect(editor).toHaveText("Alp**ha**");
  await expect(editor).toBeFocused();
  await menuItem(page, "Save");
  await expect.poll(() => page.evaluate(() => (window as any).__disk["/a"])).toBe("Alp**ha**");
  await tabs.last().click();
  await expect(editor).toHaveText("Beta");
  await menuItem(page, "Italic");
  await expect(editor).toHaveText("*Beta*");
  await menuItem(page, "Save");
  await expect.poll(() => page.evaluate(() => (window as any).__saves)).toMatchObject([
    { workspaceRoot: "/a", relativePath: "notes.md", markdownContent: "Alp**ha**", expectedRevision: "rev-Alpha" },
    { workspaceRoot: "/b", relativePath: "notes.md", markdownContent: "*Beta*", expectedRevision: "rev-Beta" },
  ]);
});

async function recordSourceCopies(page: Page) {
  await page.evaluate(() => {
    const copies: string[] = [];
    Object.assign(window, { __copies: copies });
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (value: string) => { copies.push(value); },
    } });
  });
  return () => page.evaluate(() => (window as Window & typeof globalThis & { __copies: string[] }).__copies);
}

test("copy immediately after a format command reads the selection from the same editor state", async ({ page }) => {
  const editor = await openPair(page, true);
  const copies = await recordSourceCopies(page);
  await editor.click();
  await page.keyboard.press("ControlOrMeta+ArrowRight");
  await page.keyboard.press("Shift+ArrowLeft");
  await menuItem(page, "Bold", "Copy Markdown Source");
  await expect(editor).toHaveText("Alph**a**");
  expect(await copies()).toEqual(["a"]);
});

test("Copy Markdown Source follows the editor selection, the whole preview, then the restored selection", async ({ page }) => {
  const editor = await openPair(page, true);
  const copies = await recordSourceCopies(page);
  await editor.click();
  await page.keyboard.press("ControlOrMeta+ArrowRight");
  await page.keyboard.press("Shift+ArrowLeft");
  await menuItem(page, "Bold");
  await expect(editor).toHaveText("Alph**a**");
  await menuItem(page, "Copy Markdown Source");
  await menuItem(page, "Preview Mode");
  await expect(editor).toHaveCount(0);
  await expect(page.locator(".markdown-preview-surface strong")).toHaveText("a");
  await menuItem(page, "Copy Markdown Source");
  await menuItem(page, "Split Mode");
  await expect(editor).toHaveText("Alph**a**");
  await menuItem(page, "Copy Markdown Source");
  expect(await copies()).toEqual(["a", "Alph**a**", "a"]);
  await menuItem(page, "Undo");
  await expect(editor).toHaveText("Alpha");
  await expect(page.locator(".window-tab.active .window-tab-dirty")).toHaveCount(0);
});

test("a zoomed pointer and shift-click select the visible glyphs for editing and undo", async ({ page }) => {
  const editor = await openPair(page, true);
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("First line\nSecond line\nEdit middle here\nFinal line");
  const line = editor.locator(".cm-line").filter({ hasText: "Edit middle here" });
  await line.hover();
  await menuItem(page, "Zoom In");
  await menuItem(page, "Zoom In");
  await expect.poll(() => page.locator(".app-zoom-canvas").evaluate((node) =>
    new DOMMatrix(getComputedStyle(node).transform).a)).toBeCloseTo(1.2);
  const [prefix, start, end] = await line.evaluate((node) => {
    const text = node.firstChild!;
    return [0, 5, 11].map((offset) => {
      const range = document.createRange();
      range.setStart(text, offset);
      range.setEnd(text, offset + 1);
      const box = range.getBoundingClientRect();
      return { x: box.left + box.width * 0.2, y: box.top + box.height / 2 };
    });
  });
  // A backwards selection must keep the original anchor when extended a second time.
  await page.mouse.click(end.x, end.y);
  await page.keyboard.down("Shift");
  await page.mouse.click(start.x, start.y);
  await expect(editor).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("middle");
  await page.mouse.click(prefix.x, prefix.y);
  await page.keyboard.up("Shift");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("Edit middle");
  await page.keyboard.insertText("THIS");
  await expect(editor).toContainText("THIS here");
  await menuItem(page, "Actual Size");
  await expect(page.locator(".app-zoom-canvas")).toHaveCSS("transform", "none");
  await menuItem(page, "Undo");
  await expect(line).toBeVisible();
  await menuItem(page, "Save");
  await expect.poll(() => page.evaluate(() => (window as any).__disk["/a"])).toBe(
    "First line\nSecond line\nEdit middle here\nFinal line",
  );
});

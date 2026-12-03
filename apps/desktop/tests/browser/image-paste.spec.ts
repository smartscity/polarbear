import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { menuItem, nativeFixture } from "./fixtures/native";

const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGPUcJP6z8DAwMDEAAUAFrYBixuiJ/sAAAAASUVORK5CYII=";

async function openEditor(page: Page, mode: "source" | "live") {
  await nativeFixture(page);
  await page.addInitScript(() => {
    const state = window as any;
    const runtime = state.__TAURI_INTERNALS__;
    const invoke = runtime.invoke;
    state.__pastedImages = [];
    runtime.invoke = (command: string, args: unknown) => {
      if (command !== "save_image_asset") return invoke(command, args);
      state.__pastedImages.push(args);
      const path = `assets/paste-${state.__pastedImages.length}.png`;
      return Promise.resolve({
        assetRelativePath: path,
        absolutePath: `/test/${path}`,
        markdownInsertText: `![screenshot](${path})`,
      });
    };
  });

  await page.goto("/");
  await page.evaluate(async () => {
    const path = "/src/features/workspace/recentDocuments.ts";
    (await import(path)).recentDocumentStore().record("/test/Clipboard.md", 1);
  });
  await menuItem(page, /Clipboard\.md/);
  await menuItem(page, mode === "source" ? "Source Code Mode" : "Live Edit Mode");
  const editor = page.locator(`[data-editor-document-mode="${mode}"] .cm-content`);
  await editor.click();
  await editor.press("ControlOrMeta+End");
  return editor;
}

for (const mode of ["source", "live"] as const) {
  test(`pastes clipboard images and ordinary text in the ${mode} editor`, async ({ page }) => {
    const editor = await openEditor(page, mode);
    for (const [index, format] of (["items", "files-only"] as const).entries()) {
      const handled = await editor.evaluate((element, { format, pixel }) => {
        const bytes = Uint8Array.from(atob(pixel), (char) => char.charCodeAt(0));
        const data = new DataTransfer();
        data.setData("text/plain", "screenshot fallback text");
        data.items.add(new File([bytes], "screenshot.png", { type: "image/png" }));
        const items = data.items;
        if (format === "files-only") {
          Object.defineProperty(data, "items", { value: new DataTransfer().items });
        } else {
          Object.defineProperty(data, "files", { value: new DataTransfer().files });
        }
        const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
        element.dispatchEvent(event);
        // Some WebViews revoke access to clipboard items as soon as dispatch returns.
        items.clear();
        return event.defaultPrevented;
      }, { format, pixel });
      expect(handled).toBe(true);
      await expect(page.locator(".workspace-status")).toContainText(`assets/paste-${index + 1}.png`);
    }

    await editor.evaluate((element) => {
      const data = new DataTransfer();
      data.setData("text/plain", "ordinary clipboard text");
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });

    await editor.evaluate((element) => {
      const data = new DataTransfer();
      data.setData("text/plain", "text from an unreadable screenshot");
      data.setData("image/png", "unreadable");
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await expect(page.locator(".workspace-status")).toContainText("Could not paste this image");

    if (mode === "live") await menuItem(page, "Source Code Mode");
    const source = page.locator('[data-editor-document-mode="source"] .cm-content');
    await expect(source).toContainText("![screenshot](assets/paste-1.png)");
    await expect(source).toContainText("![screenshot](assets/paste-2.png)");
    await expect(source).toContainText("ordinary clipboard text");
    await expect(source).toContainText("text from an unreadable screenshot");
    await expect(source).not.toContainText("screenshot fallback text");
    const writes = await page.evaluate(() => (window as any).__pastedImages);
    expect(writes).toHaveLength(2);
    for (const write of writes) {
      expect(write).toMatchObject({
        workspaceRoot: "/test",
        markdownRelativePath: "Clipboard.md",
        imageBytes: [...Buffer.from(pixel, "base64")],
        extension: "png",
      });
    }
  });

  test(`inserts the system clipboard PNG with the paste shortcut in the ${mode} editor`, async ({ page, context, browserName }) => {
    test.skip(browserName !== "chromium", "This test uses Chromium's clipboard permission grant.");
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const editor = await openEditor(page, mode);
    const clipboardBytes = await page.evaluate(async (pixel) => {
      const bytes = Uint8Array.from(atob(pixel), (char) => char.charCodeAt(0));
      await navigator.clipboard.write([new ClipboardItem({ "image/png": new Blob([bytes], { type: "image/png" }) })]);
      const [item] = await navigator.clipboard.read();
      const published = await item.getType("image/png");
      document.addEventListener("paste", event => {
        (window as any).__trustedImagePaste = event.isTrusted;
      }, { capture: true, once: true });
      return [...new Uint8Array(await published.arrayBuffer())];
    }, pixel);
    await editor.press("ControlOrMeta+v");
    await expect(page.locator(".workspace-status")).toContainText("assets/paste-1.png");
    expect(await page.evaluate(() => (window as any).__trustedImagePaste)).toBe(true);
    expect(await page.evaluate(() => (window as any).__pastedImages)).toEqual([
      expect.objectContaining({ extension: "png", imageBytes: clipboardBytes, markdownRelativePath: "Clipboard.md" }),
    ]);
    if (mode === "live") await menuItem(page, "Source Code Mode");
    await expect(page.locator('[data-editor-document-mode="source"] .cm-content')).toContainText("![screenshot](assets/paste-1.png)");
  });
}

test("saves a BMP-only screenshot as a PNG asset", async ({ page }) => {
  const editor = await openEditor(page, "source");
  await editor.evaluate((element) => {
    // A single RGB pixel in the 24-bit BMP format used by desktop clipboard tools.
    const bmp = "Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAADEDgAAxA4AAAAAAAAAAAAAQRl4AA==";
    const bytes = Uint8Array.from(atob(bmp), (char) => char.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], "screenshot.bmp", { type: "image/bmp" }));
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(editor).toContainText("![screenshot](assets/paste-1.png)");
  const [write] = await page.evaluate(() => (window as any).__pastedImages);
  expect(write.extension).toBe("png");
  expect(write.imageBytes.slice(0, 8)).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
});

test("keeps a screenshot in a new document through cancellation, tab changes, first save and reopening", async ({ page, context, browserName }, testInfo) => {
  test.skip(browserName !== "chromium", "This test uses Chromium's clipboard permission grant.");
  const target = testInfo.outputPath("chosen-folder", "Meeting.md");
  const folder = dirname(target);
  await mkdir(folder, { recursive: true });

  // The browser exercises the desktop IPC contract against files in this test's output directory.
  let saveDialogs = 0;
  const tree = [{ id: basename(target), name: basename(target), itemType: "file" }];
  await page.exposeFunction("draftFileCommand", async (command: string, args: any) => {
    switch (command) {
      case "plugin:dialog|save": return ++saveDialogs === 1 ? null : target;
      case "plugin:dialog|open": return target;
      case "save_image_asset": {
        expect(args.workspaceRoot).toBe(folder);
        expect(args.markdownRelativePath).toBe(basename(target));
        const name = args.fileName || `image.${args.extension}`;
        const assetRelativePath = `assets/${name}`;
        await mkdir(join(folder, "assets"), { recursive: true });
        const absolutePath = join(folder, assetRelativePath);
        await writeFile(absolutePath, Buffer.from(args.imageBytes));
        return { assetRelativePath, markdownInsertText: `![image](./${assetRelativePath})` };
      }
      case "write_markdown_file":
        expect(args.filePath).toBe(target);
        await writeFile(target, args.markdownContent);
        return { revision: "saved" };
      case "list_workspace_files": return tree;
      case "open_markdown_file":
        expect(args.filePath).toBe(target);
        return { workspaceRoot: folder, relativePath: basename(target), markdownContent: await readFile(target, "utf8"), revision: "saved", tree };
      case "resolve_markdown_asset": {
        const { workspaceRef, markdownRelativePath, assetSrc } = args.request;
        expect(workspaceRef).toBe(folder);
        expect(markdownRelativePath).toBe(basename(target));
        const data = await readFile(join(folder, assetSrc));
        return { exists: true, mimeType: "image/png", assetUrl: `data:image/png;base64,${data.toString("base64")}` };
      }
      default: throw new Error(`Unexpected file command ${command}`);
    }
  });
  await nativeFixture(page);
  await page.addInitScript(() => {
    const w = window as any;
    const runtime = w.__TAURI_INTERNALS__;
    const invoke = runtime.invoke;
    const fileCommands = new Set(["plugin:dialog|save", "plugin:dialog|open", "save_image_asset", "write_markdown_file",
      "list_workspace_files", "open_markdown_file", "resolve_markdown_asset"]);
    runtime.invoke = (command: string, args: unknown) => fileCommands.has(command)
      ? w.draftFileCommand(command, args) : invoke(command, args);
  });

  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await menuItem(page, "New File");
  await expect(page.locator(".window-tab.active")).toContainText("Untitled 2");
  await menuItem(page, "Live Edit Mode");
  const editor = page.locator('[data-editor-document-mode="live"] .cm-content');
  const image = editor.locator("figure.cm-typora-image-preview img");
  await editor.click();
  const clipboardPng = await page.evaluate(async (pixel) => {
    const bytes = Uint8Array.from(atob(pixel), (char) => char.charCodeAt(0));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": new Blob([bytes], { type: "image/png" }) })]);
    const [item] = await navigator.clipboard.read();
    return [...new Uint8Array(await (await item.getType("image/png")).arrayBuffer())];
  }, pixel);
  await editor.press("ControlOrMeta+v");
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(2);
  expect(await readdir(folder)).toEqual([]);
  await editor.press("ControlOrMeta+s");
  await expect(page.locator(".workspace-status")).toContainText("Save cancelled");
  await expect(image).toBeVisible();
  expect(await readdir(folder)).toEqual([]);

  await page.locator('.window-tab[title="Untitled"] .window-tab-title').click();
  await expect(image).toHaveCount(0);
  await page.locator('.window-tab[title="Untitled 2"] .window-tab-title').click();
  await expect(image).toBeVisible();
  await editor.press("ControlOrMeta+s");
  await expect(page.locator(".window-tab.active")).toContainText("Meeting.md");
  const markdown = await readFile(target, "utf8");
  const match = markdown.match(/!\[[^\]]*\]\((\.\/assets\/[^)]+\.png)\)/);
  expect(match).toBeTruthy();
  expect(markdown).not.toMatch(/(?:blob:|polarbear-draft-image:|data:image)/);
  expect([...await readFile(join(folder, match![1]))]).toEqual(clipboardPng);

  await page.reload();
  await menuItem(page, "Open...");
  await expect(page.locator(".window-tab.active")).toContainText("Meeting.md");
  await menuItem(page, "Live Edit Mode");
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(2);
  await image.click();
  await expect(editor).toContainText(match![1]);
});

import { afterEach, expect, it, vi } from "vitest";
import { registerDraftImage, releaseDraftImages } from "../editor/draftImages";
import { saveImageAsset } from "./tauriWorkspaceAdapter";
import { prepareDraftImages, withoutDraftImagesForTitle } from "./saveDraftImages";

vi.mock("./tauriWorkspaceAdapter", () => ({ saveImageAsset: vi.fn() }));

afterEach(() => {
  releaseDraftImages("draft");
  vi.mocked(saveImageAsset).mockReset();
});

it("materializes image destinations without rewriting Markdown examples, alt text or titles", async () => {
  const source = registerDraftImage("draft", { extension: "png", blob: new Blob(["pixels"]) });
  const link = `![annotated](<${source}> "title")`;
  const example = [`A literal ${source}`, "`" + link + "`", "```md", link, "```"].join("\n");
  const original = link + "\n\n" + example;
  const saved = '![annotated](<./assets/picture.png> "title")\n\n' + example;
  vi.mocked(saveImageAsset).mockResolvedValue({ assetRelativePath: "notes/assets/picture.png", markdownInsertText: "![image](./assets/picture.png)" });

  const replace = await prepareDraftImages(original, "/test", "notes/Draft.md");
  expect(replace(original)).toBe(saved);
  expect(replace("a later edit\n" + original)).toBe("a later edit\n" + saved);
  expect(withoutDraftImagesForTitle(original)).toBe("\n\n" + example);

  const retry = await prepareDraftImages(original, "/test", "notes/Draft.md");
  expect(retry(original)).toBe(saved);
  expect(saveImageAsset).toHaveBeenCalledTimes(1);
});

it("allows a literal example but rejects an image that cannot be restored from the draft", async () => {
  const missing = "![image](polarbear-draft-image:4ffea2e4-d238-4e03-9de7-016dd73b6a54)";
  const literal = "```md\n" + missing + "\n```";
  const replace = await prepareDraftImages(literal, "/test", "Draft.md");
  expect(replace(literal)).toBe(literal);
  await expect(prepareDraftImages(missing, "/test", "Draft.md")).rejects.toThrow();
  expect(saveImageAsset).not.toHaveBeenCalled();
});

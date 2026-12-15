import { describe, expect, it } from "vitest";
import {
  deriveDefaultMarkdownFileName,
  displayNameForDocumentId,
  findOpenDocumentIdForWorkspaceFile,
  makeWorkspaceDocumentId,
} from "./documentIdentity";

describe("workspace document identity", () => {
  it("keeps document IDs unique across workspaces", () => {
    const documentId = makeWorkspaceDocumentId({
      currentDocumentIds: new Set(["/workspace-b::README.md"]),
      currentWorkspaceRoot: "/workspace-a",
      relativePath: "README.md",
      workspaceRoot: "/workspace-b",
    });
    expect(documentId).toBe("/workspace-b::README.md#2");
  });

  it("finds an already-open workspace document by root and relative path", () => {
    expect(findOpenDocumentIdForWorkspaceFile(
      ["tab-a", "tab-b"],
      { "tab-a": "/one", "tab-b": "/two" },
      { "tab-a": "README.md", "tab-b": "README.md" },
      "/two",
      "README.md",
    )).toBe("tab-b");
  });

  it("receives the localized untitled label from the UI boundary", () => {
    expect(displayNameForDocumentId("", [], {}, {}, "未命名")).toBe("未命名");
    expect(deriveDefaultMarkdownFileName("", "", "未命名")).toBe("未命名.md");
  });
});

import { describe, expect, it } from "vitest";
import { extractDocumentStructure } from "./documentModel";

describe("documentModel", () => {
  it("extracts heading levels and source positions", () => {
    expect(extractDocumentStructure("# One\ntext\n## Two")).toEqual([
      { id: "heading-0-0", label: "One", level: 1, position: 0 },
      { id: "heading-2-11", label: "Two", level: 2, position: 11 },
    ]);
  });
});

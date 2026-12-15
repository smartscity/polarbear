import { describe, expect, it } from "vitest";
import { canDiscardEdits, planTabClose, projectSavedBuffer } from "./documentTransitions";

describe("save acknowledgements", () => {
  const materialize = (text: string) => text.replace("draft:one", "assets/one.png");

  it("compares with the materialized snapshot while preserving edits made during the write", () => {
    const saved = "assets/one.png";
    expect(projectSavedBuffer(saved, "draft:one", materialize)).toEqual({
      content: saved, savedContent: saved, dirty: false,
    });
    expect(projectSavedBuffer(saved, "draft:one + draft:two", materialize)).toEqual({
      content: "assets/one.png + draft:two", savedContent: saved, dirty: true,
    });
    expect(projectSavedBuffer(saved, "", materialize)).toMatchObject({ content: "", dirty: true });
  });
});

describe("closing tabs", () => {
  it("selects the next tab after Save As and the previous tab when closing the last", () => {
    const open = ["A", "saved", "B"];
    expect(planTabClose(open, "saved", "untitled:1", "saved")).toEqual({
      closed: new Set(["untitled:1", "saved"]), next: "B",
    });
    expect(planTabClose(open, "B", "B", "B").next).toBe("saved");
    expect(planTabClose(["A"], "A", "A", "A").next).toBe("");
  });

  it("keeps a different tab selected during the close prompt", () => {
    expect(planTabClose(["A", "B", "C"], "C", "A", "A").next).toBe("C");
  });

  it("rejects added, removed, replaced and changed edits after a discard prompt", () => {
    const approved = new Map([["A", "one"], ["B", "two"]]);
    const get = (id: string) => approved.get(id);
    expect(canDiscardEdits(approved, new Set(["B", "A"]), get)).toBe(true);
    expect(canDiscardEdits(approved, new Set(["A", "B", "C"]), get)).toBe(false);
    expect(canDiscardEdits(approved, new Set(["A"]), get)).toBe(false);
    expect(canDiscardEdits(approved, new Set(["A", "C"]), get)).toBe(false);
    expect(canDiscardEdits(approved, new Set(["A", "B"]), () => "new text")).toBe(false);
  });
});

import { expect, it } from "vitest";
import { tableTemplate } from "./markdownTemplates";

it("preserves the blank lines and spacing of the insert-table dialog", () => {
  expect(tableTemplate(2, 2)).toBe("\n| Column 1 | Column 2 |\n| --- | --- |\n|   |   |\n|   |   |\n");
  expect(tableTemplate(1, 1)).toBe("\n| Column 1 |\n| --- |\n|   |\n");
});

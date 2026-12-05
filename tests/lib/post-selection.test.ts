import { expect, it } from "vitest";
import { getBatchSelection } from "@/lib/post-selection";

it("counts and acts on visible IDs when the filter or current page changes", () => {
  const selected = new Set(["hidden", "both"]);
  const visible = [{ id: "new" }, { id: "both" }];
  expect(getBatchSelection(visible, selected)).toEqual({
    selected: [{ id: "both" }],
    allSelected: false,
  });
  expect(getBatchSelection([{ id: "new" }], selected).selected).toEqual([]);
  expect(getBatchSelection([], selected).allSelected).toBe(false);
  expect(getBatchSelection([{ id: "both" }], selected).allSelected).toBe(true);
});

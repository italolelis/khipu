import assert from "node:assert/strict";
import { test } from "node:test";
import { budgetEdit } from "@/lib/budget-edit";

/* ---------------------------------------------------------------------------
   Leaving a Budget cell writes only what the reader typed, and only a change.
   See `lib/budget-edit.ts` for the writes this replaced: one per cell tabbed
   past, and a staged 12-month average saved by focusing its cell.
--------------------------------------------------------------------------- */

test("NOTHING TYPED IS NOTHING WRITTEN, whatever the cell shows", () => {
  // A budgeted row tabbed past, an empty row tabbed past, and a row showing a
  // staged average: none of them has a draft, so none of them is a write.
  assert.deepEqual(budgetEdit(undefined, 600), { kind: "unchanged" });
  assert.deepEqual(budgetEdit(undefined, null), { kind: "unchanged" });
});

test("THE SAME FIGURE AGAIN IS NOT A WRITE, in any spelling the parser reads", () => {
  assert.deepEqual(budgetEdit("600", 600), { kind: "unchanged" });
  assert.deepEqual(budgetEdit(" 600,00 ", 600), { kind: "unchanged" });
  assert.deepEqual(budgetEdit("1.500", 1_500), { kind: "unchanged" });
});

test("a changed figure is saved as the parser reads it", () => {
  assert.deepEqual(budgetEdit("650", 600), { kind: "save", monthly: 650 });
  assert.deepEqual(budgetEdit("1.500", null), { kind: "save", monthly: 1_500 });
  assert.deepEqual(budgetEdit("12,5", null), { kind: "save", monthly: 12.5 });
});

test("A FIGURE THAT DOES NOT PARSE IS REPORTED, never dropped into the box as if saved", () => {
  assert.deepEqual(budgetEdit("abc", 600), { kind: "invalid" });
  assert.deepEqual(budgetEdit("-50", 600), { kind: "invalid" });
});

test("EMPTYING OR ZEROING A BUDGET REMOVES IT, because zero is no budget beneath the cell", () => {
  assert.deepEqual(budgetEdit("", 600), { kind: "remove" });
  assert.deepEqual(budgetEdit("0", 600), { kind: "remove" });
  assert.deepEqual(budgetEdit("0,00", 600), { kind: "remove" });
});

test("…and on a row with no budget, emptying or zeroing it changes nothing", () => {
  assert.deepEqual(budgetEdit("", null), { kind: "unchanged" });
  assert.deepEqual(budgetEdit("0", null), { kind: "unchanged" });
  assert.deepEqual(budgetEdit("", 0), { kind: "unchanged" });
});

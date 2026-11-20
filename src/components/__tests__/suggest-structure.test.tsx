import assert from "node:assert/strict";
import { test } from "node:test";
import { FORBIDDEN, all, attr, mockNavigation, render, text } from "@/views/__tests__/render";
import type { CheckedStructure } from "@/lib/ai/validate";

mockNavigation("/transactions");

const { StructurePreview } = await import("@/components/ai/SuggestStructure");

/* ---------------------------------------------------------------------------
   What the reader sees before they accept a grouping.

   THE CRITERION IS "THE READER SEES WHAT A PROPOSAL WOULD DO", and the only way
   to hold that down is to assert on the markup. A grouping is not a filing —
   nothing about it appears in the transactions list afterwards — so if the
   panel does not name the Categories that move and the Bucket they land in,
   there is nowhere else the reader could have found out.

   AND IT HAS TO SAY THE ONE THING THAT MAKES IT SAFE. "No transaction changes
   bucket" is the whole reason a model is allowed to propose this at all, and a
   reader who cannot see that claim cannot weigh the offer. It is not decoration
   — it is true by construction, because `validateStructure` dropped everything
   for which it would not be.
--------------------------------------------------------------------------- */

const proposal = (over: Partial<CheckedStructure> = {}): CheckedStructure => ({
  parent: { name: "Eating out", id: null },
  bucket: "variable",
  moving: [
    { id: "coffee", name: "Coffee", transactions: 128 },
    { id: "rest", name: "Restaurants", transactions: 54 },
  ],
  creating: [],
  confidence: "high",
  reasoning: "Both are meals bought out rather than cooked at home.",
  flags: [],
  ...over,
});

const draw = (proposals: CheckedStructure[], flags: string[] = []) =>
  render(<StructurePreview proposals={proposals} chosen={new Set([0])} flags={flags} />);

/* ------------------------------ a new parent ------------------------------ */

test("A NEW PARENT CATEGORY IS SHOWN AS NEW, WITH EVERY CATEGORY THAT WOULD MOVE", () => {
  const html = draw([proposal()]);
  const [row] = all(html, "structure-proposal");
  assert.ok(row, "the proposal was not rendered");

  assert.equal(attr(row, "data-parent-new"), "true");
  assert.equal(attr(row, "data-bucket"), "variable");

  const body = text(row);
  assert.match(body, /Eating out/, "the parent is not named");
  assert.match(body, /Coffee/);
  assert.match(body, /Restaurants/);
  /* The counts, because "Coffee moves" and "Coffee, and the 128 transactions
     filed under it, move" are different offers. */
  assert.match(body, /128/);
  assert.match(body, /54/);
  assert.match(body, /Both are meals bought out/, "the model's reason is not shown");
});

test("THE PANEL SAYS THAT NO TRANSACTION CHANGES BUCKET", () => {
  const body = text(all(draw([proposal()]), "structure-safety")[0]!);
  assert.match(body, /no transaction/i);
  assert.match(body, /bucket/i);
  assert.match(body, /variable/i, "the bucket everything already shares should be named");
});

/* -------------------- a subcategory under an existing parent -------------- */

test("A SUBCATEGORY UNDER AN EXISTING PARENT SAYS IT WOULD BE CREATED, AND UNDER WHAT", () => {
  const html = draw([proposal({
    parent: { name: "Food & drinks", id: "food" },
    moving: [], creating: ["Bakery"],
    reasoning: "Six bakeries in the unfiled list and nowhere to put them.",
  })]);
  const [row] = all(html, "structure-proposal");

  assert.equal(attr(row!, "data-parent-new"), "false", "Food & drinks already exists");
  const body = text(row!);
  assert.match(body, /Bakery/);
  assert.match(body, /Food & drinks/);
  assert.match(body, /new/i, "it should be clear Bakery does not exist yet");
});

/* --------------------------------- flags ---------------------------------- */

test("a note on a proposal is shown beside it, not swallowed", () => {
  const html = draw([proposal({
    flags: ["Coffee is currently under Drinks and would move."],
  })]);
  assert.match(text(all(html, "structure-proposal")[0]!), /currently under Drinks/);
});

test("WHAT WAS DROPPED IS REPORTED RATHER THAN VANISHING", () => {
  /* A reader who watched the model suggest something obvious and then saw
     nothing has been told the feature is broken. The refusal is the answer. */
  const html = draw([proposal()], [
    "Living would group fixed and variable spending under one parent. Dropped.",
  ]);
  assert.match(text(html), /Living would group fixed and variable/);
});

/* ------------------------------- the basics ------------------------------- */

test("nothing on the panel claims anything has been written", () => {
  const html = draw([proposal()]);
  assert.doesNotMatch(text(html), /\b(added|created|moved) \d/i,
    "past tense before the reader has accepted anything");
});

test("an empty proposal list renders nothing rather than an empty frame", () => {
  assert.equal(all(draw([]), "structure-proposal").length, 0);
});

test("no figure renders as NaN, undefined or [object Object]", () => {
  assert.doesNotMatch(text(draw([proposal(), proposal({
    parent: { name: "Bills", id: "bills" }, bucket: "fixed",
    moving: [{ id: "e", name: "Electricity", transactions: 0 }], creating: ["Water"],
  })])), FORBIDDEN);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { readFacts } from "@/lib/wrapped/facts";
import { FACTS } from "@/views/__tests__/wrapped-fixture";

/* ---------------------------------------------------------------------------
   A STORED STORY IS READ, NOT TRUSTED (review of #152).

   `readFacts` once cast a version-1 row straight to the type. A row with a
   missing key or an amount stored as text then reached the cards, which print
   whatever they are handed: "NaN%", "undefined transactions", an empty card.
   The guard is light on purpose (the shape is checked, not recomputed), and a
   row that fails it is a server error naming the path, never a story.
--------------------------------------------------------------------------- */

const copy = () => structuredClone(FACTS) as unknown as Record<string, Record<string, unknown>>;

test("a version-1 row with the shape the cards read comes back as it was stored", () => {
  assert.deepEqual(readFacts(1, structuredClone(FACTS)), FACTS);
});

test("a malformed version-1 row is an error naming the path, never facts with a hole in them", () => {
  const cases: [string, (raw: Record<string, Record<string, unknown>>) => unknown][] = [
    ["money.moneyIn", (r) => { r.money!.moneyIn = "52400"; return r; }],
    ["money.savingsRate", (r) => { r.money!.savingsRate = { kind: "known", value: null }; return r; }],
    ["money.lastYearSavingsRate", (r) => { r.money!.lastYearSavingsRate = { kind: "withheld" }; return r; }],
    ["window", (r) => { delete r.window; return r; }],
    ["window.partialMonth", (r) => { r.window!.partialMonth = 12; return r; }],
    ["intro.transactions", (r) => { r.intro!.transactions = Number.NaN; return r; }],
    ["currency", (r) => { r.currency = undefined as never; return r; }],
    ["months", (r) => { (r as Record<string, unknown>).months = "2026-01"; return r; }],
    ["facts", () => null],
  ];
  for (const [path, corrupt] of cases) {
    assert.throws(() => readFacts(1, corrupt(copy())), (e: Error) => {
      assert.match(e.message, /version 1/);
      assert.ok(e.message.includes(`\`${path}\``), `${path}: ${e.message}`);
      return true;
    });
  }
});

test("a version this Khipu has no reader for is refused", () => {
  assert.throws(() => readFacts(2, structuredClone(FACTS)), /version 2 has no reader/);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { valuationConflicts } from "../conflicts";
import type { ValuationView } from "..";

const v = (id: number, value: number, method: string, admissible: boolean, currency = "EUR", asOf = "2026-01-01"): ValuationView => ({
  id, value, low: null, high: null, currency, asOf, method, methodLabel: method, admissible,
  source: null, url: null, confidence: null, basis: null, usedForNetWorth: false,
});

test("A COMPUTED ESTIMATE MORE THAN TEN PERCENT FROM THE MANUAL ONE IS A CONFLICT, SIGNED", () => {
  const manual = v(1, 400000, "appraisal", true);
  const [c] = valuationConflicts([manual, v(2, 340000, "model", false)], manual);
  assert.equal(c.differencePct, -15);
  assert.equal(c.manual.id, 1);
  assert.equal(c.computed.id, 2);
});

test("WITHIN TEN PERCENT, ANOTHER CURRENCY, OR TWO MANUAL FIGURES IS NOT ONE", () => {
  const manual = v(1, 400000, "appraisal", true);
  assert.deepEqual(valuationConflicts([manual, v(2, 380000, "model", false)], manual), []);
  assert.deepEqual(valuationConflicts([manual, v(3, 100, "index", false, "USD")], manual), []);
  assert.deepEqual(valuationConflicts([manual, v(4, 100000, "agent", true)], manual), []);
  assert.deepEqual(valuationConflicts([v(5, 100000, "model", false)], undefined), []);
});

test("WITH NOTHING CHOSEN THE NEWEST MANUAL FIGURE IS THE REFERENCE", () => {
  const old = v(1, 100000, "owner", true, "EUR", "2020-01-01");
  const fresh = v(2, 400000, "appraisal", true, "EUR", "2026-01-01");
  const cs = valuationConflicts([old, fresh, v(3, 300000, "model", false)], undefined);
  assert.equal(cs[0].manual.id, 2);
});

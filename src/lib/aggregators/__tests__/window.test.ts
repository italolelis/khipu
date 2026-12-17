import assert from "node:assert/strict";
import { test } from "node:test";
import { earliestGuaranteed, GUARANTEED_DAYS, guaranteedSince } from "../window";

/* The 90-day window a bank guarantees after the hour following consent (ADR-0016).
   The bug this pins: "today minus 90" is 91 days with today in it, and a bank
   refuses the whole request for one day too many. */

const DAY_MS = 86_400_000;
const span = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;

test("THE GUARANTEED WINDOW IS NINETY DAYS WITH TODAY IN IT, NOT NINETY-ONE", () => {
  assert.equal(earliestGuaranteed("2026-12-16"), "2026-09-18");
  assert.equal(span(earliestGuaranteed("2026-12-16"), "2026-12-16"), GUARANTEED_DAYS);
  // Across a year end and a leap day, by the calendar rather than by month lengths.
  assert.equal(span(earliestGuaranteed("2028-03-01"), "2028-03-01"), GUARANTEED_DAYS);
  assert.equal(span(earliestGuaranteed("2027-01-05"), "2027-01-05"), GUARANTEED_DAYS);
});

test("A LOWER BOUND IS MOVED FORWARD ONLY WHEN IT ASKS FOR MORE THAN THE BANK GUARANTEES", () => {
  assert.equal(guaranteedSince("2026-12-16", "2026-09-17"), "2026-09-18");
  assert.equal(guaranteedSince("2026-12-16", "2026-01-01"), "2026-09-18");
  assert.equal(guaranteedSince("2026-12-16", "2026-09-18"), "2026-09-18");
  assert.equal(guaranteedSince("2026-12-16", "2026-12-01"), "2026-12-01");
});

test("NO LOWER BOUND STAYS NONE: THE VENDOR'S LONGEST, WHICH NEVER REFUSES FOR THE WINDOW", () => {
  assert.equal(guaranteedSince("2026-12-16", undefined), undefined);
});

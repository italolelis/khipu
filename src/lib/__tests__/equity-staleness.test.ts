import assert from "node:assert/strict";
import { test } from "node:test";
import { PRICE_AGES_AT_DAYS, stalenessOf } from "@/lib/equity-staleness";
import type { Assumption } from "@/lib/equity";

/* ---------------------------------------------------------------------------
   A PRICE ON FILE GROWS OLD, AND THE GRANT PAGE SAYS SO.

   There is no feed for a private company, so a guess made two years ago is stale
   whether or not anything was announced, and no other part of the app is in a
   position to mention it. What decides it is the price's own date against the
   reader's threshold. These were the age half of `equity-news.test.ts`; the
   other half, a model reporting financing rounds, was removed in #179.
--------------------------------------------------------------------------- */

const ASOF = "2026-06-01";

const price = (on: string): Assumption =>
  ({ sharePrice: 10, currency: "EUR", on, source: "round" });

test("AGE ALONE IS ENOUGH, BECAUSE NOTHING ELSE WILL EVER SAY SO", () => {
  const s = stalenessOf(price("2024-01-01"), ASOF)!;
  assert.equal(s.stale, true);
  assert.ok(s.priceAgeDays > PRICE_AGES_AT_DAYS);
});

test("a fresh price is not stale, which is the common case", () => {
  const s = stalenessOf(price("2026-05-01"), ASOF)!;
  assert.equal(s.stale, false);
  assert.equal(s.priceAgeDays, 31);
});

test("the threshold is the reader's, not the fallback's", () => {
  assert.equal(stalenessOf(price("2026-05-01"), ASOF, 30)!.stale, true, "31 days is past a 30-day setting");
  assert.equal(stalenessOf(price("2024-01-01"), ASOF, 1000)!.stale, false, "and inside a 1000-day one");
});

test("no price is nothing to call stale, rather than a warning about nothing", () => {
  /* The section already withholds the Scenario with its own reason when no price
     is on file; a staleness notice on top would be a second sentence about the
     same absence. */
  assert.equal(stalenessOf(null, ASOF), null);
});

test("nothing here reads a clock", () => {
  assert.deepEqual(stalenessOf(price("2025-01-01"), "2026-03-04"), stalenessOf(price("2025-01-01"), "2026-03-04"));
});

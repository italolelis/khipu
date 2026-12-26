import assert from "node:assert/strict";
import { test } from "node:test";
import { lotHoldingStatus } from "@/lib/lots";

/* ---------------------------------------------------------------------------
   How long a lot has been held.

   THE APP STATES A DATE AND AN ELAPSED TIME. Not a tax position, not a
   recommendation to sell, not a figure net of anything. Whether a holding period
   had passed came from the jurisdiction pack's rule for coins, and the packs left
   core (#177, ADR-0044): a lot states its age and nothing that age would mean.

   THE CLOCK IS PASSED IN, NEVER READ. A function that reads the date cannot be
   tested at a boundary. `asOf` is an argument for that reason and there is no
   fallback to `Date.now()`, because a fallback is the version that gets used by
   accident.
--------------------------------------------------------------------------- */

const lot = (date: string, quantity = 1) => ({ date, quantity, unitCost: 100 });

test("A LOT REPORTS HOW LONG IT HAS BEEN HELD, counted to the date given", () => {
  assert.equal(lotHoldingStatus(lot("2024-01-01"), "2024-01-01").heldDays, 0);
  assert.equal(lotHoldingStatus(lot("2024-01-01"), "2024-01-31").heldDays, 30);
  // Across a leap day, because 2024 has one and a naive 365 would be short.
  assert.equal(lotHoldingStatus(lot("2024-01-01"), "2025-01-01").heldDays, 366);
});

test("A PARTIALLY DISPOSED LOT REPORTS ON WHAT REMAINS", () => {
  /* The lot handed in already carries only what is left — `buildLots` decrements
     it as disposals consume it — so this is really a guard that the quantity is
     passed through untouched rather than recomputed from the acquisition. */
  const r = lotHoldingStatus(lot("2024-01-01", 0.25), "2025-06-01");
  assert.equal(r.quantity, 0.25);
  assert.equal(r.date, "2024-01-01", "the clock still runs from the ACQUISITION, not the disposal");
});

test("a lot dated after the day being asked about is held for no days", () => {
  /* Reachable from a feed with a bad date, and the arithmetic would otherwise
     report a negative age. */
  assert.equal(lotHoldingStatus(lot("2026-01-01"), "2025-01-01").heldDays, 0);
});

test("NO TAX FIGURE OR HOLDING-PERIOD CLAIM IS PRODUCED, only a date and a count", () => {
  /* Asserted on the shape rather than trusted to review: a `passed` flag coming
     back would be a claim about tax treatment with no rule behind it. */
  const r = lotHoldingStatus(lot("2024-01-01"), "2025-06-01");
  assert.deepEqual(Object.keys(r).sort(), ["date", "heldDays", "quantity", "unitCost"].sort());
});

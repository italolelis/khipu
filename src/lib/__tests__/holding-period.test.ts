import assert from "node:assert/strict";
import { test } from "node:test";
import { lotHoldingStatus } from "@/lib/lots";
import { getJurisdiction } from "@/lib/tax/registry";

/* ---------------------------------------------------------------------------
   How long a lot has been held, and whether that matters yet.

   THE APP STATES A DATE AND AN ELAPSED TIME. Not a tax position, not a
   recommendation to sell, not a figure net of anything. A holding period is the
   point after which disposal is treated differently, and saying when that point
   is or was is a fact; saying what it would be worth is not, and nothing here
   computes one.

   THE CLOCK IS PASSED IN, NEVER READ. A function that reads the date cannot be
   tested at a boundary, and every interesting case here IS a boundary — the day
   before, the day itself, a leap year. `asOf` is an argument for that reason and
   there is no fallback to `Date.now()`, because a fallback is the version that
   gets used by accident.

   SILENCE IS A VALID OUTPUT and it is the default. Most jurisdictions have no
   such rule for a coin, and this app has researched two — so the absence of a
   rule must read as "nothing is claimed here", never as "the period has not
   passed".
--------------------------------------------------------------------------- */

const DE = getJurisdiction("DE").cryptoHoldingPeriod;
const lot = (date: string, quantity = 1) => ({ date, quantity, unitCost: 100 });

test("A LOT REPORTS HOW LONG IT HAS BEEN HELD, counted to the date given", () => {
  assert.equal(lotHoldingStatus(lot("2024-01-01"), "2024-01-01").heldDays, 0);
  assert.equal(lotHoldingStatus(lot("2024-01-01"), "2024-01-31").heldDays, 30);
  // Across a leap day, because 2024 has one and a naive 365 would be short.
  assert.equal(lotHoldingStatus(lot("2024-01-01"), "2025-01-01").heldDays, 366);
});

test("WITH NO RULE FOR THE JURISDICTION, NOTHING IS CLAIMED", () => {
  /* The failure this guards is a `false` standing in for "unknown": a lot in a
     country nobody has researched would read as one that has NOT passed its
     holding period, which is a statement about tax treatment the app has no
     basis for. Undefined is the honest answer and the screen must render it as
     silence rather than as a "no". */
  const unknown = lotHoldingStatus(lot("2020-01-01"), "2026-01-01");
  assert.equal(unknown.passed, undefined);
  assert.equal(unknown.passesOn, undefined);
  // And the elapsed time is still a fact, so it is still reported.
  assert.ok(unknown.heldDays > 2000);

  // The neutral fallback pack must carry no rule at all.
  assert.equal(getJurisdiction(null).cryptoHoldingPeriod, undefined);
  assert.equal(getJurisdiction("XX").cryptoHoldingPeriod, undefined);
});

test("GERMANY'S YEAR RUNS OUT AT THE END OF THE ANNIVERSARY, so it passes the DAY AFTER", () => {
  /* OFF BY ONE IN THE FIRST VERSION OF THIS TEST, which pinned the anniversary
     itself and so pinned the wrong day for the only figure the feature gives.

     §187(1) BGB does not count the day of the acquisition; §188(2) ends the
     period at the end of the day that CORRESPONDS to it. So a coin acquired on
     10 March 2024 is still inside the year on 10 March 2025 — a disposal that
     day is within §23 EStG — and it is outside from the 11th. The US rule lands
     the same way for its own reasons: §1222 wants MORE than one year, and Pub
     550 counts from the day after acquisition through the day of disposal, so
     selling on the anniversary is short-term. */
  assert.ok(DE, "the German rule is missing");
  assert.equal(DE.years, 1);

  const anniversary = lotHoldingStatus(lot("2024-03-10"), "2025-03-10", DE);
  assert.equal(anniversary.passed, false, "a disposal on the anniversary is still inside the year");
  assert.equal(anniversary.passesOn, "2025-03-11");

  const dayAfter = lotHoldingStatus(lot("2024-03-10"), "2025-03-11", DE);
  assert.equal(dayAfter.passed, true);
  assert.equal(dayAfter.passesOn, undefined, "a lot that has passed has no future date to give");
});

test("MONTH-END AND YEAR-END ACQUISITIONS ROLL THE WAY THE CALENDAR DOES", async () => {
  /* §188(3): a period ending in a month with no corresponding day ends on that
     month's last day. Taking the day AFTER acquisition first and then adding the
     years makes all of these fall out of the calendar with no special branch —
     which is why the implementation is written that way round. */
  const on = (acquired: string) => lotHoldingStatus(lot(acquired), acquired, DE).passesOn;
  assert.equal((await on("2024-01-31")), "2025-02-01");
  assert.equal((await on("2024-02-28")), "2025-03-01");
  assert.equal((await on("2025-12-31")), "2027-01-01");
});

test("A LEAP-DAY ACQUISITION PASSES ON THE FIRST OF MARCH, not on a date that does not exist", () => {
  /* 29 February 2024 has no anniversary. §188(3) ends the period at the end of
     28 February 2025, so it passes on 1 March — and NOT on 2 March, which is
     what "the anniversary plus a day" would have given. The implementation adds
     the day before the years for exactly this reason, and this test is the one
     that tells the two formulations apart. */
  const r = lotHoldingStatus(lot("2024-02-29"), "2025-02-28", DE);
  assert.equal(r.passed, false);
  assert.equal(r.passesOn, "2025-03-01");
  assert.equal(lotHoldingStatus(lot("2024-02-29"), "2025-03-01", DE).passed, true);
});

test("A PARTIALLY DISPOSED LOT REPORTS ON WHAT REMAINS", () => {
  /* The lot handed in already carries only what is left — `buildLots` decrements
     it as disposals consume it — so this is really a guard that the quantity is
     passed through untouched rather than recomputed from the acquisition. */
  const r = lotHoldingStatus(lot("2024-01-01", 0.25), "2025-06-01", DE);
  assert.equal(r.quantity, 0.25);
  assert.equal(r.date, "2024-01-01", "the clock still runs from the ACQUISITION, not the disposal");
});

test("a lot dated after the day being asked about claims nothing", () => {
  /* Reachable from a feed with a bad date, and the arithmetic would otherwise
     report a negative age and a holding period already passed. */
  const r = lotHoldingStatus(lot("2026-01-01"), "2025-01-01", DE);
  assert.equal(r.heldDays, 0);
  assert.equal(r.passed, false);
});

test("NO TAX FIGURE IS PRODUCED ANYWHERE, only a date and a count", () => {
  /* The parent spec's line: the app states facts. Asserted on the shape rather
     than trusted to review, because "just add the rate here" is a one-line
     change that no other test would notice. */
  const r = lotHoldingStatus(lot("2024-01-01"), "2025-06-01", DE);
  assert.deepEqual(
    Object.keys(r).sort(),
    ["date", "heldDays", "passed", "quantity", "unitCost"].sort(),
  );
});

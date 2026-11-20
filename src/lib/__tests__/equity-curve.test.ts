import assert from "node:assert/strict";
import { test } from "node:test";
import {
  scenarioOf, valueOverTime, type Assumption, type Grant, type VestingTerms,
} from "@/lib/equity";

/* ---------------------------------------------------------------------------
   What the grant would come to at each vesting date, at ONE stated price.

   THE COMPARABLE DRAWS THIS AND INVENTS THE PRICE. Its "estimated value by end
   of vesting" for two grants of different sizes and different end dates implies
   the SAME future share price, several times the one on file, so it is one
   company-wide growth guess, applied silently, with the multiple nowhere on the
   screen. The chart it draws climbs past full vesting into years where no unit
   vests at all, which only a rising price can explain.

   SO THIS CURVE MOVES FOR EXACTLY ONE REASON: more units have vested. The price
   is held flat at whatever is on file, and the shape is the vesting schedule
   turned into money. A reader who wants to see a higher price says so, and gets
   the same curve recomputed — which is khipu-private#46's story 32, and it is theirs rather
   than ours.

   PURE, `asOf` AND THE PRICE BOTH ARGUMENTS. A curve that fetched either could
   not be drawn twice on one screen for two prices, which is the whole point of
   the what-if.
--------------------------------------------------------------------------- */

const TERMS: VestingTerms = {
  start: "2024-01-01", cliffMonths: 12, totalMonths: 48, intervalMonths: 12,
};
const PRICE: Assumption = { sharePrice: 10, currency: "EUR", on: "2026-01-01", source: "round" };

let seq = 0;
function grant(over: Partial<Grant> = {}): Grant {
  seq += 1;
  return {
    id: seq, employerId: 1, employer: "Acme GmbH", kind: "vsop",
    units: 4_000, grantedOn: "2024-01-01", currency: "EUR", strike: 1, hurdle: null,
    note: null, leftOn: null, vesting: TERMS, stated: [],
    state: "live", stateReason: null, liquidations: [],
    ...over,
  };
}

test("one point per vesting date, with the units and the money accumulating", () => {
  /* FOUR ANNUAL TRANCHES OF 1,000 at (10 − 1) each: 9,000 a year, climbing to
     36,000 when the last one lands. */
  const c = valueOverTime(grant(), PRICE, "2026-01-01");
  assert.deepEqual(c.map((p) => p.on),
    ["2025-01-01", "2026-01-01", "2027-01-01", "2028-01-01"]);
  assert.deepEqual(c.map((p) => p.units), [1_000, 2_000, 3_000, 4_000]);
  assert.deepEqual(c.map((p) => p.value), [9_000, 18_000, 27_000, 36_000]);
});

test("THE CURVE MOVES BECAUSE UNITS VEST, NOT BECAUSE A PRICE ROSE", () => {
  /* THE ONE CLAIM THIS CHART MAKES. The comparable's version climbs for years
     after the last unit vests, which only a rising price can explain — and the
     multiple is nowhere on the screen. Here the last point IS the end, and every
     step is a tranche. */
  const c = valueOverTime(grant(), PRICE, "2026-01-01");
  const perUnit = c.map((p) => p.value / p.units);
  assert.deepEqual(perUnit, [9, 9, 9, 9], "the price is flat, by construction");
});

test("what has landed is marked, so the drawing can say which half is real", () => {
  const c = valueOverTime(grant(), PRICE, "2026-06-01");
  assert.deepEqual(c.map((p) => p.landed), [true, true, false, false]);
});

test("a price below the strike is a flat nothing, not a negative slope", () => {
  const c = valueOverTime(grant({ strike: 25 }), PRICE, "2026-01-01");
  assert.deepEqual(c.map((p) => p.value), [0, 0, 0, 0]);
  assert.deepEqual(c.map((p) => p.units), [1_000, 2_000, 3_000, 4_000],
    "the units still accumulate — it is the money that is nought");
});

test("below a hurdle the whole curve is nothing, at every date", () => {
  const c = valueOverTime(grant({ hurdle: 15 }), PRICE, "2026-01-01");
  assert.deepEqual(c.map((p) => p.value), [0, 0, 0, 0]);
});

test("A PAYOUT COMES OFF FROM THE DAY IT ARRIVED, and not before", () => {
  /* THE FIRST VERSION OF THIS TEST ASSERTED THE BUG. It subtracted the payout
     from every point, so the January bar — a month BEFORE the secondary — drew at
     zero and was marked solid, which is the encoding meaning "this actually
     happened". The chart told the reader they held nothing on a date they held a
     thousand units. The date was in the row and was simply not read.

     The right shape steps DOWN when the money arrives and climbs again as the
     remaining tranches land. */
  const c = valueOverTime(grant({
    liquidations: [{
      id: 1, units: 1_000, amount: 9_000, gross: null, currency: "EUR",
      receivedOn: "2025-02-01", dueOn: null, transactionId: null, note: null,
    }],
  }), PRICE, "2026-01-01");

  assert.deepEqual(c.map((p) => p.on),
    ["2025-01-01", "2026-01-01", "2027-01-01", "2028-01-01"]);
  assert.deepEqual(c.map((p) => p.units), [1_000, 1_000, 2_000, 3_000]);
  assert.equal(c[0]!.value, 9_000, "the January bar is what was really held in January");
  assert.equal(c.at(-1)!.value, 27_000, "and the sold thousand never comes back");
});

test("A DIFFERENT PRICE REDRAWS THE SAME SCHEDULE, which is the whole what-if", () => {
  /* khipu-private#46's story 32: try several and have none of them saved. Nothing here is
     stored, so a reader speculating with a number never turns it into one the
     app believes. */
  const rich: Assumption = { ...PRICE, sharePrice: 100, source: "estimate" };
  const c = valueOverTime(grant(), rich, "2026-01-01");
  assert.deepEqual(c.map((p) => p.value), [99_000, 198_000, 297_000, 396_000]);
  assert.deepEqual(c.map((p) => p.on), valueOverTime(grant(), PRICE, "2026-01-01").map((p) => p.on),
    "the dates are the schedule's and do not move with the price");
});

test("no price draws no curve, rather than a curve of zeroes", () => {
  /* A FLAT LINE AT NOUGHT READS AS "worth nothing", and the truth is that nobody
     has said what a share is worth. Same distinction the rest of the module keeps. */
  assert.deepEqual(valueOverTime(grant(), null, "2026-01-01"), []);
});

test("no schedule draws no curve", () => {
  assert.deepEqual(valueOverTime(grant({ vesting: null }), PRICE, "2026-01-01"), []);
});

test("an ended grant is a flat nothing, however good the price", () => {
  for (const state of ["cancelled", "expired"] as const) {
    const c = valueOverTime(grant({ state }), PRICE, "2026-01-01");
    assert.ok(c.every((p) => p.value === 0), `${state} priced something`);
  }
});

test("nothing here reads a clock", () => {
  const g = grant();
  assert.deepEqual(valueOverTime(g, PRICE, "2026-03-04"), valueOverTime(g, PRICE, "2026-03-04"));
});

/* ---------------------------------------------------------------------------
   THE LAST BAR AND THE TILE ABOVE IT ARE THE SAME NUMBER.

   The all-grants card prints "by the end of vesting" as a figure and then draws a
   chart ending at what should be that figure. Two answers to one question on one
   card is the disagreement this codebase surfaces rather than resolves quietly —
   so the case where they AGREE is pinned here, and the one case where they cannot
   is pinned beside it so the card knows to say so.
--------------------------------------------------------------------------- */

test("the end of the curve IS the if-you-stay figure", () => {
  const g = grant();
  const end = valueOverTime(g, PRICE, "2026-01-01").at(-1)!;
  assert.equal(end.value, scenarioOf(g, PRICE, "2026-01-01").ifYouStay);
});

test("…and still is after a payout, which comes off both", () => {
  const g = grant({
    liquidations: [{
      id: 1, units: 1_000, amount: 9_000, gross: null, currency: "EUR",
      receivedOn: "2025-02-01", dueOn: null, transactionId: null, note: null,
    }],
  });
  const end = valueOverTime(g, PRICE, "2026-01-01").at(-1)!;
  assert.equal(end.value, scenarioOf(g, PRICE, "2026-01-01").ifYouStay);
});

test("A SHORT SCHEDULE IS THE ONE CASE THEY DIVERGE, and it is a real gap", () => {
  /* `ifYouStay` counts every unit AWARDED; the curve can only draw units the
     schedule accounts for. A DERIVED schedule always spends the whole award, so
     this only happens with tranches typed by hand — a plan that does not fit a
     cliff and a period, entered short. The two are then honestly different
     figures, and the card compares them and says so rather than printing both
     and leaving the reader to find it.

     `vestingOf` reports the same gap as `short`, which is where the per-grant
     record's warning comes from. */
  const g = grant({
    vesting: null,
    stated: [
      { vestsOn: "2025-01-01", units: 1_000 },
      { vestsOn: "2026-01-01", units: 2_000 },
    ],
  });
  const end = valueOverTime(g, PRICE, "2026-01-01").at(-1)!;
  assert.equal(end.value, 27_000, "3,000 tranched units at 9 apiece");
  assert.equal(scenarioOf(g, PRICE, "2026-01-01").ifYouStay, 36_000,
    "but 4,000 were awarded, and the missing thousand has no tranche to arrive in");
});

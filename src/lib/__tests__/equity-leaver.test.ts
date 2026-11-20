import assert from "node:assert/strict";
import { test } from "node:test";
import {
  scenarioOf, valueOverTime, vestingOf,
  type Assumption, type Grant, type VestingTerms,
} from "@/lib/equity";

/* ---------------------------------------------------------------------------
   The day the reader left, and every figure that was wrong without it.

   FOUND IN TESTING, AND WRONG IN THE OPTIMISTIC DIRECTION. A 48-month grant
   from a company since acquired was reporting 42 months of vesting, because
   nothing in the app knew the reader had gone — so a half-vested award read as
   nearly whole, and every euro derived from it was most of a multiple too big.
   The reader's complaint, in short: a person who stayed half of a four-year
   vesting schedule got half of the award, not all of it.

   THE WORD CHANGES, NOT ONLY THE NUMBER. What has not vested for somebody still
   employed is `unvested` and is labelled "if you stay" everywhere it appears.
   What has not vested for somebody who has left is `forfeited` — it is not
   conditional on anything, because the condition has already failed. Offering a
   former employee a figure contingent on staying is the same category of lie as
   printing a zero for something nobody has measured.

   NULL, NOT ZERO, WHEN NOBODY HAS SAID. `forfeited` is null while no leaving date
   is on file, because "nothing was forfeited" and "we do not know whether you
   left" are different answers and only one of them means the reader should go
   and enter a date.
--------------------------------------------------------------------------- */

/** Four years, one-year cliff, monthly. The overwhelmingly common shape. */
const TERMS: VestingTerms = {
  start: "2023-02-01", cliffMonths: 12, totalMonths: 48, intervalMonths: 12,
};
const PRICE: Assumption = { sharePrice: 2_000, currency: "EUR", on: "2026-01-01", source: "round" };

let seq = 0;
function grant(over: Partial<Grant> = {}): Grant {
  seq += 1;
  return {
    id: seq, employerId: 1, employer: "Acme GmbH", kind: "vsop",
    units: 168, grantedOn: "2023-02-01", currency: "EUR", strike: 0, hurdle: null,
    note: null, leftOn: null, vesting: TERMS, stated: [],
    state: "live", stateReason: null, liquidations: [],
    ...over,
  };
}

const ASOF = "2026-08-21";

test("WITHOUT A LEAVING DATE THE CLOCK RUNS ON, which is the bug", () => {
  /* Three of four annual tranches have landed by August 2026 — and they keep
     landing, for a company the reader left some time ago. This is the behaviour every
     assertion below exists to bound. */
  const v = vestingOf(grant(), ASOF);
  assert.equal(v.vested, 126, "42 units a year, three years in");
  assert.equal(v.forfeited, null, "nobody has said the reader left");
  assert.equal(v.unvested, 42, "and the rest is still conditional on staying");
});

test("TWO YEARS OF A FOUR-YEAR VEST IS HALF OF IT", () => {
  /* The owner's example, in one assertion. Left February 2025: the first two
     annual tranches had landed and the third had not. */
  const v = vestingOf(grant({ leftOn: "2025-02-01" }), ASOF);
  assert.equal(v.vested, 84, "half of 168");
  assert.equal(v.forfeited, 84, "and the other half is gone, not pending");
  assert.equal(v.unvested, 0, "there is no staying left to do");
  assert.equal(v.proportion, 50);
});

test("and the tranche that lands ON the leaving day counts", () => {
  /* A tranche dated the last day of employment has vested. The boundary matters
     because plans routinely vest on an anniversary and people routinely resign
     on one. */
  assert.equal(vestingOf(grant({ leftOn: "2025-02-01" }), ASOF).vested, 84);
  assert.equal(vestingOf(grant({ leftOn: "2025-01-31" }), ASOF).vested, 42,
    "one day earlier is one tranche fewer");
});

test("NOTHING IS PROMISED NEXT to somebody who has gone", () => {
  /* A date under "Next" for a former employer is a promise nobody made. */
  assert.equal(vestingOf(grant({ leftOn: "2025-02-01" }), ASOF).next, null);
  assert.ok(vestingOf(grant(), ASOF).next, "while still employed there is one");
});

test("A LEAVING DATE IN THE FUTURE IS A NOTICE PERIOD, NOT A DEPARTURE", () => {
  /* Somebody who has resigned but is working out three months is still vesting.
     Truncating at a date that has not arrived would forfeit units they are about
     to earn — and this is exactly when a reader is most likely to enter the date. */
  const v = vestingOf(grant({ leftOn: "2027-06-01" }), ASOF);
  assert.equal(v.vested, 126, "same as if nothing had been said");
  assert.equal(v.forfeited, null, "nothing is forfeited yet");
  assert.equal(v.unvested, 42);
  assert.ok(v.next, "the next tranche is still coming");
});

test("leaving before the cliff is nothing vested, and it says so as a fact", () => {
  /* The worst real outcome in this whole section, and the one a reader most needs
     stated plainly rather than as a zero that might mean "unknown". */
  const v = vestingOf(grant({ leftOn: "2023-12-01" }), ASOF);
  assert.equal(v.vested, 0);
  assert.equal(v.forfeited, 168, "all of it");
  assert.equal(v.proportion, 0);
});

test("a leaving date cannot resurrect a schedule nobody entered", () => {
  /* No terms is still no terms. Reporting "168 forfeited" for a grant whose
     schedule is unknown would invent the very thing `source: "none"` exists to
     refuse. */
  const v = vestingOf(grant({ vesting: null, leftOn: "2025-02-01" }), ASOF);
  assert.equal(v.source, "none");
  assert.equal(v.vested, null);
  assert.equal(v.forfeited, null);
});

test("HAND-TYPED TRANCHES STOP TOO, not only derived ones", () => {
  /* A plan that does not fit a cliff and a period is typed out, and it is exactly
     the awkward plan a leaver is likely to have. The truncation is on the
     schedule, whichever way it arrived. */
  const v = vestingOf(grant({
    vesting: null, leftOn: "2025-02-01",
    stated: [
      { vestsOn: "2024-02-01", units: 50 },
      { vestsOn: "2025-02-01", units: 50 },
      { vestsOn: "2026-02-01", units: 68 },
    ],
  }), ASOF);
  assert.equal(v.vested, 100);
  assert.equal(v.forfeited, 68);
});

test("THE SCENARIO FOLLOWS, because it multiplies the vested count", () => {
  /* The figure the reader actually reads. Half the units at the same price is
     half the money — the whole point of recording the date. */
  const staying = scenarioOf(grant(), PRICE, ASOF);
  const left = scenarioOf(grant({ leftOn: "2025-02-01" }), PRICE, ASOF);
  assert.equal(staying.value, 252_000, "126 units at 2,000");
  assert.equal(left.value, 168_000, "84 units at 2,000");
});

test("…and there is no 'if you stay' left to offer", () => {
  /* `ifYouStay` prices every unit awarded, on the assumption the reader stays to
     the end. For somebody who has left it must equal what they actually hold, or
     the app is quoting them money contingent on a job they no longer have. */
  const left = scenarioOf(grant({ leftOn: "2025-02-01" }), PRICE, ASOF);
  assert.equal(left.ifYouStay, left.value);
});

test("nothing here reads a clock", () => {
  const g = grant({ leftOn: "2025-02-01" });
  assert.deepEqual(vestingOf(g, "2026-03-04"), vestingOf(g, "2026-03-04"));
});

test("THE CURVE STOPS THE DAY THE READER LEFT, LIKE EVERYTHING ELSE", () => {
  /* `vestingOf` and `scenarioOf` both learned this and `valueOverTime` did not,
     so the chart drew tranches for years after the reader had gone. On real data
     the all-grants card ended at nearly four million against a tile saying under
     two, and the caption blamed the schedules for covering more units than were
     granted — it was the same units, drawn past the day they stopped being
     earned. */
  const g = grant({ leftOn: "2025-02-01" });
  const c = valueOverTime(g, PRICE, ASOF);
  assert.deepEqual(c.map((p) => p.on), ["2024-02-01", "2025-02-01"],
    "the 2026 and 2027 tranches are not the reader's");
  assert.equal(c.at(-1)!.units, 84, "half of 168, which is what they left with");
});

test("…and it ends exactly where the if-you-stay tile does", () => {
  /* Two figures on one card. They are the same arithmetic and must agree, or the
     card argues with itself in front of the reader. */
  const g = grant({ leftOn: "2025-02-01" });
  assert.equal(
    valueOverTime(g, PRICE, ASOF).at(-1)!.value,
    scenarioOf(g, PRICE, ASOF).ifYouStay,
  );
});

test("a notice period still draws the whole schedule", () => {
  /* A leaving date in the future has not happened, so nothing is truncated yet. */
  const g = grant({ leftOn: "2027-06-01" });
  assert.equal(valueOverTime(g, PRICE, ASOF).length, 4);
});

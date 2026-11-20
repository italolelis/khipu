import assert from "node:assert/strict";
import { test } from "node:test";
import {
  NO_PRICE, PRICE_SOURCES, assumptionFrom, ownershipOf, scenarioOf,
  type Assumption, type Grant, type VestingTerms,
} from "@/lib/equity";

/* ---------------------------------------------------------------------------
   The one question everybody asks, answered as a condition rather than a fact.

       Scenario value = max(0, Share price − Strike) × VESTED Units

   VESTED ONLY, and that is not a simplification. Unvested Units are conditional
   on staying employed, which is a SECOND assumption the reader has not been asked
   for — folding it in would make one number carry two guesses and look like the
   figures in every other section, which carry none.

   FLOORED AT ZERO, because an underwater Grant is worth nothing rather than
   negative. A negative Scenario value would be a claim that holding it costs
   money, which no plan here says.

   WITHHELD RATHER THAN ZEROED WHEN AN INPUT IS MISSING, and the two cases are
   deliberately different. A price below the strike is a real answer: the grant is
   worth nothing. No price on file is not an answer at all, and printing €0 for it
   would tell a reader their equity is worthless when what happened is that nobody
   has said what the company is worth.

   NOTHING HERE IS EVER STORED. The assumption is an input the reader supplied and
   is persisted; every figure below is derived on read, because a conditional
   number that survives in a database outlives the sentence that qualified it.
--------------------------------------------------------------------------- */

const TERMS: VestingTerms = {
  start: "2024-01-01", cliffMonths: 12, totalMonths: 48, intervalMonths: 1,
};

/** A price on file: €10, from a funding round, dated. */
const PRICE: Assumption = { sharePrice: 10, currency: "EUR", on: "2026-01-01", source: "round" };

let seq = 0;
function grant(over: Partial<Grant> = {}): Grant {
  seq += 1;
  return {
    id: seq, employerId: 1, employer: "Acme GmbH", kind: "vsop",
    units: 4_800, grantedOn: "2024-01-01", currency: "EUR", strike: 1, hurdle: null,
    note: null, leftOn: null, vesting: TERMS, stated: [],
    // khipu-private#51's fields. Every case in this file is about a LIVE grant that has paid
    // nothing; `equity-history.test.ts` is where the other four states are.
    state: "live" as const, stateReason: null, liquidations: [],
    ...over,
  };
}

/** Two years in: 2,400 of 4,800 units vested. */
const ASOF = "2026-01-01";

/* ------------------------------ the arithmetic ----------------------------- */

test("a price and a strike over the vested units make the figure", () => {
  // (10 − 1) × 2,400
  const s = scenarioOf(grant(), PRICE, ASOF);
  assert.equal(s.value, 21_600);
  assert.equal(s.withheld, undefined);
  assert.equal(s.held, 2_400);
  assert.equal(s.currency, "EUR");
});

test("VESTED UNITS ONLY, and the unvested equivalent is reported apart", () => {
  /* THE WHOLE REASON THIS SECTION IS SHAPED AS IT IS. Multiplying the price by
     every unit granted folds "and I stay four more years" into a figure that
     looks exactly like one carrying no assumption at all. */
  const s = scenarioOf(grant(), PRICE, ASOF);
  assert.equal(s.value, 21_600, "2,400 vested, not 4,800 granted");
  assert.equal(s.ifYouStay, 43_200, "what all 4,800 would come to, kept separate");
  assert.notEqual(s.value, s.ifYouStay);
});

test("a price below the strike is zero, not a negative", () => {
  /* AN UNDERWATER GRANT IS WORTH NOTHING. A negative would be a claim that
     holding it costs money, which no plan here says. */
  const s = scenarioOf(grant({ strike: 25 }), PRICE, ASOF);
  assert.equal(s.value, 0);
  assert.equal(s.withheld, undefined, "worth nothing is an answer, not an absence");
});

test("a price exactly at the strike is zero, and one cent above is not", () => {
  assert.equal(scenarioOf(grant({ strike: 10 }), PRICE, ASOF).value, 0);
  assert.equal(scenarioOf(grant({ strike: 9.99 }), PRICE, ASOF).value, 24);
});

test("no strike means the whole price counts, which is what an RSU is", () => {
  const s = scenarioOf(grant({ kind: "rsu", strike: null }), PRICE, ASOF);
  assert.equal(s.value, 24_000, "10 × 2,400");
});

test("a zero strike is a nil-cost plan and behaves like no strike", () => {
  assert.equal(scenarioOf(grant({ strike: 0 }), PRICE, ASOF).value, 24_000);
});

/* --------------------------------- the hurdle ------------------------------ */

test("BELOW A HURDLE THE SCENARIO IS NOTHING, not a proportion of something", () => {
  /* GERMAN VSOPs ROUTINELY CARRY ONE, and a scenario that ignores it is wrong in
     the optimistic direction — the worst direction for a figure somebody might
     resign over. It is a separate gate from the strike: below it the plan pays
     nothing AT ALL, whatever the strike would have allowed. */
  const s = scenarioOf(grant({ hurdle: 15 }), PRICE, ASOF);
  assert.equal(s.value, 0);
  assert.equal(s.belowHurdle, true, "and the screen can say why it is nought");
});

test("at the hurdle the arithmetic resumes, and the two gates are not confused", () => {
  /* THE HURDLE IS NOT A SECOND STRIKE. At a price of 10 with a hurdle of 10 and a
     strike of 1, the payout is (10 − 1) × vested — nine, not zero, and not one. */
  const s = scenarioOf(grant({ hurdle: 10 }), PRICE, ASOF);
  assert.equal(s.belowHurdle, false);
  assert.equal(s.value, 21_600);
});

test("a hurdle above the strike still floors at the strike once cleared", () => {
  const s = scenarioOf(grant({ strike: 8, hurdle: 5 }), PRICE, ASOF);
  assert.equal(s.value, 4_800, "(10 − 8) × 2,400");
});

/* ------------------------------ withheld cases ----------------------------- */

test("NO PRICE ON FILE IS WITHHELD WITH A REASON, never a zero", () => {
  /* €0 WOULD TELL A READER THEIR EQUITY IS WORTHLESS when what happened is that
     nobody has said what the company is worth. `Stat` and `Hero` take a reason
     rather than a dash for exactly this, and the reason names the condition
     rather than the absence. */
  const s = scenarioOf(grant(), null, ASOF);
  assert.equal(s.value, null);
  assert.equal(s.withheld, NO_PRICE);
  assert.match(s.withheld!, /share price/i);
  assert.ok(s.withheld!.length > 20, "a reason, not a word");
});

test("no vesting schedule withholds too, and says which input is missing", () => {
  /* A DIFFERENT GAP AND A DIFFERENT SENTENCE. The price is on file; what is not
     known is how many units have vested, and telling the reader to enter a price
     they already entered would send them the wrong way. */
  const s = scenarioOf(grant({ vesting: null }), PRICE, ASOF);
  assert.equal(s.value, null);
  assert.match(s.withheld!, /vesting schedule/i);
  assert.notEqual(s.withheld, NO_PRICE);
});

test("nothing vested yet is zero rather than withheld — that is a known figure", () => {
  const s = scenarioOf(grant(), PRICE, "2024-06-01");
  assert.equal(s.value, 0);
  assert.equal(s.held, 0);
  assert.equal(s.withheld, undefined);
});

/* ------------------------ the two forms of assumption ---------------------- */

test("a valuation and a share count produce the same figure as the price would", () => {
  /* A FUNDING ANNOUNCEMENT IS USABLE DIRECTLY. Nobody is told "your company
     raised at €400m" in euros per share, and making the reader divide is asking
     them to do the arithmetic this app exists to do. */
  const fromPrice = assumptionFrom({ sharePrice: 10, on: "2026-01-01", source: "round" });
  const fromValuation = assumptionFrom({
    valuation: 100_000_000, fullyDilutedShares: 10_000_000,
    on: "2026-01-01", source: "round",
  });

  assert.equal(fromValuation!.sharePrice, 10);
  assert.equal(scenarioOf(grant(), fromValuation, ASOF).value,
    scenarioOf(grant(), fromPrice, ASOF).value);
});

test("the share count travels with the assumption, so ownership can be derived", () => {
  const a = assumptionFrom({
    valuation: 100_000_000, fullyDilutedShares: 10_000_000,
    on: "2026-01-01", source: "round",
  });
  assert.equal(a!.fullyDilutedShares, 10_000_000);
  assert.equal(assumptionFrom({ sharePrice: 10, on: "2026-01-01", source: "round" })!
    .fullyDilutedShares, null, "a bare price says nothing about the denominator");
});

test("OWNERSHIP IS DERIVED FROM THE COUNT, never typed", () => {
  /* TYPED, THE TWO CAN DISAGREE — and the one that decides a payout is the share
     count, so a percentage somebody entered by hand is a second answer that
     silently wins on the screen and loses in the arithmetic. */
  assert.equal(ownershipOf(10_000, 10_000_000), 0.1);
  assert.equal(ownershipOf(0, 10_000_000), 0);
  assert.equal(ownershipOf(10_000, null), null, "no denominator, no percentage");
  assert.equal(ownershipOf(10_000, 0), null, "and never a division by zero");
});

test("an assumption that does not describe a price is refused rather than guessed", () => {
  assert.equal(assumptionFrom(null), null);
  assert.equal(assumptionFrom({ on: "2026-01-01", source: "round" }), null,
    "a date and a source with no figure is not an assumption");
  assert.equal(assumptionFrom({ valuation: 100, on: "2026-01-01", source: "round" }), null,
    "a valuation with no share count cannot become a price");
  assert.equal(assumptionFrom({ sharePrice: 10, on: "", source: "round" }), null,
    "an undated assumption is the thing this section refuses to have");
  assert.equal(assumptionFrom({ sharePrice: -1, on: "2026-01-01", source: "round" }), null);
});

test("the three sources are ranked, because they are not equally good", () => {
  /* A BID SOMEBODY ACTUALLY MADE OUTRANKS A GUESS, the way Property already
     ranks `valueBasis`. The ranking is not used to pick between them — there is
     only ever one on file — it is used to say how much to trust the one there is. */
  assert.deepEqual(PRICE_SOURCES.map((s) => s.key), ["round", "secondary", "estimate"]);
  const rank = (k: string) => PRICE_SOURCES.findIndex((s) => s.key === k);
  assert.ok(rank("round") < rank("secondary"));
  assert.ok(rank("secondary") < rank("estimate"));
  for (const s of PRICE_SOURCES) assert.ok(s.label.length > 0 && s.blurb.length > 10);
});

/* --------------------------------- the total ------------------------------- */

/* THE TOTAL IS NOT HERE, AND THAT IS THE POINT. A `summariseScenario` taking one
   assumption for every Grant lived in this file and had four passing cases — on a
   shape the app never produces. A price is a fact about a COMPANY, so a reader
   with three employers has three of them, and each converts at its own date. The
   total lives in `equity-present.ts`, where the employers are, and
   `equity-price.test.ts` asserts it against a real database with two currencies
   and a planted rate. Four cases that pass by construction are worse than none. */

/* -------------------------------- the promise ------------------------------ */

test("A PRICE IN ONE CURRENCY AND A GRANT IN ANOTHER IS WITHHELD, not converted", () => {
  /* TWO CURRENCIES IN ONE SUBTRACTION. `price − strike` across a boundary
     produces a number that looks entirely ordinary and means nothing, which is
     the non-negotiable this codebase repeats. Converting here would need a date,
     and the only one that could be defended is one nobody was asked about — so
     the conflict is surfaced, as AGENTS.md asks, rather than resolved. */
  const s = scenarioOf(grant({ currency: "USD" }), PRICE, ASOF);
  assert.equal(s.value, null);
  assert.match(s.withheld!, /EUR/);
  assert.match(s.withheld!, /USD/);
});

test("a dollar grant against a dollar price computes, and stays in dollars", () => {
  /* CONVERSION IS THE READ MODEL'S JOB, at the rate on the ASSUMPTION's date —
     this module has no rates and must not guess one. */
  const usd: Assumption = { ...PRICE, currency: "USD" };
  const s = scenarioOf(grant({ currency: "USD" }), usd, ASOF);
  assert.equal(s.value, 21_600);
  assert.equal(s.currency, "USD");
});

test("nothing here reads a clock, so the same inputs answer the same twice", () => {
  const g = grant();
  assert.deepEqual(scenarioOf(g, PRICE, "2026-03-04"), scenarioOf(g, PRICE, "2026-03-04"));
  assert.notDeepEqual(scenarioOf(g, PRICE, "2026-03-04"), scenarioOf(g, PRICE, "2027-03-04"));
});

test("the assumption travels with every figure produced from it", () => {
  /* PRINTED BESIDE THE NUMBER, WHICH IS THE POINT OF RETURNING IT. A reader who
     screenshots a Scenario value and starts thinking of it as money is the
     failure mode the whole spec is written around; the first defence is that the
     figure never appears without the guess it rests on. */
  const s = scenarioOf(grant(), PRICE, ASOF);
  assert.equal(s.assumption?.sharePrice, 10);
  assert.equal(s.assumption?.on, "2026-01-01");
  assert.equal(s.assumption?.source, "round");
});

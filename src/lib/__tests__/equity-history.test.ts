import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GRANT_STATES, isGrantState, liquidatedUnits, scenarioOf, stateLabel, vestingOf,
  type Assumption, type Grant, type Liquidation, type VestingTerms,
} from "@/lib/equity";

/* ---------------------------------------------------------------------------
   Every Grant the reader has ever held, including the ones that paid nothing.

   A HISTORY WITH THE NOUGHTS REMOVED OVERSTATES WHAT EQUITY HAS BEEN WORTH. A
   cancelled grant is part of the record — deleting it would leave a career of
   four grants looking like a career of three good ones, which is the flattering
   version and the false one.

   THE STATE IS SET BY HAND AND NEVER INFERRED. No feed will ever report a
   bad-leaver forfeiture, and there is no arrangement of dates from which the app
   could work out that somebody resigned badly. Guessing here is the failure §2.8
   of the ROADMAP was killed for, on a field where the guess decides whether the
   reader is told they have anything at all.

   THE OUTCOME AND ITS CAUSE ARE SEPARATE. "Cancelled" is what happened;
   "bad leaver" is why. One field holding both would make every reason a new state
   and every state a new branch.

   A LIQUIDATED UNIT CANNOT BE PAID FOR TWICE. That is the rule these cases exist
   to hold: units that have already converted into money are out of the Scenario,
   because the money they became is in the bank account the reader already counts.
--------------------------------------------------------------------------- */

const TERMS: VestingTerms = {
  start: "2024-01-01", cliffMonths: 12, totalMonths: 48, intervalMonths: 1,
};
const PRICE: Assumption = { sharePrice: 10, currency: "EUR", on: "2026-01-01", source: "round" };
/** Two years in: 2,400 of 4,800 units vested. */
const ASOF = "2026-01-01";

let seq = 0;
function grant(over: Partial<Grant> = {}): Grant {
  seq += 1;
  return {
    id: seq, employerId: 1, employer: "Acme GmbH", kind: "vsop",
    units: 4_800, grantedOn: "2024-01-01", currency: "EUR", strike: 1, hurdle: null,
    note: null, leftOn: null, vesting: TERMS, stated: [],
    state: "live", stateReason: null, liquidations: [],
    ...over,
  };
}

let lq = 0;
function liquidation(over: Partial<Liquidation> = {}): Liquidation {
  lq += 1;
  return {
    id: lq, units: 1_000, amount: 9_000, gross: null, currency: "EUR",
    receivedOn: "2025-11-30", dueOn: null, transactionId: null, note: null,
    ...over,
  };
}

/* --------------------------------- the states ------------------------------ */

test("the five states are the five, and each says whether it paid anything", () => {
  assert.deepEqual(GRANT_STATES.map((s) => s.key),
    ["live", "liquidated", "partially-liquidated", "cancelled", "expired"]);

  /* CANCELLED AND EXPIRED ARE THE NOUGHTS, and the flag is what lets a screen
     say so without a second list somewhere disagreeing about which is which. */
  const paid = (k: string) => GRANT_STATES.find((s) => s.key === k)!.paid;
  assert.equal(paid("liquidated"), true);
  assert.equal(paid("partially-liquidated"), true);
  assert.equal(paid("cancelled"), false);
  assert.equal(paid("expired"), false);
  assert.equal(paid("live"), false, "a live grant has not paid anything YET");
});

test("a state arrives from a form, so anything else is refused", () => {
  assert.equal(isGrantState("cancelled"), true);
  assert.equal(isGrantState("partially-liquidated"), true);
  assert.equal(isGrantState("forfeited"), false, "a cause is not an outcome");
  assert.equal(isGrantState("Cancelled"), false, "the stored spelling is lower case");
  assert.equal(isGrantState(""), false);
});

test("every state has a label, and none of them is the cause", () => {
  /* "Cancelled" IS THE OUTCOME AND "bad leaver" IS THE REASON. A label that said
     "Forfeited (bad leaver)" would fold the cause into the state and make every
     reason somebody could have a new state. */
  assert.equal(stateLabel("partially-liquidated"), "Partially liquidated");
  for (const s of GRANT_STATES) {
    assert.ok(s.label.length > 0);
    assert.ok(!/leaver|resign|fired|wound up/i.test(s.label),
      `"${s.label}" is a cause wearing an outcome's clothes`);
  }
});

/* ----------------------------- partial liquidation ------------------------- */

test("liquidated units come off what is still held, and the rest stays live", () => {
  /* A SECONDARY IS HOW THESE ACTUALLY PAY OUT. Twenty per cent of the vested
     units bought, the rest still running — a model without it forces the reader
     to lie about their own history in one direction or the other. */
  const g = grant({ liquidations: [liquidation({ units: 1_000 })] });
  const v = vestingOf(g, ASOF);

  assert.equal(v.vested, 2_400, "the schedule still vested what it vested");
  assert.equal(v.liquidated, 1_000);
  assert.equal(v.held, 1_400, "and 1,400 vested units are still the reader's to be paid for");
});

test("A LIQUIDATED UNIT IS NOT IN THE SCENARIO, because it already became money", () => {
  /* THE ANTI-DOUBLE-COUNT RULE, in the arithmetic rather than only at the
     transaction link. A unit that was bought out is cash in a bank account the
     app already counts; pricing it again under a hypothetical share price would
     report the same unit twice, once as money and once as a maybe. */
  const plain = scenarioOf(grant(), PRICE, ASOF);
  const partly = scenarioOf(grant({ liquidations: [liquidation({ units: 1_000 })] }), PRICE, ASOF);

  assert.equal(plain.value, 21_600, "(10 − 1) × 2,400");
  assert.equal(partly.value, 12_600, "(10 − 1) × 1,400 — the sold units are gone");
});

test("liquidating everything vested leaves a scenario of nothing, not a withheld one", () => {
  const g = grant({ state: "liquidated", liquidations: [liquidation({ units: 2_400 })] });
  const s = scenarioOf(g, PRICE, ASOF);
  assert.equal(s.value, 0, "worth nothing more is an answer");
  assert.equal(s.withheld, undefined);
});

test("liquidating more than has vested does not invent negative units", () => {
  /* A DATA ERROR RATHER THAN A CASE, but the floor is what stops it becoming a
     NEGATIVE Scenario value — which would read as the grant owing money. */
  const g = grant({ liquidations: [liquidation({ units: 9_999 })] });
  const v = vestingOf(g, ASOF);
  assert.equal(v.held, 0);
  assert.equal(scenarioOf(g, PRICE, ASOF).value, 0);
});

test("several liquidations add up against the same grant", () => {
  const g = grant({
    liquidations: [liquidation({ units: 400 }), liquidation({ units: 600 })],
  });
  assert.equal(liquidatedUnits(g), 1_000);
  assert.equal(vestingOf(g, ASOF).held, 1_400);
});

test("a grant with no liquidations holds everything it has vested", () => {
  const v = vestingOf(grant(), ASOF);
  assert.equal(v.liquidated, 0);
  assert.equal(v.held, v.vested);
});

test("a grant with no schedule still reports what was liquidated out of it", () => {
  /* THE TWO ARE INDEPENDENT FACTS. Not knowing the vesting schedule does not make
     the payout unknown — the money arrived and the reader recorded it. `held` is
     what cannot be worked out, and it says so rather than guessing zero. */
  const g = grant({ vesting: null, liquidations: [liquidation({ units: 500 })] });
  const v = vestingOf(g, ASOF);
  assert.equal(v.vested, null);
  assert.equal(v.held, null);
  assert.equal(v.liquidated, 500, "recorded, and not conditional on a schedule existing");
});

/* -------------------------------- the history ------------------------------ */

test("a cancelled grant is worth nothing and is still a grant", () => {
  /* IT STAYS IN THE LIST. Deleting it would leave a career of four grants looking
     like a career of three good ones — the flattering version, and the false one. */
  const g = grant({ state: "cancelled", stateReason: "plan wound up on the acquisition" });
  assert.equal(scenarioOf(g, PRICE, ASOF).value, 0);
  assert.equal(liquidatedUnits(g), 0);
  assert.equal(g.stateReason, "plan wound up on the acquisition");
});

test("an expired grant is worth nothing, and expiry is not cancellation", () => {
  const expired = grant({ state: "expired", stateReason: "window closed 90 days after leaving" });
  assert.equal(scenarioOf(expired, PRICE, ASOF).value, 0);
  assert.notEqual(stateLabel("expired"), stateLabel("cancelled"));
});

test("a grant that ended pays nothing however good the price is", () => {
  /* THE PRICE IS IRRELEVANT ONCE THE GRANT IS OVER, and this is the case where a
     Scenario would otherwise be actively misleading: a reader whose plan was
     wound up does not want to be shown what it WOULD have come to. */
  const rich: Assumption = { ...PRICE, sharePrice: 1_000 };
  for (const state of ["cancelled", "expired"] as const) {
    const s = scenarioOf(grant({ state }), rich, ASOF);
    assert.equal(s.value, 0, `${state} still priced something`);
    assert.equal(s.endedWithNothing, true, "and the screen can say why it is nought");
  }
});

test("a live grant is not marked as having ended with nothing", () => {
  assert.equal(scenarioOf(grant(), PRICE, ASOF).endedWithNothing, false);
});

/* ---------------------------------------------------------------------------
   A GRANT THAT WAS BOUGHT OUT, AND THE PAYOUT NOBODY HAS TYPED IN YET.

   Picture a reader with two awards from an employer that was acquired, marked
   liquidated with no payout rows, so `held` was still the full vested count —
   and the section priced them at a share price dated AFTER the acquisition, then
   added the result to a live grant from a different employer to make one hero
   figure. What such a reader needs: a figure that does not mix money already
   received with potential money from newer grants.

   THE FAULT IS THE GAP, NOT THE STATE. Where the payouts account for the units,
   nought is the right answer and says something true. Where they do not, the
   honest answer is neither a price nor a nought.
--------------------------------------------------------------------------- */

test("A BOUGHT-OUT GRANT WITH NO PAYOUT ON FILE IS WITHHELD, NOT PRICED", () => {
  const g = grant({ state: "liquidated" });
  const s = scenarioOf(g, PRICE, ASOF);
  assert.equal(s.value, null, "it was priced, at a share price dated after the exit");
  assert.match(s.withheld!, /converted into money/);
  assert.match(s.withheld!, /no payout on file/,
    "and the reason says what to do about it, not merely that it refused");
});

test("…and the reason names the units nobody has accounted for", () => {
  /* Actionable rather than a refusal: the reader has a settlement letter and the
     sentence tells them which number is missing from it. */
  const g = grant({ state: "liquidated" });
  assert.match(scenarioOf(g, PRICE, ASOF).withheld!, /2400 of its units/);
});

test("recording the payout settles it, and the answer becomes nought", () => {
  /* Not withheld any more: every vested unit is accounted for, so "worth nothing
     MORE" is a true and useful answer. This is the case the older assertion above
     pins, and it must survive the change. */
  const g = grant({ state: "liquidated", liquidations: [liquidation({ units: 2_400 })] });
  const s = scenarioOf(g, PRICE, ASOF);
  assert.equal(s.value, 0);
  assert.equal(s.withheld, undefined);
});

test("A PARTIAL BUY-OUT IS STILL PRICED, on the units that are left", () => {
  /* `partially-liquidated` is not an ended state, and it must not reach the
     branch above: some units became money and the rest are still running. */
  const g = grant({
    state: "partially-liquidated", liquidations: [liquidation({ units: 1_000 })],
  });
  const s = scenarioOf(g, PRICE, ASOF);
  assert.equal(s.value, 12_600, "(10 − 1) × the 1,400 still held");
  assert.equal(s.withheld, undefined);
});

test("AN AGREED PAYOUT TAKES THE UNITS EVEN THOUGH THE MONEY HAS NOT ARRIVED", () => {
  /* A real acquisition settled 30% on signing and 70% eight months later. The
     units went with the deal, not with the instalments — so pricing them against
     today's share price while waiting for the second cheque would report the same
     units as both a receivable and a maybe. */
  const g = grant({
    state: "liquidated",
    liquidations: [liquidation({ units: 2_400, receivedOn: null, dueOn: "2027-06-01" })],
  });
  assert.equal(vestingOf(g, ASOF).held, 0, "the units are gone");
  assert.equal(scenarioOf(g, PRICE, ASOF).value, 0, "and nothing is left to price");
});

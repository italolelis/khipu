import assert from "node:assert/strict";
import { test } from "node:test";
import { grossPayout, type Assumption, type Grant, type VestingTerms } from "@/lib/equity";

/* ---------------------------------------------------------------------------
   The figure the app was asking the reader for, and already had.

   A SETTLEMENT LETTER IS ONE SUBTRACTION AND ONE MULTIPLICATION. The real one
   this was written from reads "(acquisition share price − strike price) × vested
   shares = gross payout", and every term of it is already on file: the price on
   the employer, the strike on the grant, the units in the form. The owner's
   words: "I don't want to tell you how much I received, you need to tell me."

   GROSS, AND NEVER NET. What arrives is after income tax and social security,
   which depend on a payslip this app has never seen — khipu-private#46 rules out any tax
   figure at vest, at exercise and at payout. So the derived figure is the one the
   letter states, and the net is OBSERVED: it is whatever the deposit says.

   WITHHELD RATHER THAN GUESSED WHEN AN INPUT IS MISSING, on the same terms as
   everything else in this section, and the reason has to name the missing input
   because it is the reader's next action.
--------------------------------------------------------------------------- */

const TERMS: VestingTerms = {
  start: "2023-02-01", cliffMonths: 12, totalMonths: 48, intervalMonths: 12,
};
/** The acquisition price, as an employer's price on file. */
const PRICE: Assumption = { sharePrice: 2_004.76, currency: "EUR", on: "2025-11-03", source: "round" };

let seq = 0;
function grant(over: Partial<Grant> = {}): Grant {
  seq += 1;
  return {
    id: seq, employerId: 1, employer: "Acme GmbH", kind: "vsop",
    units: 168, grantedOn: "2023-02-01", currency: "EUR", strike: 1_144, hurdle: null,
    note: null, leftOn: null, vesting: TERMS, stated: [],
    state: "live", stateReason: null, liquidations: [],
    ...over,
  };
}

test("THE LETTER'S OWN ARITHMETIC, to the cent", () => {
  /* "(acquisition share price of 2,004.76 − strike price of 1,144) × 84 vested
     shares = gross payout of 72,303.84". */
  const r = grossPayout(grant(), PRICE, 84);
  assert.equal(r.gross, 72_303.84);
  assert.equal(r.perUnit, 860.76);
  assert.equal(r.currency, "EUR");
});

test("…and the second grant of the same settlement", () => {
  /* "(2,004.76 − 1.00) × 36 = 72,135.36". A different strike on the same price,
     which is exactly why the strike lives on the grant and the price on the
     employer. */
  assert.equal(grossPayout(grant({ strike: 1 }), PRICE, 36).gross, 72_135.36);
});

test("a grant with no strike is the whole price", () => {
  /* Every RSU. `?? 0` rather than a refusal, because "no strike" is a stated fact
     about the plan and not a missing input. */
  assert.equal(grossPayout(grant({ strike: null }), PRICE, 10).gross, 20_047.6);
});

test("A PRICE BELOW THE STRIKE IS NOUGHT, NOT A NEGATIVE PAYOUT", () => {
  /* An underwater grant pays nothing. A negative gross would read as the reader
     owing money to settle an award. */
  const cheap: Assumption = { ...PRICE, sharePrice: 500 };
  assert.equal(grossPayout(grant(), cheap, 84).gross, 0);
});

test("below a hurdle it is nought whatever the strike says", () => {
  /* The hurdle is a separate gate and the bug worth naming is confusing the two:
     below it the payout is nothing, not the difference from the hurdle. */
  assert.equal(grossPayout(grant({ hurdle: 3_000 }), PRICE, 84).gross, 0);
  assert.equal(grossPayout(grant({ hurdle: 1_500 }), PRICE, 84).gross, 72_303.84,
    "and above it the strike arithmetic is untouched");
});

test("NO PRICE IS A WITHHELD FIGURE NAMING WHAT IS MISSING", () => {
  /* Nought would say the settlement paid nothing. The reason is the reader's next
     action, so it says which field to fill in rather than that it refused. */
  const r = grossPayout(grant(), null, 84);
  assert.equal(r.gross, null);
  assert.match(r.withheld!, /price/);
  assert.match(r.withheld!, /employer/, "and where to put it");
});

test("two currencies in one subtraction is refused, not converted", () => {
  /* The same refusal `scenarioOf` makes. Converting would need a date nobody was
     asked about, and the wrong answer here looks entirely ordinary. */
  const usd: Assumption = { ...PRICE, currency: "USD" };
  const r = grossPayout(grant(), usd, 84);
  assert.equal(r.gross, null);
  assert.match(r.withheld!, /USD/);
  assert.match(r.withheld!, /EUR/);
});

test("no units yet is a prompt, not a zero", () => {
  /* The form derives as the reader types, so this is the state it opens in. A
     nought sitting in the gross field before anything is entered would look like
     an answer. */
  for (const bad of [0, -5, Number.NaN]) {
    const r = grossPayout(grant(), PRICE, bad);
    assert.equal(r.gross, null);
    assert.match(r.withheld!, /units/);
  }
});

test("a fraction of the units gives a fraction of the money", () => {
  /* An instalment settles part of the award. The arithmetic is linear and there
     is no rounding surprise at the cent, which matters because the reader is
     checking it against a letter. */
  const whole = grossPayout(grant(), PRICE, 84).gross!;
  const part = grossPayout(grant(), PRICE, 42).gross!;
  assert.equal(part * 2, whole);
});

test("nothing here reads a clock or a schedule", () => {
  /* A payout is settled on units somebody agreed, not on what a vesting schedule
     says has vested today — the two differ for exactly the leaver this section
     just learned about, and the letter is the authority. */
  const g = grant({ vesting: null, leftOn: "2024-01-01" });
  assert.equal(grossPayout(g, PRICE, 84).gross, 72_303.84);
});

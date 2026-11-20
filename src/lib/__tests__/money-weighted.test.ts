import assert from "node:assert/strict";
import { test } from "node:test";
import { moneyWeighted } from "@/lib/performance";

/* ---------------------------------------------------------------------------
   THE RETURN THAT COUNTS WHEN YOU PAID IN — and what to say when there is none.

   The solver returned `undefined` for three different reasons since it was written
   and had NO TESTS AT ALL: fewer than two dated flows, flows that never change
   sign, and flows whose rate lies outside any plausible range. The screen printed
   an em dash for all three under a caption describing what the figure WOULD have
   meant, so a reader could not tell a missing input from a broken app.

   ONE FIELD, EITHER A RATE OR A REASON. It began as two exports over one decision
   — a rate function and a reason function — with a test here asserting they could
   never disagree. A union says that instead, so the property is held rather than
   checked, and the caller has no third branch to invent a sentence for. What is
   left to test is the arithmetic and the WORDING of each refusal, since the
   wording is the entire product: "needs money in and money out" is actionable,
   "unavailable" is not.
--------------------------------------------------------------------------- */

const flow = (date: string, amount: number) => ({ date, amount });

/** A real shape: money in, then the position's value at the end. */
const SOLVABLE = [flow("2024-01-01", -1000), flow("2025-01-01", 1100)];

/** The reason, or a failure naming what came back instead. */
const reasonFor = (flows: Array<{ date: string; amount: number }>) => {
  const r = moneyWeighted(flows);
  assert.ok(!("rate" in r), `expected no rate, got ${JSON.stringify(r)}`);
  return r.withheld;
};

test("A SOLVABLE HISTORY HAS A RATE AND NO REASON", () => {
  const r = moneyWeighted(SOLVABLE);
  assert.ok("rate" in r, "a year of 10% growth has a money-weighted return");
  assert.ok(Math.abs(r.rate - 10) < 0.5, `expected about 10%, got ${r.rate}`);
  /* The union is what makes this structural: a rate and a reason cannot both be
     present, so there is nothing to assert about their agreement. */
  assert.equal("withheld" in r, false);
});

test("ONE FLOW IS NOT A HISTORY, and the reason says what is missing", () => {
  /* The state a brand-new portfolio is in: one purchase, no valuation after it.
     "Not enough movements yet" is a wait — the reader does nothing. */
  assert.match(reasonFor([flow("2024-01-01", -1000)]), /two/i,
    "the reason has to name the condition, not the failure");
});

test("FLOWS IN ONE DIRECTION HAVE NO RATE AT ALL, and that is the common case", () => {
  /* Every euro paid in and nothing valued at the end — arithmetically there is no
     rate, because a return needs both ends. A portfolio that has only ever been
     paid into reaches this, so the sentence is about MONEY rather than about roots
     and brackets. */
  assert.match(
    reasonFor([flow("2024-01-01", -1000), flow("2024-06-01", -500)]),
    /in and .*out|out and .*in/i,
  );
  // And the mirror: everything out and nothing in.
  assert.ok(reasonFor([flow("2024-01-01", 1000), flow("2024-06-01", 500)]));
});

test("a rate outside any plausible range is refused rather than reported", () => {
  /* Bisection brackets −99%..+1,000%; a set whose root lies outside cannot be
     solved and must not be reported as the edge of the bracket. Losing almost
     everything within a month is the shape that does it.
     MATCHED ON THE BOUNDS, not on a word like "range": rewording the sentence
     cannot break this, while dropping the fact it states would. */
  const r = reasonFor([flow("2024-01-01", -1000), flow("2024-01-31", 0.01)]);
  assert.match(r, /no rate/i);
  assert.match(r, /1,000%/, "the reason has to say what range was searched");
});

test("an empty history is refused rather than dividing by nothing", () => {
  assert.ok(reasonFor([]));
});

test("EVERY REASON NAMES A CONDITION, because that is the whole point of having one", () => {
  /* The failure mode this guards is a sentence that restates the absence —
     "unavailable", "no data" — which is what the tile said for years by saying
     nothing. Every branch of the solver is exercised here, so a new one cannot be
     added with an empty or evasive reason and go unnoticed. */
  const unhelpful = /^(not available|unavailable|no data|none|n\/a)\.?$/i;
  for (const flows of [
    [],
    [flow("2024-01-01", -1000)],
    [flow("2024-01-01", -1000), flow("2024-06-01", -500)],
    [flow("2024-01-01", 1000), flow("2024-06-01", 500)],
    [flow("2024-01-01", -1000), flow("2024-01-31", 0.01)],
  ]) {
    const reason = reasonFor(flows);
    assert.ok(reason.length > 20, `too terse to act on: "${reason}"`);
    assert.doesNotMatch(reason, unhelpful, `restates the absence: "${reason}"`);
  }
});

test("a real multi-purchase history still solves", () => {
  /* Two purchases and a closing value, which is what an ordinary savings plan
     looks like — the case that must NOT be refused, or the tile would go quiet on
     the reader it was built for. */
  const r = moneyWeighted([
    flow("2024-01-01", -1000), flow("2024-07-01", -1000), flow("2025-01-01", 2400),
  ]);
  assert.ok("rate" in r, "an ordinary savings plan was refused a rate");
  assert.ok(r.rate > 0);
});

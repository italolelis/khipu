import assert from "node:assert/strict";
import { test } from "node:test";
import { carryEnrichment, type PriorEnrichment } from "../enrichment";

/* ---------------------------------------------------------------------------
   Carrying a market value across the delete-and-rewrite an import performs.

   The rule under test is that a COMPUTED value is carried as a price and a
   MANUAL one as a total, because the share count is exactly what a rebuild is
   there to change.
--------------------------------------------------------------------------- */

const provider = (marketValue: number, shares: number | null): PriorEnrichment => ({
  marketValue, shares, marketValueAsOf: "2026-09-10", marketValueSource: "provider",
});

test("NOTHING STORED, NOTHING CARRIED", () => {
  assert.equal(carryEnrichment(10, undefined), null);
});

test("AN UNCHANGED SHARE COUNT KEEPS THE SAME VALUE", () => {
  const carried = carryEnrichment(10, provider(1_500, 10));
  assert.equal(carried?.marketValue, 1_500);
});

test("and it keeps it EXACTLY, so repeated imports cannot drift", () => {
  /* A redundant re-upload is the common case. Dividing by a share count and
     multiplying it back returns a value a few bits off, which would then be
     the input to the next import — a rounding error that compounds. */
  const awkward = provider(1_000, 3);
  let value = 1_000;
  for (let i = 0; i < 50; i++) {
    value = carryEnrichment(3, { ...awkward, marketValue: value })!.marketValue;
  }
  assert.equal(value, 1_000, "fifty re-imports moved a value nobody changed");
});

test("THE PRICE IS CARRIED, NOT THE TOTAL", () => {
  /* The bug that cost real money, in one assertion. €1,500 over 10 shares is
     €150 a share; five more shares is €2,250, not the €1,500 that was stored. */
  const carried = carryEnrichment(15, provider(1_500, 10));
  assert.equal(carried?.marketValue, 2_250);
});

test("and it holds when the rebuild SHRINKS a position", () => {
  /* The depot case: a transfer out finally arrived and 20 shares became 2.
     Carrying the total would value a tenth of the position at the whole price. */
  const carried = carryEnrichment(2, provider(3_000, 20));
  assert.equal(carried?.marketValue, 300);
});

test("THE OBSERVATION DATE AND SOURCE TRAVEL WITH IT", () => {
  /* Recomputed at a stored price, so the reader has to be able to see the
     price is three days old. Restamping it as today would be a lie. */
  const carried = carryEnrichment(15, provider(1_500, 10));
  assert.equal(carried?.marketValueAsOf, "2026-09-10");
  assert.equal(carried?.marketValueSource, "provider");
});

const manual = (marketValue: number, shares: number | null): PriorEnrichment => ({
  marketValue, shares, marketValueAsOf: "2026-09-01", marketValueSource: "manual",
});

test("A MANUAL FIGURE IS KEPT WHILE THE SHARE COUNT HOLDS STILL", () => {
  /* Typed in as a total and ranked above a computed one, so as long as it
     still describes the same position it is carried untouched. */
  const carried = carryEnrichment(10, manual(1_500, 10));
  assert.equal(carried?.marketValue, 1_500);
  assert.equal(carried?.marketValueSource, "manual");
});

test("A MANUAL FIGURE IS DROPPED WHEN THE REBUILD MOVES THE SHARES", () => {
  /* It states a total, so it cannot be rescaled into a price — and once the
     share count moves, the total describes a position that no longer exists.
     Unpriced asks to be entered again; a confident wrong number does not. */
  assert.equal(carryEnrichment(15, manual(1_500, 10)), null);
});

test("and the thirtyfold overstatement it would otherwise produce", () => {
  /* The regression that matters. €10,000 typed against 20.63 shares, struck
     against the 0.63 that remained after a transfer out, reads as a 30x gain.
     `valueHoldings` declines to correct a manual figure and the portfolio
     counts the row as priced, so nothing downstream would catch it. */
  assert.equal(carryEnrichment(0.62649, manual(10_000, 20.62649)), null);
});

test("a manual figure with no share basis stored is kept", () => {
  /* Nothing recorded says the position moved, so the user's own figure is
     better than discarding it. */
  const carried = carryEnrichment(15, manual(900, null));
  assert.equal(carried?.marketValue, 900);
});

test("NO PRICE CAN BE RECOVERED WITHOUT BOTH SHARE COUNTS", () => {
  /* Unpriced is the honest answer. Every alternative puts a number on screen
     that no price supports. */
  assert.equal(carryEnrichment(15, provider(1_500, null)), null, "no denominator");
  assert.equal(carryEnrichment(15, provider(1_500, 0)), null, "zero denominator");
  assert.equal(carryEnrichment(null, provider(1_500, 10)), null, "no new share count");
  assert.equal(carryEnrichment(undefined, provider(1_500, 10)), null, "share count absent");
});

test("a fractional rebuild is carried at full precision", () => {
  /* 20.62649 shares at €10,000 is €484.81 a share; the 0.62649 that
     actually remained is €303.73, and rounding early would show it wrong. */
  const carried = carryEnrichment(0.62649, provider(10_000, 20.62649));
  assert.ok(carried);
  assert.ok(Math.abs(carried.marketValue - 303.73) < 0.01,
    `expected about 303.73, got ${carried.marketValue}`);
});

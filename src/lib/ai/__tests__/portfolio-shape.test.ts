import assert from "node:assert/strict";
import { test } from "node:test";
import { analysePortfolio } from "@/lib/portfolio";
import { portfolioShape } from "../portfolio-brief";

/* ---------------------------------------------------------------------------
   What the advice cache is keyed on, for the holdings half of the prompt.

   THE WHOLE ALLOCATION TABLE WAS IN THE KEY, MARKET VALUES INCLUDED. When the
   portfolio review folded into the advice call, the table joined the cache key
   so a repriced holding would invalidate a stale review. It did — and so did
   every price tick. Any sync that moved a price looked like new data, and the
   plan was rewritten at Opus prices after a Kraken sync that imported nothing:
   five calls in one evening against none in the twelve days before.

   So the key is the portfolio's SHAPE: which positions, whether each is
   priced, and its weight to the nearest percent. A 1% move in a price is not a
   reason to rethink a plan; a position appearing, going, or drifting a whole
   point of the portfolio is.
--------------------------------------------------------------------------- */

const book = (vwce: number, bond: number) => analysePortfolio([
  { name: "Vanguard FTSE All-World", isin: "IE00BK5BQT80", value: 50_000, marketValue: vwce },
  { name: "Global Aggregate Bond", isin: "IE00BG47KH54", value: 10_000, marketValue: bond },
]);

test("A PRICE THAT MOVES A LITTLE LEAVES THE KEY WHERE IT WAS", () => {
  /* 73,588 → 74,100 is a 0.7% move in the largest position and changes no
     weight at the whole percent. Under the old key this alone re-billed. */
  assert.equal(portfolioShape(book(73_588, 12_663)), portfolioShape(book(74_100, 12_663)));
});

test("A POSITION ARRIVING OR LEAVING MOVES IT", () => {
  const more = analysePortfolio([
    { name: "Vanguard FTSE All-World", isin: "IE00BK5BQT80", value: 50_000, marketValue: 73_588 },
    { name: "Global Aggregate Bond", isin: "IE00BG47KH54", value: 10_000, marketValue: 12_663 },
    { name: "BTC", value: 1_000, marketValue: 990, assetClass: "crypto" },
  ]);
  assert.notEqual(portfolioShape(book(73_588, 12_663)), portfolioShape(more));
});

test("A REAL DRIFT MOVES IT, because that is what the review is about", () => {
  /* The bond sleeve halving is a different portfolio to review. */
  assert.notEqual(portfolioShape(book(73_588, 12_663)), portfolioShape(book(73_588, 6_000)));
});

test("A POSITION LOSING ITS PRICE MOVES IT, because the review must then say so", () => {
  const unpriced = analysePortfolio([
    { name: "Vanguard FTSE All-World", isin: "IE00BK5BQT80", value: 50_000, marketValue: 73_588 },
    { name: "Global Aggregate Bond", isin: "IE00BG47KH54", value: 12_663 },
  ]);
  assert.notEqual(portfolioShape(book(73_588, 12_663)), portfolioShape(unpriced));
});

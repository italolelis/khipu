import assert from "node:assert/strict";
import { test } from "node:test";
import { inferAssetClass } from "@/lib/portfolio";

/* ---------------------------------------------------------------------------
   What a holding is, for the chart that says what share of a portfolio is what.

   THE FAILURE HERE IS A SLICE CALLED "UNCLASSIFIED", which reads as "the app
   could not tell" and is indistinguishable from "the app was never taught".
   Both look like a rendering quirk rather than a hole in the one view whose
   entire subject is composition.
--------------------------------------------------------------------------- */

test("A COIN IS CRYPTO BECAUSE IT WAS IMPORTED AS ONE, not because of its name", () => {
  /* The import writes the ticker as the name — "BTC", because that is what the
     export gives — and the name hints match "crypto|bitcoin|ethereum", none of
     which is "BTC". So the coin fell through to Unclassified in the allocation
     breakdown while being perfectly well identified everywhere else.

     Routed by `assetClass`, which is set at import and is the same thing
     `securityKeyFor` uses to mint `coin:BTC`. Inferring it from the name is how
     the next three-letter ticker goes missing in the same way. */
  assert.equal(inferAssetClass({ name: "BTC", assetClass: "crypto" }), "Crypto");
  assert.equal(inferAssetClass({ name: "SOL", assetClass: "crypto" }), "Crypto");
  // No ISIN, so nothing else could have rescued it.
  assert.notEqual(inferAssetClass({ name: "BTC", assetClass: "crypto" }), "Unclassified");
});

test("and the name still works, for anything that arrives without a class", () => {
  assert.equal(inferAssetClass({ name: "Bitcoin" }), "Crypto");
});

test("A NAME NEVER OVERRULES A CLASS THAT SAYS THIS IS SOMETHING ELSE", () => {
  /* The crypto name hint matched before the recorded class was even read, so a
     fund with "Bitcoin" in its title landed in the Crypto slice — and, once
     there was a Crypto VIEW filtering on `assetClass`, in the slice but not in
     the view. Two numbers under one word, and the bar is the wrong one: an ETF
     that tracks Bitcoin is an equity wrapper, not a coin, and it has no
     quantity in coin units to show. */
  assert.equal(
    inferAssetClass({ name: "Bitcoin Strategy ETF", assetClass: "equity-etf" }),
    "Equity ETF",
  );
});

test("A BOND FUND THE BROKER CALLED AN EQUITY ETF IS STILL BONDS", () => {
  /* MEASURED AGAINST THE REAL DATABASE, and it is the reason the fix above is
     narrow rather than "the recorded class always wins". Two genuine bond funds
     here carry `equity-etf` — the broker's classification is coarse and the
     name is the better evidence — so making the class beat the name outright
     would have moved real bonds into the equity slice, which is the single
     reading of this chart a reader most relies on.

     So the precedence is not reversed. Only the CRYPTO hint yields to a
     recorded class, because that is the one the app itself sets, at import,
     from the file it read — the others come from a broker. */
  for (const name of ["Eurozone Gov Bond EUR (Acc)", "Global Aggregate Bond EUR Hedged (Acc)"]) {
    assert.equal(inferAssetClass({ name, assetClass: "equity-etf" }), "Bonds", name);
  }
});

test("nothing else was reclassified on the way", () => {
  // The switch is the load-bearing part of this chart for every other holding.
  assert.equal(inferAssetClass({ name: "Vanguard FTSE All-World", assetClass: "equity-etf" }),
    "Equity ETF");
  assert.equal(inferAssetClass({ name: "Apple Inc", assetClass: "stock" }), "Individual stocks");
  assert.equal(inferAssetClass({ name: "iShares Global Aggregate", assetClass: "bond-etf" }),
    "Bonds");
  // A genuinely unknown holding must still say so rather than borrow a class.
  assert.equal(inferAssetClass({ name: "Something nobody classified" }), "Unclassified");
});

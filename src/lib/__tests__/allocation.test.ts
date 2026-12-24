import assert from "node:assert/strict";
import { test } from "node:test";
import { analysePortfolio, inferAssetClass, inferGeography } from "@/lib/portfolio";
import { healthScore } from "@/lib/health-score";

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

test("A REIT WITHOUT THE WORD 'REIT' IS REAL ESTATE, AND A COMPANY NAMED 'GLOBAL' IS NOT A GLOBAL FUND", () => {
  /* "Realty" is how a REIT's name reads; "Global" is in a company's name as often as in a fund's.
     Only a fund's name says where its exposure is. A company's domicile is the better proxy. */
  assert.equal(inferAssetClass({ name: "Northgate Realty Income Trust", assetClass: "stock" }), "Real estate");
  assert.equal(inferGeography({ name: "Acme Global Inc", isin: "US0000000002" }), "United States");
  assert.equal(inferGeography({ name: "Example Global Aggregate UCITS ETF", isin: "IE0000000001" }), "Global");
});

/* The points one check of the health score earns for these slices, everything else left empty. */
const points = (id: string, classes: Array<{ label: string; value: number }>) => healthScore({
  months: 0, income: 0, fixed: 0, variable: 0, invest: 0, investedMonths: 0, checking: 0, savings: 0,
  emergencyMonths: 3, targetInvestRate: 20, pension: { held: 0, contributing: false }, classes,
}).checks.find((c) => c.id === id)!.points;

const slices = (of: Array<{ label: string; value: number; weight: number; count: number }>) =>
  of.map((s) => [s.label, s.value, s.weight, s.count]);

test("THE ALLOCATION SLICES AND THE SPREAD POINTS, WORKED OUT BY HAND", () => {
  /* 300 + 100 + 600 = 1000, so a value over 10 is its percentage. The realty trust is real
     estate. The two companies' ISINs put 300 + 100 in the United States. */
  const a = analysePortfolio([
    { name: "Northgate Realty Income Trust", assetClass: "stock", isin: "US0000000001", value: 300 },
    { name: "Acme Global Inc", assetClass: "stock", isin: "US0000000002", value: 100 },
    { name: "Example Global Aggregate UCITS ETF", assetClass: "bond-etf", isin: "IE0000000001", value: 600 },
  ]);
  assert.deepEqual(slices(a.byAssetClass), [["Bonds", 600, 60, 1], ["Real estate", 300, 30, 1], ["Individual stocks", 100, 10, 1]]);
  assert.deepEqual(slices(a.byGeography), [["Global", 600, 60, 1], ["United States", 400, 40, 2]]);
  /* Spread: three classes at 5% or more earn (3 - 1) / (4 - 1) of 10 points, rounded down. */
  assert.equal(points("diversification", a.byAssetClass), 6);
});

test("A BOND ISSUED BY A REALTY COMPANY STAYS A BOND, AND THE REALTY TRUST IS REAL ESTATE", () => {
  /* The broker classes the 4.25% note as a bond; its issuer's name says "Realty". The trust, classed as a stock,
     is real estate. 300 + 100 = 400, so the weights are 75% and 25%. */
  const a = analysePortfolio([
    { name: "Northgate Realty Income Trust", assetClass: "stock", value: 300 },
    { name: "Harbor Realty 4.25% 2032", assetClass: "bond", value: 100 },
  ]);
  assert.deepEqual(slices(a.byAssetClass), [["Real estate", 300, 75, 1], ["Bonds", 100, 25, 1]]);
});

test("A REALTY FUND LEAVES THE ETF SHARE, WORKED OUT BY HAND", () => {
  /* 700 of 1000 is the realty fund, so 30% is in ETFs: 30 / 40 of 9 points, rounded down. */
  const a = analysePortfolio([
    { name: "Harbor Realty ETF", assetClass: "equity-etf", value: 700 },
    { name: "Example World ETF", assetClass: "equity-etf", value: 300 },
  ]);
  assert.deepEqual(slices(a.byAssetClass), [["Real estate", 700, 70, 1], ["Equity ETF", 300, 30, 1]]);
  assert.equal(points("etfs", a.byAssetClass), 6);
});

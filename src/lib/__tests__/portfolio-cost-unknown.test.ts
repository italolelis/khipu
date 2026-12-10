import assert from "node:assert/strict";
import { test } from "node:test";
import type { Holding } from "@/lib/schema";
import { analysePortfolio, isCostUnknown, isPriced } from "@/lib/portfolio";
import { accumulate, toHolding } from "@/lib/sources/positions";

/* ---------------------------------------------------------------------------
   A position with shares and a cost of nothing has an UNKNOWN cost.

   The importer records a cost it cannot derive (an ISIN change it could not pair,
   a spin-off) as 0. Measured against 0 the whole market value reads as gain, and
   the aggregate gain is the one figure on the page a reader acts on. THE FIXTURES
   ARE INVENTED.
--------------------------------------------------------------------------- */

const held = (name: string, cost: number, marketValue: number | undefined, shares = 10): Holding => ({
  name, value: cost, costBasis: cost, shares, assetClass: "stock",
  ...(marketValue === undefined ? {} : { marketValue }),
});

test("A PARTIAL COST AFTER AN UNPAIRED CHANGE IS EXCLUDED FROM GAIN", () => {
  const position = accumulate([
    { securityId: "US0000000009", name: "Invented Fund", quantity: 10, isinChange: { leg: "in", where: "account|2026-01-01" } },
    { securityId: "US0000000009", quantity: 5, amount: -500 },
  ]).get("US0000000009")!;
  const a = analysePortfolio([held("Known", 1000, 1200), { ...toHolding(position, "account"), marketValue: 1800 }]);
  assert.equal(a.gain, 200);
  assert.deepEqual(a.gainExcludes, ["Invented Fund"]);
});

test("A POSITION WITH SHARES AND NO COST IS COST-UNKNOWN, a closed or cashless one is not", () => {
  assert.equal(isCostUnknown({ shares: 31, value: 0, costBasis: 0 }), true);
  assert.equal(isCostUnknown({ shares: 31, value: 0 }), true);
  assert.equal(isCostUnknown({ shares: 31, value: 900, costBasis: 900 }), false);
  assert.equal(isCostUnknown({ shares: 0, value: 0 }), false, "a closed position has no cost to know");
  assert.equal(isCostUnknown({ value: 0 }), false, "a figure typed in with no share count is not an import gap");
});

test("THE GAIN IS MEASURED OVER THE KNOWN-COST POSITIONS AND NAMES WHAT IT LEAVES OUT", () => {
  const a = analysePortfolio([
    held("ALPHA ENERGY CORP", 1000, 1200),
    held("GAMMA HOLDINGS CORP", 0, 4600),
  ]);
  assert.equal(a.gain, 200, "the unknown-cost position's whole value was counted as gain");
  assert.equal(a.gainPct, 20);
  assert.deepEqual(a.gainExcludes, ["GAMMA HOLDINGS CORP"]);
  assert.equal(a.total, 5800, "the position is still in the total, valued at market");
});

test("AN UNPRICED POSITION WITH NO KNOWN COST DOES NOT WITHHOLD THE GAIN OF THE REST", () => {
  const a = analysePortfolio([held("ALPHA ENERGY CORP", 1000, 1200), held("BETA REALTY TRUST", 0, undefined)]);
  assert.equal(a.gain, 200);
  assert.deepEqual(a.gainExcludes, ["BETA REALTY TRUST"]);
});

test("AN UNPRICED POSITION WITH A KNOWN COST STILL WITHHOLDS THE GAIN", () => {
  const a = analysePortfolio([
    held("ALPHA ENERGY CORP", 1000, 1200), held("BETA REALTY TRUST", 500, undefined),
    held("GAMMA HOLDINGS CORP", 0, 4600),
  ]);
  assert.equal(a.gain, undefined);
  assert.deepEqual(a.gainExcludes, ["GAMMA HOLDINGS CORP"]);
});

test("WITH NO UNKNOWN COST THE GAIN IS THE WHOLE PORTFOLIO'S, as before", () => {
  const a = analysePortfolio([held("ALPHA ENERGY CORP", 1000, 1200), held("BETA REALTY TRUST", 500, 450)]);
  assert.equal(a.gain, 150);
  assert.deepEqual(a.gainExcludes, []);
});

test("A PORTFOLIO OF NOTHING BUT UNKNOWN COSTS HAS NO GAIN TO REPORT", () => {
  const a = analysePortfolio([held("GAMMA HOLDINGS CORP", 0, 4600)]);
  assert.equal(a.gain, undefined);
  assert.equal(a.gainPct, undefined);
  assert.deepEqual(a.gainExcludes, ["GAMMA HOLDINGS CORP"]);
});

test("A CRYPTO COIN WITH NO COST BASIS IS UNKNOWN, EVEN WHEN A VALUE IS CARRIED", () => {
  /* The Binance and Kraken imports leave costBasis out for units their trades cannot
     explain, and carry the value at market. With no basis that value is not a cost. */
  assert.equal(isCostUnknown({ shares: 2, value: 4600, costBasis: null, assetClass: "crypto" }), true);
  assert.equal(isCostUnknown({ shares: 2, value: 4600, costBasis: 4600, assetClass: "crypto" }), false);
  /* Elsewhere a missing basis means the value IS the cost, as the schema says. */
  assert.equal(isCostUnknown({ shares: 2, value: 4600 }), false);
  assert.equal(isCostUnknown({ value: 4600, costBasis: null, assetClass: "crypto" }), false, "no share count, no holding");
});

test("A PROVIDER VALUE OF ZERO OR LESS IS NO PRICE, A SUB-CENT ONE IS", () => {
  assert.equal(isPriced({ marketValue: 0, marketValueSource: "provider" }), false);
  assert.equal(isPriced({ marketValue: -10, marketValueSource: "provider" }), false, "a legacy negative value is no price");
  assert.equal(isPriced({ marketValue: 0.001, marketValueSource: "provider" }), true);
  assert.equal(isPriced({ marketValue: 0, marketValueSource: "manual" }), true);
  assert.equal(isPriced({ marketValue: 0 }), false, "a zero with no source is not a price");
  assert.equal(isPriced({}), false);
});

test("A SUB-CENT COIN PRICED BY THE PROVIDER IS PRICED IN THE PORTFOLIO, AND ITS TOTAL IS NOT WITHHELD", () => {
  const a = analysePortfolio([
    held("ALPHA ENERGY CORP", 1000, 1200),
    { ...held("DUSTCOIN", 0.004, 0.001), marketValueSource: "provider" },
  ]);
  const dust = a.positions.find((p) => p.name === "DUSTCOIN")!;
  assert.equal(dust.priced, true);
  assert.equal(a.pricedCount, 2);
  assert.equal(a.pricedCoverage, 100);
});

/* ---------------------------------------------------------------------------
   A COST-UNKNOWN POSITION SHOWS NO GAIN ANYWHERE, not just in the aggregate.
   Found in review: a coin whose value was carried at market (no cost basis) and
   quoted higher still produced a row gain, and its carried value was counted as
   what was paid. THE FIXTURES ARE INVENTED.
--------------------------------------------------------------------------- */

const carriedCoin = (): Holding & { marketValue: number } => ({
  name: "Invented Coin", value: 100, shares: 2, assetClass: "crypto",
  marketValue: 180, marketValueSource: "provider",
});

test("A COST-UNKNOWN POSITION HAS NO GAIN OF ITS OWN, AND ITS CARRIED VALUE IS NOT A COST", () => {
  const a = analysePortfolio([held("Known", 1000, 1200), carriedCoin()]);
  const coin = a.positions.find((p) => p.name === "Invented Coin")!;
  assert.equal(coin.priced, true);
  assert.equal(coin.gain, undefined, "its carried value was measured against its quote");
  assert.equal(coin.gainPct, undefined);
  assert.equal(a.costTotal, 1000, "a value carried at market was summed as what was paid");
  assert.equal(a.gain, 200);
  assert.deepEqual(a.gainExcludes, ["Invented Coin"]);
});

test("A POSITION WITH A KNOWN COST KEEPS ITS OWN GAIN", () => {
  const a = analysePortfolio([held("Known", 1000, 1200)]);
  assert.equal(a.positions[0]!.gain, 200);
  assert.equal(a.positions[0]!.gainPct, 20);
  assert.equal(a.costTotal, 1000);
});

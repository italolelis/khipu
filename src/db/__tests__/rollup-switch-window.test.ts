import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { mergedPeriods, periodFor, recentPeriods } from "@/db/rollup";
import { SWITCH_WINDOW_DAYS } from "@/lib/net-sales";

/* ---------------------------------------------------------------------------
   THE SWITCH WINDOW (ADR-0028): a sale's proceeds offset buying only within
   SWITCH_WINDOW_DAYS of the sale, after a month's own buys and sells net, FIFO against later buys, and what is unused
   after that is disinvestment.

   The carry used to run for ever, so a reader who sold for a house deposit and
   let the cash leave read as investing nothing until later buys had absorbed
   the whole sale. Each case below is a shape that rule has to get right, in
   invented figures, asserted through the rollup.
--------------------------------------------------------------------------- */

let n = 0;
async function ledger(trades: Array<[date: string, eur: number]>) {
  const id = `d17d0000-0028-4028-8028-${String(++n).padStart(12, "0")}`;
  const scope = scopeFor(id);
  await scope.store.users.ensure({ email: `switch-window-${n}@example.invalid` });
  const broker = await scope.store.accounts.create({
    sourceKey: `sw-${n}`, name: "Invest", institution: "trading212", kind: "brokerage", currency: "EUR",
  });
  /* A salary in every month the ledger touches: a month with trades and nothing
     else has nothing to say and is not listed, which is not what these cases test. */
  const bank = await scope.store.accounts.create({
    sourceKey: `sw-bank-${n}`, name: "Current", institution: "ing", kind: "checking", currency: "EUR",
  });
  let seq = 0;
  for (const month of new Set(trades.map(([date]) => date.slice(0, 7)))) {
    await scope.store.transactions.create({
      accountId: bank.id, date: `${month}-25`, amount: 3_000, currency: "EUR",
      description: "Salary", counterparty: "Example Employer", externalId: `sw-${n}-pay-${month}`,
    });
  }
  for (const [date, eur] of trades) {
    await scope.store.transactions.create({
      accountId: broker.id, date, amount: eur, currency: "EUR",
      description: eur < 0 ? "BUY Example ETF" : "SELL Example ETF", externalId: `sw-${n}-${seq++}`,
      movement: "trade", securityId: "XX0000000001", quantity: eur < 0 ? 1 : -1,
    });
  }
  return scope;
}

const invested = (p: { lines: Array<{ bucket: string; amount: number }> } | undefined) =>
  p ? p.lines.filter((l) => l.bucket === "invest").reduce((s, l) => s + l.amount, 0) : 0;

test("the window is 31 days", () => assert.equal(SWITCH_WINDOW_DAYS, 31));

test("A HOUSE DEPOSIT IS DISINVESTMENT: the plan reads as invested from day 32 on", async () => {
  /* Sold 40,000 on 10 Jan and the cash left. The 1,000 a month plan buys on the
     10th: 10 Feb is day 31 (still the window, so it is the sale's money going
     back in), 10 Mar is day 59. */
  const scope = await ledger([
    ["2025-01-10", 40_000],
    ["2025-02-10", -1_000], ["2025-03-10", -1_000], ["2025-04-10", -1_000], ["2025-05-10", -1_000],
  ]);
  const by = Object.fromEntries((await mergedPeriods(scope)).map((p) => [p.id, p]));
  assert.equal(invested(by["2025-01"]), 0);
  assert.equal(invested(by["2025-02"]), 0, "day 31 is inside the window");
  assert.equal(invested(by["2025-03"]), 1_000, "day 59 is a new saving, not the sale's money");
  assert.equal(invested(by["2025-04"]), 1_000);
  assert.equal(invested(by["2025-05"]), 1_000);
  assert.equal(by["2025-01"]!.netSales, 40_000, "the sale is still named beside the rate");
});

test("A BUY ON DAY 32 IS NEW SAVING", async () => {
  const scope = await ledger([["2025-01-10", 500], ["2025-02-11", -500]]);
  assert.equal(invested((await mergedPeriods(scope)).find((p) => p.id === "2025-02")), 500);
});

test("A SWITCH THAT STRADDLES A MONTH END NETS OUT", async () => {
  const scope = await ledger([["2025-01-28", 500], ["2025-02-03", -500]]);
  const by = Object.fromEntries((await mergedPeriods(scope)).map((p) => [p.id, p]));
  assert.equal(invested(by["2025-01"]), 0);
  assert.equal(invested(by["2025-02"]), 0, "the purchase is the sale's money, six days later");
});

test("PROCEEDS OFFSET FIFO, A PARTIAL OFFSET LEAVES THE REST AS SAVING, NEVER NEGATIVE", async () => {
  const scope = await ledger([
    ["2025-03-01", 300],   // sale A
    ["2025-03-10", 200],   // sale B
    ["2025-03-20", -400],  // 300 from A, 100 from B -> 0 saved
    ["2025-03-25", -250],  // 100 left of B -> 150 saved
    ["2025-03-28", -100],  // nothing left -> 100 saved
  ]);
  const by = Object.fromEntries((await mergedPeriods(scope)).map((p) => [p.id, p]));
  assert.equal(invested(by["2025-03"]), 250);
});

test("WITHIN A MONTH, A BUY BOOKED BEFORE THE SALE IS STILL THE SAME SWITCH", async () => {
  /* The bug this pins: matching a sale only against LATER buys read a buy-first
     switch as saving the whole purchase; the month aggregate before it did not. */
  const scope = await ledger([["2025-03-05", -600], ["2025-03-20", 600]]);
  assert.equal(invested((await mergedPeriods(scope)).find((p) => p.id === "2025-03")), 0);
});

test("ACROSS MONTHS, A SALE DOES NOT REACH BACK TO AN EARLIER MONTH'S BUY", async () => {
  const scope = await ledger([["2025-02-20", -600], ["2025-03-05", 600]]);
  const by = Object.fromEntries((await mergedPeriods(scope)).map((p) => [p.id, p]));
  assert.equal(invested(by["2025-02"]), 600, "February's figure never moves when March is imported");
  assert.equal(by["2025-03"]!.netSales, 600);
});

test("A MONTH READS THE SAME WHICHEVER WINDOW A PAGE ASKS FOR", async () => {
  const scope = await ledger([
    ["2024-11-20", 5_000],
    ["2024-12-05", -1_000], ["2025-01-05", -1_000], ["2025-02-05", -1_000], ["2025-03-05", -1_000],
  ]);
  const all = await mergedPeriods(scope);
  const want: Record<string, number> = Object.fromEntries(all.map((p) => [p.id, invested(p)]));
  assert.deepEqual({ ...want }, { "2024-11": 0, "2024-12": 0, "2025-01": 1_000, "2025-02": 1_000, "2025-03": 1_000 });
  for (const n of [1, 2, 3]) {
    for (const p of await recentPeriods(scope, n)) assert.equal(invested(p), want[p.id], `last ${n}: ${p.id}`);
  }
  for (const id of Object.keys(want)) assert.equal(invested(await periodFor(scope, id)), want[id], `periodFor ${id}`);
});

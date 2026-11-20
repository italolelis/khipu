import assert from "node:assert/strict";
import { test } from "node:test";
import { adapter } from "@/storage";
import { scopeFor } from "@/lib/scope";
import { mergedPeriods } from "@/db/rollup";
import { INVESTMENT_INSTITUTION_LIST } from "@/lib/transfers";

/* ---------------------------------------------------------------------------
   WHAT "INVESTED" MEANS WHEN A MONTH BOTH BUYS AND SELLS.

   Investing was the gross of a month's buys, and a sale was money in that no
   bucket saw. So a month that switched one fund for another read as saving the
   whole purchase price, and the savings rate was partly made of reinvestment.
   A month's buys and sells net first, whichever came first; what a month sold
   beyond what it bought then offsets LATER buys, oldest sale first, but only
   within `SWITCH_WINDOW_DAYS` (31) of the sale (ADR-0028). `rollup-switch-window.test.ts`
   owns the window's edges; this fixture is the multi-month ledger with every
   shape in it (buys negative on the wire):

     2025-01-10  sell 1000               net sale 1000      invest 0
     2025-02-10  buy 400                 day 31: offset     invest 0   (600 of the sale left)
     2025-03-10  buy 900                 day 59: expired    invest 900
     2025-04-10  buy 500                 nets with the sale invest 300
     2025-04-12  sell 200                same month: the same switch, booked buy-first
     2025-05-10  sell 100                net sale 100       invest 0
     2025-06-10  buy 50                  day 31 of 05-10    invest 0

   Over the run the lines add to 1200: the 1850 bought, less the 200 sold in
   April's own month, less the 450 of proceeds that went back in within the
   window. The 600 and 50 of sales the window shut out are disinvestment.

   AND EVERY TRADE IS CATEGORISED "Investments" (an invest-bucket category) to
   prove the rule does not depend on one: a trade's own category is ignored, since
   it is the NET that is invested, not each leg.

   EVERY FIGURE IS ASSERTED THROUGH THE ROLLUP. The query returns every trade
   day, so the window is applied over the whole history before a page slices it.
--------------------------------------------------------------------------- */

const USER = "d17d0000-0003-4003-8003-0000000000d3";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "rollup-net-sales@example.invalid" });

const bank = (await scope.store.accounts.create({
  sourceKey: "rns-bank", name: "Current", institution: "ing", kind: "checking", currency: "EUR",
})).id;
const broker = (await scope.store.accounts.create({
  sourceKey: "rns-t212", name: "Invest", institution: "trading212", kind: "brokerage", currency: "EUR",
})).id;
const degiro = (await scope.store.accounts.create({
  sourceKey: "rns-degiro", name: "Degiro EUR", institution: "degiro", kind: "checking", currency: "EUR",
})).id;
const investments = (await scope.store.categories.create({
  name: "Investments", slug: "rns-investments", bucket: "invest",
})).id;
const groceries = (await scope.store.categories.create({
  name: "Groceries", slug: "rns-groceries", bucket: "variable",
})).id;

let seq = 0;
const row = (
  accountId: string, date: string, amount: number, description: string,
  over: { movement?: "trade"; categoryId?: string; counterparty?: string } = {},
) => scope.store.transactions.create({
  accountId, date, amount, currency: "EUR", description,
  counterparty: over.counterparty ?? description, externalId: `rns-${seq++}`,
  ...(over.movement ? { movement: over.movement, securityId: "XX0000000001", quantity: amount < 0 ? 1 : -1 } : {}),
  ...(over.categoryId ? { categoryId: over.categoryId } : {}),
});
const buy = (date: string, eur: number) =>
  row(broker, date, -eur, `BUY Example ETF 1 @ ${eur}`, { movement: "trade", categoryId: investments });
const sell = (date: string, eur: number) =>
  row(broker, date, eur, `SELL Example ETF 1 @ ${eur}`, { movement: "trade", categoryId: investments });

for (const m of ["2025-01", "2025-02", "2025-03", "2025-04", "2025-05", "2025-06"]) {
  await row(bank, `${m}-25`, 3000, "Salary", { counterparty: "Example Employer" });
  await row(bank, `${m}-26`, -40, "Groceries", { categoryId: groceries, counterparty: "Example Grocer" });
}
await sell("2025-01-10", 1000);
await buy("2025-02-10", 400);
await buy("2025-03-10", 900);
await buy("2025-04-10", 500);
await sell("2025-04-12", 200);
await sell("2025-05-10", 100);
await buy("2025-06-10", 50);

/* A dividend, its reversal and its withheld tax are income; none of them is spending. */
await row(degiro, "2025-03-15", 10, "Dividend — Example Realty");
await row(degiro, "2025-03-16", -10, "Dividend — Example Realty");
await row(degiro, "2025-03-16", 8, "Dividend — Example Realty");
await row(degiro, "2025-03-16", -1.5, "Dividend tax withheld — Example Realty");

const near = (actual: number | null | undefined, expected: number, why: string) =>
  assert.ok(actual != null && Math.abs(actual - expected) < 1e-6, `${why}: expected ${expected}, got ${actual}`);

const NET_LINE = "Investments, net of sales";
const EXPECTED_INVEST: Record<string, number> = {
  "2025-01": 0, "2025-02": 0, "2025-03": 900, "2025-04": 300, "2025-05": 0, "2025-06": 0,
};
const EXPECTED_NET_SALES: Record<string, number> = {
  "2025-01": 1000, "2025-05": 100,
};

test(`the figures below are the ${adapter} adapter's`, () => {
  assert.ok(["sqlite", "postgres"].includes(adapter), `unknown adapter: ${adapter}`);
});

test("EACH MONTH'S INVESTING IS ITS BUYS, LESS SALE PROCEEDS FROM THE WINDOW BEFORE THEM", async () => {
  const periods = await mergedPeriods(scope);
  for (const [month, expected] of Object.entries(EXPECTED_INVEST)) {
    const p = periods.find((x) => x.id === month)!;
    const invest = p.lines.filter((l) => l.bucket === "invest").reduce((n, l) => n + l.amount, 0);
    near(invest, expected, `${month} invest`);
  }
});

test("A TRADE'S OWN CATEGORY IS NOT A LINE: only the net-of-sales line carries trades", async () => {
  const periods = await mergedPeriods(scope);
  for (const p of periods) {
    assert.ok(!p.lines.some((l) => l.category === "Investments"),
      `${p.id} still files a trade under its own category`);
  }
  const march = periods.find((p) => p.id === "2025-03")!;
  assert.equal(march.lines.find((l) => l.bucket === "invest")?.category, NET_LINE);
});

test("A NET-SALE MONTH SAYS SO, and a month that was not one does not", async () => {
  const periods = await mergedPeriods(scope);
  for (const p of periods) {
    const expected = EXPECTED_NET_SALES[p.id];
    if (expected === undefined) assert.equal(p.netSales, undefined, `${p.id} claims net sales`);
    else near(p.netSales, expected, `${p.id} net sales`);
  }
});

test("THE INVESTING ADDS UP TO THE BUYS, LESS THE PROCEEDS THAT WENT BACK IN WITHIN THE WINDOW", async () => {
  const periods = await mergedPeriods(scope);
  const total = periods.reduce((n, p) => n + p.lines.filter((l) => l.bucket === "invest")
    .reduce((m, l) => m + l.amount, 0), 0);
  const buys = 400 + 900 + 500 + 50, inMonth = 200, offsetWithinWindow = 400 + 50;
  near(total, buys - inMonth - offsetWithinWindow, "total invested");
});

test("DIVIDENDS, THEIR REVERSALS AND THEIR TAX ARE NOT SPENDING", async () => {
  const march = (await mergedPeriods(scope)).find((p) => p.id === "2025-03")!;
  const nonInvest = march.lines.filter((l) => l.bucket !== "invest").reduce((n, l) => n + l.amount, 0);
  /* Only the €40 of groceries: neither the −10 reversal nor the −1.50 tax. */
  near(nonInvest, 40, "March spending outside investing");
});

test("THE PORT RETURNS SIGNED TRADES PER DAY, INDEPENDENT OF THE BROKERS LIST", async () => {
  const rows = (await scope.store.reports.monthlySpend("EUR", INVESTMENT_INSTITUTION_LIST))
    .filter((r) => r.category === NET_LINE);
  const by = Object.fromEntries(rows.map((r) => [r.day, r.amount]));
  near(by["2025-03-10"], 900, "the March buy via the port");
  near(by["2025-04-10"], 500, "the April buy, on its own day");
  near(by["2025-04-12"], -200, "the April sale, on its own day, negative");
  assert.ok(rows.every((r) => r.day && r.day.startsWith(r.month)), "a trade row names its day, inside its month");
  /* The brokers list is a different question (deposits), not a window: trades must not move. */
  const none = (await scope.store.reports.monthlySpend("EUR", []))
    .filter((r) => r.category === NET_LINE);
  assert.deepEqual(none.map((r) => [r.day, r.amount, r.netSales]),
    rows.map((r) => [r.day, r.amount, r.netSales]));
});

test("CATEGORIES AND UNCATEGORISED SPEND LEAVE TRADES AND DIVIDEND LINES OUT TOO", async () => {
  const cats = await scope.store.reports.categorySpend("EUR", INVESTMENT_INSTITUTION_LIST);
  assert.ok(!cats.some((c) => c.name === "Investments"), "a trade's category reached the Categories page");
  const un = await scope.store.reports.uncategorisedSpend(INVESTMENT_INSTITUTION_LIST);
  /* The trades' and the dividend lines' negatives are the only rows with no
     category apart from the dividend ones, and none of them counts. */
  assert.equal(un.uncategorised, 0, "a trade or a dividend line was counted as unfiled spending");
});

test("CASHFLOW AND CATEGORIES AGREE: the Cashflow month minus its net-of-sales line is the Categories month", async () => {
  const periods = await mergedPeriods(scope);
  const cats = await scope.store.reports.categorySpend("EUR", INVESTMENT_INSTITUTION_LIST);
  for (const p of periods) {
    const cashflow = p.lines.filter((l) => l.category !== NET_LINE).reduce((n, l) => n + l.amount, 0);
    const categories = cats.filter((c) => c.month === p.id).reduce((n, c) => n + c.spent, 0);
    near(cashflow, categories, `${p.id}: Cashflow vs Categories`);
  }
});

test("covered broker trades do not hide or duplicate another broker's trades", async () => {
  const isolated = scopeFor("d17d0000-0003-4003-8003-0000000000d4");
  await isolated.store.users.ensure({ email: "rns-coverage@example.invalid" });
  const a = await isolated.store.accounts.create({ sourceKey: "covered", name: "Covered", institution: "alpha", kind: "brokerage", currency: "EUR" });
  const b = await isolated.store.accounts.create({ sourceKey: "other", name: "Other", institution: "zeta", kind: "brokerage", currency: "EUR" });
  await isolated.store.transactions.create({ accountId: b.id, date: "2023-12-10", amount: 50, currency: "EUR", description: "Sell", externalId: "prior-sale", movement: "trade", securityId: "XX0000000001", quantity: -1 });
  await isolated.store.periods.create({ key: "2024-01", label: "January", netIncome: 1000, source: "manual", coversSources: "alpha,missing" }, [{ category: "Manual investment", bucket: "invest", amount: 100 }]);
  for (const [accountId, amount, externalId] of [[a.id, -100, "covered"], [b.id, -250, "other"]] as const) {
    await isolated.store.transactions.create({ accountId, date: "2024-01-10", amount, currency: "EUR", description: "Buy", externalId, movement: "trade", securityId: "XX0000000001", quantity: 1 });
  }
  await isolated.store.periods.create({ key: "2024-02", label: "February", netIncome: 1000, source: "manual", coversSources: "zeta,missing" }, [{ category: "Manual investment", bucket: "invest", amount: 100 }]);
  for (const [accountId, amount, externalId] of [[a.id, -200, "other-feb"], [b.id, -75, "covered-feb"]] as const) {
    await isolated.store.transactions.create({ accountId, date: "2024-02-10", amount, currency: "EUR", description: "Buy", externalId, movement: "trade", securityId: "XX0000000001", quantity: 1 });
  }
  const results = await mergedPeriods(isolated);
  const feb = results.find((p) => p.id === "2024-02")!;
  near(feb.lines.filter((l) => l.bucket === "invest").reduce((n, l) => n + l.amount, 0), 300, "manual plus alphabetically first broker");
  const period = results.find((p) => p.id === "2024-01")!;
  near(period.lines.filter((l) => l.bucket === "invest").reduce((n, l) => n + l.amount, 0), 300, "manual plus uncovered broker after prior sales");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { adapter } from "@/storage";
import { scopeFor } from "@/lib/scope";
import { mergedPeriods } from "@/db/rollup";
import { sessionContext } from "@/services/operation";
import { replaceTransactionSplits } from "@/services/transactions";
import { INVESTMENT_INSTITUTION_LIST } from "@/lib/transfers";
import { money } from "@/lib/format";

/* ---------------------------------------------------------------------------
   WHAT COUNTS AS INCOME WHEN A BROKER IS ON THE BOOKS.

   FOUR THINGS, EACH WITH A ROW THAT FAILS WITHOUT ITS FIX.

   ONE, A DIVIDEND IS INCOME BY ITS OWN DESCRIPTION, AND IT IS NETTED. A €10
   dividend is far under the floor that exists to tell a salary from a refund, so it
   used to vanish from income unless a rule had filed it under an income category;
   and when a broker reversed and re-credited one, the positive rows alone were
   counted. The rows here are Degiro's real shapes (invented names): a credit, a
   reversal and a lower re-credit; and a dividend beside its own withheld-tax line.

   TWO, A SHARE SALE IS NOT EARNINGS. A Trading 212 SELL's proceeds are a positive
   credit far over the floor, and the comment that claimed a seed rule dealt with it
   was false. `movement` is what says it moved shares.

   THREE, A BROKER DEPOSIT IS THE OWNER MOVING OWN MONEY. With no bank leg imported
   there is nothing for the transfer matcher to pair it with, so it read as a
   €1,500 month of earnings. It is left out and COUNTED, and the month says so.

   FOUR, THE SAME DEPOSIT IS NOT SPENDING EITHER: a Withdrawal with no bank leg
   would be an uncategorised outflow.

   EVERY FIGURE IS ASSERTED THROUGH THE ROLLUP AND THROUGH THE PORT, and on
   whichever adapter is configured, so both dialects' copies of the queries answer
   the same rows.
--------------------------------------------------------------------------- */

const USER = "d17d0000-0002-4002-8002-0000000000d2";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "rollup-div@example.invalid" });

const bank = (await scope.store.accounts.create({
  sourceKey: "rdiv-bank", name: "Current", institution: "ing", kind: "checking", currency: "EUR",
})).id;
const degiro = (await scope.store.accounts.create({
  sourceKey: "rdiv-degiro", name: "Degiro EUR", institution: "degiro", kind: "checking", currency: "EUR",
})).id;
const t212 = (await scope.store.accounts.create({
  sourceKey: "rdiv-t212", name: "T212", institution: "trading212", kind: "brokerage", currency: "EUR",
})).id;

let seq = 0;
const row = (
  accountId: string, date: string, amount: number, description: string, counterparty: string,
  over: { movement?: "trade"; securityId?: string; quantity?: number } = {},
) => scope.store.transactions.create({
  accountId, date, amount, currency: "EUR", description, counterparty,
  externalId: `rdiv-${seq++}`, ...over,
});

const MONTH = "2026-06";
await row(bank, `${MONTH}-25`, 3000, "Salary", "Example Employer");
await row(bank, `${MONTH}-26`, 800, "Refund", "Example Shop");
await row(bank, `${MONTH}-27`, -40, "Groceries", "Example Grocer");

/* A credit of 10, then the next day a reversal of 10 and a lower re-credit of 8. */
await row(degiro, `${MONTH}-01`, 10, "Dividend — Example Realty", "Example Realty");
await row(degiro, `${MONTH}-02`, -10, "Dividend — Example Realty", "Example Realty");
await row(degiro, `${MONTH}-02`, 8, "Dividend — Example Realty", "Example Realty");
/* A dividend of 10 with 1.50 withheld on the same day. */
await row(degiro, `${MONTH}-10`, 10, "Dividend — Example Foods", "Example Foods");
await row(degiro, `${MONTH}-10`, -1.5, "Dividend tax withheld — Example Foods", "Example Foods");

/* Not earnings: a SELL's proceeds. */
await row(t212, `${MONTH}-12`, 2000, "SELL Example ETF 5 @ 400", "Example ETF",
  { movement: "trade", securityId: "XX0000000002", quantity: -5 });

/* Not earnings, not spending: the owner's own money, with no bank leg. */
await row(degiro, `${MONTH}-15`, 1500, "Deposit — flatex Einzahlung", "Degiro");
await row(degiro, `${MONTH}-16`, -500, "Withdrawal — flatex Auszahlung", "Degiro");

const FLOOR = 500;
const EXPECTED_INCOME = 3000 + 800 + (8 + 0) + 8.5; // salary, refund, Realty net 8, Foods net 8.5

const near = (actual: number | null | undefined, expected: number, why: string) =>
  assert.ok(actual != null && Math.abs(actual - expected) < 1e-9, `${why}: expected ${expected}, got ${actual}`);

test(`the figures below are the ${adapter} adapter's`, () => {
  assert.ok(["sqlite", "postgres"].includes(adapter), `unknown adapter: ${adapter}`);
});

test("THE ROLLUP'S INCOME IS SALARY, REFUND AND THE NETTED DIVIDENDS — no sale, no deposit", async () => {
  const june = (await mergedPeriods(scope)).find((p) => p.id === MONTH)!;
  near(june.netIncome, EXPECTED_INCOME, "June's income");
});

test("A DIVIDEND UNDER THE FLOOR STILL COUNTS, and each payer shows its net", async () => {
  const june = (await mergedPeriods(scope)).find((p) => p.id === MONTH)!;
  const by = new Map((june.income ?? []).map((i) => [i.source, i.amount]));
  near(by.get("Example Realty"), 8, "Realty net of its reversal");
  near(by.get("Example Foods"), 8.5, "Foods net of its tax");
});

test("THE MONTH NAMES THE BROKER DEPOSIT IT LEFT OUT", async () => {
  const june = (await mergedPeriods(scope)).find((p) => p.id === MONTH)!;
  /* A COUNT, AN AMOUNT AND A DIRECTION: the note is checked against the broker's statement. */
  const note = june.coverageNote ?? "";
  assert.match(note, /Broker deposits without a bank leg: 1,/);
  assert.ok(note.includes(money(1500, "EUR")), `the note must carry the amount left out: ${note}`);
  assert.match(note, /arriving at the broker/);
});

test("A BROKER WITHDRAWAL IS NOT SPENDING, and a real purchase still is", async () => {
  const june = (await mergedPeriods(scope)).find((p) => p.id === MONTH)!;
  const spent = (june.lines ?? []).reduce((n, l) => n + l.amount, 0);
  /* EXACT, NOW: the dividend reversal and the withheld tax are negative rows that
     the spend queries used to bucket as outflows (and income counted again), and
     leave every spend bucket. What is left is the grocery line — and not the €500
     withdrawal, and not the €2,000 sale. */
  near(spent, 40, "June's spending");
});

test("incomeMonths (the budget's read) agrees with the rollup on the same month", async () => {
  const months = await scope.store.reports.incomeMonths("EUR", FLOOR, INVESTMENT_INSTITUTION_LIST);
  near(months.find((m) => m.month === MONTH)?.total, EXPECTED_INCOME, "income-months");
});

test("monthlyPayers carries the netted dividend days and no deposit or sale", async () => {
  const payers = (await scope.store.reports.monthlyPayers("EUR", FLOOR, INVESTMENT_INSTITUTION_LIST))
    .filter((p) => p.month === MONTH);
  const total = payers.reduce((n, p) => n + (p.total ?? 0), 0);
  near(total, EXPECTED_INCOME, "payers sum to income");
  assert.ok(!payers.some((p) => /Deposit|SELL/.test(p.description)), "a deposit or a sale was a payer");
});

test("with no broker list nothing is excluded: the parameter is what carries the rule", async () => {
  const months = await scope.store.reports.incomeMonths("EUR", FLOOR, []);
  near(months.find((m) => m.month === MONTH)?.total, EXPECTED_INCOME + 1500, "income-months, deposit counted");
});

test("A DEPOSIT FILED IN PARTS is one deposit, and its note carries the whole amount", async () => {
  const split = scopeFor("d17d0000-0002-4002-8002-0000000000d3");
  await split.store.users.ensure({ email: "rollup-div-split@example.invalid" });
  const depot = (await split.store.accounts.create({
    sourceKey: "rdiv-split", name: "Depot", institution: "degiro", kind: "checking", currency: "EUR",
  })).id;
  const deposit = await split.store.transactions.create({
    accountId: depot, date: `${MONTH}-15`, amount: 600, currency: "EUR",
    description: "Deposit from bank", counterparty: "Degiro", externalId: "rdiv-split-0",
  });
  /* The month needs something besides the excluded deposit to be listed at all. */
  await split.store.transactions.create({
    accountId: depot, date: `${MONTH}-16`, amount: 8, currency: "EUR",
    description: "Dividend — Example Realty", counterparty: "Example Realty", externalId: "rdiv-split-1",
  });
  await replaceTransactionSplits(sessionContext(split), {
    id: deposit.id, parts: [{ amount: 400, categoryId: null }, { amount: 200, categoryId: null }],
  });
  const note = (await mergedPeriods(split)).find((p) => p.id === MONTH)?.coverageNote ?? "";
  assert.match(note, /Broker deposits without a bank leg: 1,/);
  assert.ok(note.includes(money(600, "EUR")), `the note must carry the amount left out: ${note}`);
});

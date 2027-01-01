import assert from "node:assert/strict";
import { test } from "node:test";
import { adapter } from "@/storage";
import { scopeFor } from "@/lib/scope";
import { analyseDividends, REVERSED_MONTH_NOTE } from "@/lib/dividends";

/* ---------------------------------------------------------------------------
   THE DIVIDEND FIGURES ARE CASH, NET PER PAYER-DAY, AND SIGNED.

   WHAT WAS WRONG. Degiro reverses a payment by booking the negative and then
   booking it again, so a bulk restatement is a credit, a reversal and a re-credit
   at a DIFFERENT amount over two days. The analysis counted only `amount > 0`, so
   it read both credits and ignored the reversal — twenty on ten — and a
   "Dividend tax withheld" line was ignored too (or, when the broker refunded some
   of it as a positive, counted as a dividend). It also summed raw amounts across
   currencies, so a Danish-krone dividend entered a euro total at 1:1.

   THE DESCRIPTIONS ARE THE REAL SHAPES, with invented names: Trading 212 writes
   "Dividend <name>" with no dash and reports the amount already net; Degiro writes
   "Dividend — <name>" and "Dividend tax withheld — <name>" as separate lines. A
   SELL of a fund whose name begins "Dividend" is not a payment (it carries a
   `movement`), and neither is a reinvestment or cash interest.

   DKK, WHICH NO OTHER SUITE PLANTS: `fx_rates` is global to the shared test
   database and a code two files both plant is a rate whichever ran first wins.
   Eight to the euro, so every figure is checkable in one's head.
--------------------------------------------------------------------------- */

const USER = "d17d0000-0001-4001-8001-0000000000d1";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "div-cash@example.invalid" });
await scope.shared.fx.record([{ quote: "DKK", date: "2020-01-01", rate: 8 }]);

const degiro = (await scope.store.accounts.create({
  sourceKey: "div-degiro", name: "Degiro DKK", institution: "degiro", kind: "checking", currency: "DKK",
})).id;
const t212 = (await scope.store.accounts.create({
  sourceKey: "div-t212", name: "T212", institution: "trading212", kind: "brokerage", currency: "EUR",
})).id;

let seq = 0;
const row = (
  accountId: string, date: string, amount: number, description: string, counterparty: string,
  over: { currency?: string; movement?: "trade"; securityId?: string; quantity?: number } = {},
) => scope.store.transactions.create({
  accountId, date, amount, currency: over.currency ?? "DKK", description, counterparty,
  externalId: `div-${seq++}`, ...over,
});

/* A bulk restatement: credit 10 EUR, then a reversal and a lower re-credit the next day. */
await row(degiro, "2025-12-01", 80, "Dividend — Example Realty", "Example Realty");
await row(degiro, "2025-12-02", -80, "Dividend — Example Realty", "Example Realty");
await row(degiro, "2025-12-02", 64, "Dividend — Example Realty", "Example Realty");

/* A dividend, the tax withheld on it, and a later positive tax refund on its own. */
await row(degiro, "2026-01-10", 80, "Dividend — Example Foods", "Example Foods");
await row(degiro, "2026-01-10", -12, "Dividend tax withheld — Example Foods", "Example Foods");
await row(degiro, "2026-02-10", 4, "Dividend tax withheld — Example Foods", "Example Foods");

/* Paid in March, taken back in April and never re-paid: a negative month. */
await row(degiro, "2026-03-05", 40, "Dividend — Example Utility", "Example Utility");
await row(degiro, "2026-04-06", -40, "Dividend — Example Utility", "Example Utility");

/* Trading 212: no dash, already net, in euros. */
await row(t212, "2026-05-04", 3, "Dividend Example Bank", "Example Bank", { currency: "EUR" });

/* NOT PAYMENTS. A SELL of a fund called "Dividend Growth Fund" (movement), a
   reinvestment (a purchase) and cash interest. */
await row(t212, "2026-05-05", 100, "Dividend Growth Fund", "Dividend Growth Fund",
  { currency: "EUR", movement: "trade", securityId: "XX0000000001", quantity: -1 });
await row(degiro, "2026-05-06", -64, "Dividend reinvestment — Example Realty", "Example Realty");
await row(t212, "2026-05-07", 2, "Interest — Example Savings", "Example Savings", { currency: "EUR" });

const near = (actual: number, expected: number, why: string) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${why}: expected ${expected}, got ${actual}`);

const summary = await analyseDividends(scope);
const payer = (name: string) => {
  const p = summary.payers.find((x) => x.name === name);
  assert.ok(p, `no payer "${name}" in ${JSON.stringify(summary.payers.map((x) => x.name))}`);
  return p!;
};

test(`the figures below are the ${adapter} adapter's`, () => {
  assert.ok(["sqlite", "postgres"].includes(adapter), `unknown adapter: ${adapter}`);
});

test("only dividends are payers: a SELL of a dividend-named fund, a reinvestment and interest are not", () => {
  assert.deepEqual(
    summary.payers.map((p) => p.name).sort(),
    ["Example Bank", "Example Foods", "Example Realty", "Example Utility"],
  );
});

test("CREDIT, REVERSAL AND A LOWER RE-CREDIT NET TO WHAT WAS PAID, in euros at the day's rate", () => {
  /* 80 DKK on the first day is 10 EUR; the second day nets -80 + 64 = -16 DKK, -2
     EUR. Counting only the positive rows read 18; the cash is 8. */
  near(payer("Example Realty").total, 8, "Realty total");
});

test("A RESTATEMENT IS ONE PAYMENT: the lower amount, on the day it was booked", () => {
  const realty = payer("Example Realty");
  assert.deepEqual(realty.payments, [{ date: "2025-12-02", amount: 8, payer: "Example Realty" }]);
  assert.equal(realty.count, 1);
});

test("THE PAYER'S DAYS KEEP EVERY SIGNED DAY, SO A LIST OF THEM ADDS UP TO ITS TOTAL", () => {
  /* The payment list reads `days`: listing `payments` alone (positive days)
     summed to the un-reversed gross while the totals beside it were net. */
  for (const p of summary.payers) {
    near(p.days.reduce((s, d) => s + d.amount, 0), p.total, `${p.name}: days sum to the total`);
  }
  assert.ok(summary.payers.some((p) => p.days.some((d) => d.amount < 0)), "the fixture has a negative day");
});

test("THE TAX WITHHELD IS NETTED AGAINST ITS DIVIDEND, and a positive refund nets in too", () => {
  /* 80 - 12 on the day is 68 DKK = 8.5 EUR; the refund alone is 4 DKK = 0.5. */
  const foods = payer("Example Foods");
  near(foods.total, 9, "Foods total");
  assert.deepEqual(foods.payments.map((p) => p.date), ["2026-01-10", "2026-02-10"]);
});

test("A MONTH IN WHICH REVERSALS EXCEEDED PAYMENTS KEEPS ITS SIGN AND SAYS WHY", () => {
  const april = summary.months.find((m) => m.month === "2026-04")!;
  near(april.amount, -5, "April");
  assert.equal(april.note, REVERSED_MONTH_NOTE);
  const march = summary.months.find((m) => m.month === "2026-03")!;
  near(march.amount, 5, "March");
  assert.equal(march.note, undefined);
  /* The payer has no payment left to establish a rhythm from, and its total is cash. */
  near(payer("Example Utility").total, 0, "Utility total");
});

test("TRADING 212'S NO-DASH WORDING IS A DIVIDEND, in euros, with nothing to subtract", () => {
  near(payer("Example Bank").total, 3, "Bank total");
});

test("the total is cash: signed, converted, and counted once", () => {
  near(summary.totalReceived, 8 + 9 + 0 + 3, "totalReceived");
  assert.equal(summary.unconverted, undefined, "every currency here has a rate");
});

test("the port's rows carry the currency each was paid in", async () => {
  const rows = await scope.store.reports.dividendPayments();
  assert.ok(rows.length > 0);
  for (const r of rows) assert.match(r.currency, /^[A-Z]{3}$/);
  assert.deepEqual([...new Set(rows.map((r) => r.currency))].sort(), ["DKK", "EUR"]);
});

test("THE RETURN'S INCOME READ IS SIGNED TOO, and keeps interest, which the Dividends page does not", async () => {
  const income = new Map(
    (await scope.store.reports.performanceIncome()).map((r) => [`${r.date}/${r.currency}`, r.amount]),
  );
  assert.equal(income.get("2025-12-02/DKK"), -16, "a restatement day nets negative");
  assert.equal(income.get("2026-01-10/DKK"), 68, "dividend net of its tax");
  assert.equal(income.get("2026-04-06/DKK"), -40, "a reversal is not dropped");
  assert.equal(income.get("2026-05-07/EUR"), 2, "interest still counts toward the return");
  assert.equal(income.has("2026-05-05/EUR"), false, "a SELL named 'Dividend …' is not income");
  assert.equal(income.has("2026-05-06/DKK"), false, "a reinvestment is not income");
});

/* ---------------------------------------------------------------------------
   REVERSALS ON A LATER DAY (#31). Each history below is a reader of its own, so
   its payers and cash totals cannot leak into the figures above.
--------------------------------------------------------------------------- */

/* HUF, which no other suite plants, for the two cases that need the rate to move
   or to be missing: none before 2022, then ten to the euro, then five. */
await scope.shared.fx.record([
  { quote: "HUF", date: "2022-01-01", rate: 10 },
  { quote: "HUF", date: "2022-03-01", rate: 5 },
]);

type Over = { paidOn?: string; currency?: string; description?: string };
type Booking = [date: string, amount: number, name: string, over?: Over];

let readers = 0;
async function history(...bookings: Booking[]) {
  const n = String(++readers).padStart(3, "0");
  const reader = scopeFor(`d17d0000-0001-4001-8001-000000000${n}`);
  await reader.store.users.ensure({ email: `div-${n}@example.invalid` });
  const accountId = (await reader.store.accounts.create({
    sourceKey: `div-${n}`, name: "Broker", institution: "degiro", kind: "brokerage", currency: "EUR",
  })).id;
  for (const [i, [date, amount, name, over]] of bookings.entries()) {
    await reader.store.transactions.create({
      accountId, date, amount, currency: "EUR", description: `Dividend ${name}`, counterparty: name,
      externalId: `h-${i}`, ...over,
    });
  }
  const all = await analyseDividends(reader);
  return {
    ...all,
    rows: await reader.store.reports.dividendPayments(),
    one: all.payers[0]!,
    paid: all.payers.flatMap((p) => p.payments).map((p) => [p.date, Math.round(p.amount * 1e6) / 1e6]),
  };
}

const A = { paidOn: "XX000000000A" }, B = { paidOn: "XX000000000B" }, HUF = { currency: "HUF" };

test("CREDIT 10, REVERSAL, RE-CREDIT 10 ON THREE DAYS IS ONE PAYMENT OF 10", async () => {
  const h = await history(["2024-03-10", 10, "Acme"], ["2024-03-11", -10, "Acme"], ["2024-03-12", 10, "Acme"]);
  assert.deepEqual(h.paid, [["2024-03-12", 10]]);
  assert.equal(h.one.count, 1);
});

test("CREDIT AND REVERSAL WITH NO RE-CREDIT IS NO PAYMENT, on one day or two", async () => {
  for (const day of ["2024-03-10", "2024-04-02"]) {
    const h = await history(["2024-03-10", 10, "Acme"], [day, -10, "Acme"]);
    assert.deepEqual(h.paid, []);
    assert.equal(h.one.count, 0);
  }
});

test("ordinary payments are unchanged", async () => {
  const h = await history(["2024-01-15", 10, "Acme"], ["2024-04-15", 11, "Acme"], ["2024-07-15", 10, "Acme"]);
  assert.deepEqual(h.paid, [["2024-01-15", 10], ["2024-04-15", 11], ["2024-07-15", 10]]);
  assert.equal(h.one.cadence, "quarterly");
});

test("#1 a reversal never takes another Security's payment under the same label", async () => {
  const h = await history(["2024-01-05", 10, "Acme", A], ["2024-04-05", 30, "Acme", B], ["2024-05-05", -10, "Acme", B]);
  assert.deepEqual(h.paid, [["2024-01-05", 10], ["2024-04-05", 20]]);
});

test("#2 a reversal and a higher re-credit on one day are one payment", async () => {
  const h = await history(["2024-05-10", 10, "Acme"], ["2024-06-10", -10, "Acme"], ["2024-06-10", 30, "Acme"]);
  assert.deepEqual(h.paid, [["2024-06-10", 30]]);
});

test("#3 a credit with no rate still takes its reversal", async () => {
  const h = await history(
    ["2021-12-01", 10, "Acme", HUF], ["2022-01-10", 30, "Acme", HUF], ["2022-02-01", -10, "Acme", HUF]);
  assert.deepEqual(h.paid, [["2022-01-10", 3]]);
  assert.equal(h.unconverted, 1);
});

test("#4 a re-credit is converted at its own day's rate", async () => {
  const h = await history(
    ["2022-02-25", 100, "Acme", HUF], ["2022-02-27", -100, "Acme", HUF], ["2022-03-02", 100, "Acme", HUF]);
  assert.deepEqual(h.paid, [["2022-03-02", 20]]);
});

test("#5 the next ordinary payment after a claw-back keeps its own date", async () => {
  const h = await history(["2024-01-15", 10, "Acme"], ["2024-02-14", -10, "Acme"], ["2024-02-15", 10, "Acme"]);
  assert.deepEqual(h.paid, [["2024-02-15", 10]]);
  assert.equal(h.one.lastPaid, "2024-02-15");
});

test("#6 a credit after two part-reversals is its own payment", async () => {
  const h = await history(
    ["2024-03-01", 10, "Acme"], ["2024-03-02", -3, "Acme"], ["2024-03-03", -7, "Acme"], ["2024-03-04", 7, "Acme"]);
  assert.deepEqual(h.paid, [["2024-03-04", 7]]);
});

test("#7 tiny payments reversed and credited again in one lump are that one credit", async () => {
  const h = await history(
    ["2024-01-05", 0.004, "Acme"], ["2024-02-05", 0.004, "Acme"],
    ["2024-03-05", -0.008, "Acme"], ["2024-03-06", 0.008, "Acme"]);
  assert.deepEqual(h.paid, [["2024-03-06", 0.008]]);
});

test("#8 a much larger credit after a reversal is not backdated", async () => {
  const h = await history(
    ["2024-03-01", 1_000_000, "Acme"], ["2024-03-02", -1_000_000, "Acme"], ["2024-03-03", 1_500_001, "Acme"]);
  assert.deepEqual(h.paid, [["2024-03-03", 1_500_001]]);
});

test("#9 a receipt smaller than the matcher's tolerance is still cash and still a payment", async () => {
  const h = await history(["2024-03-01", 0.000009, "Acme"]);
  assert.equal(h.totalReceived, 0.000009);
  assert.equal(h.months[0]!.count, 1);
  assert.deepEqual(h.one.days.map((d) => d.amount), [0.000009]);
  assert.equal(h.one.count, 1);
});

test("#10 an entirely reversed payer reports its last booked day", async () => {
  const h = await history(["2024-03-01", 10, "Acme"], ["2024-03-09", -10, "Acme"]);
  assert.equal(h.one.lastPaid, "2024-03-09");
});

test("a tax row with no Security takes its dividend's, withheld and returned", async () => {
  const taxed = { description: "Dividend tax withheld — Acme" };
  const h = await history(
    ["2024-03-01", 10, "Acme", A], ["2024-03-01", -1.5, "Acme", taxed],
    ["2024-03-08", -10, "Acme", A], ["2024-03-08", 1.5, "Acme", taxed]);
  assert.deepEqual(h.rows.map((r) => [r.date, r.amount, r.paidOn]),
    [["2024-03-01", 8.5, A.paidOn], ["2024-03-08", -8.5, A.paidOn]]);
  assert.deepEqual(h.paid, []);
});

test("one label's two share classes do not cancel each other", async () => {
  const h = await history(["2024-01-05", 10, "Acme (A)"], ["2024-02-05", 10, "Acme (C)"], ["2024-03-05", -10, "Acme (A)"]);
  assert.deepEqual(h.paid, [["2024-02-05", 10]]);
});

test("ROWS SPLIT BY LEG AND SECURITY ARE STILL ONE PAYER-DAY OF CASH", async () => {
  const h = await history(["2024-03-01", 10, "Acme", A], ["2024-03-01", 20, "Acme", B], ["2024-03-01", -5, "Acme", A]);
  assert.equal(h.rows.length, 3);
  assert.deepEqual(h.one.days.map((d) => [d.date, d.amount]), [["2024-03-01", 25]]);
  assert.deepEqual(h.months.map((m) => [m.amount, m.count]), [[25, 1]]);
  assert.deepEqual(h.paid, [["2024-03-01", 25]]);
});

test("what a reversal takes beyond the known credits is left to cash", async () => {
  const h = await history(["2024-03-01", 10, "Acme"], ["2024-03-02", -25, "Acme"], ["2024-03-03", 10, "Acme"]);
  assert.deepEqual(h.paid, [["2024-03-03", 10]]);
  assert.equal(h.totalReceived, -5);
});

test("A REVERSAL PLACED BY ORDER ALONE MAKES THE PAYER'S CONFIDENCE LOW", async () => {
  const monthly: Booking[] = ["01", "02", "03", "04", "05"].map((m) => [`2024-${m}-05`, 10, "Acme"]);
  assert.equal((await history(...monthly, ["2024-06-01", -10, "Acme"])).one.confidence, "high");
  assert.equal((await history(...monthly, ["2024-06-01", -3, "Acme"])).one.confidence, "low");
  assert.equal((await history(...monthly, ["2024-05-05", -3, "Acme"])).one.confidence, "high", "same day: plain netting");
});

test("SURVIVING PAYMENTS SUM TO NET CASH, when no reversal outruns its credits", async () => {
  let seed = 31;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const bookings: Booking[] = [];
  let cents = 0;
  for (let day = 0; day < 60; day++) {
    const back = cents > 0 && next(3) === 0;
    const size = back ? 1 + next(cents) : 1 + next(5000);
    cents += back ? -size : size;
    const date = new Date(Date.UTC(2024, 0, 1 + day)).toISOString().slice(0, 10);
    bookings.push([date, (back ? -size : size) / 100, "Acme"]);
  }
  const h = await history(...bookings);
  near(h.one.payments.reduce((s, p) => s + p.amount, 0), h.totalReceived, "payments against cash");
  near(h.totalReceived, cents / 100, "cash");
});

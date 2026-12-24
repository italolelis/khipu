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
// The second rate is for the one reversal booked after the krone moved.
await scope.shared.fx.record([
  { quote: "DKK", date: "2020-01-01", rate: 8 },
  { quote: "DKK", date: "2026-06-01", rate: 10 },
]);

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

/* Credit, reversal and re-credit on three different days. */
await row(t212, "2026-03-10", 10, "Dividend Example Rebook", "Example Rebook", { currency: "EUR" });
await row(t212, "2026-03-11", -10, "Dividend Example Rebook", "Example Rebook", { currency: "EUR" });
await row(t212, "2026-03-12", 10, "Dividend Example Rebook", "Example Rebook", { currency: "EUR" });

/* Clawed back the same day: nothing was ever paid. */
await row(t212, "2026-03-20", 10, "Dividend Example Void", "Example Void", { currency: "EUR" });
await row(t212, "2026-03-20", -10, "Dividend Example Void", "Example Void", { currency: "EUR" });

/* Taken back in full, after the rate moved. */
await row(degiro, "2026-05-20", 80, "Dividend — Example Mover", "Example Mover");
await row(degiro, "2026-06-02", -80, "Dividend — Example Mover", "Example Mover");

/* The netting cases below are in 2024, clear of the months asserted above. */
const eur = (date: string, amount: number, name: string) =>
  row(t212, date, amount, `Dividend ${name}`, name, { currency: "EUR" });

/* Twelve monthly payments, all reversed in one day and re-booked the next. */
const MONTHLY = Array.from({ length: 12 }, (_, i) => `2024-${String(i + 1).padStart(2, "0")}-05`);
for (const date of MONTHLY) await eur(date, 10, "Example Monthly");
await eur("2025-01-20", -120, "Example Monthly");
await eur("2025-01-21", 120, "Example Monthly");

/* March restated in July, after June had been paid. */
await eur("2024-03-01", 10, "Example Restated");
await eur("2024-06-01", 30, "Example Restated");
await eur("2024-07-10", -10, "Example Restated");
await eur("2024-07-11", 9, "Example Restated");

/* A reversal that is the size of no payment. */
await eur("2024-03-02", 10, "Example Trim");
await eur("2024-06-02", 30, "Example Trim");
await eur("2024-07-02", -5, "Example Trim");

/* One payer in two currencies: krone taken back, euros paid two days later. */
await row(degiro, "2024-03-03", 80, "Dividend — Example Dual", "Example Dual");
await eur("2024-06-03", 30, "Example Dual");
await row(degiro, "2024-07-03", -40, "Dividend — Example Dual", "Example Dual");
await eur("2024-07-05", 12, "Example Dual");

/* Taken back for good, then an ordinary payment a quarter later. */
await eur("2024-03-04", 10, "Example Lapsed");
await eur("2024-03-05", -10, "Example Lapsed");
await eur("2024-06-04", 10, "Example Lapsed");

/* Re-booked at more than was taken back. */
await eur("2024-03-06", 10, "Example Raised");
await eur("2024-03-07", -10, "Example Raised");
await eur("2024-03-08", 11, "Example Raised");

/* Trimmed by a correction, then the next ordinary payment eleven days later. */
await eur("2024-04-30", 10, "Example Corrected");
await eur("2024-05-03", -2, "Example Corrected");
await eur("2024-05-14", 10, "Example Corrected");

/* Most of a payment taken back, then one of comparable size two days later. */
await eur("2024-04-10", 10, "Example Partly");
await eur("2024-04-12", -8, "Example Partly");
await eur("2024-04-14", 10, "Example Partly");

/* Taken back whole, then the regular payment ten days later, of the same size. */
await eur("2024-01-15", 10, "Example Regular");
await eur("2024-02-05", -10, "Example Regular");
await eur("2024-02-15", 10, "Example Regular");

/* The last day a credit is still a re-booking, and the first it is not. */
await eur("2024-03-07", 10, "Example Fifth");
await eur("2024-03-11", -10, "Example Fifth");
await eur("2024-03-16", 10, "Example Fifth");
await eur("2024-03-08", 10, "Example Sixth");
await eur("2024-03-11", -10, "Example Sixth");
await eur("2024-03-17", 10, "Example Sixth");

/* A year re-booked in bulk at a tenth less. */
for (const date of MONTHLY) await eur(date, 10, "Example Lowered");
await eur("2025-01-20", -120, "Example Lowered");
await eur("2025-01-21", 108, "Example Lowered");

/* A quarter taken back for good, and one ordinary payment two days later. */
for (const date of MONTHLY.slice(0, 3)) await eur(date, 10, "Example Ended");
await eur("2024-03-25", -30, "Example Ended");
await eur("2024-03-27", 10, "Example Ended");

/* Re-booked once; the payment after it, inside the window, is not a second re-booking. */
await eur("2024-03-09", 10, "Example Once");
await eur("2024-03-10", -10, "Example Once");
await eur("2024-03-11", 9, "Example Once");
await eur("2024-03-13", 10, "Example Once");

/* Two spellings of one payer: taken back under one and re-booked under the other, the same day. */
await eur("2024-03-10", 10, "Example Spelled (A)");
await eur("2024-06-10", -10, "Example Spelled (A)");
await eur("2024-06-10", 10, "Example Spelled");

/* Under half a cent each, and nothing reversed them. */
for (const date of ["2023-01-05", "2023-02-05", "2023-03-05"]) await eur(date, 0.004, "Example Tiny");

/* Under half a cent, and taken back on a later day. */
await eur("2023-01-06", 0.004, "Example Undone");
await eur("2023-01-20", -0.004, "Example Undone");

/* 0.1 + 0.2 - 0.3 on one day: whatever the sum leaves is not money. */
await eur("2023-01-07", 0.1, "Example Residue");
await eur("2023-01-07", 0.2, "Example Residue");
await eur("2023-01-07", -0.3, "Example Residue");

/* Re-booked at exactly half as much again. */
await eur("2023-02-06", 0.18, "Example Limit");
await eur("2023-02-07", -0.18, "Example Limit");
await eur("2023-02-08", 0.27, "Example Limit");

/* Two payments taken back on separate days, then only one of them re-booked. */
for (const [name, back] of [["Example Larger", 100], ["Example Smaller", 10]] as const) {
  await eur("2023-04-01", 100, name);
  await eur("2023-04-02", 10, name);
  await eur("2023-04-10", -100, name);
  await eur("2023-04-11", -10, name);
  await eur("2023-04-12", back, name);
}

/* One day, two spellings: the net is what happened, not the two rows. */
await eur("2023-05-01", 10, "Example Netted");
await eur("2023-06-01", -10, "Example Netted");
await eur("2023-06-01", 30, "Example Netted (A)");

/* More taken back than was ever credited: not a reversal of whole payments. */
await eur("2023-07-01", 10, "Example Overdrawn");
await eur("2023-07-02", -25, "Example Overdrawn");
await eur("2023-07-03", 10, "Example Overdrawn");

/* Under half a cent, partly taken back: what is left is still a payment. */
await eur("2023-08-01", 100, "Example Sliver");
await eur("2023-08-02", 0.004, "Example Sliver");
await eur("2023-08-03", -0.001, "Example Sliver");

/* Two tiny payments taken back; the re-booking is the size of the first reversal only. */
await eur("2023-08-01", 0.001, "Example Specks");
await eur("2023-08-02", 0.004, "Example Specks");
await eur("2023-08-03", -0.004, "Example Specks");
await eur("2023-08-04", -0.001, "Example Specks");
await eur("2023-08-05", 0.004, "Example Specks");

/* 2 re-booked over three payments is 0.67, 0.66 and 0.67, so taking one back in whole
   cents finds it and leaves the others alone. The same in small change. */
for (const date of ["2023-01-01", "2023-02-01", "2023-03-01"]) await eur(date, 1, "Example Thirds");
await eur("2023-03-10", -3, "Example Thirds");
await eur("2023-03-11", 2, "Example Thirds");
await eur("2023-06-01", 5, "Example Thirds");
await eur("2023-07-01", -0.67, "Example Thirds");
for (const date of ["2023-01-01", "2023-02-01", "2023-03-01"]) await eur(date, 0.1, "Example Change");
await eur("2023-03-10", -0.3, "Example Change");
await eur("2023-03-11", 0.2, "Example Change");
await eur("2023-06-01", 5, "Example Change");
await eur("2023-07-01", -0.07, "Example Change");

/* Restated over three payments, then taken back one by one until nothing is left. */
for (const date of ["2023-01-01", "2023-02-01", "2023-03-01"]) await eur(date, 10, "Example Emptied");
await eur("2023-03-10", -30, "Example Emptied");
await eur("2023-03-11", 20, "Example Emptied");
await eur("2023-04-01", -6.67, "Example Emptied");
await eur("2023-04-02", -6.67, "Example Emptied");
await eur("2023-04-03", -6.66, "Example Emptied");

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
    ["Example Bank", "Example Change", "Example Corrected", "Example Dual", "Example Emptied", "Example Ended", "Example Fifth", "Example Foods",
      "Example Lapsed", "Example Larger", "Example Limit", "Example Lowered", "Example Monthly", "Example Mover",
      "Example Netted", "Example Once", "Example Overdrawn", "Example Partly", "Example Raised",
      "Example Realty", "Example Rebook", "Example Regular", "Example Restated", "Example Sixth",
      "Example Sliver", "Example Smaller", "Example Specks", "Example Spelled", "Example Thirds", "Example Tiny",
      "Example Trim", "Example Undone", "Example Utility"],
  );
});

test("CREDIT, REVERSAL AND A LOWER RE-CREDIT NET TO WHAT WAS PAID, in euros at the day's rate", () => {
  /* 80 DKK on the first day is 10 EUR; the second day nets -80 + 64 = -16 DKK, -2
     EUR. Counting only the positive rows read 18; the cash is 8. */
  near(payer("Example Realty").total, 8, "Realty total");
});

test("A RESTATEMENT IS ONE PAYMENT, OF THE RE-CREDITED AMOUNT", () => {
  const realty = payer("Example Realty");
  assert.equal(realty.count, 1);
  assert.equal(realty.payments[0]!.date, "2025-12-01");
  near(realty.payments[0]!.amount, 8, "the one payment");
});

test("CREDIT 10, REVERSAL, RE-CREDIT 10 ON THREE DAYS IS ONE PAYMENT OF 10", () => {
  const rebook = payer("Example Rebook");
  assert.deepEqual(rebook.payments, [{ date: "2026-03-10", amount: 10, payer: "Example Rebook" }]);
  assert.equal(rebook.count, 1);
});

test("CREDIT AND REVERSAL WITH NO RE-CREDIT IS NO PAYMENT, however the rate moved between", () => {
  assert.deepEqual(payer("Example Utility").payments, []);
  assert.deepEqual(payer("Example Mover").payments, []);
  assert.equal(summary.payers.some((p) => p.name === "Example Void"), false, "same day: not in the history at all");
});

const paid = (name: string) => payer(name).payments.map((p) => [p.date, p.amount]);

test("A YEAR RESTATED IN BULK KEEPS ITS MONTHLY RHYTHM", () => {
  const monthly = payer("Example Monthly");
  assert.deepEqual(paid("Example Monthly"), MONTHLY.map((date) => [date, 10]));
  assert.equal(monthly.cadence, "monthly");
  assert.equal(monthly.recentAverage, 10);
});

test("A RESTATEMENT LANDS ON THE PAYMENT OF ITS SIZE, not the latest one", () => {
  assert.deepEqual(paid("Example Restated"), [["2024-03-01", 9], ["2024-06-01", 30]]);
});

test("a payment re-booked HIGHER is still one payment", () => {
  assert.deepEqual(paid("Example Raised"), [["2024-03-06", 11]]);
});

test("a reversal the size of no payment comes out of the latest", () => {
  assert.deepEqual(paid("Example Trim"), [["2024-03-02", 10], ["2024-06-02", 25]]);
});

test("a reversal or re-booking never crosses currencies", () => {
  assert.deepEqual(paid("Example Dual"), [["2024-03-03", 5], ["2024-06-03", 30], ["2024-07-05", 12]]);
});

test("a payment long after a reversal is its own, not a re-booking", () => {
  assert.deepEqual(paid("Example Lapsed"), [["2024-06-04", 10]]);
});

test("A PAYMENT AFTER A PART-REVERSAL IS ITS OWN, not the reversed part coming back", () => {
  assert.deepEqual(paid("Example Corrected"), [["2024-04-30", 8], ["2024-05-14", 10]]);
  assert.deepEqual(paid("Example Partly"), [["2024-04-10", 2], ["2024-04-14", 10]]);
});

test("THE NEXT REGULAR PAYMENT AFTER A CLAW-BACK KEEPS ITS OWN DATE", () => {
  assert.deepEqual(paid("Example Regular"), [["2024-02-15", 10]]);
  assert.equal(payer("Example Regular").lastPaid, "2024-02-15");
});

test("a re-booking comes within five days of the reversal", () => {
  assert.deepEqual(paid("Example Fifth"), [["2024-03-07", 10]]);
  assert.deepEqual(paid("Example Sixth"), [["2024-03-17", 10]]);
});

test("A YEAR RE-BOOKED LOWER IS TWELVE LOWER PAYMENTS, none of them dropped", () => {
  assert.deepEqual(paid("Example Lowered"), MONTHLY.map((date) => [date, 9]));
});

test("one ordinary payment does not bring back a quarter that was taken away", () => {
  assert.deepEqual(paid("Example Ended"), [["2024-03-27", 10]]);
});

test("a reversal is re-booked once", () => {
  assert.deepEqual(paid("Example Once"), [["2024-03-09", 9], ["2024-03-13", 10]]);
});

test("a reversal and re-booking on one day net, whichever spelling each carries", () => {
  assert.deepEqual(paid("Example Spelled"), [["2024-03-10", 10]]);
});

test("A PAYMENT UNDER HALF A CENT THAT NOTHING REVERSED IS STILL CASH AND STILL A PAYMENT", () => {
  const tiny = payer("Example Tiny");
  near(tiny.total, 0.012, "Tiny total");
  assert.equal(tiny.count, 3);
  assert.deepEqual(paid("Example Tiny").map(([date]) => date), ["2023-01-05", "2023-02-05", "2023-03-05"]);
  assert.deepEqual(paid("Example Undone"), [], "reversed, however small");
});

test("a re-booking exactly half as high again is within the limit", () => {
  assert.equal(payer("Example Limit").count, 1);
  assert.equal(paid("Example Limit")[0]![0], "2023-02-06");
});

test("a re-booking the size of one open reversal re-books that one only", () => {
  assert.deepEqual(paid("Example Larger"), [["2023-04-01", 100]]);
  assert.deepEqual(paid("Example Smaller"), [["2023-04-02", 10]]);
});

test("two spellings are netted per day before anything is read as a reversal", () => {
  assert.deepEqual(paid("Example Netted"), [["2023-05-01", 10], ["2023-06-01", 20]]);
});

test("a reversal of more than was credited cannot be re-booked", () => {
  assert.deepEqual(paid("Example Overdrawn"), [["2023-07-03", 10]]);
});

test("AMOUNTS UNDER HALF A CENT ARE TOLD APART", () => {
  const sliver = payer("Example Sliver").payments;
  assert.deepEqual(sliver.map((p) => p.date), ["2023-08-01", "2023-08-02"]);
  near(sliver[1]!.amount, 0.003, "what is left of the small one");
  assert.deepEqual(paid("Example Specks"), [["2023-08-02", 0.004]]);
});

test("A RE-BOOKING IS SHARED IN WHOLE CENTS, so the payments still add up to the cash", () => {
  const cents = (name: string) => payer(name).payments.map((p) => [p.date, Math.round(p.amount * 1e6) / 1e6]);
  assert.deepEqual(cents("Example Thirds"), [["2023-01-01", 0.67], ["2023-02-01", 0.66], ["2023-06-01", 5]]);
  assert.deepEqual(cents("Example Change"), [["2023-01-01", 0.07], ["2023-02-01", 0.06], ["2023-06-01", 5]]);
  assert.deepEqual(cents("Example Emptied"), []);
  assert.equal(payer("Example Emptied").lastPaid, undefined);
});

test("A YEAR OF LARGE PAYMENTS RESTATED IN BULK KEEPS ITS MONTHS, whatever adding them up drifts by", async () => {
  // A reader of their own: millions would swamp the cent-exact totals above.
  const large = scopeFor("d17d0000-0001-4001-8001-0000000000d2");
  await large.store.users.ensure({ email: "div-large@example.invalid" });
  const accountId = (await large.store.accounts.create({
    sourceKey: "div-large", name: "Large", institution: "trading212", kind: "brokerage", currency: "EUR",
  })).id;
  const months = Array.from({ length: 12 }, (_, i) => `2023-${String(i + 1).padStart(2, "0")}-05`);
  const booked = [...months.map((date) => [date, 299_600.01] as const),
    ["2023-12-20", -3_595_200.12], ["2023-12-21", 3_595_200.12]] as const;
  for (const [i, [date, amount]] of booked.entries()) {
    await large.store.transactions.create({
      accountId, date, amount, currency: "EUR", description: "Dividend Example Weighty",
      counterparty: "Example Weighty", externalId: `div-large-${i}`,
    });
  }
  const [weighty] = (await analyseDividends(large)).payers;
  assert.deepEqual(weighty!.payments.map((p) => p.date), months);
});

test("A PAYER WITH NO PAYMENT LEFT HAS NO LAST PAYMENT", () => {
  assert.equal(payer("Example Utility").lastPaid, undefined);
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
  near(march.amount, 15, "March");
  assert.equal(march.note, undefined);
  /* The payer has no payment left to establish a rhythm from, and its total is cash. */
  near(payer("Example Utility").total, 0, "Utility total");
});

test("TRADING 212'S NO-DASH WORDING IS A DIVIDEND, in euros, with nothing to subtract", () => {
  near(payer("Example Bank").total, 3, "Bank total");
});

test("the total is cash: signed, converted, and counted once", () => {
  // Mover's 2 is the currency movement: 10 EUR came in and 8 EUR went back out.
  near(summary.totalReceived, 8 + 9 + 0 + 3 + 10 + 2 + (120 + 39 + 35 + 47 + 10 + 11)
    + (18 + 10 + 10 + 10 + 108 + 10 + 19 + 10 + 12)
    + (0.012 + 0 + 0.27 + 100 + 10 + 30 - 5)
    + (100.003 + 0.004 + 6.33 + 5.13), "totalReceived");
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

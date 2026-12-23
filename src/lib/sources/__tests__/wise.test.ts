import assert from "node:assert/strict";
import { test } from "node:test";
import { wiseAdapter } from "../adapters/wise";
import { date as toDate } from "../csv";
import { institutionLabel } from "../registry";

/* ---------------------------------------------------------------------------
   Wise per-balance statement CSV.

   The fixtures mirror the FORMAT of a real export, with every value invented
   (ids, dates, amounts, rates, fees and balances). They keep the things that
   look like noise and are not: DD-MM-YYYY dates, an `Amount` that is gross while
   `Total fees` sits beside it, a `REFUNDED` row that Wise never reverses, and a
   header-only file for a balance with no movement.

   The filename matters as much as the contents here — it is the only thing that
   names the balance — so every case passes one.
--------------------------------------------------------------------------- */

const HEADER = [
  "TransferWise ID", "Date", "Date Time", "Amount", "Currency", "Description",
  "Payment Reference", "Running Balance", "Exchange From", "Exchange To",
  "Exchange Rate", "Payer Name", "Payee Name", "Payee Account Number", "Merchant",
  "Card Last Four Digits", "Card Holder Full Name", "Attachment", "Note",
  "Total fees", "Exchange To Amount", "Transaction Type", "Transaction Details Type",
].join(",");

const EUR_NAME = "statement_10000001_EUR_2026-07-01_2026-07-31.csv";

/** Newest first, as Wise exports it. */
const EUR_ROWS = [
  `TRANSFER-1700000001,31-07-2026,31-07-2026 18:05:11.402,-900.00,EUR,"Sent money to Álvaro Exemplo da Silva",,300.00,EUR,BRL,5.81250,,"Álvaro Exemplo da Silva","(260) 12345678-9",,,,,,9.80,5174.29,DEBIT,TRANSFER`,
  `TRANSFER-1700000002,31-07-2026,31-07-2026 18:03:09.215,1200.00,EUR,"Received money from Alvaro Exemplo da Silva with reference ",,1200.00,,,,"Alvaro Exemplo da Silva",,,,,,,,0.00,,CREDIT,DEPOSIT`,
  `TRANSFER-1700000003,11-07-2026,11-07-2026 09:41:27.318,-900.00,EUR,"Sent money to Álvaro Exemplo da Silva",,0.00,EUR,BRL,5.80214,,"Álvaro Exemplo da Silva","(260) 12345678-9",,,,,,9.80,5165.07,DEBIT,TRANSFER`,
];

const eur = (rows: string[] = EUR_ROWS) => Buffer.from([HEADER, ...rows].join("\n"), "utf8");

test("the shared date helper reads DD-MM-YYYY, which V8 gets wrong by months", () => {
  /* `new Date("11-07-2026")` is Nov 7 in V8 and then UTC-shifts to 2026-11-06.
     A statement row dated 11 July filed under 6 November is the whole reason
     `date()` had to learn about hyphens. */
  assert.equal(toDate("11-07-2026"), "2026-07-11");
  assert.equal(toDate("31-07-2026"), "2026-07-31");
  // The ISO branch still wins, so a real ISO date cannot be read day-first.
  assert.equal(toDate("2026-07-11"), "2026-07-11");
});

test("detects a Wise statement by its filename, and by its header if renamed", () => {
  assert.equal(wiseAdapter.detect!(EUR_NAME, ""), true);
  assert.equal(
    wiseAdapter.detect!("my-wise-copy.csv", "TransferWise ID,Date,Amount,Running Balance"),
    true,
  );
  assert.equal(wiseAdapter.detect!("Umsatzanzeige.csv", "Buchung;Betrag"), false);
  assert.equal(wiseAdapter.detect!(EUR_NAME.replace(".csv", ".pdf"), ""), false);
});

test("the account is keyed on the balance id from the filename, not the currency", async () => {
  const { accounts } = await wiseAdapter.parse!(eur(), EUR_NAME);
  assert.equal(accounts.length, 1);
  /* The id the API returns for this balance. Keying on it is what would let an
     API path ever share these accounts instead of duplicating them. */
  assert.equal(accounts[0]!.externalId, "10000001");
  assert.equal(accounts[0]!.currency, "EUR");
  assert.equal(accounts[0]!.name, "EUR", "the currency IS the name — the institution is stored beside it");
  assert.equal(institutionLabel("wise"), "Wise");
});

test("the closing balance is dated to the statement, not to today", async () => {
  const { accounts } = await wiseAdapter.parse!(eur(), EUR_NAME);
  /* Wise writes newest first, and 31-07 leaves 300.00 behind: 1200.00 - 900.00.
     Stamping this `today` is what `balanceAsOf` exists to prevent — a July figure
     entering the read model as an August one. */
  assert.equal(accounts[0]!.balance, 300);
  assert.equal(accounts[0]!.balanceAsOf, "2026-07-31");
});

test("the amount is Wise's gross figure, with the fee left beside it", async () => {
  const { transactions } = await wiseAdapter.parse!(eur(), EUR_NAME);
  const sent = transactions.find((t) => t.externalId === "TRANSFER-1700000001")!;
  /* -900.00 and NOT -890.20. `Running Balance` reconciles against the gross, and
     ROADMAP 3.3b forbids editing the bank's own amount; the 9.80 fee is a
     `transaction_splits` allocation, not a second transaction. */
  assert.equal(sent.amount, -900);
  assert.equal(sent.currency, "EUR");
});

test("transactions are handed over oldest first", async () => {
  const { transactions } = await wiseAdapter.parse!(eur(), EUR_NAME);
  assert.deepEqual(transactions.map((t) => t.date), ["2026-07-11", "2026-07-31", "2026-07-31"]);
});

test("the ING deposit survives intact, so the first hop of the chain can pair", async () => {
  const { transactions } = await wiseAdapter.parse!(eur(), EUR_NAME);
  const deposit = transactions.find((t) => t.externalId === "TRANSFER-1700000002")!;
  /* +1200.00 on 2026-07-31 is what ING's outgoing 1200.00 pairs against. Without
     this row Wise reads as a money pit and the same 1200 counts as spending at
     ING and again at Wise. */
  assert.equal(deposit.amount, 1200);
  assert.equal(deposit.isInternal, undefined, "a deposit from another bank is not a Wise-internal move");
});

test("the counterparty account is carried even when it is not an IBAN", async () => {
  const { transactions } = await wiseAdapter.parse!(eur(), EUR_NAME);
  const sent = transactions.find((t) => t.externalId === "TRANSFER-1700000001")!;
  /* A Brazilian branch-and-account, not an IBAN. It is still the only structural
     link to the receiving bank in the file. */
  assert.equal(sent.counterpartyIban, "(260) 12345678-9");
  assert.equal(sent.counterparty, "Álvaro Exemplo da Silva");
});

test("a REFUNDED row is left out and named, because Wise never reverses it", async () => {
  const refunded =
    `TRANSFER-1700000004,02-12-2025,02-12-2025 09:10:44.000,-350.00,EUR,"Sent money to Álvaro Exemplo da Silva",,0.00,EUR,BRL,6.10412,,"Álvaro Exemplo da Silva","(260) 12345678-9",,,,,,3.90,2112.64,DEBIT,TRANSFER`
      .replace(",-350.00,", ",-350.00,");
  const withStatus = [HEADER + ",Status", ...EUR_ROWS.map((r) => `${r},COMPLETED`),
                      `${refunded},REFUNDED`].join("\n");
  const { transactions, warnings } = await wiseAdapter.parse!(
    Buffer.from(withStatus, "utf8"), EUR_NAME,
  );
  assert.equal(transactions.some((t) => t.externalId === "TRANSFER-1700000004"), false);
  assert.ok(
    warnings.some((w) => w.includes("TRANSFER-1700000004") && w.includes("refunded")),
    "the dropped row is named, with its amount — a silent drop is the same size of lie as importing it",
  );
});

test("a conversion between the reader's own balances is flagged internal", async () => {
  const conversion =
    `CONVERSION-99001,15-07-2026,15-07-2026 09:00:00.000,-250.00,EUR,"Converted EUR to GBP",,150.00,EUR,GBP,0.8600,,"Álvaro Exemplo da Silva",,,,,,,0.55,215.00,DEBIT,OUTGOING_CROSS_BALANCE`;
  const { transactions } = await wiseAdapter.parse!(eur([conversion]), EUR_NAME);
  /* Two rows in two currencies whose amounts differ by the rate, so
     `findTransfers` can never pair them on cents(amount). Without the flag the
     same money is spending in EUR and income in GBP. */
  assert.equal(transactions[0]!.isInternal, true);
});

test("an empty statement still emits its account rather than reading as a failure", async () => {
  const empty = Buffer.from(HEADER + "\n", "utf8");
  const name = "statement_10000005_CHF_2026-07-01_2026-07-31.csv";
  const { accounts, transactions, warnings } = await wiseAdapter.parse!(empty, name);
  /* In a real export most files are header-only. `app/import/actions.ts` rejects a
     parse with no transactions AND no holdings, blaming the layout — so the
     account is what keeps a perfectly good statement from reading as broken. */
  assert.equal(transactions.length, 0);
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0]!.externalId, "10000005");
  assert.equal(accounts[0]!.currency, "CHF", "an empty file has no rows, so the currency comes from the name");
  assert.equal(accounts[0]!.balance, undefined, "no row means no stated balance — a dash, not a zero");
  assert.equal(accounts[0]!.balanceAsOf, "2026-07-31");
  assert.ok(warnings.some((w) => w.includes("no transactions")));
});

test("the Jar's non-breaking space never reaches a description", async () => {
  const jar =
    `BALANCE_INTEREST-7,20-07-2026,20-07-2026 00:00:00.000,0.03,EUR,"Interest on EUR Interest",,0.24,,,,TransferWise,,,,,,,,0.00,,CREDIT,BALANCE_INTEREST`;
  const { transactions } = await wiseAdapter.parse!(eur([jar]), EUR_NAME);
  assert.equal(transactions[0]!.description, "Interest on EUR Interest");
  assert.equal(
    transactions[0]!.description.includes(" "), false,
    "an invisible character survives every automated check and breaks the reader's search box",
  );
});

test("a file that is not a Wise statement is refused by name, not misparsed", async () => {
  const notWise = Buffer.from("Date;Amount;Saldo\n01.07.2026;-10,00;100,00\n", "utf8");
  const { accounts, transactions, warnings } = await wiseAdapter.parse!(notWise, "something.csv");
  assert.equal(accounts.length, 0);
  assert.equal(transactions.length, 0);
  assert.ok(warnings[0]!.includes("not a Wise statement"));
});

test("a renamed file falls back to the currency and says that it did", async () => {
  const { accounts, warnings } = await wiseAdapter.parse!(eur(), "wise-july.csv");
  /* Unique among STANDARD balances, ambiguous among Jars — hence a warning
     rather than a silent key that could merge two EUR pots into one account. */
  assert.equal(accounts[0]!.externalId, "cur-EUR");
  assert.ok(warnings.some((w) => w.includes("identified by its currency")));
});

/* ---------------------- #151: what a foreign payment charged ---------------------- */

test("#151: a payment out in another currency records the Exchange To figure, signed as the row is", async () => {
  const { transactions } = await wiseAdapter.parse!(eur(), EUR_NAME);
  const sent = transactions.find((t) => t.externalId === "TRANSFER-1700000001")!;
  /* Wise writes `Exchange To Amount` unsigned (5174.29 beside -900.00). The
     figure is Wise's; the direction is the row's, so a payment out stays out. */
  assert.equal(sent.originalAmount, -5174.29);
  assert.equal(sent.originalCurrency, "BRL");
});

test("#151: a card payment abroad records what the merchant charged", async () => {
  const card =
    `CARD-2500001,18-07-2026,18-07-2026 14:22:10.000,-21.37,EUR,"Card transaction of 23.00 USD issued by Bookshop New York",,278.63,EUR,USD,1.07627,,,,"Bookshop New York",0000,"A. Example",,,0.00,23.00,DEBIT,CARD`;
  const { transactions } = await wiseAdapter.parse!(eur([card]), EUR_NAME);
  assert.equal(transactions[0]!.amount, -21.37, "the booked amount is still the balance's own");
  assert.equal(transactions[0]!.originalAmount, -23);
  assert.equal(transactions[0]!.originalCurrency, "USD");
});

test("#151: a domestic row leaves the original empty", async () => {
  const { transactions } = await wiseAdapter.parse!(eur(), EUR_NAME);
  const deposit = transactions.find((t) => t.externalId === "TRANSFER-1700000002")!;
  assert.equal(deposit.originalAmount, undefined);
  assert.equal(deposit.originalCurrency, undefined);
});

test("#151: money converted INTO this balance states no original, rather than one worked out from the rate", async () => {
  /* Exchange From USD, Exchange To EUR: the file states the EUR side only. The
     USD figure would be Amount ÷ rate, which is arithmetic Khipu did, not a fact
     Wise stated, so both fields stay empty. */
  const incoming =
    `TRANSFER-1700000009,20-07-2026,20-07-2026 10:00:00.000,92.10,EUR,"Received money from Example Inc",,392.10,USD,EUR,0.92100,"Example Inc",,,,,,,,0.00,92.10,CREDIT,DEPOSIT`;
  const { transactions } = await wiseAdapter.parse!(eur([incoming]), EUR_NAME);
  assert.equal(transactions[0]!.originalAmount, undefined);
  assert.equal(transactions[0]!.originalCurrency, undefined);
});

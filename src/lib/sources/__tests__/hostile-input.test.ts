import assert from "node:assert/strict";
import { test } from "node:test";
import { amexAdapter } from "../adapters/amex";
import { degiroAdapter } from "../adapters/degiro";
import { tradeRepublicAdapter } from "../adapters/traderepublic";
import { nubankAdapter } from "../adapters/nubank";
import { parseCsv } from "../csv";
import { gradeWarnings } from "../warnings";
import { MAX_STATEMENT_BYTES } from "../upload-limit";

/* ---------------------------------------------------------------------------
   A STATEMENT THE READER UPLOADS IS HOSTILE INPUT, AND THE 10 MB LIMIT IS NOT A
   TIME LIMIT.

   Every parser below runs synchronously on the shared server process, so a file
   that makes one of them quadratic holds every other reader's requests for as
   long as it takes. Each test feeds the shape that did that, at a size the
   quadratic code needed seconds to minutes for and the linear code needs
   milliseconds, and asserts a generous wall-clock bound. It is not a benchmark:
   the margin is two orders of magnitude, so a slow CI machine cannot trip it and
   a quadratic regression cannot hide in it.

   The inputs are invented. Most sit far inside 10 MB, and a real attack scales them up;
   the two Degiro shapes the re-audit found are run at the cap itself.
--------------------------------------------------------------------------- */

const BOUND_MS = 2500;

/* AT THE UPLOAD CAP, THE LINEAR CODE ITSELF TAKES SECONDS: a 10 MB Degiro cell is about
   two of them on a development machine, half in the CSV reader, and doubling the input
   doubles it. The quadratic code at that size rescans megabytes from each of millions
   of starts, which is hours, so a bound of ten seconds keeps the same two orders of
   magnitude between the two without tripping on a slow machine. */
const CAP_BOUND_MS = 10_000;

async function within<T>(what: string, run: () => T | Promise<T>, bound = BOUND_MS): Promise<T> {
  const start = performance.now();
  const out = await run();
  const ms = performance.now() - start;
  assert.ok(ms < bound, `${what} took ${Math.round(ms)} ms, over the ${bound} ms bound`);
  return out;
}

/* --------------------------------- Amex ----------------------------------- */

test("AMEX: one cell of repeated settlement words finishes, and is still not a settlement", async () => {
  const cell = "zahlung ".repeat(25_000);                      // no "erhalten" or "dank" to end it
  const file = ["Datum,Beschreibung,Karteninhaber,Konto #,Betrag", `23/07/2026,${cell},ALEX EXAMPLE,-12345,"4,32"`].join("\n");
  const out = await within("Amex parse", () => amexAdapter.parse!(Buffer.from(file, "utf8"), "activity.csv"));
  assert.equal(out.transactions.length, 1);
  assert.equal(out.transactions[0]!.isInternal ?? false, false, "a charge was read as a settlement");
  await within("Amex flagsInternal", () =>
    amexAdapter.flagsInternal!({ description: cell, counterparty: cell } as never));
});

test("AMEX: a real settlement is still a settlement, whichever way round the words fall", async () => {
  const flag = (s: string) => amexAdapter.flagsInternal!({ description: s, counterparty: s } as never);
  assert.equal(flag("ZAHLUNG/ÜBERWEISUNG ERHALTEN BESTEN DANK"), true);
  assert.equal(flag("Überweisung  \n erhalten"), true);
  assert.equal(flag("PAYMENT RECEIVED - THANK YOU"), true);
  assert.equal(flag("erhalten zahlung"), false, "the words are ordered: payment first, then received");
  assert.equal(flag("REWE MARKT"), false);
});

/* --------------------------------- Degiro --------------------------------- */

const q = (s = "") => (s.includes(",") ? `"${s}"` : s);
const TRADES_HEADER =
  "Date,Time,Product,ISIN,Reference exchange,Venue,Quantity,Price,,Local value,,Value EUR," +
  "Exchange rate,AutoFX Fee,Transaction and/or third party fees EUR,Total EUR,Order ID";
const ACCOUNT_HEADER = "Date,Time,Value date,Product,ISIN,Description,FX,Change,,Balance,,Order Id";
const ISIN = "US0000000001";

const unorderedFill = (i: number) => [
  "03-03-2026", "12:00", "ALPHA ENERGY CORP", ISIN, "NSY", "", "5", "10,00",
  "USD", "-50,00", "USD", `-${45 + (i % 3)},00`, "1,1000", "", "", `-${45 + (i % 3)},00`, "",
].map(q).join(",");

const ledgerRow = (desc: string, change: string, i: number) => [
  "03-03-2026", "10:00", "03-03-2026", "ALPHA ENERGY CORP", ISIN, desc, "",
  "USD", change, "USD", `${100 + i},00`, "",
].map(q).join(",");

test("DEGIRO: tens of thousands of rows with no Order ID are not paired quadratically", async () => {
  const rows = Array.from({ length: 30_000 }, (_, i) => unorderedFill(i));
  const file = Buffer.from([TRADES_HEADER, ...rows].join("\n") + "\n", "utf8");
  const out = await within("Degiro transactions parse", () => degiroAdapter.parse!(file, "Transactions.csv"));
  assert.equal(out.transactions.length, 0, "an order-less row was booked as a trade");
  assert.ok(out.warnings.some((w) => /no Order ID/.test(w)), "the rows left out were not named");
});

test("DEGIRO: a real split pair among order-less rows is still found and dropped", async () => {
  const split = (qty: string, value: string) => [
    "03-03-2026", "12:00", "ALPHA ENERGY CORP", ISIN, "NSY", "", qty, "10,00",
    "USD", "0,00", "USD", value, "1,1000", "", "", value, "",
  ].map(q).join(",");
  const file = Buffer.from([TRADES_HEADER, split("-3", "0,00"), split("9", "0,00")].join("\n") + "\n", "utf8");
  const out = await degiroAdapter.parse!(file, "Transactions.csv");
  assert.ok(out.warnings.some((w) => /1 split pair dropped/.test(w)), out.warnings.join(" | "));
});

test("DEGIRO: dividends and their tax lines in the thousands are linked in linear time", async () => {
  const rows: string[] = [];
  for (let i = 0; i < 45_000; i++) {
    rows.push(ledgerRow("Dividend", "10,00", i), ledgerRow("Dividendensteuer", "-1,50", i));
  }
  const file = Buffer.from([ACCOUNT_HEADER, ...rows].join("\n") + "\n", "utf8");
  const out = await within("Degiro account parse", () => degiroAdapter.parse!(file, "Account.csv"));
  assert.ok(out.transactions.length > 0);
});

test("DEGIRO: a corporate-action description that never completes the share leg is tested in linear time", async () => {
  // "SPLIT ANPASSUNG:" then ": 1 " starts, none followed by " zu je ", filling the upload
  // cap: the unanchored SHARE_LEG rescanned to the end of the cell from every one of them.
  const frame = [ACCOUNT_HEADER, ledgerRow("SPLIT ANPASSUNG", "10,00", 0)].join("\n").length + 2;
  const desc = `SPLIT ANPASSUNG${": 1 ".repeat(Math.floor((MAX_STATEMENT_BYTES - frame) / 4))}`;
  const file = Buffer.from([ACCOUNT_HEADER, ledgerRow(desc, "10,00", 0)].join("\n") + "\n", "utf8");
  assert.ok(file.length <= MAX_STATEMENT_BYTES && file.length > MAX_STATEMENT_BYTES * 0.99, "not at the upload cap");
  const out = await within("Degiro share-leg test", () => degiroAdapter.parse!(file, "Account.csv"), CAP_BOUND_MS);
  assert.equal(out.transactions.length, 1, "cash that is not a share leg must still be booked");
});

test("DEGIRO: a real share leg is still recognised after the bound", async () => {
  const leg = (desc: string) => Buffer.from([ACCOUNT_HEADER, ledgerRow(desc, "-90,00", 0)].join("\n") + "\n", "utf8");
  const out = await degiroAdapter.parse!(leg("SPLIT ANPASSUNG: 3 BETA zu je 30,00 USD"), "Account.csv");
  assert.equal(out.transactions.length, 0, "a share leg is not cash and must be left out");
});

test("DEGIRO: continuation lines filling the upload cap join in linear time", async () => {
  const cont = ",,,,,x,,,,,,";
  const head = [ACCOUNT_HEADER, ledgerRow("Dividende", "10,00", 0), ledgerRow("Wrapped", "5,00", 1)];
  const lines = Math.floor((MAX_STATEMENT_BYTES - head.join("\n").length - 2) / (cont.length + 1));
  const file = Buffer.from([...head, ...Array.from({ length: lines }, () => cont)].join("\n") + "\n", "utf8");
  assert.ok(file.length <= MAX_STATEMENT_BYTES && file.length > MAX_STATEMENT_BYTES * 0.99, "not at the upload cap");
  const out = await within("Degiro continuation join", () => degiroAdapter.parse!(file, "Account.csv"), CAP_BOUND_MS);
  assert.equal(out.transactions.length, 2);
  assert.ok(out.transactions.every((t) => t.description.length < 2_000), "the joined description was not bounded");
});

/* ------------------------------ Trade Republic ----------------------------- */

test("TRADE REPUBLIC: tens of thousands of unpriced positions are named in linear time", async () => {
  const head = "datetime,date,account_type,category,type,asset_class,name,symbol,shares,price,amount,fee,tax,currency,original_amount,original_currency,fx_rate,description,transaction_id,counterparty_name,counterparty_iban,payment_reference,mcc_code";
  const rows = Array.from({ length: 80_000 }, (_, i) =>
    `2024-01-10T10:00:00,2024-01-10,SECURITIES,DELIVERY,FREE_DELIVERY,STOCK,Name ${i},XS${String(i).padStart(10, "0")},1,,,,,EUR,,,,,t${i},,,,`);
  const file = Buffer.from([head, ...rows].join("\n") + "\n", "utf8");
  const out = await within("Trade Republic parse", () => tradeRepublicAdapter.parse!(file, "export.csv"));
  assert.ok(out.warnings.some((w) => /no price/.test(w)), "the unpriced positions were not named");
});

/* --------------------------------- Nubank --------------------------------- */

test("NUBANK: opening tags that are never closed do not scan to the end of the file each", async () => {
  const hostile = `OFXHEADER:100\n<OFX>\n<CURDEF>BRL</CURDEF>\n${"<BANKACCTFROM>".repeat(20_000)}\n${"<STMTTRN>".repeat(20_000)}\n`;
  const out = await within("Nubank OFX parse", () => nubankAdapter.parse!(Buffer.from(hostile, "utf8"), "nu.ofx"));
  assert.equal(out.transactions.length, 0);
});

test("NUBANK: a block runs from its opening tag to the first closing tag, as before", async () => {
  const ofx = `<OFX><CURDEF>BRL</CURDEF><BANKACCTFROM><ACCTID>1-2</ACCTID></BANKACCTFROM>
<STMTTRN><DTPOSTED>20260605</DTPOSTED><TRNAMT>-5.00</TRNAMT><FITID>a1</FITID><MEMO>one</MEMO></STMTTRN>
<STMTTRN><STMTTRN><DTPOSTED>20260606</DTPOSTED><TRNAMT>-6.00</TRNAMT><FITID>b2</FITID><MEMO>two</MEMO></STMTTRN>
<stmttrn><DTPOSTED>20260607</DTPOSTED><TRNAMT>-7.00</TRNAMT><FITID>c3</FITID><MEMO>three</MEMO></stmttrn>
<STMTTRN><DTPOSTED>20260608</DTPOSTED><TRNAMT>-8.00</TRNAMT><FITID>d4</FITID><MEMO>never closed</MEMO>`;
  const out = await nubankAdapter.parse!(Buffer.from(ofx, "utf8"), "nu.ofx");
  assert.deepEqual(out.transactions.map((t) => t.externalId), ["nubank-a1", "nubank-b2", "nubank-c3"]);
  assert.equal(out.accounts.length, 1);
});

/* ---------------------------------- CSV ----------------------------------- */

test("CSV: a very wide header over thousands of rows is refused, not multiplied out", async () => {
  const header = Array.from({ length: 20_000 }, (_, i) => `h${i}`).join(",");
  const text = [header, ...Array.from({ length: 6_000 }, () => "1")].join("\n");
  await within("parseCsv over a wide header", () => assert.throws(() => parseCsv(text), /columns|cells|too (wide|large)/i));
});

test("CSV: an ordinary statement still parses to the same rows", () => {
  const text = ["Date;Amount;Description", ...Array.from({ length: 5_000 }, (_, i) => `01.01.2026;${i},50;row ${i}`)].join("\n");
  const { rows, headers } = parseCsv(text);
  assert.equal(rows.length, 5_000);
  assert.deepEqual(headers, ["Date", "Amount", "Description"]);
  assert.deepEqual(rows[7], { Date: "01.01.2026", Amount: "7,50", Description: "row 7" });
});

/* -------------------------------- warnings -------------------------------- */

test("WARNINGS: a long whitespace run in a warning is graded in linear time", async () => {
  const hostile = `Unfamiliar Buchungstext "x${" ".repeat(60_000)}y"`;
  const graded = await within("gradeWarnings", () => gradeWarnings([hostile]));
  assert.equal(graded.length, 1);
});

test("WARNINGS: the column inventory is still cut, with the separator before it", () => {
  const text = (w: string) => gradeWarnings([w])[0]!.text;
  assert.equal(text("12 rows read; Columns: a, b, c"), "12 rows read");
  assert.equal(text("12 rows read,   Columns: a, b"), "12 rows read");
  assert.equal(text("12 rows read Columns: a"), "12 rows read");
  assert.deepEqual(gradeWarnings(["Columns: a"]), [], "a warning that is only the inventory is dropped");
  assert.equal(text("no inventory here"), "no inventory here");
});

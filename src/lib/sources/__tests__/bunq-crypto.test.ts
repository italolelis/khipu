import assert from "node:assert/strict";
import { test } from "node:test";
import { bunqCryptoAdapter, parseBunqCryptoTrades } from "../adapters/bunq-crypto";

/* ---------------------------------------------------------------------------
   The bunq crypto export.

   The fixture mirrors the real file's shape — semicolon-delimited, every cell
   quoted, ISO dates, the same ten columns in the same order — with values
   invented rather than copied. Prior art: the amex, ing and nubank adapter
   tests, whose own headers explain that every test there is about a sign or a
   double count, for exactly the reason this one is.

   NO BYTE-ORDER MARK, AND THE TICKET SAID THERE WAS ONE. The real export
   begins `22 44 61` — a bare quote, plain ASCII, LF line endings. Checked
   rather than taken on trust, which is the only reason the fixture is right:
   a fixture written to the ticket would have carried a BOM the real file does
   not have, passed, and told us nothing about the file we actually get. The
   parser tolerates one anyway, because tolerating is free and assuming is not.

   ONE ROW HAS EVER BEEN OBSERVED and it was a BUY. What that row means is
   verified to the cent; what any other kind of row means is not, and the
   difference is the whole design.
--------------------------------------------------------------------------- */

const HEADER = '"Date";"Kind";"Source Amount";"Source Unit";"Target Amount";'
  + '"Target Unit";"Target Price";"Target Price Unit";"Fee Paid";"Fee Unit"';

const file = (...rows: string[]) => Buffer.from([HEADER, ...rows].join("\n") + "\n", "utf8");

/** Invented figures, real shape. The arithmetic below is self-consistent. */
const ROW = '"2024-03-04";"BUY";"500";"EUR";"0.005";"BTC";"99000";"EUR";"5";"EUR"';

test("DETECTED BY ITS OWN HEADER, not by ending in .csv like everything else", () => {
  const head = file(ROW).toString("utf8");
  assert.equal(bunqCryptoAdapter.detect!("export.csv", head), true,
    "the real export's header was not recognised");

  // The distinctive part is the source/target pairing. A file that merely
  // shares the extension — or is another semicolon export — must not match.
  assert.equal(bunqCryptoAdapter.detect!("export.csv", "date;amount;balance"), false);
  assert.equal(bunqCryptoAdapter.detect!("statement.csv", '"Datum";"Betrag";"Saldo"'), false);
  assert.equal(bunqCryptoAdapter.detect!("notes.txt", head), false, "wrong extension");
});

test("a purchase is read whole: date, kind, quantity, clean price and fee", () => {
  const { trades, warnings } = parseBunqCryptoTrades(file(ROW));
  assert.deepEqual(warnings, []);
  assert.equal(trades.length, 1);
  assert.deepEqual(trades[0], {
    date: "2024-03-04", kind: "BUY",
    sourceAmount: 500, sourceUnit: "EUR",
    targetAmount: 0.005, targetUnit: "BTC",
    targetPrice: 99000, targetPriceUnit: "EUR",
    fee: 5, feeUnit: "EUR",
  });
});

test("THE FEE IS INSIDE THE SOURCE AMOUNT, which is the relationship the cost basis rests on", () => {
  /* Verified arithmetically against the fixture row:
     0.00456422 BTC at €109,000.00 is €497.50, plus €2.50 of fee, is the €500
     that actually left the account. Asserted here on the fixture as the same
     identity, so a parser that swapped the price and the gross — both plausible
     BTC-looking numbers — cannot pass. */
  const { trades } = parseBunqCryptoTrades(file(ROW));
  const t = trades[0]!;
  assert.ok(Math.abs(t.sourceAmount - (t.targetAmount * t.targetPrice + t.fee)) < 0.005,
    `${t.sourceAmount} is not ${t.targetAmount} x ${t.targetPrice} + ${t.fee}`);
});

test("a decimal quantity survives, because a coin is mostly fraction", () => {
  /* Eight decimal places, and the real row has all of them. Read as a float
     with a comma-decimal assumption, or rounded on the way in, 0.00456422
     becomes 0 or 739716 — and a position of zero coins reads as a position
     the app simply does not have. */
  const { trades } = parseBunqCryptoTrades(
    file('"2024-03-04";"BUY";"500";"EUR";"0.00456422";"BTC";"109000.00";"EUR";"2.5";"EUR"'));
  assert.equal(trades[0]!.targetAmount, 0.00456422);
  assert.equal(trades[0]!.targetPrice, 109000.00);
});

test("a byte-order mark is tolerated, though the real file has none", () => {
  const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), file(ROW)]);
  assert.equal(parseBunqCryptoTrades(withBom).trades.length, 1,
    "a BOM swallowed the first column name and the whole row went missing");
});

test("AN UNREADABLE ROW IS NAMED, not dropped", () => {
  /* A row that reaches the reconciler with a NaN quantity would price a
     position at nothing and look like a rounding problem. It does not get
     there: it is refused here and counted, and the rest of the file is read. */
  const bad = '"2024-03-04";"BUY";"";"EUR";"not-a-number";"BTC";"99000";"EUR";"5";"EUR"';
  const { trades, warnings } = parseBunqCryptoTrades(file(bad, ROW));
  assert.equal(trades.length, 1, "the good row must still be read");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /2/, "the warning must say which row");
});

test("an empty export is empty, not an error", () => {
  const { trades, warnings } = parseBunqCryptoTrades(file());
  assert.deepEqual(trades, []);
  assert.deepEqual(warnings, []);
});

test("the kind is carried verbatim, so an unseen one can be named rather than guessed", () => {
  const { trades } = parseBunqCryptoTrades(
    file('"2024-03-04";"SELL";"0.005";"BTC";"500";"EUR";"99000";"EUR";"5";"EUR"'));
  assert.equal(trades[0]!.kind, "SELL",
    "the parser normalised a kind it has never seen into one it has");
});

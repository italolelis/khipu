import assert from "node:assert/strict";
import { test } from "node:test";
import { amexAdapter } from "../adapters/amex";

/* ---------------------------------------------------------------------------
   American Express activity CSV.

   The fixture mirrors the shape of a real export: German headers, DD/MM/YYYY,
   quoted comma-decimals, fixed-width merchant padding, two cardholders, and
   all three kinds of negative row — a settlement, a refund, and nothing else.

   Every test here is about a SIGN or a DOUBLE COUNT. Neither failure mode
   produces an error or an odd-looking screen; they produce a believable wrong
   number, which is why they get tests rather than a careful read.
--------------------------------------------------------------------------- */

const FILE = [
  "Datum,Beschreibung,Karteninhaber,Konto #,Betrag",
  '23/07/2026,REWE MARKT GMBH ZWNL OS BERLIN,SAM SAMPLE,-12353,"70,09"',
  '23/07/2026,SP THE BARN COFFEE      BERLIN,ALEX EXAMPLE,-12345,"4,32"',
  // The same coffee twice on one day — no id, no balance, only an occurrence.
  '23/07/2026,SP THE BARN COFFEE      BERLIN,ALEX EXAMPLE,-12345,"4,32"',
  // A settlement: the current account paying this card.
  '12/07/2026,ZAHLUNG/ÜBERWEISUNG ERHALTEN BESTEN DANK,ALEX EXAMPLE,-12345,"-1.250,45"',
  // A merchant refund. Also negative, and NOT a transfer.
  '08/06/2026,TM *EXAMPLE EVENT TIX   LOS ANGELES,ALEX EXAMPLE,-12345,"-189,90"',
].join("\n");

const buf = Buffer.from(FILE, "utf8");
const parse = () => amexAdapter.parse!(buf, "activity.csv");

test("detects an Amex export by header, not only by filename", async () => {
  assert.equal(amexAdapter.detect!("activity.csv", FILE.toLowerCase()), true);
  assert.equal(amexAdapter.detect!("amex-2026.csv", ""), true);
  assert.equal(amexAdapter.detect!("activity.csv", "datum;betrag;saldo"), false);
});

test("a purchase is money OUT — the Amex sign is inverted on the way in", async () => {
  // Amex writes what you owe, so a charge is positive in the file. Imported
  // as-is, every purchase becomes income and the savings rate improves.
  const r = await parse();
  const rewe = r.transactions.find((t) => t.counterparty?.startsWith("REWE"))!;
  assert.equal(rewe.amount, -70.09, "a charge did not become negative");
});

test("a settlement is positive AND internal, so the payment is not counted twice", async () => {
  const r = await parse();
  const pay = r.transactions.find((t) => /ZAHLUNG/.test(t.description))!;
  assert.equal(pay.amount, 1250.45, "the settlement should arrive as money in");
  assert.equal(pay.isInternal, true, "a card payment left un-flagged is counted as income");
});

test("a merchant refund is NOT treated as a settlement", async () => {
  // Both are negative in the file. Only the settlement wording is a transfer;
  // flagging the refund too would erase a genuine repayment from spending.
  const r = await parse();
  const refund = r.transactions.find((t) => t.counterparty?.startsWith("TM *EXAMPLE EVENT"))!;
  assert.equal(refund.amount, 189.90);
  assert.ok(!refund.isInternal, "a refund was misread as a card payment");
});

test("the file reconciles: spending + settlements = the negated column total", async () => {
  const r = await parse();
  const all = r.transactions.reduce((a, t) => a + t.amount, 0);
  const spend = r.transactions.filter((t) => !t.isInternal).reduce((a, t) => a + t.amount, 0);
  const xfer = r.transactions.filter((t) => t.isInternal).reduce((a, t) => a + t.amount, 0);
  // charges -70.09 -4.32 -4.32, refund +189.90  →  111.17
  assert.equal(Number(spend.toFixed(2)), 111.17);
  assert.equal(Number(xfer.toFixed(2)), 1250.45);
  assert.equal(Number(all.toFixed(2)), 1361.62);
  // The raw column sums to -1361.62; the app's convention is its negation.
  const rawTotal = 70.09 + 4.32 + 4.32 - 1250.45 - 189.90;
  assert.equal(Number(all.toFixed(2)), Number((-rawTotal).toFixed(2)));
});

test("identical charges on one day stay separate", async () => {
  const r = await parse();
  const coffees = r.transactions.filter((t) => t.counterparty?.includes("BARN"));
  assert.equal(coffees.length, 2, "two identical charges collapsed into one");
  assert.notEqual(coffees[0]!.externalId, coffees[1]!.externalId);
  assert.equal(new Set(r.transactions.map((t) => t.externalId)).size, r.transactions.length);
});

test("a narrower re-export produces the SAME ids", async () => {
  // The occurrence counter is scoped to the (date, merchant, card, amount)
  // group, never to the file. A global row index changes when the window
  // changes, and every overlapping row then imports again as new.
  const lines = FILE.split("\n");
  const narrower = [lines[0]!, ...lines.slice(1, 4)].join("\n");   // drop the oldest two
  const full = await parse();
  const part = await amexAdapter.parse!(Buffer.from(narrower, "utf8"), "activity.csv");
  for (const t of part.transactions) {
    assert.ok(
      full.transactions.some((f) => f.externalId === t.externalId),
      `${t.date} ${t.amount} got a different id in the narrower export`,
    );
  }
});

test("both cards land on one account, and it is not a liquid one", async () => {
  const r = await parse();
  assert.equal(r.accounts.length, 1, "the supplementary card became its own account");
  // "credit", not "other": the kind is what stops a card balance landing in
  // the liquid-cash bucket AND what stops a refund counting as income.
  assert.equal(r.accounts[0]!.kind, "credit", "a card balance must not count as cash");
  assert.match(r.accounts[0]!.name, /-12345/);
  assert.match(r.accounts[0]!.name, /-12353/);
});

test("the cardholder is on the row, so spending can be split by person", async () => {
  const r = await parse();
  const ana = r.transactions.filter((t) => t.description.includes("SAM SAMPLE"));
  assert.equal(ana.length, 1);
  // The merchant stays clean on counterparty, so a merchant rule is unaffected.
  assert.equal(ana[0]!.counterparty, "REWE MARKT GMBH ZWNL OS BERLIN");
});

test("fixed-width padding is collapsed", async () => {
  const r = await parse();
  assert.ok(
    r.transactions.some((t) => t.counterparty === "SP THE BARN COFFEE BERLIN"),
    "the merchant name kept its column padding",
  );
});

test("a file that is not an Amex export is refused", async () => {
  const r = await amexAdapter.parse!(Buffer.from("a,b\n1,2", "utf8"), "other.csv");
  assert.equal(r.transactions.length, 0);
  assert.match(r.warnings[0]!, /does not look like an Amex/);
});

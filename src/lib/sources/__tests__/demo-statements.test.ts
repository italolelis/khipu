import assert from "node:assert/strict";
import { test } from "node:test";
import { detectAdapter } from "../registry";
import { parseBunqCryptoTrades } from "../adapters/bunq-crypto";
import { reconcileCrypto } from "../crypto/reconcile";
import { demoStatements } from "../../../../scripts/demo/statements";

/* ---------------------------------------------------------------------------
   THE DEMO FIXTURE'S EXPORTS, READ BY THE REAL ADAPTERS.

   `npm run seed:demo` feeds these files through the same stage → commit path a
   reader's upload takes, so an adapter that changes what it accepts must fail
   HERE, by name, rather than as a demo database that is quietly emptier than it
   was. Each file has to be recognised as the institution it imitates, and parse
   with nothing skipped and no type the adapter does not know — a fixture that
   leans on a fallback is demonstrating the fallback.

   The anchor date is fixed so the expected figures are literals, worked out from
   the generator's schedule rather than recomputed the way it computes them.
--------------------------------------------------------------------------- */

const TODAY = "2026-10-24";
/** As much of a file as detection is shown: enough for any header. */
const HEAD_BYTES = 2_000;
const detect = (f: { fileName: string; content: string }) => detectAdapter(f.fileName, f.content.slice(0, HEAD_BYTES));
const file = (adapterId: string) => {
  const found = demoStatements(TODAY).filter((f) => detect(f)?.id === adapterId);
  assert.equal(found.length, 1, `exactly one ${adapterId} export`);
  return found[0]!;
};
const parse = async (adapterId: string) => {
  const f = file(adapterId);
  return detect(f)!.parse!(Buffer.from(f.content, "utf8"), f.fileName);
};

test("the Wise statement is read as one EUR balance whose running balance reconciles", async () => {
  const r = await parse("wise");
  assert.equal(r.accounts.length, 1);
  assert.equal(r.accounts[0]!.currency, "EUR");
  assert.ok(r.transactions.length > 300, `a year and a half of a current account, got ${r.transactions.length}`);
  assert.deepEqual(r.warnings.filter((w) => /skipp|unrecogni|refund/i.test(w)), []);
  // Opening balance plus every movement is the closing balance Wise states.
  const moved = r.transactions.reduce((s, t) => s + t.amount, 0);
  assert.ok(Math.abs(2_840 + moved - r.accounts[0]!.balance!) < 0.005);
});

test("every row is dated inside the eighteen months before the anchor", async () => {
  const r = await parse("wise");
  const dates = r.transactions.map((t) => t.date).sort();
  assert.equal(dates[0]! >= "2025-04-01", true, dates[0]);
  assert.equal(dates.at(-1)! < TODAY, true, dates.at(-1));
});

test("the same anchor writes byte-identical files", () => {
  assert.deepEqual(demoStatements(TODAY), demoStatements(TODAY));
});

test("the Amex card's settlements are internal, and its one refund stays a refund", async () => {
  const r = await parse("amex");
  assert.equal(r.accounts.length, 1);
  const settlements = r.transactions.filter((t) => t.isInternal);
  const inflows = r.transactions.filter((t) => t.amount > 0 && !t.isInternal);
  assert.ok(settlements.length >= 16, `a bill a month, got ${settlements.length}`);
  assert.deepEqual(inflows.map((t) => [t.counterparty, t.amount]), [["ZALANDO SE Retoure", 59.95]]);
});

test("every card bill and every broker deposit has its other leg in the Wise account", async () => {
  const wise = (await parse("wise")).transactions;
  const outflowsTo = (re: RegExp) => wise.filter((t) => t.amount < 0 && re.test(t.description)).map((t) => -t.amount).sort();
  const settled = (await parse("amex")).transactions.filter((t) => t.isInternal).map((t) => t.amount).sort();
  for (const amount of settled) assert.ok(outflowsTo(/american express/i).includes(amount), `bill of ${amount} paid from Wise`);

  const deposits = (await parse("traderepublic")).transactions.filter((t) => /inpayment/i.test(t.description)).map((t) => t.amount).sort();
  assert.ok(deposits.length >= 18);
  assert.deepEqual(deposits, outflowsTo(/trade republic/i).slice(0, deposits.length).sort());
});

test("Trade Republic: every type is one the adapter knows, and the depot holds what was bought and not sold", async () => {
  const r = await parse("traderepublic");
  assert.deepEqual(r.warnings.filter((w) => /unrecogni|sign the file gave|skipped/i.test(w)), []);
  const held = r.holdings.map((h) => h.isin).sort();
  assert.deepEqual(held, ["DE0008404005", "IE00B3RBWM25", "IE00B4L5Y983", "IE00BK5BQT80", "IE00BKM4GZ66"]);
  assert.ok(r.transactions.some((t) => /^DIVIDEND Allianz/.test(t.description)));
  assert.ok(r.transactions.some((t) => /^Tax withheld/.test(t.description)), "the Allianz dividend has tax withheld");
  assert.ok(r.transactions.some((t) => /^SELL SAP/.test(t.description)), "a closed position, for the Realised tab");
});

test("bunq crypto: every row is a BUY whose fee sits inside the source amount", async () => {
  const f = file("bunq-crypto");
  const { trades, warnings } = parseBunqCryptoTrades(Buffer.from(f.content, "utf8"));
  assert.deepEqual(warnings, []);
  assert.ok(trades.length >= 27, `bitcoin monthly and ether every other month, got ${trades.length}`);
  assert.deepEqual([...new Set(trades.map((t) => t.targetUnit))].sort(), ["BTC", "ETH"]);
  const decisions = reconcileCrypto(trades, []);
  assert.deepEqual(decisions.filter((d) => d.action === "refuse"), []);
});

test("the pension template is one bAV plan in two funds, recent enough not to be called stale", async () => {
  const r = await parse("khipu-pension");
  assert.deepEqual(r.accounts.map((a) => [a.name, a.kind]), [["Betriebsrente Northwind (bAV)", "pension"]]);
  assert.equal(r.holdings.length, 2);
  assert.deepEqual(r.warnings.filter((w) => /days ago|refused|missing/i.test(w)), []);
});

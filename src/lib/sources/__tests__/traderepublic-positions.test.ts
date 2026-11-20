import assert from "node:assert/strict";
import { test } from "node:test";
import { tradeRepublicAdapter } from "../adapters/traderepublic";

/* ---------------------------------------------------------------------------
   Trade Republic — rows that move SHARES without moving CASH.

   THE FAILURE THIS PROTECTS, and it ran for two years against real money. The
   adapter admitted a row only if it carried an amount, so a securities
   transfer out of the broker — shares leaving, no cash leg — was discarded
   before anything else ran. The shares stayed in `holdings` for ever. On the
   account this was found on, three delivered-out positions were still being
   counted long after they had left, and a share-class migration left one ISIN
   open that had been closed and the successor short by the same amount,
   because the sell landed under the NEW identifier and the buy had never
   arrived.

   None of it was misclassified or mis-signed. It never reached the database,
   which is why no amount of looking at the transaction list would have shown
   it.

   THE FIXTURE IS SYNTHETIC and its figures are invented, but its SHAPE is
   taken from a real export: the native column set, `shares` signed by the
   exporter, an empty `amount` on a delivery, and a migration whose two legs
   carry equal and opposite share counts under different ISINs.
--------------------------------------------------------------------------- */

const HEAD = [
  "datetime", "date", "account_type", "category", "type", "asset_class", "name",
  "symbol", "shares", "price", "amount", "fee", "tax", "currency",
  "original_amount", "original_currency", "fx_rate", "description",
  "transaction_id", "counterparty_name", "counterparty_iban", "payment_reference",
  "mcc_code",
].join(",");

/** One row, written positionally so the fixture stays readable. */
const row = (o: {
  date: string; category: string; type: string; name?: string; symbol?: string;
  shares?: string; price?: string; amount?: string; id: string; assetClass?: string;
}) => [
  `${o.date}T10:00:00`, o.date, "SECURITIES", o.category, o.type, o.assetClass ?? "FUND",
  o.name ?? "", o.symbol ?? "", o.shares ?? "", o.price ?? "", o.amount ?? "", "", "",
  "EUR", "", "", "", "", o.id, "", "", "", "",
].join(",");

const ACC = "Accumulator ETF";
const OLD = "LU0000000001";   // the share class being migrated away from
const NEW = "LU0000000002";   // and the one it becomes

const FILE = [
  HEAD,
  // Bought over two instalments: 10 shares at 100, then 10 at 120.
  row({ date: "2024-01-10", category: "TRADING", type: "BUY", name: ACC, symbol: OLD, shares: "10", price: "100", amount: "1000", id: "t1" }),
  row({ date: "2024-02-10", category: "TRADING", type: "BUY", name: ACC, symbol: OLD, shares: "10", price: "120", amount: "1200", id: "t2" }),
  // The migration: 20 shares out of the old class, 20 into the new one. No cash.
  row({ date: "2024-03-01", category: "CORPORATE_ACTION", type: "TAX_EXCHANGE", name: ACC, symbol: OLD, shares: "-20", id: "t3" }),
  row({ date: "2024-03-01", category: "CORPORATE_ACTION", type: "TAX_EXCHANGE", name: ACC, symbol: NEW, shares: "20", id: "t4" }),
  // A separate holding, transferred out to another broker. Shares, no cash.
  row({ date: "2024-01-05", category: "TRADING", type: "BUY", name: "Single Stock", symbol: "US0000000003", shares: "8", price: "50", amount: "400", id: "t5", assetClass: "STOCK" }),
  row({ date: "2024-04-24", category: "DELIVERY", type: "FREE_DELIVERY", name: "Single Stock", symbol: "US0000000003", shares: "-8", id: "t6", assetClass: "STOCK" }),
].join("\n");

const parse = () => tradeRepublicAdapter.parse!(Buffer.from(FILE, "utf8"), "tr.csv");

test("A ROW THAT MOVES SHARES AND NO CASH IS STILL IMPORTED", async () => {
  /* The whole bug in one assertion. `amount` is empty on a delivery, and the
     guard used to require one — so the row never existed as far as the rest of
     the app was concerned. */
  const r = await parse();
  const delivery = r.transactions.find((t) => t.externalId === "t6");

  assert.ok(delivery, "the delivery row was dropped before it reached the database");
  assert.equal(delivery.quantity, -8, "it has to carry the shares it moved");
  assert.equal(delivery.securityIsin, "US0000000003");
});

test("and it moves no money, because no money moved", async () => {
  /* A delivery is not a sale. Booking one at any non-zero amount would put a
     phantom credit or debit into the cashflow, which is the failure one step
     along from the one being fixed. */
  const r = await parse();
  const delivery = r.transactions.find((t) => t.externalId === "t6");

  assert.equal(delivery?.amount, 0);
  assert.equal(delivery?.accountExternalId, "depot", "a share movement is not a cash-account event");
});

test("A DELIVERY OUT REDUCES THE POSITION, RATHER THAN LEAVING IT BEHIND", async () => {
  /* Eight shares bought, eight delivered away. The position is closed, so it
     is not a holding at all — it used to be a holding of eight shares for
     ever. */
  const r = await parse();

  assert.ok(
    !r.holdings.some((h) => h.isin === "US0000000003"),
    `a delivered-out position is still being counted: ${JSON.stringify(r.holdings)}`,
  );
});

test("COST LEAVES WITH THE SHARES", async () => {
  /* The rule, stated so it can be argued with: an outbound delivery carries
     away cost at the position's running AVERAGE, which is the basis the
     accumulator already keeps. FIFO through `lots.ts` would be more correct
     for gain reporting and is a deliberate non-choice here — average cost is
     what the running total can defend without a lot ledger.

     A partial delivery is the case that shows the difference, so it is the
     case asserted: cost must fall in proportion, not to zero and not at all. */
  const r = await tradeRepublicAdapter.parse!(Buffer.from([
    HEAD,
    row({ date: "2024-01-10", category: "TRADING", type: "BUY", name: "Part", symbol: "IE0000000004", shares: "10", price: "100", amount: "1000", id: "p1" }),
    row({ date: "2024-04-24", category: "DELIVERY", type: "FREE_DELIVERY", name: "Part", symbol: "IE0000000004", shares: "-4", id: "p2" }),
  ].join("\n"), "utf8"), "tr.csv");

  const left = r.holdings.find((h) => h.isin === "IE0000000004");
  assert.ok(left, "six shares remain, so the position remains");
  assert.equal(left.shares, 6);
  assert.equal(left.costBasis, 600, "1,000 over ten shares, four of them gone");
});

test("A SHARE-CLASS MIGRATION CLOSES ONE ISIN AND OPENS THE OTHER", async () => {
  /* Both legs are in the file already, equal and opposite, so nothing needs to
     pair them — but only if a leg with no cash is admitted at all. Until it
     was, the old class looked like an open position and the later sale of the
     new class looked like a naked short of the same size. */
  const r = await parse();

  assert.ok(!r.holdings.some((h) => h.isin === OLD), "the migrated-from class is still open");
  const to = r.holdings.find((h) => h.isin === NEW);
  assert.ok(to, "the migrated-to class never opened");
  assert.equal(to.shares, 20);
});

test("a position that opens with shares and no cost says so, rather than reporting zero", async () => {
  /* The in-leg of a migration arrives with a share count and no price, so its
     cost basis is genuinely unknown — the cost sits on the ISIN the shares
     left, and nothing in the file links the two. Reporting it as zero would
     make the whole position look like pure gain.

     AGENTS.md: a gap in the data is not a gap in the finances, and must be
     said in those words rather than shown as a number. */
  const r = await parse();

  assert.ok(
    r.warnings.some((w) => /cost basis/i.test(w) && w.includes(ACC)),
    `no warning named the position that opened without a cost: ${r.warnings.join(" / ")}`,
  );
});

test("a row with neither a cash amount nor a share count is still refused", async () => {
  /* The guard was relaxed, not removed. A row carrying nothing usable is not
     a position movement and has no business in the database. */
  const r = await tradeRepublicAdapter.parse!(Buffer.from([
    HEAD,
    row({ date: "2024-05-01", category: "CASH", type: "TAX_OPTIMIZATION", name: "Nothing", id: "z1" }),
  ].join("\n"), "utf8"), "tr.csv");

  assert.equal(r.transactions.length, 0);
  assert.ok(r.warnings.some((w) => /skipped/i.test(w)));
});

test("THE TRADES THEMSELVES ARE UNCHANGED BY ANY OF THIS", async () => {
  /* The relaxed guard and the ungated accumulator both widen what reaches the
     position map. A regression here would be silent, so the ordinary case is
     pinned: two buys, twenty shares, 2,200 of cost — then migrated away. */
  const r = await tradeRepublicAdapter.parse!(Buffer.from([
    HEAD,
    row({ date: "2024-01-10", category: "TRADING", type: "BUY", name: ACC, symbol: OLD, shares: "10", price: "100", amount: "1000", id: "t1" }),
    row({ date: "2024-02-10", category: "TRADING", type: "BUY", name: ACC, symbol: OLD, shares: "10", price: "120", amount: "1200", id: "t2" }),
  ].join("\n"), "utf8"), "tr.csv");

  const h = r.holdings.find((x) => x.isin === OLD);
  assert.equal(h?.shares, 20);
  assert.equal(h?.costBasis, 2_200);
  assert.equal(r.transactions.find((t) => t.externalId === "t1")?.amount, -1_000, "a buy is money out");
});

test("A HANDLED SHARE MOVEMENT IS NOT REPORTED AS AN UNRECOGNISED TYPE", () => {
  /* An interaction neither khipu-private#82 nor khipu-private#84 saw coming, and it cuts both ways.
     khipu-private#82 reasoned that the unrecognised-types warning "would have said
     TAX_EXCHANGE, FREE_DELIVERY on the very first import" and that persisting
     it would have exposed the bug two years earlier. It would not have: the
     tally is taken at the END of the row loop and both types returned at the
     guard, so they were missing from the data AND from the complaint about the
     data.

     Relaxing the guard makes them reach the tally for the first time — and a
     type that is now correctly handled has no business in a warning headed
     "imported but not classified". Left alone it would fire on every export
     for ever, which is precisely how a reader is taught to stop reading
     warnings. */
  return parse().then((r) => {
    const unrecognised = r.warnings.filter((w) => /Unrecognised types/.test(w));
    assert.deepEqual(unrecognised, [],
      `a handled type is being reported as unclassified: ${unrecognised.join(" / ")}`);
  });
});

test("A DIVIDEND CARRIES A SHARE COUNT AND MOVES NO SHARES", async () => {
  /* THE BUG THIS BRANCH FIXES, caught in an import preview by the owner before
     anything was written, and worth every line of this comment.

     khipu-private#82 said: "Stop gating the position accumulator on `isTrade` … The
     condition should be about whether the row carries shares, not about
     whether it is a trade." That is wrong, and following it verbatim was a
     mistake I made rather than one the issue forced.

     A Trade Republic dividend row carries `shares` — the count the dividend
     was PAID ON — and moves none of them. Gated on "does the row carry
     shares", every distribution therefore added its own share count to the
     position. A quarterly payer drifted upward a few per cent a year; a
     monthly REIT reconstructed to a share count three orders of magnitude too
     large; and instruments long since sold were recreated out of their own
     dividend history.

     The tell in the preview was that only DISTRIBUTING instruments moved.
     Accumulating ETFs, which pay nothing, were untouched — which is exactly
     the signature of counting distributions as share movements.

     So the gate is about what a type DOES, not whether it happens to have a
     number in the shares column. */
  const r = await tradeRepublicAdapter.parse!(Buffer.from([
    HEAD,
    row({ date: "2024-01-10", category: "TRADING", type: "BUY", name: "Payer", symbol: "US0000000009", shares: "10", price: "100", amount: "1000", id: "d0", assetClass: "STOCK" }),
    // Four quarters of dividends, each stating the holding it was paid on.
    row({ date: "2024-03-15", category: "CASH", type: "DIVIDEND", name: "Payer", symbol: "US0000000009", shares: "10", amount: "12.50", id: "d1", assetClass: "STOCK" }),
    row({ date: "2024-06-15", category: "CASH", type: "DIVIDEND", name: "Payer", symbol: "US0000000009", shares: "10", amount: "12.50", id: "d2", assetClass: "STOCK" }),
    row({ date: "2024-09-15", category: "CASH", type: "DIVIDEND", name: "Payer", symbol: "US0000000009", shares: "10", amount: "12.50", id: "d3", assetClass: "STOCK" }),
    row({ date: "2024-12-15", category: "CASH", type: "DIVIDEND", name: "Payer", symbol: "US0000000009", shares: "10", amount: "12.50", id: "d4", assetClass: "STOCK" }),
  ].join("\n"), "utf8"), "tr.csv");

  const h = r.holdings.find((x) => x.isin === "US0000000009");
  assert.equal(h?.shares, 10, "dividends were added to the position as if they were shares");
  assert.equal(h?.costBasis, 1_000, "and their cash was folded into the cost basis");
});

test("a dividend is still income, and still says which holding paid it", async () => {
  /* The fix must not throw the row away — only stop it moving a position. */
  const r = await tradeRepublicAdapter.parse!(Buffer.from([
    HEAD,
    row({ date: "2024-03-15", category: "CASH", type: "DIVIDEND", name: "Payer", symbol: "US0000000009", shares: "10", amount: "12.50", id: "d1", assetClass: "STOCK" }),
  ].join("\n"), "utf8"), "tr.csv");

  const div = r.transactions.find((t) => t.externalId === "d1");
  assert.ok(div, "the dividend row was dropped");
  assert.equal(div.amount, 12.5, "a dividend is money arriving");
  assert.equal(div.quantity, undefined, "it moved no shares, so it records none");
});

test("A POSITION THAT LEFT IS NOT DESCRIBED AS SOLD", () => {
  /* Until a share movement with no cash leg could be imported, a position
     could only reach zero by being sold, so "fully sold" was true by
     construction. It is not any more: a transfer out closes the position here
     and sells nothing, and the owner still holds the shares somewhere else.

     Reported against real data, where the closed list named instruments that
     had been moved to another broker. A confidently wrong sentence about
     somebody's money is the failure this app is written against, and it does
     not stop being one because it is in a warning rather than a figure. */
  return parse().then((r) => {
    const closed = r.warnings.find((w) => /not\s+listed as holdings/.test(w));
    assert.ok(closed, `no closed-position warning: ${r.warnings.join(" / ")}`);
    assert.ok(!/fully sold/.test(closed), `a transferred-out position is called sold: ${closed}`);
    assert.match(closed, /closed in this period/);
    assert.match(closed, /transferred out/);
  });
});

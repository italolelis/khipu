import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { accountsOverview } from "@/lib/accounts";
import { scopeFor } from "@/lib/scope";
import { degiroAdapter } from "../adapters/degiro";
import { ingest } from "../importer";
import { ADAPTERS, detectAdapter } from "../registry";

/* ---------------------------------------------------------------------------
   Degiro — the Account Statement and the Transactions Statement.

   THE FIXTURES ARE INVENTED, EVERY FIGURE OF THEM. What is taken from the real
   exports is the SHAPE: the twelve- and seventeen-column layouts, the headings
   with three blank names in them, the decimal comma and the dot thousands, the
   German descriptions, a description wrapped onto a second physical line, and
   the fact that a trade shows up in BOTH files. AGENTS.md § Data safety rules
   the real rows out, so every product, ISIN and amount below is made up, and
   the ISINs are all-zero placeholders no exchange issues.

   ONE SEAM: `ingest` against the throwaway SQLite store, fed by the adapter's
   own `parse`. What is asserted is what was STORED — a doubled trade, a
   duplicated row on re-import, a wrong sign, a split applied twice — because
   those are what a reader would notice. Nothing here calls a helper of the
   adapter's.
--------------------------------------------------------------------------- */

const ACCOUNT_HEADER = "Date,Time,Value date,Product,ISIN,Description,FX,Change,,Balance,,Order Id";
const TRADES_HEADER =
  "Date,Time,Product,ISIN,Reference exchange,Venue,Quantity,Price,,Local value,,Value EUR," +
  "Exchange rate,AutoFX Fee,Transaction and/or third party fees EUR,Total EUR,Order ID";
/** The older export: an extra empty cell between Total EUR and the Order ID. */
const OLD_TRADES_HEADER = `${TRADES_HEADER},`;

const ALPHA = { product: "ALPHA ENERGY CORP", isin: "US0000000001" };
const BETA = { product: "BETA REALTY TRUST", isin: "US0000000002" };

/** A cell as Degiro writes it: a decimal comma forces the quotes. */
const q = (s = "") => (s.includes(",") ? `"${s}"` : s);

type LedgerRow = {
  date: string; time?: string; value?: string;
  product?: string; isin?: string; desc: string;
  ccy?: string; change?: string; balance?: string; order?: string;
};

/** One Account Statement row. An informational line has a Balance and no Change. */
const ledger = (o: LedgerRow) => [
  o.date, o.time ?? "10:00", o.value ?? o.date, o.product ?? "", o.isin ?? "", o.desc, "",
  o.change === undefined ? "" : (o.ccy ?? "EUR"), o.change ?? "",
  o.balance === undefined ? "" : (o.ccy ?? "EUR"), o.balance ?? "", o.order ?? "",
].map(q).join(",");

type FillCells = {
  date: string; time?: string; product: string; isin: string;
  qty: string; price: string; ccy?: string; local: string; valueEur: string;
  rate?: string; autofx?: string; fee?: string; total: string; order?: string;
};

/** One Transactions Statement row, in the layout `old` selects. */
const fill = (o: FillCells, old = false) => [
  o.date, o.time ?? "12:00", o.product, o.isin, "NSY", "", o.qty, o.price,
  o.ccy ?? "USD", o.local, o.ccy ?? "USD", o.valueEur, o.rate ?? "1,1000",
  o.autofx ?? "", o.fee ?? "", o.total, ...(old ? [""] : []), o.order ?? "",
].map(q).join(",");

const csv = (header: string, rows: string[]) => Buffer.from([header, ...rows].join("\n") + "\n", "utf8");
const account = (rows: string[], header = ACCOUNT_HEADER) => csv(header, rows);
const trades = (rows: string[], header = TRADES_HEADER) => csv(header, rows);

const ACCOUNT_FILE = "Account.csv";
const TRADES_FILE = "Transactions.csv";

const parseAccount = (rows: string[]) => degiroAdapter.parse!(account(rows), ACCOUNT_FILE);
const parseTrades = (rows: string[], old = false) =>
  degiroAdapter.parse!(trades(rows, old ? OLD_TRADES_HEADER : TRADES_HEADER), TRADES_FILE);

async function freshScope() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `degiro-${randomUUID()}@example.invalid` });
  return scope;
}

/** Everything a reader could see, in an order that does not depend on arrival. */
async function snapshot(scope: ReturnType<typeof scopeFor>) {
  const accounts = await scope.store.accounts.list();
  const key = new Map(accounts.map((a) => [a.id, a.sourceKey]));
  const rows = (await scope.store.transactions.list())
    .map((t) => ({
      account: key.get(t.accountId), id: t.externalId, date: t.date, amount: t.amount,
      currency: t.currency, description: t.description, internal: t.isInternal,
      isin: t.securityId, quantity: t.quantity, price: t.pricePerShare, movement: t.movement,
    }))
    .sort((a, b) => `${a.account}${a.id}`.localeCompare(`${b.account}${b.id}`));
  const overview = (await accountsOverview(scope))
    .map((a) => ({ key: key.get(a.id), name: a.name, kind: a.kind, currency: a.currency, balance: a.balance, asOf: a.balanceAsOf }))
    .sort((a, b) => String(a.key).localeCompare(String(b.key)));
  const holdings = (await scope.store.holdings.list())
    .map((h) => ({ account: key.get(h.accountId ?? ""), isin: h.isin, shares: h.shares, cost: h.costBasis, name: h.name }))
    .sort((a, b) => String(a.isin).localeCompare(String(b.isin)));
  return { rows, overview, holdings };
}

const stored = async (scope: ReturnType<typeof scopeFor>) => (await snapshot(scope)).rows;

/* ------------------------- the Account Statement -------------------------- */

test("A DIVIDEND IS INCOME IN THE CURRENCY IT WAS PAID, AND ITS WITHHELD TAX A COST — BOTH LINKED TO THE SECURITY", async () => {
  const scope = await freshScope();
  await ingest(scope, "degiro", await parseAccount([
    ledger({ date: "03-03-2026", ...ALPHA, desc: "Dividendensteuer", ccy: "USD", change: "-1,50", balance: "8,50" }),
    ledger({ date: "03-03-2026", ...ALPHA, desc: "Dividende", ccy: "USD", change: "10,00", balance: "10,00" }),
  ]), { fileName: ACCOUNT_FILE });

  const rows = await stored(scope);
  const dividend = rows.find((r) => r.amount === 10);
  const tax = rows.find((r) => r.amount === -1.5);
  assert.ok(dividend && tax, `expected a dividend and its tax, got ${JSON.stringify(rows)}`);
  assert.equal(dividend.currency, "USD", "a dollar dividend was booked in euros");
  assert.equal(dividend.isin, ALPHA.isin);
  assert.equal(tax.isin, ALPHA.isin);
  assert.equal(dividend.internal, false);
  assert.match(dividend.description, /dividend/i);
  assert.match(tax.description, /tax/i);
});

test("the adapter is registered, and says what it derives and what it reports", () => {
  const registered = ADAPTERS.find((a) => a.id === "degiro");
  assert.ok(registered, "degiro is not in the registry");
  assert.equal(registered.kind, "csv");
  assert.equal(registered.category, "broker");
  assert.deepEqual(registered.capabilities, {
    accounts: true, transactions: true, balances: "reports", holdings: "derives", incremental: false,
    taxAtSource: { payments: "gross", deductsFor: [], breakdown: "itemised" },
  });
});

/* --- #47 Tax at source ---------------------------------------------------- */

test("THE TAX LINE IS TAX AT SOURCE OF ITS DIVIDEND: linked, summing with it to the cash received", async () => {
  const scope = await freshScope();
  await ingest(scope, "degiro", await parseAccount([
    ledger({ date: "03-03-2026", ...ALPHA, desc: "Dividendensteuer", ccy: "USD", change: "-1,50", balance: "8,50" }),
    ledger({ date: "03-03-2026", ...ALPHA, desc: "Dividende", ccy: "USD", change: "10,00", balance: "10,00" }),
  ]), { fileName: ACCOUNT_FILE });

  const rows = await scope.store.transactions.list();
  const payment = rows.find((r) => r.amount === 10)!;
  const tax = rows.find((r) => r.amount === -1.5)!;
  assert.equal(tax.taxOf, payment.externalId, "the tax row names the payment it was taken from");
  assert.equal(payment.taxOf, null, "the payment is not itself tax");
  assert.equal(payment.amount + tax.amount, 8.5, "gross and tax sum to the cash received");
  assert.equal(tax.taxCountry, null, "Degiro's line states no country, so none is recorded");
  assert.equal(payment.paidOn, ALPHA.isin);
  assert.equal(tax.paidOn, ALPHA.isin);

  /* ADR-0021's net reading is unchanged: one payer-day, net of the tax. */
  const payments = await scope.store.reports.dividendPayments();
  assert.deepEqual(payments.map((p) => p.amount), [8.5]);
});

test("a dividend with no tax line writes no tax row", async () => {
  const scope = await freshScope();
  await ingest(scope, "degiro", await parseAccount([
    ledger({ date: "03-03-2026", ...BETA, desc: "Dividende", ccy: "EUR", change: "4,00", balance: "4,00" }),
  ]), { fileName: ACCOUNT_FILE });
  const rows = await scope.store.transactions.list();
  assert.equal(rows.length, 1);
  assert.equal(rows.filter((r) => r.taxOf !== null).length, 0);
});

test("a restated dividend links each tax line to its own leg, minutes apart", async () => {
  const scope = await freshScope();
  await ingest(scope, "degiro", await parseAccount([
    ledger({ date: "04-03-2026", time: "11:00", ...ALPHA, desc: "Dividendensteuer", ccy: "USD", change: "-0,90", balance: "5,10" }),
    ledger({ date: "04-03-2026", time: "11:00", ...ALPHA, desc: "Dividende", ccy: "USD", change: "6,00", balance: "6,00" }),
    ledger({ date: "04-03-2026", time: "10:30", ...ALPHA, desc: "Dividendensteuer", ccy: "USD", change: "1,50", balance: "0,00" }),
    ledger({ date: "04-03-2026", time: "10:30", ...ALPHA, desc: "Dividende", ccy: "USD", change: "-10,00", balance: "-1,50" }),
    ledger({ date: "04-03-2026", time: "10:00", ...ALPHA, desc: "Dividendensteuer", ccy: "USD", change: "-1,50", balance: "8,50" }),
    ledger({ date: "04-03-2026", time: "10:00", ...ALPHA, desc: "Dividende", ccy: "USD", change: "10,00", balance: "10,00" }),
  ]), { fileName: ACCOUNT_FILE });
  const rows = await scope.store.transactions.list();
  const byId = new Map(rows.map((r) => [r.externalId, r]));
  for (const tax of rows.filter((r) => /tax/i.test(r.description))) {
    const payment = byId.get(tax.taxOf ?? "");
    assert.ok(payment, `tax ${tax.amount} is not linked`);
    assert.equal(Math.sign(payment.amount), -Math.sign(tax.amount), "a tax pairs with the leg of the opposite sign");
  }
});

test("EACH CURRENCY IS ITS OWN CASH ACCOUNT, WITH DEGIRO'S OWN BALANCE AND THE DAY IT WAS TRUE", async () => {
  const scope = await freshScope();
  await ingest(scope, "degiro", await parseAccount([
    // Newest first, as Degiro writes it. The 14:00 row is the last of the day.
    ledger({ date: "20-03-2026", time: "14:00", ...ALPHA, desc: "Dividende", ccy: "USD", change: "5,00", balance: "42,00" }),
    ledger({ date: "20-03-2026", time: "09:00", desc: "flatex Einzahlung", change: "100,00", balance: "300,25" }),
    ledger({ date: "02-03-2026", time: "09:00", desc: "flatex Auszahlung", change: "-20,00", balance: "200,25" }),
    // A GBP pot nothing has touched in years still exists, and still holds this.
    ledger({ date: "11-05-2021", desc: "Dividende", ...BETA, ccy: "GBP", change: "1,00", balance: "7,77" }),
  ]), { fileName: ACCOUNT_FILE });

  const { overview } = await snapshot(scope);
  const by = (ccy: string) => overview.find((a) => a.currency === ccy);
  assert.deepEqual(overview.map((a) => a.currency).sort(), ["EUR", "GBP", "USD"]);
  assert.deepEqual([by("EUR")?.balance, by("EUR")?.asOf], [300.25, "2026-03-20"]);
  assert.deepEqual([by("USD")?.balance, by("USD")?.asOf], [42, "2026-03-20"]);
  assert.deepEqual([by("GBP")?.balance, by("GBP")?.asOf], [7.77, "2021-05-11"],
    "a pot that has not moved in years was dropped, or dated to today");
  assert.ok(overview.every((a) => a.kind === "checking" && a.key?.startsWith("degiro-cash-")));
});

test("THE LAST BALANCE COUNTS ROWS THIS FILE DOES NOT IMPORT, because a trade at four o'clock moves it", async () => {
  const scope = await freshScope();
  await ingest(scope, "degiro", await parseAccount([
    // The skipped order row is the newest of the day and states the balance.
    ledger({ date: "10-03-2026", time: "16:00", desc: "DEGIRO Transaktionsgebühren und/oder Fremdkosten", change: "-1,00", balance: "88,00", order: "11111111-1111-4111-8111-111111111111" }),
    ledger({ date: "10-03-2026", time: "09:00", ...ALPHA, desc: "Dividende", ccy: "EUR", change: "9,00", balance: "89,00" }),
  ]), { fileName: ACCOUNT_FILE });

  const { overview } = await snapshot(scope);
  assert.equal(overview.find((a) => a.currency === "EUR")?.balance, 88);
});

test("an informational sweep line with no Change is skipped, and a wrapped description is one row", async () => {
  const result = await parseAccount([
    ledger({ date: "05-03-2026", time: "03:00", desc: "Überweisung auf Ihr Geldkonto bei der flatexDEGIRO Bank: 12,34 EUR", balance: "0,00" }),
    // The description wraps: the second physical line carries nothing else.
    ledger({ date: "04-03-2026", desc: "Geldmarktfonds Umwandlung: Verkauf 0,5 zu je", change: "0,01", balance: "1,00" }),
    ledger({ date: "", desc: "9.915,7576 EUR" }).replace(/^,10:00,,/, ",,,"),
    ledger({ date: "03-03-2026", ...ALPHA, desc: "Dividende", ccy: "USD", change: "3,00", balance: "3,00" }),
  ]);
  assert.equal(result.transactions.length, 2, "an informational line, or the wrap, became a row of its own");
  assert.ok(!result.warnings.some((w) => /usable date/.test(w)), "the wrapped line was read as a row with no date");

  const scope2 = await freshScope();
  await ingest(scope2, "degiro", result, { fileName: ACCOUNT_FILE });
  const wrapped = (await stored(scope2)).find((r) => r.description.startsWith("Money-market fund conversion"));
  assert.ok(wrapped);
  assert.equal(wrapped.amount, 0.01);
  assert.ok((await stored(scope2)).every((r) => r.amount !== 0), "a zero-value transaction was stored");
});

test("RE-IMPORTING AN OVERLAP ADDS NOTHING — and a renamed product still dedupes against its earlier rows", async () => {
  const scope = await freshScope();
  const rows = (name: string) => [
    ledger({ date: "03-03-2026", product: name, isin: ALPHA.isin, desc: "Dividende", ccy: "USD", change: "10,00", balance: "10,00" }),
  ];
  const first = await ingest(scope, "degiro", await parseAccount(rows("ALPHA ENERGY CORP")), { fileName: ACCOUNT_FILE });
  assert.equal(first.inserted, 1);

  const again = await ingest(scope, "degiro", await parseAccount(rows("ALPHA ENERGY CORP")), { fileName: ACCOUNT_FILE });
  assert.equal(again.inserted, 0, "re-importing the same file inserted rows");

  const renamed = await ingest(scope, "degiro", await parseAccount(rows("ALPHA ENERGY HOLDINGS INC")), { fileName: "Monthly.csv" });
  assert.equal(renamed.inserted, 0, "Degiro renamed the product and every row was imported again");
  assert.equal((await stored(scope)).length, 1);
});

test("GENUINELY REPEATED ROWS — same day, amount and instrument — EACH IMPORT ONCE, because the Balance differs", async () => {
  const scope = await freshScope();
  const rows = [
    ledger({ date: "03-03-2026", ...ALPHA, desc: "Dividende", ccy: "USD", change: "2,00", balance: "6,00" }),
    ledger({ date: "03-03-2026", ...ALPHA, desc: "Dividende", ccy: "USD", change: "2,00", balance: "4,00" }),
    ledger({ date: "03-03-2026", ...ALPHA, desc: "Dividende", ccy: "USD", change: "2,00", balance: "2,00" }),
  ];
  await ingest(scope, "degiro", await parseAccount(rows), { fileName: ACCOUNT_FILE });
  assert.equal((await stored(scope)).length, 3, "real repeated payments were collapsed into one");
  const again = await ingest(scope, "degiro", await parseAccount(rows), { fileName: ACCOUNT_FILE });
  assert.equal(again.inserted, 0);
  assert.equal((await stored(scope)).length, 3);
});

test("a coupon credited, reversed, credited and reversed again IMPORTS EVERY ROW and nets to nothing", async () => {
  const scope = await freshScope();
  await ingest(scope, "degiro", await parseAccount([
    ledger({ date: "04-03-2026", time: "11:00", ...ALPHA, desc: "Interest Income Distribution", ccy: "USD", change: "3,33", balance: "3,33" }),
    ledger({ date: "04-03-2026", time: "10:30", ...ALPHA, desc: "Kupon", ccy: "USD", change: "-3,33", balance: "0,00" }),
    ledger({ date: "04-03-2026", time: "10:15", ...ALPHA, desc: "Interest Income Distribution", ccy: "USD", change: "-3,33", balance: "3,33" }),
    ledger({ date: "04-03-2026", time: "10:00", ...ALPHA, desc: "Kupon", ccy: "USD", change: "3,33", balance: "0,00" }),
  ]), { fileName: ACCOUNT_FILE });

  const rows = await stored(scope);
  assert.equal(rows.length, 4, `a row was cancelled in the file: ${JSON.stringify(rows)}`);
  assert.equal(Math.round(rows.reduce((sum, r) => sum + r.amount, 0) * 100), 0, "paid and taken back did not net to nothing");
});

test("A REVERSED DIVIDEND IS NAMED IN A WARNING, so a reader knows a credit was taken back", async () => {
  /* Cash nets once every row is kept, and the dividend figures now net the credit,
     the reversal and the re-credit per security and day (#31). The reader is still
     told it happened, because the Statement shows three rows where one was paid. */
  const result = await parseAccount([
    ledger({ date: "04-03-2026", time: "11:00", ...ALPHA, desc: "Dividende", ccy: "USD", change: "5,10", balance: "5,10" }),
    ledger({ date: "04-03-2026", time: "10:30", ...ALPHA, desc: "Dividende", ccy: "USD", change: "-5,10", balance: "0,00" }),
    ledger({ date: "04-03-2026", time: "10:00", ...ALPHA, desc: "Dividende", ccy: "USD", change: "5,10", balance: "5,10" }),
  ]);

  const said = result.warnings.join(" ");
  assert.match(said, /1 reversed dividend payment/);
  assert.match(said, /net each reversal/);
});

test("a reversed COUPON is not a dividend reversal, so the dividend warning does not count it", async () => {
  /* DG-3: the warning is about the figure that nets dividends. A coupon reversal
     (and an interest one) is imported and nets in cash, but it is not what that
     sentence is about, so it is not counted in it. */
  const result = await parseAccount([
    ledger({ date: "04-03-2026", time: "10:30", ...ALPHA, desc: "Kupon", ccy: "USD", change: "-3,33", balance: "0,00" }),
    ledger({ date: "04-03-2026", time: "10:00", ...ALPHA, desc: "Kupon", ccy: "USD", change: "3,33", balance: "3,33" }),
  ]);

  assert.doesNotMatch(result.warnings.join(" "), /reversed dividend/i);
});

test("a statement with no reversal says nothing about reversals", async () => {
  const result = await parseAccount([
    ledger({ date: "04-03-2026", time: "10:00", ...ALPHA, desc: "Dividende", ccy: "USD", change: "5,10", balance: "5,10" }),
  ]);

  assert.doesNotMatch(result.warnings.join(" "), /revers/i);
});

test("A RETURN OF CAPITAL IS INCOME UNDER ITS OWN NAME, so a REIT's yield is not overstated by it", async () => {
  const scope = await freshScope();
  await ingest(scope, "degiro", await parseAccount([
    ledger({ date: "06-03-2026", time: "09:01", ...BETA, desc: "Kapitalrückzahlung", ccy: "USD", change: "4,00", balance: "9,00" }),
    ledger({ date: "06-03-2026", time: "09:00", ...BETA, desc: "Dividende", ccy: "USD", change: "5,00", balance: "5,00" }),
  ]), { fileName: ACCOUNT_FILE });

  const rows = await stored(scope);
  const roc = rows.find((r) => r.amount === 4)!;
  const dividend = rows.find((r) => r.amount === 5)!;
  assert.match(roc.description, /^Return of capital/);
  assert.doesNotMatch(roc.description, /dividend/i, "a Rule filing dividends would swallow it");
  assert.match(dividend.description, /^Dividend/);
  assert.equal(roc.internal, false);
  assert.equal(roc.isin, BETA.isin);
});

test("deposits and withdrawals are money in and out, NOT pre-marked internal, so the transfer matcher can pair them", async () => {
  const scope = await freshScope();
  const kinds = ["SOFORT Einzahlung", "flatex Einzahlung", "Reservation iDEAL", "Einzahlung"];
  await ingest(scope, "degiro", await parseAccount([
    ...kinds.map((desc, i) => ledger({ date: `0${i + 1}-03-2026`, desc, change: `${(i + 1) * 100},00`, balance: `${(i + 1) * 100},00` })),
    ledger({ date: "09-03-2026", desc: "flatex Auszahlung", change: "-50,00", balance: "50,00" }),
  ]), { fileName: ACCOUNT_FILE });

  const rows = await stored(scope);
  assert.equal(rows.length, 5);
  assert.ok(rows.every((r) => r.internal === false), "a deposit was erased from cashflow as an own-account move");
  assert.equal(rows.find((r) => r.amount === -50)?.amount, -50);
});

test("a conversion with no order, the cash sweep, a reinvestment and a money-market conversion are internal", async () => {
  const scope = await freshScope();
  await ingest(scope, "degiro", await parseAccount([
    ledger({ date: "07-03-2026", time: "10:00", desc: "Währungswechsel (Einbuchung)", ccy: "EUR", change: "90,00", balance: "90,00" }),
    ledger({ date: "07-03-2026", time: "10:00", desc: "Währungswechsel (Ausbuchung)", ccy: "USD", change: "-100,00", balance: "0,00" }),
    ledger({ date: "08-03-2026", desc: "Degiro Cash Sweep Transfer", change: "-90,00", balance: "0,00" }),
    ledger({ date: "09-03-2026", ...ALPHA, desc: "Wiederveranlagung Dividende", ccy: "USD", change: "-5,00", balance: "0,00" }),
    ledger({ date: "10-03-2026", desc: "Geldmarktfonds Umwandlung: Kauf 1 zu je 10 EUR", change: "-10,00", balance: "0,00" }),
  ]), { fileName: ACCOUNT_FILE });

  const rows = await stored(scope);
  assert.equal(rows.length, 5);
  assert.ok(rows.every((r) => r.internal === true), `not internal: ${JSON.stringify(rows.filter((r) => !r.internal))}`);
});

test("exchange connection, payment-method and unattached transaction fees are costs", async () => {
  const scope = await freshScope();
  await ingest(scope, "degiro", await parseAccount([
    ledger({ date: "03-01-2026", desc: "Einrichtung von Handelsmodalitäten 2026 (Nasdaq - NDQ)", change: "-2,50", balance: "97,50" }),
    ledger({ date: "02-01-2026", desc: "SOFORT Zahlungsgebühr", change: "-1,00", balance: "100,00" }),
    ledger({ date: "01-01-2026", desc: "DEGIRO Transaktionsgebühren und/oder Fremdkosten", change: "-0,50", balance: "101,00" }),
  ]), { fileName: ACCOUNT_FILE });

  const rows = await stored(scope);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.amount < 0 && r.internal === false));
  assert.ok(rows.some((r) => /Nasdaq/.test(r.description)), "which exchange was charged is lost");
});

test("AN UNKNOWN GERMAN DESCRIPTION IS IMPORTED UNCATEGORISED AND NAMED IN A WARNING", async () => {
  const scope = await freshScope();
  const result = await parseAccount([
    ledger({ date: "03-03-2026", ...ALPHA, desc: "Dividende", ccy: "USD", change: "3,00", balance: "3,00" }),
    ledger({ date: "04-03-2026", desc: "Gutschrift Sonderposten", change: "7,00", balance: "10,00" }),
  ]);
  const summary = await ingest(scope, "degiro", result, { fileName: ACCOUNT_FILE });

  const rows = await stored(scope);
  const odd = rows.find((r) => r.amount === 7);
  assert.ok(odd, "an unrecognised description was silently dropped");
  assert.equal(odd.internal, false);
  assert.equal(odd.description, "Gutschrift Sonderposten");
  assert.ok(summary.warnings.some((w) => w.includes("Gutschrift Sonderposten")),
    `the description was not named: ${summary.warnings.join(" | ")}`);
});

test("AN ACCOUNT STATEMENT ON ITS OWN SAYS HOW MANY ORDERS IT SKIPPED, AND WHERE THEY ARE", async () => {
  const scope = await freshScope();
  const order = "22222222-2222-4222-8222-222222222222";
  const summary = await ingest(scope, "degiro", await parseAccount([
    ledger({ date: "10-03-2026", time: "16:02", desc: "Kauf 3 zu je 10,00 USD (US0000000001)", ...ALPHA, ccy: "USD", change: "-30,00", balance: "70,00", order }),
    ledger({ date: "10-03-2026", time: "16:01", desc: "Währungswechsel (Ausbuchung)", ccy: "EUR", change: "-27,00", balance: "73,00", order }),
    ledger({ date: "10-03-2026", time: "16:00", desc: "DEGIRO Transaktionsgebühren und/oder Fremdkosten", change: "-1,00", balance: "100,00", order }),
    ledger({ date: "09-03-2026", ...ALPHA, desc: "Dividende", ccy: "USD", change: "3,00", balance: "3,00" }),
  ]), { fileName: ACCOUNT_FILE });

  assert.equal((await stored(scope)).length, 1, "an order's rows were imported from the wrong Statement");
  const warning = summary.warnings.find((w) => /1 order/.test(w));
  assert.ok(warning, `no warning counted the skipped order: ${summary.warnings.join(" | ")}`);
  assert.match(warning, /Transactions Statement/);
});

test("the Monthly Account export is accepted exactly like the all-time one", async () => {
  const scope = await freshScope();
  const rows = [
    ledger({ date: "03-03-2026", ...ALPHA, desc: "Dividende", ccy: "USD", change: "3,00", balance: "3,00" }),
  ];
  await ingest(scope, "degiro", await parseAccount(rows), { fileName: "DeGiro-Account-alltime.csv" });
  const monthly = await ingest(scope, "degiro", await degiroAdapter.parse!(account(rows), "Monthly-03-2026.csv"), { fileName: "Monthly-03-2026.csv" });
  assert.equal(monthly.inserted, 0);
  assert.equal((await stored(scope)).length, 1);
});

/* ----------------------- routing and refusal ------------------------------ */

test("A DEGIRO ACCOUNT STATEMENT IS DETECTED BY ITS SHAPE, whatever the file is called", () => {
  const head = account([
    ledger({ date: "03-03-2026", desc: "Einzahlung", change: "5,00", balance: "5,00" }),
    ledger({ date: "02-03-2026", ...ALPHA, desc: "Dividende", ccy: "USD", change: "3,00", balance: "3,00" }),
  ]).toString("utf8");
  assert.equal(detectAdapter("Account.csv", head)?.id, "degiro");
  assert.equal(detectAdapter("whatever-it-was-renamed-to.csv", head)?.id, "degiro");
  assert.equal(detectAdapter("Account.pdf", head), null);
});

test("A PORTUGUESE-HEADED FILE IS CLAIMED, THEN REFUSED WITH WHAT TO DO ABOUT IT", async () => {
  const ptHeader = "Data,Hora,Data Valor,Produto,ISIN,Descrição,Câmbio,Variação,,Saldo,,ID da Ordem";
  const rows = [ledger({ date: "03-03-2026", ...ALPHA, desc: "Dividendo", ccy: "USD", change: "3,00", balance: "3,00" })];
  const buf = account(rows, ptHeader);
  assert.equal(detectAdapter("Account.csv", buf.toString("utf8"))?.id, "degiro",
    "the file was not claimed, so the reader would be told no adapter recognised it");
  await assert.rejects(
    degiroAdapter.parse!(buf, "Account.csv"),
    (e: Error) => /German/.test(e.message) && /export/i.test(e.message),
  );
});

test("an Account Statement in which NO row matches the German vocabulary is refused the same way", async () => {
  await assert.rejects(
    parseAccount([
      ledger({ date: "03-03-2026", ...ALPHA, desc: "Dividendo", ccy: "USD", change: "3,00", balance: "3,00" }),
      ledger({ date: "04-03-2026", desc: "Depósito", change: "5,00", balance: "8,00" }),
    ]),
    (e: Error) => /German/.test(e.message),
  );
});

test("no NaN, undefined or Infinity reaches a stored amount, and a malformed cell is a warning", async () => {
  const scope = await freshScope();
  const result = await parseAccount([
    ledger({ date: "03-03-2026", ...ALPHA, desc: "Dividende", ccy: "USD", change: "3,00", balance: "3,00" }),
    ledger({ date: "04-03-2026", ...ALPHA, desc: "Dividende", ccy: "USD", change: "12abc", balance: "3,00" }),
    ledger({ date: "05-03-2026", ...ALPHA, desc: "Dividende", ccy: "USD", change: "1.0e9999", balance: "3,00" }),
  ]);
  assert.equal(result.transactions.length, 1);
  assert.ok(result.warnings.some((w) => /cannot read/.test(w)), result.warnings.join(" | "));
  await ingest(scope, "degiro", result, { fileName: ACCOUNT_FILE });
  for (const r of await stored(scope)) assert.ok(Number.isFinite(r.amount));
});

/* ----------------------- the Transactions Statement ----------------------- */

const ORDER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORDER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** A purchase of 10 ALPHA at 100.00 USD, converted at 1.1: 909.09 EUR, fees on top. */
const BUY: FillCells = {
  date: "10-03-2026", time: "15:30", ...ALPHA, qty: "10", price: "100,0000",
  local: "-1000,00", valueEur: "-909,09", autofx: "-2,27", fee: "-1,00", total: "-912,36", order: ORDER_A,
};
/** The same order as the Account Statement states it: fill, conversion legs, fee. */
const BUY_IN_ACCOUNT = [
  ledger({ date: "10-03-2026", time: "15:31", desc: "DEGIRO Transaktionsgebühren und/oder Fremdkosten", change: "-1,00", balance: "100,00", order: ORDER_A }),
  ledger({ date: "10-03-2026", time: "15:30", desc: "Währungswechsel (Einbuchung)", ccy: "USD", change: "1000,00", balance: "1000,00", order: ORDER_A }),
  ledger({ date: "10-03-2026", time: "15:30", desc: "Währungswechsel (Ausbuchung)", ccy: "EUR", change: "-911,36", balance: "101,00", order: ORDER_A }),
  ledger({ date: "10-03-2026", time: "15:30", ...ALPHA, desc: "Kauf 10 zu je 100,00 USD (US0000000001)", ccy: "USD", change: "-1000,00", balance: "0,00", order: ORDER_A }),
];
const DIVIDEND_ROW = ledger({ date: "12-03-2026", ...ALPHA, desc: "Dividende", ccy: "USD", change: "5,00", balance: "5,00" });

test("A FILL IS ONE DEPOT ROW AT ITS EURO VALUE, WITH A SIGNED QUANTITY, THE ISIN, AND IT IS INTERNAL — NOT SPENDING", async () => {
  const scope = await freshScope();
  await ingest(scope, "degiro", await parseTrades([fill(BUY)]), { fileName: TRADES_FILE });

  const depot = (await stored(scope)).filter((r) => r.account === "degiro-depot");
  assert.equal(depot.length, 1);
  const [buy] = depot;
  assert.equal(buy!.amount, -909.09);
  assert.equal(buy!.currency, "EUR");
  assert.equal(buy!.quantity, 10);
  assert.equal(buy!.isin, ALPHA.isin);
  assert.equal(buy!.internal, true, "buying a security was counted as spending");
  assert.equal(buy!.movement, "trade");
  assert.equal(buy!.date, "2026-03-10");
  /* THE PRICE IS PER SHARE IN THE ROW'S OWN CURRENCY, euros: the importer's
     rebuild costs a position as price × quantity, so a dollar price here would
     put dollars into a euro cost basis. 909.09 / 10. */
  assert.equal(buy!.price, 90.909);
});

test("a sale carries a negative quantity as the file wrote it, and money in", async () => {
  const scope = await freshScope();
  await ingest(scope, "degiro", await parseTrades([
    fill({ ...BUY, date: "20-03-2026", qty: "-4", local: "440,00", valueEur: "400,00", autofx: "-1,00", fee: "-1,00", total: "398,00", price: "110,0000", order: ORDER_B }),
  ]), { fileName: TRADES_FILE });

  const sale = (await stored(scope)).find((r) => r.account === "degiro-depot")!;
  assert.equal(sale.quantity, -4, "a sale was signed again and became a purchase");
  assert.equal(sale.amount, 400);
});

test("THE FEES ARE SEPARATE COSTS ON THE EURO CASH ACCOUNT, AND THE ROWS RECONCILE TO DEGIRO'S TOTAL EUR", async () => {
  const scope = await freshScope();
  await ingest(scope, "degiro", await parseTrades([fill(BUY)]), { fileName: TRADES_FILE });

  const rows = await stored(scope);
  const fees = rows.filter((r) => r.account === "degiro-cash-EUR");
  assert.equal(fees.length, 2);
  assert.ok(fees.every((r) => r.amount < 0 && r.internal === false && r.currency === "EUR"));
  assert.deepEqual(fees.map((r) => r.amount).sort((a, b) => a - b), [-2.27, -1]);
  assert.ok(fees.some((r) => /AutoFX/i.test(r.description)) && fees.some((r) => /transaction fee/i.test(r.description)));
  const sum = rows.reduce((n, r) => n + r.amount, 0);
  assert.equal(Math.round(sum * 100) / 100, -912.36, "value + fees do not equal Total EUR");
});

test("a fee that is empty or zero produces no row", async () => {
  const scope = await freshScope();
  await ingest(scope, "degiro", await parseTrades([fill({ ...BUY, autofx: "0,00", fee: "", total: "-909,09" })]), { fileName: TRADES_FILE });
  assert.equal((await stored(scope)).filter((r) => r.account === "degiro-cash-EUR").length, 0);
});

test("BOTH STATEMENTS IN EITHER ORDER GIVE IDENTICAL STORES, AND THE TRADE IS COUNTED ONCE", async () => {
  const accountFile = [DIVIDEND_ROW, ...BUY_IN_ACCOUNT];
  const tradesFile = [fill(BUY)];

  const one = await freshScope();
  await ingest(one, "degiro", await parseAccount(accountFile), { fileName: ACCOUNT_FILE });
  await ingest(one, "degiro", await parseTrades(tradesFile), { fileName: TRADES_FILE });

  const two = await freshScope();
  await ingest(two, "degiro", await parseTrades(tradesFile), { fileName: TRADES_FILE });
  await ingest(two, "degiro", await parseAccount(accountFile), { fileName: ACCOUNT_FILE });

  const a = await snapshot(one), b = await snapshot(two);
  assert.deepEqual(a, b, "the order the Statements arrived in changed what was stored");

  /* Counted once: the dividend, the fill and its two fees are all there is. */
  assert.equal(a.rows.length, 4, `a trade was doubled: ${JSON.stringify(a.rows.map((r) => [r.account, r.description, r.amount]))}`);
  assert.equal(a.rows.filter((r) => r.quantity !== null).length, 1);
  // And the reported EUR balance survived the Transactions Statement arriving after it.
  assert.equal(a.overview.find((x) => x.currency === "EUR")?.balance, 100);
  assert.equal(a.overview.find((x) => x.key === "degiro-depot")?.kind, "brokerage");
});

test("re-importing a Transactions Statement adds nothing, including after the product was renamed", async () => {
  const scope = await freshScope();
  await ingest(scope, "degiro", await parseTrades([fill(BUY)]), { fileName: TRADES_FILE });
  const again = await ingest(scope, "degiro", await parseTrades([fill({ ...BUY, product: "ALPHA ENERGY HOLDINGS INC" })]), { fileName: "older.csv" });
  assert.equal(again.inserted, 0, "a renamed product made the fill, or its fees, new");
  assert.equal((await stored(scope)).length, 3);
});

test("TWO FILLS OF ONE ORDER AT THE SAME MINUTE, QUANTITY AND PRICE STAY TWO ROWS", async () => {
  const scope = await freshScope();
  const half = { ...BUY, qty: "5", local: "-500,00", valueEur: "-454,55", autofx: "", total: "-455,55" };
  await ingest(scope, "degiro", await parseTrades([
    fill({ ...half, fee: "-1,00", total: "-455,55" }),
    // Identical in everything but the fee Degiro charged for this partial.
    fill({ ...half, fee: "-0,50", total: "-455,05" }),
  ]), { fileName: TRADES_FILE });

  const depot = (await stored(scope)).filter((r) => r.account === "degiro-depot");
  assert.equal(depot.length, 2, "a partially filled order was collapsed");
  const holding = (await snapshot(scope)).holdings.find((h) => h.isin === ALPHA.isin);
  assert.equal(holding?.shares, 10);
});

test("AN OLDER TRANSACTIONS EXPORT, WITH AN EMPTY COLUMN BEFORE THE ORDER ID, IS READ CORRECTLY — rows of both widths in one file", async () => {
  /* THE REAL OLD EXPORT IS NOT ONE WIDTH. Under its 18-cell heading most rows
     are 17 cells with the Order ID in the 17th, and the rest carry the extra
     empty cell and the Order ID in the 18th. Reading the Order ID from a fixed
     position turned most of a real file into rows "with no order". */
  const scope = await freshScope();
  const second = { ...BUY, date: "11-03-2026", ...BETA, qty: "2", local: "-20,00", valueEur: "-18,00", autofx: "", fee: "", total: "-18,00", price: "10,0000", order: ORDER_B };
  const oldFile = degiroAdapter.parse!(trades([fill(BUY, true), fill(second, false)], OLD_TRADES_HEADER), "Transactions-until-14.04.2026.csv");
  const old = await oldFile;
  assert.ok(!old.warnings.some((w) => /no Order ID/.test(w)), old.warnings.join(" | "));
  const summary = await ingest(scope, "degiro", old, { fileName: "Transactions-until-14.04.2026.csv" });
  assert.equal(summary.inserted, 4, "a row of one of the two widths was dropped, or read as an order-less row");

  /* The same fills from the newer layout are the SAME rows: the Order ID was
     read from the right cell, or the ids would differ and this would double. */
  const next = await ingest(scope, "degiro", await parseTrades([fill(BUY), fill(second)]), { fileName: TRADES_FILE });
  assert.equal(next.inserted, 0);
});

test("a rounding difference of a cent between value, fees and Total EUR is not a warning", async () => {
  /* Three figures rounded to cents add up to the fourth within a cent and a
     half. 0.01 of difference is how Degiro rounds, and it flagged 8 of ~200 real orders. */
  const result = await parseTrades([fill({ ...BUY, valueEur: "-362,60", autofx: "-0,91", fee: "-1,00", total: "-364,50" })]);
  assert.ok(!result.warnings.some((w) => /Total EUR/.test(w)), result.warnings.join(" | "));
  const real = await parseTrades([fill({ ...BUY, valueEur: "-362,60", autofx: "-0,91", fee: "-1,00", total: "-370,00" })]);
  assert.ok(real.warnings.some((w) => /Total EUR/.test(w)), "a genuine mismatch was not reported");
});

test("DERIVED HOLDINGS ARE REBUILT FROM STORED HISTORY, so a short export can only ever add to the depot", async () => {
  const scope = await freshScope();
  await ingest(scope, "degiro", await parseTrades([
    fill(BUY),
    fill({ ...BUY, date: "20-03-2026", qty: "-4", local: "440,00", valueEur: "400,00", autofx: "", fee: "", total: "400,00", price: "110,0000", order: ORDER_B }),
  ]), { fileName: TRADES_FILE });
  let holdings = (await snapshot(scope)).holdings;
  assert.deepEqual(holdings.map((h) => [h.isin, h.shares]), [[ALPHA.isin, 6]]);
  assert.equal(holdings[0]!.account, "degiro-depot");

  // A later export that mentions ONLY another security must not forget ALPHA.
  await ingest(scope, "degiro", await parseTrades([
    fill({ ...BUY, ...BETA, date: "25-03-2026", qty: "3", local: "-30,00", valueEur: "-27,00", autofx: "", fee: "", total: "-27,00", price: "10,0000", order: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }),
  ]), { fileName: "short.csv" });
  holdings = (await snapshot(scope)).holdings;
  assert.deepEqual(holdings.map((h) => [h.isin, h.shares]), [[ALPHA.isin, 6], [BETA.isin, 3]]);
  assert.equal(holdings.find((h) => h.isin === BETA.isin)?.name, BETA.product);
});

test("a Degiro Transactions Statement is detected by shape, in both layouts, and no other adapter claims it", () => {
  for (const [header, old] of [[TRADES_HEADER, false], [OLD_TRADES_HEADER, true]] as const) {
    // The older heading sits over rows of BOTH widths, as the real file does.
    const head = trades([
      fill({ ...BUY, ...BETA, order: ORDER_B }, false), fill(BUY, old), fill({ ...BUY, date: "09-03-2026" }, false),
    ], header).toString("utf8");
    assert.equal(detectAdapter("Transactions.csv", head)?.id, "degiro");
    for (const a of ADAPTERS.filter((x) => x.id !== "degiro" && x.detect)) {
      assert.equal(a.detect!("Transactions.csv", head), false, `${a.id} claimed a Degiro Transactions Statement`);
    }
  }
  const accountHead = account([DIVIDEND_ROW, ...BUY_IN_ACCOUNT]).toString("utf8");
  for (const a of ADAPTERS.filter((x) => x.id !== "degiro" && x.detect)) {
    assert.equal(a.detect!("Account.csv", accountHead), false, `${a.id} claimed a Degiro Account Statement`);
  }
});

test("a Transactions Statement with a Portuguese heading is refused, and a malformed cell is a warning", async () => {
  const pt = TRADES_HEADER.replace("Quantity", "Quantidade").replace("Date,Time", "Data,Hora");
  await assert.rejects(
    degiroAdapter.parse!(trades([fill(BUY)], pt), TRADES_FILE),
    (e: Error) => /German/.test(e.message),
  );

  const result = await parseTrades([fill(BUY), fill({ ...BUY, qty: "ten", order: ORDER_B })]);
  assert.ok(result.transactions.every((t) => t.quantity === undefined || Number.isFinite(t.quantity)));
  assert.ok(result.warnings.some((w) => /cannot read/.test(w)), result.warnings.join(" | "));
});

/* ----------------------- corporate actions (ADR-0018) --------------------- */

const SPLIT_OLD = { ...ALPHA, price: "90,0000", qty: "-3", local: "270,00", valueEur: "245,45", total: "245,45" };
const SPLIT_NEW = { ...ALPHA, price: "30,0000", qty: "9", local: "-270,00", valueEur: "-245,45", total: "-245,45" };

test("A SPLIT PAIR IS DROPPED AND NAMED IN A WARNING, so a split is never applied twice", async () => {
  const scope = await freshScope();
  const summary = await ingest(scope, "degiro", await parseTrades([
    fill(BUY),
    fill({ ...BUY, ...SPLIT_NEW, date: "01-06-2026", time: "00:00", autofx: "", fee: "", order: "" }),
    fill({ ...BUY, ...SPLIT_OLD, date: "01-06-2026", time: "00:00", autofx: "", fee: "", order: "" }),
  ]), { fileName: TRADES_FILE });

  const depot = (await stored(scope)).filter((r) => r.account === "degiro-depot");
  assert.equal(depot.length, 1, "a split row was stored, and the provider's split would apply it again");
  assert.equal(depot[0]!.quantity, 10);
  assert.ok(summary.warnings.some((w) => /1 split pair dropped/.test(w) && w.includes(ALPHA.product) && /price feed/.test(w)),
    `the dropped split was not named: ${summary.warnings.join(" | ")}`);
  /* THE DATE AND THE RATIO, because nothing else can catch a split the feed
     lacks: for a derived depot `reconcilePositions()` compares two figures
     built from the same restated trades, so they agree whatever the split. */
  assert.ok(summary.warnings.some((w) => w.includes(`${ALPHA.product} 3:1 on 2026-06-01`)),
    `the dropped split did not say when or how much: ${summary.warnings.join(" | ")}`);
  assert.ok(!summary.warnings.some((w) => /no Order ID/.test(w)), "a split was reported as an unclassifiable row");
});

test("a reverse split is named as one: 9 out and 3 in reads 1:3, not 3:1", async () => {
  const result = await parseTrades([
    fill(BUY),
    fill({ ...BUY, ...SPLIT_NEW, qty: "-9", local: "270,00", valueEur: "245,45", total: "245,45",
      date: "01-06-2026", time: "00:00", autofx: "", fee: "", order: "" }),
    fill({ ...BUY, ...SPLIT_OLD, qty: "3", local: "-270,00", valueEur: "-245,45", total: "-245,45",
      date: "01-06-2026", time: "00:00", autofx: "", fee: "", order: "" }),
  ]);
  assert.ok(result.warnings.some((w) => w.includes(`${ALPHA.product} 1:3 on 2026-06-01`)),
    `a reverse split read as a forward one: ${result.warnings.join(" | ")}`);
});

test("A DROPPED SPLIT PAIR PLUS THE PROVIDER'S SPLIT LEAVES THE HOLDING AT 9, not 3 and not 15", async () => {
  /* A SECURITY OF ITS OWN: the shared store outlives the scope, and a split recorded
     against ALPHA would restate every later test that buys it. */
  const GAMMA = { product: "GAMMA MINING CO", isin: "US0000000007" };
  const scope = await freshScope();
  await scope.shared.securities.upsert({ id: GAMMA.isin, isin: GAMMA.isin, name: GAMMA.product, assetClass: null });
  const symbol = `GAMMA-${randomUUID()}`;
  await scope.shared.securities.resolve(GAMMA.isin, {
    symbol, currency: null, exchange: null, provider: "test", resolvedAt: "2026-01-01",
  });
  await scope.shared.priceSplits.record(symbol, [{ date: "2026-06-01", ratio: 3 }]);

  await ingest(scope, "degiro", await parseTrades([
    fill({ ...BUY, ...SPLIT_NEW, ...GAMMA, date: "01-06-2026", time: "00:00", autofx: "", fee: "", order: "" }),
    fill({ ...BUY, ...SPLIT_OLD, ...GAMMA, date: "01-06-2026", time: "00:00", autofx: "", fee: "", order: "" }),
    fill({ ...BUY, ...GAMMA, qty: "3", local: "-300,00", valueEur: "-272,73", autofx: "", fee: "", total: "-272,73" }),
  ]), { fileName: TRADES_FILE });

  const alpha = (await snapshot(scope)).holdings.find((h) => h.isin === GAMMA.isin);
  assert.equal(alpha?.shares, 9, "the split was applied twice (15), or not at all (3)");
  assert.equal(alpha?.cost, 272.73, "a split changed what the position cost");
});

test("AN ISIN CHANGE IS A SHARE TRANSFER OUT OF THE OLD SECURITY AND INTO THE NEW, not a sale and a purchase", async () => {
  const scope = await freshScope();
  const NEW_ISIN = "US0000000009";
  await ingest(scope, "degiro", await parseTrades([
    fill(BUY),
    fill({ ...BUY, ...ALPHA, date: "02-07-2026", time: "12:53", qty: "-10", local: "1100,00", valueEur: "1000,00", total: "1000,00", autofx: "", fee: "", price: "110,0000", order: "" }),
    fill({ ...BUY, product: "ALPHA ENERGY HOLDINGS", isin: NEW_ISIN, date: "02-07-2026", time: "12:53", qty: "10", local: "-1100,00", valueEur: "-1000,00", total: "-1000,00", autofx: "", fee: "", price: "110,0000", order: "" }),
  ]), { fileName: TRADES_FILE });

  const moves = (await stored(scope)).filter((r) => r.account === "degiro-depot" && r.date === "2026-07-02");
  assert.equal(moves.length, 2);
  assert.ok(moves.every((m) => m.movement === "transfer"), "an ISIN change was booked as a trade");
  assert.ok(moves.every((m) => m.amount === 0), "an ISIN change moved no cash");
  assert.deepEqual(moves.map((m) => [m.isin, m.quantity]).sort(), [[ALPHA.isin, -10], [NEW_ISIN, 10]]);

  const holdings = (await snapshot(scope)).holdings;
  assert.deepEqual(holdings.map((h) => [h.isin, h.shares]), [[NEW_ISIN, 10]], "the position did not carry over");
});

test("SHARES RECEIVED IN A SPIN-OFF ARRIVE AS A TRANSFER IN, with no fake purchase", async () => {
  const scope = await freshScope();
  await ingest(scope, "degiro", await parseTrades([
    fill({ ...BUY, ...BETA, date: "01-07-2026", time: "00:00", qty: "5", price: "0,0000", local: "0,00", valueEur: "0,00", total: "0,00", autofx: "", fee: "", order: "" }),
  ]), { fileName: TRADES_FILE });

  const [spin] = (await stored(scope)).filter((r) => r.account === "degiro-depot");
  assert.equal(spin!.movement, "transfer");
  assert.equal(spin!.quantity, 5);
  assert.equal(spin!.amount, 0);
  assert.equal((await snapshot(scope)).holdings.find((h) => h.isin === BETA.isin)?.shares, 5);
});

test("a row with no order id that is none of the three is left out and named, never booked as a trade", async () => {
  const scope = await freshScope();
  const summary = await ingest(scope, "degiro", await parseTrades([
    fill({ ...BUY, ...BETA, date: "01-07-2026", time: "00:00", qty: "-2", price: "7,0000", local: "14,00", valueEur: "12,00", total: "12,00", autofx: "", fee: "", order: "" }),
  ]), { fileName: TRADES_FILE });
  assert.equal((await stored(scope)).filter((r) => r.account === "degiro-depot").length, 0);
  assert.ok(summary.warnings.some((w) => /no Order ID/i.test(w)), summary.warnings.join(" | "));
});

/* ------------------- review findings (ADR-0018 follow-up) ---------------------- */

test("TWO IDENTICAL PARTIAL FILLS OF ONE ORDER, FEE-FREE, ARE TWO ROWS AND STAY TWO ON RE-IMPORT", async () => {
  const scope = await freshScope();
  const half = { ...BUY, qty: "5", local: "-500,00", valueEur: "-454,55", autofx: "", fee: "", total: "-454,55" };
  const file = [fill(half), fill(half)];
  await ingest(scope, "degiro", await parseTrades(file), { fileName: TRADES_FILE });

  const depot = (await stored(scope)).filter((r) => r.account === "degiro-depot");
  assert.equal(depot.length, 2, "the second of two identical partial fills was dropped as a duplicate");
  assert.equal((await snapshot(scope)).holdings.find((h) => h.isin === ALPHA.isin)?.shares, 10);

  const again = await ingest(scope, "degiro", await parseTrades(file), { fileName: TRADES_FILE });
  assert.equal(again.inserted, 0, "re-importing the same file added rows");
});

test("A NUMBER IS DEGIRO'S OWN FORMAT OR NOTHING: a dot decimal or a comma thousands is refused, never rescaled", async () => {
  const result = await parseAccount([
    ledger({ date: "03-03-2026", ...ALPHA, desc: "Dividende", ccy: "USD", change: "1.083,40", balance: "1,00" }),
    // "9.5" read as 95 and "-1,083.40" as -1.0834 when every dot was stripped.
    ledger({ date: "04-03-2026", ...ALPHA, desc: "Dividende", ccy: "USD", change: "9.5", balance: "2,00" }),
    ledger({ date: "05-03-2026", ...ALPHA, desc: "Dividende", ccy: "USD", change: "-1,083.40", balance: "3,00" }),
  ]);
  assert.deepEqual(result.transactions.map((t) => t.amount), [1083.4],
    `a malformed figure was rescaled: ${JSON.stringify(result.transactions.map((t) => t.amount))}`);
  assert.equal(result.warnings.filter((w) => /cannot read/.test(w)).length, 2, result.warnings.join(" | "));

  const trade = await parseTrades([fill({ ...BUY, qty: "9.5" })]);
  assert.equal(trade.transactions.length, 0, "a quantity of 9.5 was stored as 95");
  assert.ok(trade.warnings.some((w) => /cannot read/.test(w)));
});

/* A REVERSAL IS NEVER CANCELLED IN THE FILE. Cancellation is a per-file decision and Statements
   overlap: a monthly export holds only the original credit, an all-time one holds credit + reversal +
   re-credit, and a pair cancelled in one file leaves the other file's copy of the credit stored beside
   the re-credit — cash doubled, and import no longer idempotent on (account_id, external_id). Every
   row imports; the dividend analysis that over-reads the three rows is #31. */
const CREDIT = ledger({ date: "04-03-2026", time: "10:00", ...ALPHA, desc: "Dividende", ccy: "USD", change: "10,00", balance: "10,00" });
const REVERSAL = ledger({ date: "04-03-2026", time: "11:00", ...ALPHA, desc: "Dividende", ccy: "USD", change: "-10,00", balance: "0,00" });
const RECREDIT = ledger({ date: "04-03-2026", time: "12:00", ...ALPHA, desc: "Dividende", ccy: "USD", change: "10,00", balance: "10,00" });

for (const order of ["monthly first", "all-time first"] as const) {
  test(`A CREDIT, ITS REVERSAL AND A RE-CREDIT NET TO WHAT WAS PAID WHEN OVERLAPPING STATEMENTS ARE IMPORTED (${order})`, async () => {
    const scope = await freshScope();
    const monthly = await parseAccount([CREDIT]);
    const allTime = await parseAccount([RECREDIT, REVERSAL, CREDIT]);
    for (const file of order === "monthly first" ? [monthly, allTime] : [allTime, monthly]) {
      await ingest(scope, "degiro", file, { fileName: ACCOUNT_FILE });
    }
    const rows = (await stored(scope)).filter((r) => r.isin === ALPHA.isin);
    assert.equal(rows.length, 3, `a row was cancelled or doubled: ${JSON.stringify(rows)}`);
    assert.equal(rows.reduce((sum, r) => sum + r.amount, 0), 10, "the cash for the Security is not what was paid");
  });
}

test("TWO SAME-DAY SPIN-OFFS WITH IDENTICAL FIGURES, IN TWO SECURITIES, ARE TWO ROWS", async () => {
  const scope = await freshScope();
  const spin = (p: typeof ALPHA) => fill({ ...BUY, ...p, date: "01-07-2026", time: "00:00", qty: "5", price: "0,0000", local: "0,00", valueEur: "0,00", total: "0,00", autofx: "", fee: "", order: "" });
  await ingest(scope, "degiro", await parseTrades([spin(ALPHA), spin(BETA)]), { fileName: TRADES_FILE });

  const depot = (await stored(scope)).filter((r) => r.account === "degiro-depot");
  assert.equal(depot.length, 2, "the second spin-off collided with the first on an id that omitted the ISIN");
  assert.deepEqual((await snapshot(scope)).holdings.map((h) => [h.isin, h.shares]), [[ALPHA.isin, 5], [BETA.isin, 5]]);
});

test("A 9:30 FILL IS BEFORE A 10:00 ONE when the depot is folded, not after it", async () => {
  const scope = await freshScope();
  const NEW_ISIN = "US0000000009";
  const file = [
    // Newest first, as the file is. The transfer out of 4 shares takes cost at the running average,
    // so it has to see the 9:30 purchase first.
    fill({ ...BUY, ...ALPHA, date: "10-03-2026", time: "10:00", qty: "-4", local: "440,00", valueEur: "400,00", total: "400,00", autofx: "", fee: "", price: "110,0000", order: "" }),
    fill({ ...BUY, product: "ALPHA ENERGY HOLDINGS", isin: NEW_ISIN, date: "10-03-2026", time: "10:00", qty: "4", local: "-440,00", valueEur: "-400,00", total: "-400,00", autofx: "", fee: "", price: "110,0000", order: "" }),
    fill({ ...BUY, time: "9:30", autofx: "", fee: "", total: "-909,09" }),
  ];
  const result = await parseTrades(file);
  const adapterAlpha = result.holdings.find((h) => h.isin === ALPHA.isin);
  assert.equal(adapterAlpha?.costBasis, 545.45, "the transfer out was folded before the purchase it takes cost from");

  await ingest(scope, "degiro", result, { fileName: TRADES_FILE });
  assert.equal((await snapshot(scope)).holdings.find((h) => h.isin === ALPHA.isin)?.cost, 545.45);
});

test("A TRADE LINE IN THE ACCOUNT STATEMENT WITH NO ORDER ID IS NEVER SPENDING, and is named", async () => {
  const scope = await freshScope();
  const summary = await ingest(scope, "degiro", await parseAccount([
    ledger({ date: "10-03-2026", ...ALPHA, desc: "Kauf 3 zu je 10,00 USD (US0000000001)", ccy: "USD", change: "-30,00", balance: "70,00" }),
  ]), { fileName: ACCOUNT_FILE });

  const rows = await stored(scope);
  assert.ok(rows.every((r) => r.internal === true), `buying a security was counted as spending: ${JSON.stringify(rows)}`);
  assert.ok(summary.warnings.some((w) => /no Order ID/i.test(w)), summary.warnings.join(" | "));
});

test("CASH PAID IN A CORPORATE ACTION IS IMPORTED AS INCOME LINKED TO THE SECURITY; a line with no cash, or a split's own offsetting legs, is still left out", async () => {
  const scope = await freshScope();
  const summary = await ingest(scope, "degiro", await parseAccount([
    ledger({ date: "06-03-2026", time: "09:01", ...ALPHA, desc: "SPIN-OFF: cash in lieu of fractional shares", ccy: "EUR", change: "2,50", balance: "12,50" }),
    ledger({ date: "06-03-2026", time: "09:00", ...ALPHA, desc: "SPLIT ANPASSUNG: 10 for 1", balance: "10,00" }),
    /* A split's own cash legs — the old shares out, the new ones in — are a -X and
       a +X on one day. Imported they would be income and spending that net to
       nothing, so a pair is skipped like a line with no cash. */
    ledger({ date: "07-03-2026", time: "09:00", ...BETA, desc: "SPLIT ANPASSUNG: 3 BETA zu je 30,00 USD (US0000000002)", ccy: "USD", change: "-90,00", balance: "7,50" }),
    ledger({ date: "07-03-2026", time: "09:00", ...BETA, desc: "SPLIT ANPASSUNG: 9 BETA zu je 10,00 USD (US0000000002)", ccy: "USD", change: "90,00", balance: "97,50" }),
  ]), { fileName: ACCOUNT_FILE });

  const rows = await stored(scope);
  assert.equal(rows.length, 1, `got ${JSON.stringify(rows)}`);
  assert.equal(rows[0]!.amount, 2.5);
  assert.equal(rows[0]!.isin, ALPHA.isin);
  assert.equal(rows[0]!.internal, false);
  assert.match(rows[0]!.description, /corporate action/i);
  assert.ok(summary.warnings.some((w) => /3 corporate-action lines/.test(w)), summary.warnings.join(" | "));
});

test("A SPLIT'S CASH LEGS ARE DROPPED ROW BY ROW, so an overlapping export that cuts between them cannot book half", async () => {
  const scope = await freshScope();
  const out = ledger({ date: "07-03-2026", time: "09:00", ...BETA, desc: "SPLIT ANPASSUNG: 3 BETA zu je 30,00 USD (US0000000002)", ccy: "USD", change: "-90,00", balance: "7,50" });
  const into = ledger({ date: "07-03-2026", time: "09:00", ...BETA, desc: "SPLIT ANPASSUNG: 9 BETA zu je 10,00 USD (US0000000002)", ccy: "USD", change: "90,00", balance: "97,50" });
  const div = ledger({ date: "06-03-2026", ...BETA, desc: "Dividende", ccy: "USD", change: "1,00", balance: "1,00" });
  // Two windows that overlap on the pair, and a third that holds only one leg.
  for (const file of [[out, into, div], [into], [out]]) {
    await ingest(scope, "degiro", await parseAccount(file), { fileName: ACCOUNT_FILE });
  }
  const rows = await stored(scope);
  assert.deepEqual(rows.map((r) => r.amount), [1], `a split's cash leg was booked as income or spending: ${JSON.stringify(rows)}`);
});

test("A DESCRIPTION WHOSE UMLAUT ARRIVED MANGLED IS STILL A RETURN OF CAPITAL, like every other pattern here", async () => {
  const result = await parseAccount([
    // A file that was not UTF-8 decodes its ü to U+FFFD.
    ledger({ date: "06-03-2026", ...BETA, desc: "Kapitalr\uFFFDckzahlung", ccy: "USD", change: "4,00", balance: "4,00" }),
    ledger({ date: "05-03-2026", ...BETA, desc: "Dividende", ccy: "USD", change: "1,00", balance: "1,00" }),
  ]);
  assert.match(result.transactions.find((t) => t.amount === 4)!.description, /^Return of capital/);
  assert.ok(!result.warnings.some((w) => /uncategorised/.test(w)), result.warnings.join(" | "));
});

test("AN ORDERED ROW OF QUANTITY ZERO IS LEFT OUT AND NAMED, so no Infinity is a price", async () => {
  const scope = await freshScope();
  const result = await parseTrades([fill(BUY), fill({ ...BUY, qty: "0", order: ORDER_B })]);
  assert.ok(result.warnings.some((w) => /quantity of zero/i.test(w)), result.warnings.join(" | "));

  await ingest(scope, "degiro", result, { fileName: TRADES_FILE });
  const rows = await stored(scope);
  assert.ok(rows.every((r) => Number.isFinite(r.amount) && (r.price === null || Number.isFinite(r.price))));
  assert.equal(rows.filter((r) => r.account === "degiro-depot").length, 1);
});

test("A FINITE FIGURE THAT OVERFLOWS WHEN DERIVED IS LEFT OUT AND NAMED, never stored as Infinity", async () => {
  const scope = await freshScope();
  const huge = `-1${"0".repeat(303)},00`;
  const result = await parseTrades([fill(BUY), fill({ ...BUY, qty: "1", valueEur: huge, total: huge, order: ORDER_B })]);
  assert.ok(result.warnings.some((w) => /too large|not finite|overflow/i.test(w)), result.warnings.join(" | "));

  await ingest(scope, "degiro", result, { fileName: TRADES_FILE });
  const snap = await snapshot(scope);
  assert.ok(snap.rows.every((r) => Number.isFinite(r.amount) && (r.price === null || Number.isFinite(r.price))));
  assert.ok(snap.holdings.every((h) => Number.isFinite(h.cost) && Number.isFinite(h.shares)));
  assert.equal(snap.rows.filter((r) => r.account === "degiro-depot").length, 1);
});

/* ---------------- corporate-action cash, cost across an ISIN change ---------------- */

const GAMMA = { product: "GAMMA HOLDINGS CORP", isin: "US0000000009" };

/** An ISIN change's two cash lines, worded WITHOUT "zu je": the share-leg skip does not catch them. */
const ISIN_CASH = [
  ledger({ date: "02-07-2026", time: "09:01", ...GAMMA, desc: "ISIN-ÄNDERUNG: GAMMA HOLDINGS CORP (US0000000009)", ccy: "USD", change: "-440,00", balance: "60,00" }),
  ledger({ date: "02-07-2026", time: "09:00", ...ALPHA, desc: "ISIN-ÄNDERUNG: ALPHA ENERGY CORP (US0000000001)", ccy: "USD", change: "440,00", balance: "500,00" }),
];

test("THE CASH LEGS OF AN ISIN CHANGE ARE OWN-ACCOUNT MOVEMENTS, not income and not spending, and each is named", async () => {
  const scope = await freshScope();
  const result = await parseAccount(ISIN_CASH);
  assert.equal(result.transactions.length, 2, "an ISIN change's cash leg was skipped, so a re-import cannot refresh it");
  assert.ok(result.transactions.every((t) => t.isInternal === true));

  const said = result.warnings.join(" | ");
  assert.match(said, /-440\.00/, said);
  assert.match(said, /\+?440\.00/, said);
  assert.match(said, /ISIN/i, said);

  await ingest(scope, "degiro", result, { fileName: ACCOUNT_FILE });
  const rows = await stored(scope);
  assert.deepEqual(rows.map((r) => r.internal), [true, true]);
});

test("A RE-IMPORT FLIPS A CASH LEG ALREADY STORED AS ORDINARY INCOME TO INTERNAL", async () => {
  const scope = await freshScope();
  const result = await parseAccount(ISIN_CASH);
  // What an earlier version stored: the same rows, ids and all, not marked internal.
  const before = { ...result, transactions: result.transactions.map(({ isInternal: _i, ...t }) => t) };
  await ingest(scope, "degiro", before, { fileName: ACCOUNT_FILE });
  assert.deepEqual((await stored(scope)).map((r) => r.internal), [false, false]);

  await ingest(scope, "degiro", result, { fileName: ACCOUNT_FILE });
  const rows = await stored(scope);
  assert.equal(rows.length, 2, "the re-import added rows");
  assert.deepEqual(rows.map((r) => r.internal), [true, true]);
});

test("A SPLIT'S CASH LINE THAT NAMES NO SHARES IS INTERNAL TOO, while a spin-off's cash in lieu stays income", async () => {
  const result = await parseAccount([
    ledger({ date: "06-03-2026", time: "09:01", ...ALPHA, desc: "SPIN-OFF: cash in lieu of fractional shares", ccy: "EUR", change: "2,50", balance: "12,50" }),
    ledger({ date: "07-03-2026", time: "09:00", ...BETA, desc: "SPLIT ANPASSUNG: BETA REALTY TRUST", ccy: "USD", change: "7,00", balance: "7,00" }),
  ]);
  const spin = result.transactions.find((t) => t.amount === 2.5)!;
  const split = result.transactions.find((t) => t.amount === 7)!;
  assert.notEqual(spin.isInternal, true, "cash in lieu of a fractional share is real income");
  assert.equal(split.isInternal, true);
});

test("BARAUSGLEICH - AKTIEN IS CASH IN LIEU: income on the Security, and no longer an unknown description", async () => {
  for (const dash of ["-", "–", "�"]) {
    const result = await parseAccount([
      ledger({ date: "06-03-2026", ...ALPHA, desc: `Barausgleich ${dash} Aktien`, ccy: "EUR", change: "1,25", balance: "1,25" }),
    ]);
    const [row] = result.transactions;
    assert.equal(row!.amount, 1.25);
    assert.notEqual(row!.isInternal, true);
    assert.match(row!.description, /cash in lieu/i);
    assert.equal(row!.securityIsin, ALPHA.isin);
    assert.ok(!result.warnings.some((w) => /uncategorised/.test(w)), result.warnings.join(" | "));
  }
});

const CHANGE_DAY = { date: "02-07-2026", time: "12:53", autofx: "", fee: "", price: "110,0000", order: "" };
const ALPHA_HOLDINGS = { product: "ALPHA ENERGY HOLDINGS", isin: "US0000000009" };

test("AN ISIN CHANGE CARRIES THE OLD ISIN'S COST TO THE NEW ONE, in the adapter's holdings and in the stored rebuild", async () => {
  const scope = await freshScope();
  const result = await parseTrades([
    fill(BUY),
    fill({ ...BUY, ...ALPHA, ...CHANGE_DAY, qty: "-10", local: "1100,00", valueEur: "1000,00", total: "1000,00" }),
    fill({ ...BUY, ...ALPHA_HOLDINGS, ...CHANGE_DAY, qty: "10", local: "-1100,00", valueEur: "-1000,00", total: "-1000,00" }),
  ]);
  assert.equal(result.holdings.find((h) => h.isin === ALPHA_HOLDINGS.isin)?.costBasis, 909.09);
  assert.ok(!result.warnings.some((w) => /no price/i.test(w)), result.warnings.join(" | "));

  await ingest(scope, "degiro", result, { fileName: TRADES_FILE });
  const holdings = (await snapshot(scope)).holdings;
  assert.equal(holdings.find((h) => h.isin === ALPHA_HOLDINGS.isin)?.cost, 909.09, "the new ISIN reads as shares nobody paid for");
  assert.equal(holdings.find((h) => h.isin === ALPHA.isin), undefined, "the old ISIN is a closed position");
});

test("A TRANSFER OF ONE SIZE BESIDE A PARENT THAT STAYS HELD IS NOT AN ISIN CHANGE: the child inherits no basis", async () => {
  /* FOUND IN VALIDATION. Two rows with no order id, one size, one day, were labelled
     an ISIN change whatever the positions said — so a spin-off delivered beside an
     unrelated transfer out of a parent that remained held took the parent's cost. */
  const scope = await freshScope();
  const result = await parseTrades([
    fill(BUY),
    fill({ ...BUY, ...ALPHA, ...CHANGE_DAY, qty: "-4", local: "440,00", valueEur: "400,00", total: "400,00" }),
    fill({ ...BUY, ...ALPHA_HOLDINGS, ...CHANGE_DAY, qty: "4", local: "-440,00", valueEur: "-400,00", total: "-400,00" }),
  ]);
  const child = result.holdings.find((h) => h.isin === ALPHA_HOLDINGS.isin);
  assert.equal(child?.costBasis, 0, "the child inherited the parent's basis");
  assert.ok(result.warnings.some((w) => /no price/i.test(w) && /ALPHA ENERGY HOLDINGS/.test(w)), result.warnings.join(" | "));

  await ingest(scope, "degiro", result, { fileName: TRADES_FILE });
  const holdings = (await snapshot(scope)).holdings;
  assert.equal(holdings.find((h) => h.isin === ALPHA_HOLDINGS.isin)?.cost, 0, "the stored rebuild paired a spin-off");
});

test("A SPIN-OFF'S SHARES STAY COST-UNKNOWN, and the warning still says so", async () => {
  const result = await parseTrades([
    fill({ ...BUY, ...BETA, date: "01-07-2026", time: "00:00", qty: "5", price: "0,0000", local: "0,00", valueEur: "0,00", total: "0,00", autofx: "", fee: "", order: "" }),
  ]);
  assert.ok(result.warnings.some((w) => /no price/i.test(w) && /BETA/.test(w)), result.warnings.join(" | "));
});

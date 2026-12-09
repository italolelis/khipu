import assert from "node:assert/strict";
import { test } from "node:test";
import { quirksFor } from "../bank-quirks";
import { accountKey, mapAccount, mapTransactions, reportedBalance } from "../map";
import type { EbAccountResource, EbBalance, EbTransaction } from "../wire";

/* ---------------------------------------------------------------------------
   Seam 2: the mapper, from Enable Banking's shapes to Khipu's.

   Every fixture is invented from the vendor's OpenAPI reference. The rules come
   from spec #73 § Mapping and ADR-0016 (amended 2026-12-09); each test is one
   way the mapping could produce a believable wrong number: a refund counted as
   spending, card spending in the wrong month, two coffees made one, a credit
   line counted as net worth.
--------------------------------------------------------------------------- */

const ACC = "DE00EXAMPLE";

const row = (over: Partial<EbTransaction> = {}): EbTransaction => ({
  transaction_amount: { currency: "EUR", amount: "12.50" },
  credit_debit_indicator: "DBIT",
  status: "BOOK",
  booking_date: "2026-11-03",
  remittance_information: ["Invented Café"],
  ...over,
});

/* ------------------------------ booked only ------------------------------ */

test("only booked rows are mapped; every other status is counted and left out", () => {
  const out = mapTransactions(ACC, [
    row({ entry_reference: "b1" }),
    row({ status: "PDNG", entry_reference: "p1" }),
    row({ status: "PDNG" }),
    row({ status: "CNCL" }),
    row({ status: "HOLD" }),
    row({ status: "RJCT" }),
    row({ status: "SCHD" }),
    row({ status: "OTHR" }),
  ]);
  assert.equal(out.transactions.length, 1);
  assert.equal(out.booked, 1);
  assert.deepEqual(out.notBooked, { PDNG: 2, CNCL: 1, HOLD: 1, RJCT: 1, SCHD: 1, OTHR: 1 });
});

/* --------------------------------- sign ---------------------------------- */

test("the sign comes from the credit/debit indicator, and the amount is read as a magnitude", () => {
  const out = mapTransactions(ACC, [
    row({ entry_reference: "d", credit_debit_indicator: "DBIT", transaction_amount: { currency: "EUR", amount: "12.50" } }),
    row({ entry_reference: "c", credit_debit_indicator: "CRDT", transaction_amount: { currency: "EUR", amount: "12.50" } }),
    // Already signed, and agreeing with the indicator: accepted, not double-negated.
    row({ entry_reference: "sd", credit_debit_indicator: "DBIT", transaction_amount: { currency: "EUR", amount: "-12.50" } }),
    row({ entry_reference: "z", credit_debit_indicator: "DBIT", transaction_amount: { currency: "EUR", amount: "0.00" } }),
  ]);
  const by = Object.fromEntries(out.transactions.map((t) => [t.externalId, t.amount]));
  assert.equal(by["ref:d"], -12.5);
  assert.equal(by["ref:c"], 12.5);
  assert.equal(by["ref:sd"], -12.5);
  assert.ok(Object.is(by["ref:z"], 0), "a zero is 0, never -0");
  assert.deepEqual(out.amountSigns, { unsigned: 3, minus: 1, plus: 0 });
});

test("a sign that contradicts the indicator is refused and counted, never guessed", () => {
  const out = mapTransactions(ACC, [
    row({ credit_debit_indicator: "CRDT", transaction_amount: { currency: "EUR", amount: "-3.00" } }),
    row({ credit_debit_indicator: "DBIT", transaction_amount: { currency: "EUR", amount: "+3.00" } }),
    row({ credit_debit_indicator: "XXXX" }),
    row({ transaction_amount: { currency: "EUR", amount: "3,00" } }),
    row({ transaction_amount: { currency: "XXX", amount: "3.00" } }),
  ]);
  assert.equal(out.transactions.length, 0);
  assert.deepEqual(out.refused, {
    "sign-conflict": 2,
    "no-direction": 1,
    "unreadable-amount": 1,
    "unknown-currency": 1,
  });
});

/* --------------------------------- date ---------------------------------- */

test("the date is the transaction date, else the booking date, never the value date", () => {
  const out = mapTransactions(ACC, [
    row({ entry_reference: "all", transaction_date: "2026-10-30", booking_date: "2026-11-02", value_date: "2026-11-20" }),
    row({ entry_reference: "tx", transaction_date: "2026-10-30", booking_date: null }),
    row({ entry_reference: "bk", transaction_date: null, booking_date: "2026-11-02", value_date: "2026-11-20" }),
    row({ entry_reference: "val", transaction_date: null, booking_date: null, value_date: "2026-11-20" }),
    row({ entry_reference: "none", transaction_date: null, booking_date: null, value_date: null }),
    // A malformed date is no date.
    row({ entry_reference: "bad", transaction_date: "30.10.2026", booking_date: undefined }),
  ]);
  const by = Object.fromEntries(out.transactions.map((t) => [t.externalId, t.date]));
  assert.deepEqual(by, { "ref:all": "2026-10-30", "ref:tx": "2026-10-30", "ref:bk": "2026-11-02" });
  assert.equal(out.refused["no-date"], 3);
  assert.deepEqual(out.dateSource, { transaction_date: 2, booking_date: 1 });
});

/* ---------------------------------- ids ---------------------------------- */

test("a row's id is the bank's entry reference where it gives one", () => {
  const [t] = mapTransactions(ACC, [row({ entry_reference: "E-1", transaction_id: "changes-every-fetch" })]).transactions;
  assert.equal(t.externalId, "ref:E-1");
  assert.equal(t.accountExternalId, ACC);
});

test("two genuinely identical payments on one day stay two rows", () => {
  const coffee = row({ booking_date: "2026-11-03", transaction_amount: { currency: "EUR", amount: "3.20" } });
  const out = mapTransactions(ACC, [coffee, { ...coffee }]);
  assert.equal(out.transactions.length, 2);
  assert.notEqual(out.transactions[0].externalId, out.transactions[1].externalId);
  assert.equal(out.idSource.hash, 2);
});

test("the balance after the row tells otherwise identical rows apart, where the bank sends it", () => {
  const a = row({ balance_after_transaction: { currency: "EUR", amount: "100.00" } });
  const b = row({ balance_after_transaction: { currency: "EUR", amount: "87.50" } });
  const [x] = mapTransactions(ACC, [a]).transactions;
  const [y] = mapTransactions(ACC, [b]).transactions;
  assert.notEqual(x.externalId, y.externalId);
  assert.doesNotMatch(x.externalId, /-\d+$/, "not an occurrence suffix: they differ in content");
});

test("re-mapping an overlapping window yields the same ids, so a re-sync adds nothing", () => {
  const d2a = row({ booking_date: "2026-11-02", transaction_amount: { currency: "EUR", amount: "3.20" } });
  const d2b = { ...d2a };
  const d2c = row({ booking_date: "2026-11-02", remittance_information: ["Invented Bakery"] });
  const d1 = row({ booking_date: "2026-11-01" });
  const d3 = row({ booking_date: "2026-11-03", entry_reference: "E-3" });

  // Windows are whole days, and a bank may return them in either order.
  const first = mapTransactions(ACC, [d1, d2a, d2b, d2c]).transactions;
  const second = mapTransactions(ACC, [d3, d2c, d2b, d2a]).transactions;

  const day2 = (ts: typeof first) => ts.filter((t) => t.date === "2026-11-02").map((t) => t.externalId).sort();
  assert.deepEqual(day2(first), day2(second));
  assert.equal(new Set([...first, ...second].map((t) => t.externalId)).size, 5);
});

/* THE ID OF A ROW WITH A REFERENCE NEVER DEPENDS ON WHAT ELSE IS IN THE FETCH. It used to: rows sharing a
   reference within one fetch got reference + content hash, a lone one got the bare reference, so a later fetch
   holding only one of a pair filed it under a different id and duplicated it. */
test("a repeated reference on IDENTICAL rows is the bare reference plus an occurrence, whatever else the fetch holds", () => {
  const same = () => row({ entry_reference: "dup", booking_date: "2026-11-02" });
  const both = mapTransactions(ACC, [same(), same()]).transactions.map((t) => t.externalId).sort();
  assert.deepEqual(both, ["ref:dup", "ref:dup#2"]);
  /* A later fetch holding only one of the pair maps it to an id the first fetch already made: no duplicate. */
  const alone = mapTransactions(ACC, [same()]).transactions.map((t) => t.externalId);
  assert.deepEqual(alone, ["ref:dup"]);
  assert.ok(both.includes(alone[0]));
  assert.equal(mapTransactions(ACC, [same(), same()]).duplicateEntryReferences, 1);
});

test("one reference on DIFFERENT payments identifies neither: both are refused and counted, in every fetch", () => {
  const a = () => row({ entry_reference: "dup", booking_date: "2026-11-01" });
  const b = () => row({ entry_reference: "dup", booking_date: "2026-11-02", transaction_amount: { currency: "EUR", amount: "99.00" } });
  const both = mapTransactions(ACC, [a(), b()]);
  assert.deepEqual(both.transactions, []);
  assert.deepEqual(both.refused, { "duplicate-reference": 2 });
  assert.equal(both.booked, 2);
  /* The same answer whatever order the bank sends them in. */
  assert.deepEqual(mapTransactions(ACC, [b(), a()]).refused, { "duplicate-reference": 2 });
  /* A later fetch holding only one of them maps it by its bare reference, and a later one holding both still refuses
     both: nothing is ever overwritten by the other, so nothing is lost silently or filed twice. */
  assert.deepEqual(mapTransactions(ACC, [b()]).transactions.map((t) => t.externalId), ["ref:dup"]);
});

/* ------------------------- counterparty and gaps -------------------------- */

test("the counterparty is the creditor on money out and the debtor on money in", () => {
  const out = mapTransactions(ACC, [
    row({
      entry_reference: "out",
      credit_debit_indicator: "DBIT",
      creditor: { name: "Invented Shop" },
      creditor_account: { iban: "NL00 TEST 0000 0000 01" },
      debtor: { name: "Me" },
    }),
    row({
      entry_reference: "in",
      credit_debit_indicator: "CRDT",
      debtor: { name: "Invented Employer" },
      debtor_account: { iban: "FR0000TEST0000000000000002" },
    }),
  ]);
  const by = Object.fromEntries(out.transactions.map((t) => [t.externalId, t]));
  assert.equal(by["ref:out"].counterparty, "Invented Shop");
  assert.equal(by["ref:out"].counterpartyIban, "NL00TEST0000000001");
  assert.equal(by["ref:in"].counterparty, "Invented Employer");
  assert.equal(by["ref:in"].counterpartyIban, "FR0000TEST0000000000000002");
});

test("missing optional fields are counted over the account's booked rows", () => {
  const out = mapTransactions(ACC, [
    row({ entry_reference: "full", creditor: { name: "Invented Shop" }, creditor_account: { iban: "NL00TEST0000000001" }, transaction_date: "2026-11-03", balance_after_transaction: { currency: "EUR", amount: "1.00" } }),
    row({ remittance_information: null }),
    row({ remittance_information: ["  "], booking_date: "2026-11-04" }),
    row({ status: "PDNG" }), // not booked: not counted
  ]);
  assert.equal(out.booked, 3);
  assert.deepEqual(out.missing, {
    description: 2,
    counterpartyName: 2,
    counterpartyIban: 2,
    entryReference: 2,
    transactionDate: 2,
    bookingDate: 0,
    balanceAfter: 2,
  });
  // No description from the bank: the row still has one to show, never an empty string.
  const thin = out.transactions.find((t) => t.date === "2026-11-04")!;
  assert.ok(thin.description.length > 0);
});

/* ------------------------------- accounts -------------------------------- */

const account = (over: Partial<EbAccountResource> = {}): EbAccountResource => ({
  account_id: { iban: "de00 0000 0000 0000 0000 01" },
  cash_account_type: "CACC",
  currency: "EUR",
  uid: "00000000-0000-4000-8000-0000000000a1",
  identification_hash: "invented-hash-1",
  identification_hashes: ["invented-hash-1"],
  details: "Everyday account",
  name: "Holder Name",
  ...over,
});

test("an account is keyed on its IBAN, else its identification hash, never the session uid", () => {
  assert.deepEqual(accountKey(account()), { externalId: "DE00000000000000000001", by: "iban" });
  assert.deepEqual(
    accountKey(account({ account_id: undefined, all_account_ids: [{ identification: "DE00 0000 0000 0000 0000 02", scheme_name: "IBAN" }] })),
    { externalId: "DE00000000000000000002", by: "iban" },
  );
  const card = account({ account_id: { other: { identification: "1234XXXXXXXX5678", scheme_name: "MPAN" } }, all_account_ids: [] });
  assert.deepEqual(accountKey(card), { externalId: "eb-hash:invented-hash-1", by: "identification-hash" });
  assert.ok(!JSON.stringify(accountKey(card)).includes("0000000000a1"));
});

test("an account is named by its description, never by its holder, and typed by its cash account type", () => {
  const { account: a } = mapAccount(account(), []);
  assert.equal(a.name, "Everyday account");
  assert.equal(a.kind, "checking");
  assert.equal(a.iban, "DE00000000000000000001");
  assert.equal(mapAccount(account({ cash_account_type: "SVGS" }), []).account.kind, "savings");
  assert.equal(mapAccount(account({ cash_account_type: "CARD" }), []).account.kind, "credit");
  assert.equal(mapAccount(account({ details: undefined, product: undefined }), []).account.name.includes("Holder"), false);
});

/* ------------------------------- balances -------------------------------- */

const bal = (type: string, amount = "100.00", currency = "EUR", extra: Partial<EbBalance> = {}): EbBalance => ({
  name: type,
  balance_type: type,
  balance_amount: { currency, amount },
  ...extra,
});

test("the reported balance is CLBD, else ITBD, never an available or expected one", () => {
  const clbd = reportedBalance([bal("ITAV", "900.00"), bal("ITBD", "120.00"), bal("CLBD", "100.00", "EUR", { reference_date: "2026-11-30" })], "EUR");
  assert.deepEqual(clbd, { ok: true, type: "CLBD", amount: 100, currency: "EUR", asOf: "2026-11-30" });

  const itbd = reportedBalance([bal("XPCD", "80.00"), bal("ITBD", "-20.50", "EUR", { last_change_date_time: "2026-12-01T09:00:00Z" })], "EUR");
  assert.deepEqual(itbd, { ok: true, type: "ITBD", amount: -20.5, currency: "EUR", asOf: "2026-12-01" });
});

test("a balance is withheld, naming the types the bank did send, when there is no booked one", () => {
  const r = reportedBalance([bal("ITAV"), bal("XPCD"), bal("CLAV")], "EUR");
  assert.equal(r.ok, false);
  assert.deepEqual(!r.ok && r.typesSent, ["CLAV", "ITAV", "XPCD"]);
  assert.match(!r.ok ? r.reason : "", /CLAV, ITAV, XPCD/);

  const none = reportedBalance([], "EUR");
  assert.equal(none.ok, false);
  assert.match(!none.ok ? none.reason : "", /no balance/i);
});

test("a booked balance in currency XXX is withheld, and the next booked type is used if it has a currency", () => {
  const only = reportedBalance([bal("CLBD", "10.00", "XXX")], "EUR");
  assert.equal(only.ok, false);
  assert.match(!only.ok ? only.reason : "", /XXX/);

  const fallback = reportedBalance([bal("CLBD", "10.00", "XXX"), bal("ITBD", "11.00", "EUR")], "EUR");
  assert.deepEqual(fallback.ok && [fallback.type, fallback.amount], ["ITBD", 11]);
});

test("a booked balance in another currency than the account's is not used as the account's balance", () => {
  const r = reportedBalance([bal("CLBD", "10.00", "USD")], "EUR");
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.reason : "", /CLBD in USD/);
});

test("a mapped account carries its reported balance, or none when it is withheld", () => {
  const withBal = mapAccount(account(), [bal("CLBD", "42.00", "EUR", { reference_date: "2026-11-30" })]);
  assert.equal(withBal.account.balance, 42);
  assert.equal(withBal.account.balanceAsOf, "2026-11-30");

  const withheld = mapAccount(account(), [bal("ITAV")]);
  assert.equal(withheld.account.balance, undefined);
  assert.equal(withheld.balance.ok, false);
});

/* ------------------------------ bank quirks ------------------------------ */

test("bunq's CARD current account and its available balance are read as bunq means them, and no other bank's", () => {
  /* The shape spike #76 saw from bunq: the current account as CARD, no credit
     limit, and only an ITAV balance, which matched the bunq app. */
  const bunq = quirksFor({ name: "bunq", country: "NL" });
  const card = account({ cash_account_type: "CARD", details: undefined, product: undefined });

  const read = mapAccount(card, [bal("ITAV", "250.00")], bunq);
  assert.equal(read.account.kind, "checking");
  assert.equal(read.account.name, "Current account");
  assert.equal(read.account.balance, 250);
  assert.deepEqual(read.balance.ok && read.balance.type, "ITAV");

  // A booked balance still wins when bunq sends one.
  assert.deepEqual(mapAccount(card, [bal("ITAV", "250.00"), bal("ITBD", "240.00")], bunq).account.balance, 240);

  // A credit line is what makes ITAV overstate a balance: withheld even for bunq.
  const withLine = mapAccount({ ...card, credit_limit: { currency: "EUR", amount: "500.00" } }, [bal("ITAV")], bunq);
  assert.equal(withLine.account.balance, undefined);

  // Any other bank keeps the general rules: CARD is a card, ITAV is withheld.
  for (const other of [quirksFor({ name: "Example Bank", country: "DE" }), quirksFor(undefined), {}]) {
    const r = mapAccount(card, [bal("ITAV")], other);
    assert.equal(r.account.kind, "credit");
    assert.equal(r.account.balance, undefined);
  }
});

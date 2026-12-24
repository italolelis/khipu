import assert from "node:assert/strict";
import { test } from "node:test";
import { mapAccount, mapTransactions } from "../map";
import { structuralSummary } from "../summary";
import type { EbAccountResource, EbBalance, EbTransaction } from "../wire";

/* ---------------------------------------------------------------------------
   The probe's printed summary. It is run against a real bank, and its output
   is pasted into issues, so the one property that matters is that it carries
   STRUCTURE and no VALUE: counts, field names, types and codes, never an
   amount, a name, an IBAN, a reference or an id. The fixture below is full of
   distinctive invented values, and the test looks for every one of them.
--------------------------------------------------------------------------- */

const resource: EbAccountResource = {
  account_id: { iban: "XX99SENTINEL0000000001" },
  cash_account_type: "CACC",
  currency: "EUR",
  uid: "sentinel-uid-0001",
  identification_hash: "sentinel-hash-0001",
  identification_hashes: ["sentinel-hash-0001"],
  details: "Sentinel Account Label",
  name: "Sentinel Holder",
};

const balances: EbBalance[] = [
  { name: "b", balance_type: "CLBD", balance_amount: { currency: "EUR", amount: "4321.98" }, reference_date: "2026-11-30" },
  { name: "b", balance_type: "ITAV", balance_amount: { currency: "EUR", amount: "8765.43" } },
];

const rows: EbTransaction[] = [
  {
    entry_reference: "sentinel-ref-1",
    transaction_amount: { currency: "EUR", amount: "-77.31" },
    credit_debit_indicator: "DBIT",
    status: "BOOK",
    transaction_date: "2026-11-02",
    booking_date: "2026-11-03",
    remittance_information: ["Sentinel Remittance"],
    creditor: { name: "Sentinel Merchant" },
    creditor_account: { iban: "XX99SENTINEL0000000002" },
  },
  {
    transaction_amount: { currency: "EUR", amount: "55.19" },
    credit_debit_indicator: "CRDT",
    status: "BOOK",
    booking_date: "2026-11-04",
  },
  {
    transaction_amount: { currency: "EUR", amount: "-12.34" },
    credit_debit_indicator: "CRDT",
    status: "BOOK",
    booking_date: "2026-11-05",
  },
  { transaction_amount: { currency: "EUR", amount: "9.99" }, credit_debit_indicator: "DBIT", status: "PDNG" },
];

const summary = () => {
  const { key, balance } = mapAccount(resource, balances);
  return structuralSummary({
    bank: { name: "Mock ASPSP", country: "FI" },
    accountsReturned: 1,
    tls: { protocol: "TLSv1.3", group: "X25519MLKEM768" },
    accounts: [{
      resource,
      balances,
      key,
      balance,
      walk: { transactions: rows, pages: 2, emptyPagesWithKey: 1 },
      mapped: mapTransactions(key.externalId, rows),
    }],
  });
};

test("the summary carries no value from the responses", () => {
  const out = summary();
  for (const value of [
    "SENTINEL", "Sentinel", "sentinel", "4321", "8765", "77.31", "55.19", "12.34", "9.99", "2026-11",
  ]) {
    assert.ok(!out.includes(value), `the summary leaked "${value}"`);
  }
});

test("the summary states the structure the spike was run to learn", () => {
  const out = summary();
  assert.match(out, /TLSv1\.3.*X25519MLKEM768/);
  assert.match(out, /Mock ASPSP \(FI\).*1 account/);
  assert.match(out, /CACC, EUR, keyed by iban/);
  assert.match(out, /balance types sent: CLBD, ITAV/);
  assert.match(out, /reported balance: CLBD/);
  assert.match(out, /4 rows in 2 pages \(1 empty page still carrying a key\)/);
  assert.match(out, /by status: BOOK 3, PDNG 1/);
  assert.match(out, /mapped 2, refused 1 \(sign-conflict 1\)/);
  assert.match(out, /dated by: transaction_date 1, booking_date 1/);
  assert.match(out, /amounts written: unsigned 1, with a minus 2, with a plus 0/);
  assert.match(out, /description 2 of 3/);
  assert.match(out, /counterparty IBAN 2 of 3/);
});

test("a TLS group that could not be read is said so, not left blank", () => {
  const out = structuralSummary({ bank: { name: "Mock ASPSP", country: "FI" }, accountsReturned: 0, tls: null, accounts: [] });
  assert.match(out, /TLS: not measured/);
  assert.match(out, /0 accounts/);
});

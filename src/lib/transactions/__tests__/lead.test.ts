import assert from "node:assert/strict";
import { test } from "node:test";
import { accountLabel } from "../account-label";
import { transactionsLead } from "../lead";

/* ---------------------------------------------------------------------------
   What Transactions leads with (ADR-0039), as a function of two sets: the Review
   queue and the filtered ledger. The claims are the edges: the switch happens at
   exactly zero queue rows, a figure is never summed across currencies, and an
   account is named with its institution without saying the bank twice.
--------------------------------------------------------------------------- */

const set = (over: Partial<Parameters<typeof transactionsLead>[0]> = {}) => transactionsLead({
  queueRows: 0, queueMerchants: 0, queueTotals: [],
  matches: 906, matchTotals: [{ currency: "EUR", amount: 2117.13 }],
  ...over,
});

test("ONE UNSORTED ROW IS ENOUGH TO LEAD WITH THE QUEUE", () => {
  const lead = set({ queueRows: 1, queueMerchants: 1, queueTotals: [{ currency: "EUR", amount: -4.5 }] });
  assert.deepEqual(lead, {
    kind: "queue", count: 1, merchants: 1, money: { kind: "one", currency: "EUR", amount: -4.5 },
  });
});

test("AT EXACTLY ZERO THE BAND LEADS WITH THE FILTERED SET INSTEAD", () => {
  const lead = set({ queueRows: 0 });
  assert.deepEqual(lead, {
    kind: "filtered", count: 906, money: { kind: "one", currency: "EUR", amount: 2117.13 },
  });
});

test("the queue's figure ignores the ledger's filter, and the filtered set ignores the queue", () => {
  const q = set({ queueRows: 35, queueMerchants: 5, queueTotals: [{ currency: "EUR", amount: -1160 }], matches: 0, matchTotals: [] });
  assert.equal(q.kind, "queue");
  assert.equal(q.count, 35);
  const f = set({ queueRows: 0, queueTotals: [{ currency: "EUR", amount: -1160 }], matches: 3, matchTotals: [{ currency: "EUR", amount: -9 }] });
  assert.deepEqual(f.money, { kind: "one", currency: "EUR", amount: -9 });
});

test("A SET IN TWO CURRENCIES HAS NO ONE TOTAL, and names them", () => {
  const lead = set({
    queueRows: 4, queueMerchants: 2,
    queueTotals: [{ currency: "BRL", amount: -250 }, { currency: "EUR", amount: -100 }],
  });
  assert.deepEqual(lead.money, { kind: "many", currencies: ["BRL", "EUR"] });
});

test("a filter that matches nothing has no net to report", () => {
  const lead = set({ matches: 0, matchTotals: [] });
  assert.deepEqual(lead, { kind: "filtered", count: 0, money: { kind: "none" } });
});

/* ------------------------------- the account ------------------------------ */

test("AN ACCOUNT IS NAMED WITH ITS INSTITUTION", () => {
  assert.equal(accountLabel("Wise", "EUR"), "Wise EUR");
});

test("the institution is not said twice", () => {
  assert.equal(accountLabel("Trade Republic", "Trade Republic depot"), "Trade Republic depot");
  assert.equal(accountLabel("Wise", "wise EUR"), "wise EUR");
});

test("an account added by hand, or with no institution, is just its name", () => {
  assert.equal(accountLabel("Added by hand", "Wallet"), "Wallet");
  assert.equal(accountLabel("", "Wallet"), "Wallet");
  assert.equal(accountLabel(null, "Wallet"), "Wallet");
});

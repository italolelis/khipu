import assert from "node:assert/strict";
import { test } from "node:test";
import { FORBIDDEN, heroOf, mockNavigation, pageContract, privacyContract, render, text } from "./render";
import type { Row } from "@/components/transactions/TransactionTable";

mockNavigation("/transactions");

const { Transactions } = await import("@/views/Transactions");

/* ---------------------------------------------------------------------------
   The Transactions ledger leads with what is left to sort (khipu-private#107).
   The claims are about markup: the band leads with the queue while it has rows
   and with the filtered set at exactly zero, the Review card works inline and
   writes its Rule through the same buttons the Review tab has, and every amount
   is behind <Money>. The decision itself is `transactionsLead`'s and is asserted
   on the function; this file asserts it reaches the page. The table's own
   total is the ledger's filtered set, so it is fixed here at 906.
--------------------------------------------------------------------------- */

const cats = [
  { id: "food", name: "Groceries", bucket: "variable", parentId: null },
  { id: "pay", name: "Salary", bucket: "income", parentId: null },
];
const groups = [
  { merchantKey: "schuh", merchant: "Schuhmacherei Beispiel", currency: "EUR", count: 8, first: "2025-06-10", last: "2026-12-03", total: -295.35 },
  { merchantKey: "kiosk", merchant: "Kiezkiosk Musterecke", currency: "EUR", count: 7, first: "2026-01-02", last: "2026-12-01", total: -41 },
];
const rows: Row[] = [{
  id: 1, date: "2026-12-03", amount: -61.54, currency: "EUR", description: "SCHUH", counterparty: "Schuhmacherei Beispiel",
  categoryId: null, isInternal: false, manual: false, account: "Wise EUR",
}];

const draw = (over: { queue?: boolean; money?: "one" | "many"; reviewCount?: number } = {}) => {
  const queue = over.queue ?? true;
  const totals = queue
    ? (over.money === "many" ? [{ currency: "BRL", amount: -250 }, { currency: "EUR", amount: -1160 }] : [{ currency: "EUR", amount: -1160 }])
    : [];
  return render(
    <Transactions
      queue={{ rows: queue ? 35 : 0, merchants: queue ? 5 : 0, totals }} span={{ first: "2016-01-04", last: "2026-12-09" }}
      reviewCount={over.reviewCount ?? (queue ? 35 : 0)}
      groups={queue ? groups : []} categories={cats}
      table={{
        rows, categories: cats, counts: { all: 906, uncategorised: queue ? 35 : 0, internal: 4 },
        accounts: [], view: "all", total: 906, totals: [{ currency: "EUR", amount: 2117.13 }],
        page: 0, pageCount: 37, pageSize: 25, accountList: [], query: {},
      }}
    />,
  );
};

test("WHILE THE QUEUE HAS ROWS THE PAGE LEADS WITH IT: its total, its count, its merchants", () => {
  const html = draw();
  pageContract(html, "/transactions, queue");
  const hero = heroOf(html);
  assert.match(hero?.value ?? "", /1,160/);
  assert.match(text(html), /Left to categorise/);
  assert.match(text(html), /35 transactions at 5 merchants/);
  assert.doesNotMatch(html, FORBIDDEN);
});

test("THE REVIEW CARD WORKS INLINE: one merchant, a picker, both buttons and Skip", () => {
  const html = draw();
  assert.match(html, /data-slot="review-merchant"[^>]*>Schuhmacherei Beispiel/);
  assert.match(text(html), /Categorise these and future ones/);
  assert.match(text(html), /Just these 8/);
  assert.match(text(html), /Skip/);
  /* How far through the queue, and not who is next: the next merchant is a question the
     reader has not been asked yet. */
  assert.match(text(html), /Merchant 1 of 5/);
  assert.doesNotMatch(text(html), /Kiezkiosk Musterecke/);
});

test("AT EXACTLY ZERO THE PAGE LEADS WITH THE FILTERED SET: its count and its net", () => {
  const html = draw({ queue: false });
  pageContract(html, "/transactions, empty queue");
  assert.equal(heroOf(html)?.value, "906");
  assert.match(text(html), /net .*2,117\.13/);
  assert.match(text(html), /nothing to review/);
  assert.doesNotMatch(text(html), /Left to categorise/);
  assert.doesNotMatch(html, /data-slot="review-merchant"/, "an empty queue has no card");
  assert.doesNotMatch(html, FORBIDDEN);
});

test("an empty queue with model Rules to confirm still links to the Review tab", () => {
  const html = draw({ queue: false, reviewCount: 2 });
  assert.match(html, /href="\/transactions\/review"/);
  assert.match(text(html), /2 to review/);
});

test("A QUEUE IN TWO CURRENCIES LEADS WITH THE COUNT AND REFUSES ONE TOTAL", () => {
  const html = draw({ money: "many" });
  pageContract(html, "/transactions, queue in two currencies");
  assert.equal(heroOf(html)?.value, "35");
  assert.match(text(html), /BRL, EUR, no one net/);
});

test("the footer names the set it totals, under the figure", () => {
  assert.match(text(draw()), /Net of all 906 matches/);
});

test("PRIVACY: every amount on the ledger is behind <Money>", (t) =>
  privacyContract(t, "/transactions", () => draw()));

test("THE LEDGER OFFERS NO AI FILING (#178): no suggest-rules, suggest-categories or grouping panel", () => {
  const html = draw();
  assert.doesNotMatch(text(html), /Categorise with AI|Suggest rules|Suggest categories|group categories/i);
});

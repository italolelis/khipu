import assert from "node:assert/strict";
import { test } from "node:test";
import { element, mockNavigation, render, text } from "@/views/__tests__/render";
import type { Cat, Row } from "@/components/transactions/TransactionTable";

mockNavigation("/transactions");

const { TransactionTable } = await import("@/components/transactions/TransactionTable");

/* ---------------------------------------------------------------------------
   How a row of the ledger reads (khipu-private#107, ADR-0048).

   A MISSING CATEGORY IS A TASK, NOT A FAULT. The cell used to read
   "— uncategorised —", which says the data is broken; the page's lead now
   counts exactly those rows as what is left to sort, so the row says the same
   thing in the reader's terms. An internal transfer used to wear an "internal"
   badge, jargon for money that moved between the reader's own accounts and is
   not spending.

   THE FOOTER SAYS WHAT IT COVERS. "Net of all 906 matches" names the set the
   figure is over, so a reader on page 1 of 37 cannot take it for the page's.
--------------------------------------------------------------------------- */

const CATS: Cat[] = [{ id: "food", name: "Groceries", bucket: "variable", parentId: null }];

const row = (over: Partial<Row> = {}): Row => ({
  id: 1, date: "2026-12-03", amount: -61.54, currency: "EUR",
  description: "SCHUHMACHEREI", counterparty: "Schuhmacherei Beispiel", categoryId: null,
  isInternal: false, manual: false, account: "Wise EUR", ...over,
});

const draw = (over: Partial<Parameters<typeof TransactionTable>[0]> = {}) => render(
  <TransactionTable
    rows={[row()]} categories={CATS} counts={{ all: 906, uncategorised: 35, internal: 4 }}
    accounts={[]} view="all" total={906} totals={[{ currency: "EUR", amount: 2117.13 }]}
    page={0} pageCount={37} pageSize={25} accountList={[]} query={{}}
    {...over}
  />,
);

/** The rows alone: the Category filter above them offers the same words as answers. */
const body = (html: string) => text(element(html, "<tbody") ?? "");
const footer = (html: string) => {
  const tfoot = element(html, "<tfoot");
  return tfoot === null ? "" : text(tfoot);
};

test("AN UNCATEGORISED ROW SAYS 'Not categorised yet'", () => {
  const html = body(draw());
  assert.match(html, /Not categorised yet/);
  assert.doesNotMatch(html, /uncategorised —/);
});

test("a categorised row says its category, not the wording of a missing one", () => {
  const html = body(draw({ rows: [row({ categoryId: "food" })] }));
  assert.match(html, /Groceries/);
  assert.doesNotMatch(html, /Not categorised yet/);
});

test("AN INTERNAL TRANSFER SAYS 'Between your accounts'", () => {
  const html = body(draw({ rows: [row({ isInternal: true, categoryId: null })] }));
  assert.match(html, /Between your accounts/);
  assert.doesNotMatch(html, /Not categorised yet/, "an internal row is not waiting to be sorted");
});

test("the row names the account it was given, institution and all", () => {
  assert.match(body(draw()), /Wise EUR/);
});

test("THE FOOTER NAMES THE SET IT TOTALS: 'Net of all 906 matches'", () => {
  assert.match(footer(draw()), /Net of all 906 matches/);
  assert.match(footer(draw()), /2,117\.13/, "and the figure is the server's, over all of them");
});

test("a single match is not 'all 1 matches'", () => {
  const f = footer(draw({ total: 1, pageCount: 1, totals: [{ currency: "EUR", amount: -61.54 }] }));
  assert.match(f, /Net of this match/);
  assert.doesNotMatch(f, /all 1/);
});

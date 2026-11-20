import assert from "node:assert/strict";
import { test } from "node:test";
import { element, mockNavigation, privacyContract, render, slotText, text } from "@/views/__tests__/render";
import type { Cat, Row } from "@/components/transactions/TransactionTable";

mockNavigation("/transactions", "category=food");

const { TransactionTable } = await import("@/components/transactions/TransactionTable");

/* ---------------------------------------------------------------------------
   What the transactions page says it is showing, once a filter can mean two
   things (khipu-private#74).

   THE QUERY CHANGE IS INVISIBLE AND THAT IS THE PROBLEM. Filtering to
   `Food & drinks` now returns the Coffee filed under it, which is what a reader
   grouping those categories wanted — but the count above the list, the total
   below it and every figure derived from either now describe a SET the screen
   never named. "148 matches" for a Category the reader can see they only filed
   twelve things on is a number that looks wrong rather than one that reads as
   wider.

   SO THE PAGE NAMES THE PARENT AND ITS CHILDREN, and only when there are
   children: a Category with none behaves exactly as it did, down to the absence
   of a sentence explaining a subtree it does not have.

   AND THE FOOTER IS THE OTHER HALF. It summed the rendered page while the
   header counted the whole filter — two figures, two sets, one of them in bold
   at the bottom of the column. Both now come from the server's answer to the
   same WHERE clause.
--------------------------------------------------------------------------- */

const CATS: Cat[] = [
  { id: "rent", name: "Rent", bucket: "fixed", parentId: null },
  { id: "food", name: "Food & drinks", bucket: "variable", parentId: null },
  { id: "coffee", name: "Coffee", bucket: "variable", parentId: "food" },
  { id: "groc", name: "Groceries", bucket: "variable", parentId: "food" },
];

const row = (over: Partial<Row> = {}): Row => ({
  id: 1, date: "2024-01-05", amount: -4.2, currency: "EUR",
  description: "COFFEE BAR", counterparty: "Coffee Bar", categoryId: "coffee",
  isInternal: false, manual: false, account: "Current", ...over,
});

const ROWS = [row(), row({ id: 2, amount: -20, categoryId: "food" })];

const draw = (over: Partial<Parameters<typeof TransactionTable>[0]> = {}) => render(
  <TransactionTable
    rows={ROWS}
    categories={CATS}
    counts={{ all: 40, uncategorised: 3, internal: 1 }}
    accounts={[]}
    view="all"
    total={15}
    totals={[{ currency: "EUR", amount: -152.4 }]}
    page={0}
    pageCount={2}
    pageSize={10}
    accountList={[{ id: "a1", name: "Current" }]}
    query={{ category: "food" }}
    {...over}
  />,
);

/** The sentence the page prints about what the filter covers, or null. */
const note = (html: string) => slotText(html, "subtree-note");

/**
 * The table's footer row, read whole.
 *
 * NOT THE AMOUNT CELL BY NAME: `DataTable` puts `data-col` on its BODY cells
 * and not on its footer ones, so asking for the column here finds a cell from
 * the rows above and quietly asserts about the wrong figure. Amount is the only
 * column with a `total`, so the row's own text is unambiguous.
 */
const footer = (html: string) => {
  const tfoot = element(html, "<tfoot");
  return tfoot === null ? null : text(tfoot);
};

/* ------------------------------ the no-op -------------------------------- */

test("A CATEGORY WITH NO CHILDREN SAYS NOTHING NEW, because nothing changed", () => {
  /* Rent has no subcategories, so `t.category_id IN (?)` is `= ?` and the page
     is the page it has always been. A sentence about a subtree here would be
     explaining a behaviour the reader is not experiencing. */
  assert.equal(note(draw({ query: { category: "rent" } })), null);
});

test("no category filter at all says nothing either", () => {
  assert.equal(note(draw({ query: {} })), null);
});

test("filtering to a Subcategory says nothing: it returns only its own", () => {
  assert.equal(note(draw({ query: { category: "coffee" } })), null);
});

test("the uncategorised pseudo-filter is not a parent and gets no sentence", () => {
  assert.equal(note(draw({ query: { category: "none" } })), null);
});

/* ------------------------------ the parent -------------------------------- */

test("FILTERING TO A PARENT SAYS SO, AND NAMES WHICH PARENT", () => {
  const said = note(draw()) ?? "";

  assert.match(said, /Food & drinks/, "the sentence has to name the parent it is about");
  assert.match(said, /Coffee/);
  assert.match(said, /Groceries/);
});

test("the sentence agrees with the number of subcategories", () => {
  /* The settings screen shipped "1 subcategory move to top level and keep their
     own bucket" past a test that only looked for the word, so this one looks
     for the agreement. */
  const one = note(draw({
    categories: CATS.filter((c) => c.id !== "groc"),
  })) ?? "";
  const two = note(draw()) ?? "";

  assert.match(one, /1 subcategory —/);
  assert.match(two, /2 subcategories —/);
});

test("the sentence is about the count and the total, not just about the rows", () => {
  /* The reason the copy exists at all: the numbers on this page changed meaning
     and a reader comparing "15 matches" against a category they filed twelve
     things on needs the wider set named, not implied. */
  const said = (note(draw()) ?? "").toLowerCase();

  assert.match(said, /count/);
  assert.match(said, /total/);
});

/* ------------------------- the header and the footer ---------------------- */

test("THE FOOTER TOTAL IS THE FILTERED SET'S, NOT THE PAGE'S", () => {
  /* Two rows are rendered, summing €24.20; the filter matches fifteen summing
     €152.40. The footer used to print the first in the same bold a real total
     gets, under a header counting the second. */
  const html = draw();

  assert.match(footer(html) ?? "", /152/, "the footer prints the server's total");
  assert.doesNotMatch(footer(html) ?? "", /24\.20/, "it printed the rendered page instead");
});

test("the header count and the footer total describe the same set", () => {
  const html = draw({ total: 15, totals: [{ currency: "EUR", amount: -152.4 }] });

  assert.match(text(html), /15 matches/);
  assert.match(footer(html) ?? "", /152/);
});

test("a filtered set spanning currencies refuses one total, and says which", () => {
  const html = draw({
    totals: [{ currency: "BRL", amount: -250 }, { currency: "EUR", amount: -100 }],
  });

  assert.match(footer(html) ?? "", /BRL, EUR/);
  assert.match(footer(html) ?? "", /no one total/);
});

test("a page of one currency out of a filter of two still refuses", () => {
  /* The rendered page is all euros; the filtered set is not. Reading the page
     would print a euro figure for a set that is not all euros — which is the
     defect the currency guard exists for, arriving through the new door khipu-private#74
     opens. */
  const html = draw({
    rows: [row()],
    totals: [{ currency: "BRL", amount: -250 }, { currency: "EUR", amount: -100 }],
  });

  assert.match(footer(html) ?? "", /no one total/);
});

/* /transactions HAS NO VIEW TEST — its page is a server component that reads the
   database — so the table is the route's top component, and this is where its
   privacy check lives. Rows (and the signed split of a payment), the footer's
   totals and the subtree sentence all carry amounts. */
test("PRIVACY: every amount is behind <Money>", (t) => privacyContract(t, "/transactions", () => draw()));

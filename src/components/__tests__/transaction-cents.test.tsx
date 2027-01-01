import assert from "node:assert/strict";
import { test } from "node:test";
import { element, mockNavigation, render, text } from "@/views/__tests__/render";
import type { Cat, Row } from "@/components/transactions/TransactionTable";

mockNavigation("/transactions");

const { TransactionTable } = await import("@/components/transactions/TransactionTable");
const { SplitDialog } = await import("@/components/transactions/SplitDialog");

/* ---------------------------------------------------------------------------
   A transaction is shown to the cent.

   `money()` prints whole units unless asked otherwise, which is right for a
   headline figure and wrong for a ledger row. The transactions table never
   asked, so a coupon stored as 4.27 read "$4", and every row under 0.50 read
   "$0" — a payment that looked like nothing, on the one screen whose job is to
   show each payment exactly as the bank booked it. The import was correct; the
   cents were lost on screen. Found importing a broker's statement full of small
   coupons and fees.
--------------------------------------------------------------------------- */

const CATS: Cat[] = [{ id: "fees", name: "Fees", bucket: "fixed", parentId: null }];

const row = (over: Partial<Row> = {}): Row => ({
  id: 1, date: "2024-01-05", amount: 4.27, currency: "USD",
  description: "COUPON", counterparty: "Coupon", categoryId: null,
  isInternal: false, manual: false, account: "Broker cash", ...over,
});

const draw = (rows: Row[], totals = [{ currency: "USD", amount: 3.89 }]) => render(
  <TransactionTable
    rows={rows}
    categories={CATS}
    counts={{ all: rows.length, uncategorised: rows.length, internal: 0 }}
    accounts={[]}
    view="all"
    total={rows.length}
    totals={totals}
    page={0}
    pageCount={1}
    pageSize={50}
    accountList={[{ id: "a1", name: "Broker cash" }]}
    query={{}}
  />,
);

const body = (html: string) => text(element(html, "<tbody") ?? "");
const footer = (html: string) => text(element(html, "<tfoot") ?? "");

test("A ROW SHOWS ITS CENTS: 4.27 reads $4.27, not $4", () => {
  assert.match(body(draw([row()])), /\$4\.27/);
});

test("a row under one unit is not shown as zero", () => {
  const shown = body(draw([row({ id: 2, amount: -0.38 })]));

  assert.match(shown, /−\$0\.38/);
  assert.doesNotMatch(shown, /[−-]\$0(?![.\d])/, "a fee of 38 cents read as −$0");
});

test("the footer total is to the cent too", () => {
  assert.match(footer(draw([row()])), /\$3\.89/);
});

/* The split dialog checks the parts against the whole TO THE CENT, so stating
   the whole rounded asked the reader to make parts add up to a figure that was
   not the one being checked. */
test("THE SPLIT DIALOG STATES THE AMOUNT IT CHECKS THE PARTS AGAINST", () => {
  const html = render(
    <SplitDialog row={row({ amount: -12.34 })} categories={CATS} onClose={() => {}} onSaved={() => {}} />,
  );

  assert.match(text(html), /-\$12\.34/);
});

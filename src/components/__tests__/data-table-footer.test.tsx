import assert from "node:assert/strict";
import { test } from "node:test";
import { mockNavigation, render } from "@/views/__tests__/render";

mockNavigation("/transactions");

const { DataTable } = await import("@/components/ui/data-table");

/* ---------------------------------------------------------------------------
   The footer's cells, and the column name that was on every cell but them.

   THE BODY ALREADY MAKES THIS ARGUMENT. `data-col` was put on body cells with a
   comment explaining why: position is not an identity, and three assertions had
   silently read a column of disclosure chevrons after one became the first
   child — one of them comparing two pages of chevrons and concluding the pages
   matched. The footer, forty lines further down the same file, did not get it.

   SO A FOOTER ASSERTION SILENTLY READ A BODY CELL. `element(html,
   'data-col="amount"')` finds the first match in document order, which is row
   one — so a test meaning to check the total checked one transaction instead,
   and passed. That was hit for real while writing the subtree filter's
   "the footer describes the filtered set" test, which is precisely the
   assertion the trap is worst for: it compares a page sum against a filter sum,
   and reading a body cell makes the two look equal.
--------------------------------------------------------------------------- */

const ROWS = [
  { id: "1", name: "One", amount: 10 },
  { id: "2", name: "Two", amount: 32 },
];

/** Every cell in a column, in document order — the body's, then the footer's. */
const column = (html: string, key: string) =>
  [...html.matchAll(new RegExp(`<td[^>]*data-col="${key}"[^>]*>([\\s\\S]*?)</td>`, "g"))]
    .map((m) => m[1]!);

const draw = () =>
  render(
    <DataTable
      rows={ROWS}
      rowKey={(r) => r.id}
      columns={[
        { key: "name", header: "Name", render: (r) => r.name },
        {
          key: "amount", header: "Amount", align: "right",
          render: (r) => String(r.amount),
          total: (rs) => String(rs.reduce((n, r) => n + r.amount, 0)),
        },
      ]}
    />,
  );

test("A FOOTER CELL CARRIES ITS COLUMN'S NAME, like every other cell does", () => {
  assert.deepEqual(column(draw(), "amount"), ["10", "32", "42"],
    "two rows and the total, each nameable");
});

test("SO THE TOTAL CAN BE ASKED FOR WITHOUT READING ROW ONE BY ACCIDENT", () => {
  /* The failure this closes: the total is the LAST cell in the column, and a
     lookup by name used to return the first — a row, whose figure is not the
     total and which looks plausible enough to assert against. */
  const cells = column(draw(), "amount");

  assert.equal(cells.at(-1), "42", "the sum, not a row");
  assert.notEqual(cells[0], cells.at(-1), "and the first match is not the total");
});

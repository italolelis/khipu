import assert from "node:assert/strict";
import { test } from "node:test";
import { mockNavigation, render, text } from "@/views/__tests__/render";

mockNavigation("/transactions");

const { DataTable } = await import("@/components/ui/data-table");

/* ---------------------------------------------------------------------------
   Rows gathered under a heading of their own: the ledger, by day.
--------------------------------------------------------------------------- */

type Row = { id: string; day: string; amount: number };
const ROWS: Row[] = [
  { id: "1", day: "Tuesday", amount: 5 }, { id: "2", day: "Tuesday", amount: 7 }, { id: "3", day: "Monday", amount: 9 },
];
const draw = (server?: { page: number; pageCount: number }) => render(
  <DataTable<Row>
    rows={ROWS} rowKey={(r) => r.id}
    columns={[{ key: "amount", header: "Amount", render: (r) => String(r.amount) }]}
    group={{
      key: (r) => r.day,
      render: (rows, edge) => `${rows[0]!.day}: ${rows.length} rows${edge.before ? ", more before" : ""}${edge.after ? ", more after" : ""}`,
    }}
    {...(server ? { server: { ...server, total: 60, pageSize: 3, onPage: () => {} } } : {})}
  />,
);
const headings = (html: string) => [...html.matchAll(/<tr data-slot="row-group">([\s\S]*?)<\/tr>/g)].map((m) => text(m[1]!));

test("EACH GROUP HAS ONE HEADING, above its first row, over the rows it was handed", () => {
  assert.deepEqual(headings(draw()), ["Tuesday: 2 rows", "Monday: 1 rows"]);
  assert.match(draw(), /<th scope="rowgroup"/, "a heading a screen reader cannot tell from a row");
});

test("A GROUP CUT BY THE PAGE IS TOLD SO, at either edge, so a part is not read as the whole", () => {
  assert.deepEqual(headings(draw({ page: 1, pageCount: 20 })), ["Tuesday: 2 rows, more before", "Monday: 1 rows, more after"]);
  assert.deepEqual(headings(draw({ page: 0, pageCount: 20 })), ["Tuesday: 2 rows", "Monday: 1 rows, more after"]);
});

test("THE COLUMN HEADINGS STAY FOR A SCREEN READER, though they are not drawn", () => {
  assert.match(draw(), /<thead class="[^"]*sr-only/);
});

"use client";

/* ---------------------------------------------------------------------------
   THE YEAR'S WORK EXPENSES, ON THE EMPLOYMENT READING (#60, ADR-0037): the
   purchases the reader confirmed they bought for their job, bought in this Tax
   year, with the two things a reader changes on one: its useful life, and whether
   it is a Work expense at all.

   THE PAGE IS THE DATABASE'S. A row exists per purchase the reader marks, so the
   list grows with their history (AGENTS.md § A paginated table is paginated by the
   DATABASE): the rows handed in ARE the page, the count is the Service's, and the
   page is the URL's (`?page=`). `DataTable`'s `server` mode turns its own search
   and sorting off for the same reason.

   A LIFE IS SHOWN WHERE THE PACK HAS ONE AND ASKED FOR WHERE IT HAS NONE. "None
   verified" is a fact about the pack's table, not a gap in the reader's data, and
   it is the reason a line above the limit is withheld (`germany/work-items.ts`).
   A reader's own life is marked as theirs. It only moves an item that is spread
   over years: one at or under the low-value limit is taken in full the year it was bought.

   MARKING A PURCHASE HAPPENS WHERE THE PURCHASES ARE, in the Transactions drawer
   (`WorkExpenseControl`), which is where a reader finds the receipt-shaped row.
   This list holds the ones already marked and says where to mark another; undoing
   one here is the same Operation the drawer calls.
--------------------------------------------------------------------------- */

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Dt } from "@/components/ui/date-text";
import { Empty, Section } from "@/components/ui/section";
import { Money } from "@/components/ui/money";
import { NumberInput } from "@/components/ui/number-input";
import { callAction } from "@/lib/call-action";
import { useRefresh } from "@/lib/use-refresh";
import { setTaxWorkItemLife, undoTaxWorkExpense } from "@/app/tax/actions";
import type { WorkItemKind } from "@/lib/tax/types";
import type { WorkExpensesList, WorkExpenseView } from "@/services/work-expenses";

type Row = WorkExpenseView;

/** The useful life a row shows: the reader's, the pack's for its kind, or the plain fact that none is verified. */
function lifeText(r: Row, kind: WorkItemKind | undefined): string {
  const years = (n: number) => `${n} ${n === 1 ? "year" : "years"}`;
  if (r.usefulLifeYears !== null) return `${years(r.usefulLifeYears)}, yours`;
  if (kind?.usefulLifeYears) return `${years(kind.usefulLifeYears)}, the pack's`;
  return "None verified";
}

function RowActions({ row }: { row: Row }) {
  const refresh = useRefresh();
  const [life, setLife] = useState(row.usefulLifeYears === null ? "" : String(row.usefulLifeYears));
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const years = life.trim() === "" ? null : Number(life);

  const run = async (act: () => Promise<{ ok: true } | { ok: false; message: string }>) => {
    setPending(true);
    setProblem(null);
    const r = await callAction(act);
    setPending(false);
    if (r.kind !== "done") setProblem(r.message);
    else if (!r.value.ok) setProblem(r.value.message);
    else refresh();
  };

  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <NumberInput
          integer value={life} onValueChange={setLife} disabled={pending} placeholder="years"
          aria-label={`Useful life in years for ${row.description}`}
          className="h-7 w-16 rounded-md border border-border bg-background px-2 text-[12px]"
        />
        <Button size="xs" variant="secondary" disabled={pending || years === row.usefulLifeYears}
          onClick={() => void run(() => setTaxWorkItemLife(row.transactionId, years))}>
          {pending ? <Loader2 className="size-3 animate-spin" /> : null} {years === null && row.usefulLifeYears !== null ? "Use the pack's" : "Set life"}
        </Button>
        <Button size="xs" variant="ghost" disabled={pending}
          aria-label={`Undo the Work expense ${row.description}`}
          onClick={() => void run(() => undoTaxWorkExpense(row.transactionId))}>
          Undo
        </Button>
      </div>
      {problem && <p role="alert" className="text-[12px] text-destructive">{problem}</p>}
    </div>
  );
}

export function WorkExpenses({ year, list, kinds, currency }: {
  year: number; list: WorkExpensesList; kinds: WorkItemKind[]; currency: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const setPage = (p: number) => {
    const next = new URLSearchParams(params.toString());
    if (p) next.set("page", String(p)); else next.delete("page");
    router.push(`${pathname}?${next.toString()}`, { scroll: false });
  };
  const kindOf = (r: Row) => kinds.find((k) => k.key === r.itemKind);

  const columns: Array<Column<Row>> = [
    { key: "date", header: "Bought", render: (r) => <Dt iso={r.date} /> },
    {
      key: "item", header: "Item",
      render: (r) => (
        <span className="flex flex-col">
          <span className="text-[13px]">{r.description}</span>
          <span className="text-[11.5px] text-muted-foreground">
            {kindOf(r)?.label ?? r.itemKind ?? "No kind"} · {Math.round((r.workShare ?? 0) * 100)}% for work
          </span>
        </span>
      ),
    },
    {
      key: "paid", header: "Paid", align: "right",
      render: (r) => <Money n={Math.abs(r.amount)} currency={r.currency || currency} decimals />,
    },
    { key: "life", header: "Useful life", secondary: true, render: (r) => <span className="text-[12px]">{lifeText(r, kindOf(r))}</span> },
    { key: "actions", header: "", align: "right", render: (r) => <RowActions row={r} /> },
  ];

  return (
    <Section
      title="Work expenses"
      description={`Purchases from ${year} you marked as bought for your job. Marked ones from earlier years that still have a slice are in the lines above.`}
    >
      {list.total === 0 ? (
        <Empty>
          No purchase from {year} is marked as a Work expense.{" "}
          Open a purchase in <Link href="/transactions" className="underline">Transactions</Link> and mark it there.
        </Empty>
      ) : (
        <DataTable
          rows={list.rows}
          rowKey={(r) => String(r.transactionId)}
          columns={columns}
          server={{
            page: list.page, pageCount: list.pageCount, total: list.total, pageSize: list.pageSize,
            onPage: setPage,
          }}
        />
      )}
    </Section>
  );
}

"use client";

/* ---------------------------------------------------------------------------
   A MODEL'S WORK EXPENSE PROPOSALS, WAITING FOR THE READER (#62, ADR-0037, ADR-0031).
   A proposal counts for nothing until it is confirmed here, and the two things only
   the reader can say are required and start EMPTY or as the model's guess: the item
   kind (preselected with the model's suggestion, changeable, from the pack's closed
   list) and the share that was for work (no default: a prefilled 100% would be Khipu
   assuming everything was for work). Rejecting remembers it, so a later run never
   offers the same purchase again.

   THE PAGE IS THE DATABASE'S, like the Work expenses list beside it: the rows handed
   in ARE the page, the count is the Service's, the page is the URL's (`?proposals=`).

   THE FORM LINE IS SHOWN AS THE MODEL'S HINT. The pack decides which line an item
   lands on from its price when it prepares the form; saying otherwise here would
   promise a placement Khipu has not computed.
--------------------------------------------------------------------------- */

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { Dt } from "@/components/ui/date-text";
import { inputClass } from "@/components/ui/field";
import { Money } from "@/components/ui/money";
import { NumberInput } from "@/components/ui/number-input";
import { Section } from "@/components/ui/section";
import { amountOf } from "@/lib/money/parse";
import { callAction } from "@/lib/call-action";
import { useRefresh } from "@/lib/use-refresh";
import { cn } from "@/lib/utils";
import { confirmTaxWorkExpense, rejectTaxWorkExpense } from "@/app/tax/actions";
import type { WorkItemKind } from "@/lib/tax/types";
import type { WorkExpensesList, WorkExpenseView } from "@/services/work-expenses";

type Row = WorkExpenseView;

/** What the reader typed, as the fraction the Operation takes; null for anything that is not a share. */
function shareOf(percent: string): number | null {
  const n = amountOf(percent);
  return n !== null && Number.isFinite(n) && n > 0 && n <= 100 ? n / 100 : null;
}

function ProposalActions({ row, kinds }: { row: Row; kinds: WorkItemKind[] }) {
  const refresh = useRefresh();
  const [kind, setKind] = useState(kinds.some((k) => k.key === row.itemKind) ? row.itemKind! : "");
  const [percent, setPercent] = useState("");
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const share = shareOf(percent);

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
        <select aria-label={`Item kind for ${row.description}`} value={kind} disabled={pending}
          onChange={(e) => setKind(e.target.value)} className={cn(inputClass, "h-7 w-40 min-w-0 text-[12px]")}>
          <option value="">Kind…</option>
          {kinds.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
        </select>
        <NumberInput value={percent} onValueChange={setPercent} disabled={pending} placeholder="% for work"
          aria-label={`Share for work of ${row.description}, in percent`}
          className="h-7 w-24 rounded-md border border-border bg-background px-2 text-[12px]" />
        <Button size="xs" disabled={pending || !kind || share === null}
          aria-label={`Confirm ${row.description} as a Work expense`}
          onClick={() => void run(() => confirmTaxWorkExpense(row.transactionId, kind, share!))}>
          {pending ? <Loader2 className="size-3 animate-spin" /> : null} Confirm
        </Button>
        <Button size="xs" variant="ghost" disabled={pending} aria-label={`Reject ${row.description}`}
          onClick={() => void run(() => rejectTaxWorkExpense(row.transactionId))}>
          Reject
        </Button>
      </div>
      {problem && <p role="alert" className="text-[12px] text-destructive">{problem}</p>}
    </div>
  );
}

export function WorkProposals({ year, list, kinds, currency, formLines }: {
  year: number; list: WorkExpensesList; kinds: WorkItemKind[]; currency: string;
  /** The pack's line keys with their plain names, to say which line a model hinted. */
  formLines: Array<{ key: string; plain: string }>;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const setPage = (p: number) => {
    const next = new URLSearchParams(params.toString());
    if (p) next.set("proposals", String(p)); else next.delete("proposals");
    router.push(`${pathname}?${next.toString()}`, { scroll: false });
  };
  const kindLabel = (key: string | null) => kinds.find((k) => k.key === key)?.label ?? key ?? "No kind";
  const lineLabel = (key: string | null) => formLines.find((l) => l.key === key)?.plain ?? key;

  if (list.total === 0) return null;

  const columns: Array<Column<Row>> = [
    { key: "date", header: "Bought", render: (r) => <Dt iso={r.date} /> },
    {
      key: "item", header: "Purchase",
      render: (r) => (
        <span className="flex flex-col">
          <span className="text-[13px]">{r.description}</span>
          {r.counterparty && <span className="text-[11.5px] text-muted-foreground">{r.counterparty}</span>}
          <span className="text-[11.5px] text-muted-foreground">
            A model suggests {kindLabel(r.itemKind)}{r.formLine ? `, for “${lineLabel(r.formLine)}”` : ""}
          </span>
          {r.basis && <span className="text-[11.5px] text-muted-foreground">{r.basis}</span>}
        </span>
      ),
    },
    { key: "paid", header: "Paid", align: "right", render: (r) => <Money n={Math.abs(r.amount)} currency={r.currency || currency} decimals /> },
    { key: "actions", header: "", align: "right", render: (r) => <ProposalActions row={r} kinds={kinds} /> },
  ];

  return (
    <Section
      title={`${list.total} ${list.total === 1 ? "proposal" : "proposals"} from a model`}
      description={`Purchases from ${year} a model thinks could be work equipment. They count for nothing until you confirm one, stating the item kind and the share that was for work.`}
    >
      <DataTable
        rows={list.rows} rowKey={(r) => String(r.transactionId)} columns={columns}
        server={{ page: list.page, pageCount: list.pageCount, total: list.total, pageSize: list.pageSize, onPage: setPage }}
      />
    </Section>
  );
}

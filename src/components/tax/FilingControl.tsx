"use client";

/* ---------------------------------------------------------------------------
   Mark an ended year's pack Filed, unfile it, or open its printout (#51).

   THE CONTROL SAYS WHAT PRESSING IT KEEPS. "Mark as filed" stores the figures as
   they stand, which is why a later correction can show as changed since filed;
   "Unfile" says it throws that snapshot away. A button that only said "Filed"
   would hide the one consequence a reader needs to weigh.

   FILING AGAIN IS OFFERED ON A FILED PACK, because an amended return is a second
   filing and its figures are the new baseline.

   THE OPEN YEAR CAN BE PRINTED AND NOT FILED: its figures are provisional, and
   the Service refuses a snapshot of them, so the button is not drawn.
--------------------------------------------------------------------------- */

import Link from "next/link";
import { useState } from "react";
import { FileDown, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { callAction } from "@/lib/call-action";
import { useRefresh } from "@/lib/use-refresh";
import { markTaxFiled } from "@/app/tax/actions";

export function FilingControl({ year, filed, canFile }: { year: number; filed: boolean; canFile: boolean }) {
  const refresh = useRefresh();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const set = async (next: boolean) => {
    setPending(true);
    setProblem(null);
    const r = await callAction(() => markTaxFiled(year, next));
    setPending(false);
    if (r.kind !== "done") setProblem(r.message);
    else if (!r.value.ok) setProblem(r.value.message);
    else refresh();
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {canFile && (
          <Button size="sm" disabled={pending} onClick={() => void set(true)}>
            {filed ? "File again with today's figures" : "Mark as filed"}
          </Button>
        )}
        {canFile && filed && (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => void set(false)}>Unfile and forget the snapshot</Button>
        )}
        <Button size="sm" variant="outline" asChild>
          <Link href={`/tax/${year}/print`}><Printer className="size-3.5" aria-hidden />Printout</Link>
        </Button>
        {/* A plain link, not <Link>: the target is a file, and a client-side navigation would try to render it. */}
        <Button size="sm" variant="outline" asChild>
          <a href={`/tax/${year}/export`} download><FileDown className="size-3.5" aria-hidden />CSV</a>
        </Button>
      </div>
      {problem && <p role="alert" className="text-[12px] text-destructive">{problem}</p>}
    </div>
  );
}

"use client";
import { useState, useTransition } from "react";
import { Briefcase, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NumberInput } from "@/components/ui/number-input";
import { amountOf } from "@/lib/money/parse";
import { markAsWorkExpense, undoAsWorkExpense } from "@/app/transactions/actions";

/* ---------------------------------------------------------------------------
   MARKING A PURCHASE AS A WORK EXPENSE, FROM THE TRANSACTION DRAWER (#58, ADR-0037).

   THE SHARE HAS NO DEFAULT AND THE FIELD STARTS EMPTY. A prefilled 100% would be Khipu
   assuming everything was for work, which is the one figure only the reader can state;
   the button stays off until they type one. The reader types a PERCENT here (what a
   person says: "80") and the Operation takes a fraction, converted in one place below.

   THE ITEM KIND IS A PICK FROM THE PACK'S CLOSED LIST (#62), never typed: a free-text kind
   would let a typo choose the useful life behind the reader's back. The list is the pack of the purchase's own
   Tax year (not the open one); with none, the drawer offers no control at all (see the drawer), and the
   Operation refuses a kind outside the list for a year that has a pack.

   A Work expense STAYS IN SPENDING and says so, since a Property's Claimed transaction
   (which leaves it) is the thing a reader might expect "declared" to mean. A refusal
   (a Property has claimed it, money in) is shown as the Operation worded it.
--------------------------------------------------------------------------- */

const fieldClass = "rounded-lg border border-border bg-background px-3 py-2 text-[13px]";

/** What the reader typed, as the fraction the Operation takes; null for anything that is not a share. */
function shareOf(percent: string): number | null {
  const n = amountOf(percent);
  return n !== null && Number.isFinite(n) && n > 0 && n <= 100 ? n / 100 : null;
}

export function WorkExpenseControl({
  transactionId, year, kinds, onSaved, onError,
}: {
  transactionId: number;
  /** The pack's closed list of item kinds. */
  kinds: Array<{ key: string; label: string; hint: string }>;
  /** The Tax year it is a Work expense for, or null when it is not one. */
  year: number | null | undefined;
  onSaved: (message: string) => void;
  onError: (message: string) => void;
}) {
  const [kind, setKind] = useState("");
  const [percent, setPercent] = useState("");
  const [pending, start] = useTransition();
  const share = shareOf(percent);

  if (year != null) {
    return (
      <section className="flex flex-col gap-2" aria-label="Work expense" data-slot="work-expense">
        <h3 className="text-[11.5px] font-medium text-muted-foreground">Work expense</h3>
        <p className="text-[13px]">
          You marked this as a Work expense for {year}. It stays in your spending.
        </p>
        <div>
          <Button size="sm" variant="secondary" disabled={pending}
            onClick={() => start(async () => {
              const r = await undoAsWorkExpense(transactionId);
              if (!r.ok) { onError(r.message); return; }
              onSaved(r.message);
            })}>
            {pending ? <Loader2 className="size-3.5 animate-spin" /> : null} Undo Work expense
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-2" aria-label="Work expense" data-slot="work-expense">
      <h3 className="text-[11.5px] font-medium text-muted-foreground">Work expense</h3>
      <p className="text-[12.5px] text-muted-foreground">
        Something you bought for your job. It stays in your spending; only you can say what share was for work.
      </p>
      <div className="flex flex-wrap gap-2">
        <label className="flex flex-col gap-1 text-[12px]">
          Item kind
          <select className={fieldClass} value={kind} onChange={(e) => setKind(e.target.value)} disabled={pending}>
            <option value="">Choose…</option>
            {kinds.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[12px]">
          Share for work (%)
          <NumberInput
            className="w-28" value={percent} onValueChange={setPercent} disabled={pending} placeholder="required"
          />
        </label>
      </div>
      <div>
        <Button size="sm" variant="secondary" disabled={pending || !kind.trim() || share === null}
          onClick={() => start(async () => {
            const r = await markAsWorkExpense(transactionId, kind, share!);
            if (!r.ok) { onError(r.message); return; }
            onSaved(r.message);
          })}>
          {pending ? <Loader2 className="size-3.5 animate-spin" /> : <Briefcase className="size-3.5" />} Mark as Work expense
        </Button>
      </div>
    </section>
  );
}

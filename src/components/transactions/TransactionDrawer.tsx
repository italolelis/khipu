"use client";
import { useEffect, useMemo, useState, useTransition } from "react";
import { ArrowLeftRight, Loader2, Split as SplitIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/drawer";
import { Dt } from "@/components/ui/date-text";
import { Money, WithAmounts } from "@/components/ui/money";
import { CategoryPicker } from "@/components/category-picker";
import { WorkExpenseControl } from "@/components/transactions/WorkExpenseControl";
import { applyCategory, filingFor, markInternal, previewCategory } from "@/app/transactions/actions";
import { bucketLabel, isSpend } from "@/lib/buckets";
import type { TotalsDelta, TransactionFiling, CategoryApplyTo } from "@/services/transactions";
import type { Cat, Row } from "@/components/transactions/TransactionTable";

/* ---------------------------------------------------------------------------
   THE TRANSACTION DRAWER (khipu-private#419): ONE PLACE FOR EVERY PER-ROW ACTION.

   It replaced three icon buttons on each row (rule from merchant, split, mark
   internal) and the per-row Category select. Those did their work at once and
   told the reader nothing: a Category picked from a row's select re-filed one row
   and moved a figure, with no sign which. Here the reader first sees HOW THE ROW
   IS FILED AND WHY, then chooses how far a correction reaches, then sees what it
   does to totals BEFORE saving.

   THE PREVIEW IS THE SERVER'S. `previewCategory` calls the very Operation Save
   calls, with `dryRun`, so the figure shown is a measurement of the write and
   not a browser's estimate of it; nothing here adds up a transaction.

   REUSABLE ON PURPOSE: it takes a `Row` and the category list and nothing about
   the Transactions table, so the All tab opens the same drawer.
--------------------------------------------------------------------------- */

const OPTIONS: Array<{ key: CategoryApplyTo; label: (n: number | null) => string; hint: string }> = [
  { key: "one", label: () => "Just this one", hint: "Filed by you; no Rule is made." },
  {
    key: "merchant",
    label: (n) => `All ${n ?? ""} from this merchant filed the same way`.replace("All  ", "All "),
    hint: "Filed by you, row by row. Rows you filed differently are left alone.",
  },
  {
    key: "future",
    label: () => "These and future ones",
    hint: "Makes a Rule of yours for this merchant and applies it to history.",
  },
];

/** Why the row sits where it does, in the reader's words and with the Rule's author named. */
export function FilingReason({ filing }: { filing: TransactionFiling }) {
  const { filedBy, rule } = filing;
  if (filedBy === "internal") return <>Marked as money that only moved between your own accounts.</>;
  if (filedBy === "hand") return <>Filed by you, by hand. No Rule can change it.</>;
  if (filedBy === "unknown") {
    return <>Filed under a Category, but nothing records who filed it: it is not hand-set and no Rule that exists matches it.</>;
  }
  if (filedBy === "unfiled") return <>Not filed yet: no Rule matches it and you have not chosen a Category.</>;
  if (!rule) return <>Filed by a Rule that no longer exists.</>;
  return (
    <>
      Filed by {rule.author === "model" ? "the model's Rule" : "your Rule"}{" "}
      <code className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[11.5px]">{rule.pattern}</code>
      {rule.author === "model" && !rule.confirmed && " (not yet confirmed by you)"}.
    </>
  );
}

/** What a change does to each total it touches, as the server measured it. */
export function DeltaList({ delta }: { delta: TotalsDelta }) {
  if (delta.length === 0) return <p>No total moves: nothing here is counted as spending or income.</p>;
  return (
    <ul className="flex flex-col gap-1" data-slot="totals-delta">
      {delta.map((d) => (
        <li key={`${d.bucket}-${d.currency}`} className="flex items-baseline justify-between gap-3">
          <span>{d.bucket === "uncategorised" ? "Uncategorised" : bucketLabel(d.bucket)}</span>
          <span className="tnum whitespace-nowrap">
            <Money n={d.before} currency={d.currency} decimals /> {"→"}{" "}
            <Money n={d.after} currency={d.currency} decimals />
          </span>
        </li>
      ))}
    </ul>
  );
}

type Answer =
  | { ok: true; delta: TotalsDelta; rows: number }
  | { ok: false; message: string };

export function TransactionDrawer({
  row, categories, onClose, onSaved, onSplit, workItemKinds = {},
}: {
  row: Row;
  /** The pack's closed list of Work expense item kinds by Tax year; a year with none offers no way to mark one (#62). */
  workItemKinds?: Record<number, Array<{ key: string; label: string; hint: string }>>;
  /** Every Category; the drawer offers only those that fit the row's sign. */
  categories: Cat[];
  onClose: () => void;
  onSaved: (message: string) => void;
  /** Hands the row to the split dialog; the drawer closes first so only one panel holds focus. */
  onSplit: (row: Row) => void;
}) {
  const current = row.categoryId ?? "";
  /* THE PURCHASE'S OWN YEAR'S PACK, as the Operation judges it, not the open year's. */
  const kindsHere = workItemKinds[Number(row.date.slice(0, 4))] ?? [];
  /* A credit can only be income or a refund, an outgoing only spending: a salary
     filed under Groceries is the mistake hardest to see afterwards. */
  const fitting = useMemo(
    () => categories.filter((c) => (row.amount > 0) === !isSpend(c.bucket)),
    [categories, row.amount],
  );
  const [filing, setFiling] = useState<TransactionFiling | null>(null);
  const [categoryId, setCategoryId] = useState(current);
  const [applyTo, setApplyTo] = useState<CategoryApplyTo>("one");
  /* The answer carries the choice it answers, so "loading" is DERIVED (no answer
     for the current choice yet) instead of a state set synchronously in an effect. */
  const [answered, setAnswered] = useState<{ key: string; answer: Answer } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    let live = true;
    filingFor(row.id).then((f) => { if (live) setFiling(f); }).catch(() => { if (live) setError("Could not read how this row is filed."); });
    return () => { live = false; };
  }, [row.id]);

  const changed = categoryId !== current || applyTo !== "one";

  const choice = `${row.id}|${categoryId}|${applyTo}`;
  /* ASKS THE SERVER EACH TIME THE CHOICE CHANGES, and an answer to an earlier
     choice is never shown for this one (`answered.key`), so a slow dry run cannot
     overwrite the preview of the choice made since. */
  useEffect(() => {
    if (!changed) return;
    let live = true;
    previewCategory(row.id, categoryId || null, applyTo)
      .then((r) => { if (live) setAnswered({ key: choice, answer: r.ok ? { ok: true, delta: r.delta, rows: r.ids.length } : { ok: false, message: r.message } }); })
      .catch(() => { if (live) setAnswered({ key: choice, answer: { ok: false, message: "The preview failed; nothing was changed." } }); });
    return () => { live = false; };
  }, [row.id, categoryId, applyTo, changed, choice]);

  const answer = changed && answered?.key === choice ? answered.answer : null;

  const merchantRows = filing?.merchantMatches ?? 0;
  const merchantAvailable = merchantRows > 1;
  const choosing = row.splitInto ? null : (
    <>
      <label className="flex flex-col gap-1.5">
        <span className="text-[11.5px] font-medium text-muted-foreground">Category</span>
        <CategoryPicker
          value={categoryId} disabled={pending}
          onChange={(v) => { setCategoryId(v); if (v === current) setApplyTo("one"); }}
          categories={fitting}
          leading={[{ value: "", label: "— uncategorised —" }]}
          stray={row.categoryId ? { value: row.categoryId, label: `${categories.find((c) => c.id === row.categoryId)?.name ?? "current"} (unusual for this sign)` } : null}
          className="rounded-lg border border-border bg-background px-3 py-2 text-[13px]"
        />
      </label>

      <fieldset className="flex flex-col gap-2" disabled={pending}>
        <legend className="mb-1 text-[11.5px] font-medium text-muted-foreground">Apply to</legend>
        {OPTIONS.map((o) => {
          const off = o.key === "merchant" && !merchantAvailable;
          return (
            <label key={o.key} className={`flex items-start gap-2 text-[13px] ${off ? "opacity-50" : ""}`}>
              <input
                type="radio" name="apply-to" className="mt-1" checked={applyTo === o.key} disabled={off}
                onChange={() => setApplyTo(o.key)}
              />
              <span>
                {o.label(filing ? merchantRows : null)}
                <span className="block text-[11.5px] text-muted-foreground">
                  {off ? "No other row of this merchant is filed the same way." : o.hint}
                </span>
              </span>
            </label>
          );
        })}
      </fieldset>

      <div className="rounded-lg bg-surface-2 px-3.5 py-3 text-[12.5px]" aria-live="polite" data-slot="preview">
        <div className="mb-1.5 text-[11.5px] font-medium text-muted-foreground">What this does to totals</div>
        {!changed && <p className="text-muted-foreground">Choose a Category to preview the change.</p>}
        {changed && !answer && <p className="text-muted-foreground">Working it out&hellip;</p>}
        {answer && !answer.ok && <p className="text-[var(--chart-4)]">{answer.message}</p>}
        {answer?.ok && <DeltaList delta={answer.delta} />}
      </div>

      <div className="flex justify-end">
        <Button
          size="sm" disabled={pending || !changed || !answer?.ok}
          onClick={() => start(async () => {
            const r = await applyCategory(row.id, categoryId || null, applyTo);
            if (!r.ok) { setError(r.message); return; }
            onSaved(r.message);
            onClose();
          })}
        >
          {pending ? <Loader2 className="size-3.5 animate-spin" /> : null} Save
        </Button>
      </div>
    </>
  );

  return (
    <Drawer
      label="Transaction details" onClose={onClose}
      title={<WithAmounts text={row.counterparty ?? row.description} verbatim />}
      description={<><Dt iso={row.date} /> &middot; {row.account}</>}
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
        <dt className="text-muted-foreground">Amount</dt>
        <dd className="tnum font-semibold"><Money n={row.amount} currency={row.currency} decimals /></dd>
        <dt className="text-muted-foreground">Description</dt>
        <dd className="break-words" data-verbatim><WithAmounts text={row.description} verbatim /></dd>
      </dl>

      <section className="flex flex-col gap-1.5" aria-label="How it is filed">
        <h3 className="text-[11.5px] font-medium text-muted-foreground">How it is filed</h3>
        <p className="text-[13px]" data-slot="filing">
          {filing ? <FilingReason filing={filing} /> : <span className="text-muted-foreground">Reading&hellip;</span>}
          {row.manual && !filing && <Badge variant="secondary" className="ml-1.5 font-normal">manual</Badge>}
        </p>
      </section>

      {choosing}

      {/* Only a purchase can be a Work expense; the Operation refuses money in, so the control is not offered for it. */}
      {row.amount < 0 && (kindsHere.length > 0 || row.workExpenseYear != null) && (
        <WorkExpenseControl
          transactionId={row.id} year={row.workExpenseYear} kinds={kindsHere}
          onSaved={(message) => { onSaved(message); onClose(); }} onError={setError}
        />
      )}

      {error && <p role="alert" className="text-[12.5px] text-[var(--neg)]">{error}</p>}

      <div className="mt-auto flex flex-wrap gap-2 border-t border-border pt-4">
        <Button size="sm" variant="secondary" disabled={pending}
          onClick={() => { onClose(); onSplit(row); }}>
          <SplitIcon className="size-3.5" /> {row.splitInto ? `Edit split (${row.splitInto} parts)` : "Split…"}
        </Button>
        <Button size="sm" variant="secondary" disabled={pending}
          onClick={() => start(async () => {
            const r = await markInternal(row.id, !row.isInternal);
            if (!r.ok) { setError(r.message); return; }
            onSaved(r.message);
            onClose();
          })}>
          <ArrowLeftRight className="size-3.5" /> {row.isInternal ? "Not an internal transfer" : "Mark as internal transfer"}
        </Button>
      </div>
    </Drawer>
  );
}

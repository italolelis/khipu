"use client";
import { useEffect, useState, useTransition } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CategoryPicker } from "@/components/category-picker";
import { saveSplits, splitsFor } from "@/app/transactions/actions";
import { Money, WithAmounts } from "@/components/ui/money";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   Divide one payment between several categories.

   THE REMAINDER IS THE WHOLE INTERFACE. Splitting is arithmetic the user is
   doing in their head, and the one thing they need at every keystroke is how
   much is still unaccounted for. So it is shown continuously, it is the reason
   the save button is disabled, and the last part gets a "use the rest" button
   because the final number is never one anybody wants to type.

   The server rejects anything that does not sum — this is convenience, not
   the check. A client that computed the remainder slightly differently from
   the server would produce a form that cannot be saved and will not say why,
   so both round to the cent and the server's message is shown verbatim when
   it disagrees.
--------------------------------------------------------------------------- */

/** `parentId` so the picker can name a Subcategory after its parent. See `Cat`
 *  in `TransactionTable`, which is the same shape and says why. */
type Cat = { id: string; name: string; bucket: string; parentId?: string | null };
type Part = { key: number; categoryId: string; amount: string; note: string };

const cents = (n: number) => Math.round(n * 100);

let nextKey = 0;
const blank = (): Part => ({ key: nextKey++, categoryId: "", amount: "", note: "" });

export function SplitDialog({
  row, categories, onClose, onSaved,
}: {
  row: { id: number; amount: number; description: string; currency?: string };
  categories: Cat[];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [parts, setParts] = useState<Part[]>([blank(), blank()]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const cur = row.currency ?? "EUR";
  // Work in magnitudes. The sign belongs to the transaction, and asking
  // someone to type "−400" for a payment they know as "400" is a way to
  // collect minus signs in the wrong places.
  const total = Math.abs(row.amount);
  const out = row.amount < 0;

  // Editing an existing split has to start from the existing split, or saving
  // an unrelated change silently rewrites it.
  useEffect(() => {
    let live = true;
    splitsFor(row.id).then((existing) => {
      if (!live) return;
      if (existing.length) {
        setParts(existing.map((x) => ({
          key: nextKey++,
          categoryId: x.categoryId ?? "",
          amount: Math.abs(x.amount).toFixed(2),
          note: x.note ?? "",
        })));
      }
      setLoaded(true);
    });
    return () => { live = false; };
  }, [row.id]);

  const allocated = parts.reduce((n, p) => n + (cents(Number(p.amount)) || 0), 0);
  const remaining = cents(total) - allocated;
  const balanced = remaining === 0 && parts.every((p) => Number(p.amount) > 0);

  const set = (key: number, patch: Partial<Part>) =>
    setParts((ps) => ps.map((p) => (p.key === key ? { ...p, ...patch } : p)));

  const submit = (clear = false) => start(async () => {
    setError(null);
    const r = await saveSplits(
      row.id,
      clear ? [] : parts.map((p) => ({
        categoryId: p.categoryId || null,
        // Sign restored from the parent, having been hidden all the way here.
        amount: out ? -Math.abs(Number(p.amount)) : Math.abs(Number(p.amount)),
        note: p.note.trim() || null,
      })),
    );
    if (!r.ok) { setError(r.message); return; }
    onSaved(r.message);
    onClose();
  });

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4">
      <div
        role="dialog" aria-modal aria-label="Split this transaction"
        className="flex w-full max-w-lg flex-col gap-3 rounded-2xl border border-border bg-popover p-5 shadow-xl"
      >
        <div>
          <h2 className="text-[15px] font-semibold">Split this payment</h2>
          <p className="text-[12.5px] text-muted-foreground">
            {/* The bank's own text: amounts it contains are still amounts and must blur too. */}
            <WithAmounts text={row.description} verbatim /> · <Money n={row.amount} currency={cur} decimals />. The parts must add up to it —
            the amount itself is never changed, so your balance still reconciles.
          </p>
        </div>

        {!loaded ? (
          <p className="py-6 text-center text-[12.5px] text-muted-foreground">Loading…</p>
        ) : (
          <>
            <div className="flex flex-col gap-2">
              {parts.map((p, i) => (
                <div key={p.key} className="flex items-center gap-2">
                  <CategoryPicker
                    value={p.categoryId} disabled={pending}
                    label={`Category for part ${i + 1}`}
                    onChange={(v) => set(p.key, { categoryId: v })}
                    categories={categories}
                    leading={[{ value: "", label: "Uncategorised" }]}
                    className="min-w-0 flex-1 px-2 py-1.5 text-[12.5px]"
                  />
                  <input
                    type="number" min={0} step="0.01" value={p.amount} disabled={pending}
                    placeholder="0.00" aria-label={`Amount for part ${i + 1}`}
                    onChange={(e) => set(p.key, { amount: e.target.value })}
                    className="w-28 rounded-lg border border-border bg-background px-2 py-1.5 text-right text-[12.5px] tnum"
                  />
                  <Button
                    size="icon" variant="ghost" disabled={pending || parts.length <= 2}
                    aria-label={`Remove part ${i + 1}`}
                    onClick={() => setParts((ps) => ps.filter((x) => x.key !== p.key))}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button size="sm" variant="ghost" disabled={pending}
                onClick={() => setParts((ps) => [...ps, blank()])}>
                <Plus className="size-3.5" /> Add a part
              </Button>

              <div className="flex items-center gap-2 text-[12.5px]">
                <span className={cn("tnum", remaining === 0 ? "text-muted-foreground" : "text-[var(--chart-4)]")}>
                  {remaining === 0
                    ? "adds up"
                    : <><Money n={Math.abs(remaining) / 100} currency={cur} decimals /> {remaining > 0 ? "left" : "over"}</>}
                </span>
                {remaining !== 0 && parts.length > 0 && (
                  // Nobody wants to type the last number.
                  <Button
                    size="sm" variant="secondary" disabled={pending}
                    onClick={() => {
                      const last = parts[parts.length - 1]!;
                      const want = (cents(Number(last.amount)) || 0) + remaining;
                      set(last.key, { amount: (want / 100).toFixed(2) });
                    }}
                  >
                    Use the rest
                  </Button>
                )}
              </div>
            </div>

            {error && <p className="text-[12px] text-destructive">{error}</p>}

            <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
              <Button variant="ghost" size="sm" onClick={onClose} disabled={pending}>Cancel</Button>
              <Button variant="ghost" size="sm" disabled={pending} onClick={() => submit(true)}>
                Remove split
              </Button>
              <Button size="sm" disabled={pending || !balanced} onClick={() => submit()}>
                Save split
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

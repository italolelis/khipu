import { amountOf } from "@/lib/money/parse";

/* ---------------------------------------------------------------------------
   What leaving a Budget cell should do, decided before anything is written.

   THE CELL SAVED ON EVERY BLUR, and blur is not intent. Tabbing across a page of
   Budgets sent one write per cell passed, unchanged ones included, and an empty
   cell sent a removal. Worse, a cell showing a STAGED 12-month average (the
   prefill, khipu-private#422) saved that average the moment the reader focused
   it and moved on — on a page whose own comment promises "nothing is written
   until Save". Nothing on screen said a write had happened.

   So a write needs a reason, in this order:

   1. THE READER TYPED IN THIS CELL. No draft means nothing was typed, and a
      proposal shown in the cell is not the reader's figure until they press
      Save or type over it.
   2. WHAT THEY TYPED PARSES as an amount, through the app's own parser so
      "1.500" and "1,5" read the way every other money field reads them. A
      figure that does not parse is REPORTED, never dropped: the old code
      returned quietly and left the text in the box, where it looked saved.
   3. IT DIFFERS FROM THE BUDGET ALREADY SAVED. The same figure again is not a
      write.

   ZERO IS A REMOVAL, because it is one everywhere beneath this: the store, the
   service and the public API all collapse null, NaN and zero into "take it off"
   (`services/budgets.ts`). A €0 limit would be a real feature with its own
   storage meaning; until it exists the cell must not pretend to offer it, so
   "0" is treated exactly like an emptied box, and the view offers an undo.

   Pure and in `lib/` so it is tested without a browser: the view tests render
   to a string, where no input can be focused or left.
--------------------------------------------------------------------------- */

export type BudgetEdit =
  /** Nothing typed, or the figure already saved: no write. */
  | { kind: "unchanged" }
  /** Typed, but not an amount the parser can read, or negative. */
  | { kind: "invalid" }
  | { kind: "save"; monthly: number }
  | { kind: "remove" };

/** Cents, so "120" and "120,00" are the same Budget and a float's tail is not a change. */
const cents = (n: number) => Math.round(n * 100);

/**
 * @param typed   the cell's draft, or `undefined` when the reader has not typed in it
 * @param current the Budget saved now; null or 0 is no Budget
 */
export function budgetEdit(typed: string | undefined, current: number | null): BudgetEdit {
  if (typed === undefined) return { kind: "unchanged" };
  const had = current != null && current > 0;
  const trimmed = typed.trim();
  if (trimmed === "") return had ? { kind: "remove" } : { kind: "unchanged" };

  const monthly = amountOf(trimmed);
  if (monthly === null || !Number.isFinite(monthly) || monthly < 0) return { kind: "invalid" };
  if (cents(monthly) === 0) return had ? { kind: "remove" } : { kind: "unchanged" };
  if (had && cents(monthly) === cents(current)) return { kind: "unchanged" };
  return { kind: "save", monthly };
}

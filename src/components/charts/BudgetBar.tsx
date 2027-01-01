import { Money } from "@/components/ui/money";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   Spend against a budget, where going over is the interesting part.

   THE BAR USED TO BE CAPPED AT THE BUDGET, which meant it stopped encoding
   anything at exactly the moment it mattered. Spending €3,000 against a €400
   budget and €99 against a €90 budget both drew a full-width red slab. Eight
   times over and a tenth over looked the same, and the budget marker was pinned
   at 100% where the full bar hid it. The reader could only recover the
   difference by reading the numbers — which is to say the chart was decoration.

   So the track runs to `OVERFLOW` of the budget, not to the budget. The budget
   sits at a fixed tick two thirds along, under-spending fills less than that,
   and an overspend visibly runs past it. A small overrun now looks small.

   BEYOND THE TRACK, THE NUMBER TAKES OVER. Nothing can encode 782% in a bar
   that also has to make 106% legible, so past the end the bar is clipped with a
   hard edge and the multiple is printed instead. A truncated bar that says
   "7.8×" is honest; a full bar that says nothing is not.

   INK UNTIL IT GOES OVER (ADR-0048). A row inside its budget was green, so a good month
   was a wall of green in which the one red row had to compete. Only the part past the
   budget is red now, and it is the only colour on the list.
--------------------------------------------------------------------------- */

/** The track's right edge, as a multiple of the budget. */
const OVERFLOW = 1.5;

export function BudgetBar({
  label, budget, actual, currency, note,
}: {
  label: string;
  budget: number;
  actual: number;
  currency: string;
  /** Optional second line, e.g. what is already committed against it. */
  note?: string;
}) {
  const ratio = budget > 0 ? actual / budget : 0;
  const over = actual - budget;
  const clipped = ratio > OVERFLOW;
  const at = (r: number) => `${(Math.min(Math.max(r, 0), OVERFLOW) / OVERFLOW) * 100}%`;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 text-base">
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="tnum">
          <span className="font-semibold"><Money n={actual} currency={currency} /></span>
          <span className="text-muted-foreground"> of <Money n={budget} currency={currency} /></span>
        </span>
      </div>
      <div className="flex items-center gap-3">
        <div aria-hidden className="relative h-2 flex-1 overflow-hidden rounded-[4px] bg-surface-2">
          <span className="absolute inset-y-0 left-0 bg-foreground" style={{ width: at(Math.min(ratio, 1)) }} />
          {over > 0 && budget > 0 && (
            <span className="absolute inset-y-0 bg-[var(--neg)]"
              style={{ left: at(1), right: clipped ? 0 : `calc(100% - ${at(ratio)})` }} />
          )}
          <span className="absolute inset-y-0 w-0.5 bg-background" style={{ left: at(1) }} />
        </div>
        <span className={cn("w-32 shrink-0 text-right text-sm tnum", over > 0 ? "text-[var(--neg)]" : "text-muted-foreground")}>
          <Money n={Math.abs(over)} currency={currency} /> {over > 0 ? "over" : "left"}
          {/* The multiple only where the bar cannot say it. */}
          {clipped && `, ${ratio.toFixed(1)}×`}
        </span>
      </div>
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
    </div>
  );
}

import type { ReactNode } from "react";
import { Swatch } from "@/components/charts/PartsBar";
import { RankedBars } from "@/components/charts/RankedBars";
import { Money } from "@/components/ui/money";

/* ---------------------------------------------------------------------------
   Where a month went: each group with its total, and its Categories as bars
   (ADR-0039, #117, ADR-0048).

   ONE READING WHERE THERE WERE TWO. A split bar with four columns of figures under it
   said how much, and a second view ranked every Category in one long list and lost the
   groups. A group's total beside its own ranked rows says both.

   ONE SCALE ACROSS ALL THE GROUPS, so rent and coffee can be compared by eye. A scale of
   its own for each group would draw the largest day-to-day line as long as the rent.

   PRESENTATIONAL ON PURPOSE. Every figure arrives finished: Left over comes from
   `leftOver` (`lib/selectors.ts`), the same function the Overview leads with, so this
   file subtracts nothing.

   A GROUP WITH A NEGATIVE TOTAL HAS NO BARS AND KEEPS ITS FIGURE. A month that spent more
   than it earned has a negative Left over, which cannot be a length; clamping it to zero
   would hide money paid from reserves (design.md: a negative is kept, never clamped).

   EACH ROW IS `data-record`: its name is the reader's own Category, and the word budget
   counts prose, not data.
--------------------------------------------------------------------------- */

export type MoneyGroup = {
  key: string;
  label: string;
  /** One line under the total. */
  note?: ReactNode;
  color: string;
  total: number;
  rows: Array<{ name: string; amount: number }>;
};

export function GroupBars({ groups, currency }: { groups: MoneyGroup[]; currency: string }) {
  const max = Math.max(1, ...groups.flatMap((g) => g.rows.map((r) => Math.abs(r.amount))));
  return (
    <div data-slot="group-bars">
      {groups.map((g) => (
        <section key={g.key} data-slot="money-group" data-group={g.key}
          className="grid gap-x-8 gap-y-3 border-t border-border py-6 lg:grid-cols-[minmax(0,240px)_minmax(0,1fr)]">
          <header className="flex flex-wrap items-baseline justify-between gap-x-4 lg:block">
            <h3 className="flex items-center gap-2 text-xl font-semibold lg:text-base lg:font-medium">
              <Swatch color={g.color} />{g.label}
            </h3>
            <p data-slot="group-total" className="text-xl font-semibold lg:mt-1 lg:text-2xl"><Money n={g.total} currency={currency} /></p>
            {g.note && <p className="basis-full text-base text-pretty text-muted-foreground">{g.note}</p>}
          </header>
          {g.rows.length > 0 && (
            <div data-record className="lg:pt-0.5">
              <RankedBars currency={currency} max={max}
                rows={g.rows.map((r) => ({ label: r.name, amount: r.amount, color: g.color }))} />
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

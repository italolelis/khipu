import { RankedBars } from "@/components/charts/RankedBars";
import { Money } from "@/components/ui/money";
import { Section } from "@/components/ui/section";
import { bucketColor } from "@/lib/buckets";
import type { MoneyFlowWindow } from "@/lib/overview-period";

/* ---------------------------------------------------------------------------
   WHERE DAY-TO-DAY MONEY GOES: the largest Categories of a typical month, beside where the
   income came from (`IncomeStreams.tsx`).

   A MONTH'S WORTH, LIKE THE FIGURE ABOVE THE LIST. The rows were the window's totals, so they
   added up to twelve times their own heading.
--------------------------------------------------------------------------- */

export function DayToDay({ view, currency }: { view: MoneyFlowWindow["view"]; currency: string }) {
  const months = Math.max(view.year.months, 1);
  return (
    <Section title="Where day-to-day money goes"
      description={view.year.months > 0 && <>
        <span className="font-semibold text-foreground"><Money n={view.year.variable / months} currency={currency} /></span> a month, on average.
      </>}>
      {view.dayToDay.length
        ? <RankedBars currency={currency}
            rows={view.dayToDay.map((x) => ({ label: x.label, amount: x.amount / months, color: bucketColor("variable") }))} />
        : <p className="text-base text-muted-foreground">No day-to-day spending in these closed months.</p>}
    </Section>
  );
}

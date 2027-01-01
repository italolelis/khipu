import Link from "next/link";
import { Section } from "@/components/ui/section";
import { Money } from "@/components/ui/money";
import { RankedBars } from "@/components/charts/RankedBars";
import { pct } from "@/lib/format";
import { OTHER_COLOR, TONE_TEXT } from "@/components/ui/tone";
import { incomeLinks } from "@/lib/income-links";
import type { IncomeView, IncomeWindow } from "@/lib/income-flow";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   WHERE THE MONEY COMES FROM (khipu-private#420, ADR-0030, #105).

   Income by Income stream, over the window it is handed and no other. The card used to
   carry a switch of its own (year to date, last month, a monthly average) and, under
   it, a chain that subtracted its way to what was left, so the page read three
   windows at once and a reader could not say which one a figure covered. It shows a
   typical month of the window and has no control. What was left over is the page's lead
   figure (`leftOver`, `lib/selectors.ts`), said once.

   ON CASHFLOW'S TREND TAB, not on the Overview it started on (ADR-0048): both read the same
   closed months, and a page that opens on what is left does not need every stream under it.

   RANKED ROWS, THE SAME FORM AS THE DAY-TO-DAY LIST BESIDE IT (ADR-0048). It was a list and,
   next to it, a chart of the same streams month by month, in one of eight colours each;
   the months' income is the height of the columns above.

   NOTHING IS FOLDED. Income that is not a stream is a named row (unsorted, filed
   under a spending Category, not itemised) and says so in the sentence above the
   list; a reader sees what the figure does not know.

   EVERY FIGURE IS A LINK to the Transactions All tab already filtered
   (`lib/income-links.ts`), so any number can be checked against its rows.
--------------------------------------------------------------------------- */

/** What the window says it covers: a typical month of N closed months. */
const spanWords = (w: IncomeWindow) =>
  w.months.length === 1 ? "in one closed month" : `a month, over ${w.months.length} closed months`;

export function IncomeStreams({ view, currency }: { view: IncomeView; currency: string }) {
  const w = view.window;
  const links = "income" in w ? incomeLinks(w) : undefined;
  return (
    <Section title="Where it comes from"
      description={"income" in w && links && <>
        <Link href={links.income} title={linkTitle(w)} data-slot="income-total" className="font-semibold text-foreground hover:underline">
          <Money n={w.income} currency={currency} />
        </Link> {spanWords(w)}.
      </>}>
      {"withheld" in w
        ? <p className="text-base text-muted-foreground">{w.withheld}.</p>
        : <Body w={w} currency={currency} />}
    </Section>
  );
}

/**
 * WHAT A LINK OPENS, when the figure beside it is not the rows themselves. The
 * typical month links to the whole span it is taken over, so the rows that open
 * add up to the span's total and not to the figure; the title says so rather than
 * leave the reader to find out by comparing totals. One month is its own total.
 */
const linkTitle = (w: IncomeWindow): string | undefined =>
  w.months.length > 1
    ? `Opens all ${w.months.length} closed months this typical month is taken over; their total is ${w.months.length} times the figure shown.`
    : undefined;

function Body({ w, currency }: { w: IncomeWindow; currency: string }) {
  const links = incomeLinks(w);
  return (
    <div className="flex flex-col gap-4">
      {w.unsorted > 0.005 && (
        <p data-slot="unsorted-income" className={cn("text-base text-pretty", TONE_TEXT.warn)}>
          <Link href={links.unsorted} title={linkTitle(w)} className="underline underline-offset-4">
            <Money n={w.unsorted} currency={currency} /> of this income is not categorised yet
          </Link>
          {" "}and is not in any stream.
        </p>
      )}
      {w.overItemised > 0.005 && (
        <p data-slot="over-itemised" className="text-base text-pretty text-muted-foreground">
          These add up to <Money n={w.overItemised} currency={currency} /> more than the income,
          typically a refund filed under a spending category.
        </p>
      )}
      <div data-slot="income-streams">
        <RankedBars currency={currency} rows={w.rows.map((r) => ({
          label: r.label, amount: r.amount,
          /* Ink, the colour of money in; grey for what is in no stream. */
          color: r.kind === "stream" ? "var(--foreground)" : OTHER_COLOR,
          /* `share` is a fraction (income-flow.ts) and `pct` takes a percentage. */
          meta: pct(r.share * 100, 0),
          href: r.kind === "unsorted" ? links.unsorted : r.categoryId ? links.stream(r.categoryId) : undefined,
        }))} />
      </div>
    </div>
  );
}

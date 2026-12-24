import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { Section } from "@/components/ui/section";
import { Money } from "@/components/ui/money";
import { IncomeByStream } from "@/components/charts/IncomeByStream";
import { pct } from "@/lib/format";
import { bankDataNote } from "@/lib/pillars";
import { slot, TONE_TEXT } from "@/components/ui/tone";
import { incomeLinks } from "@/lib/income-links";
import type { IncomeView, IncomeWindow } from "@/lib/income-flow";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   WHERE THE MONEY COMES FROM (khipu-private#420, ADR-0030, #105).

   Income by Income stream, over the page's ONE timeframe. The card used to carry
   a switch of its own (year to date, last month, a monthly average) and, under
   it, a chain that subtracted its way to what was left, so the page read three
   windows at once and a reader could not say which one a figure covered. Both
   are removed rather than hidden: the card is handed the window the timeframe
   picker chose, shows a typical month of it, and has no control. What was left
   over is the page's lead figure (`leftOver`, `lib/selectors.ts`), said once.

   NOTHING IS FOLDED. Income that is not a stream is a named row (unsorted, filed
   under a spending Category, not itemised) and says so in the sentence above the
   list; a reader sees what the figure does not know.

   EVERY FIGURE IS A LINK to the Transactions All tab already filtered
   (`lib/income-links.ts`), so any number can be checked against its rows.
--------------------------------------------------------------------------- */

/** What the window says it covers, beside the title: a typical month of N closed months. */
const spanWords = (w: IncomeWindow) =>
  (w.months.length === 1 ? "one closed month" : `a month over ${w.months.length} closed months`)
  + (w.uncovered ? ` · ${bankDataNote(w.uncovered)}` : "");

export function IncomeStreams({ view, currency, pending = false }: {
  view: IncomeView; currency: string;
  /** A newer window is on its way, so this one is dimmed until it lands. */
  pending?: boolean;
}) {
  const w = view.window;
  return (
    <Section title="Where your money comes from"
      /* NOT ON A PHONE: it wrapped the header onto a second row, and the span is
         already said by the timeframe above and by the figures' links. */
      badges={"income" in w && <span className="hidden text-[12px] text-muted-foreground sm:inline">{spanWords(w)}</span>}>
      <div aria-busy={pending || undefined} className={cn("transition-opacity", pending && "opacity-50")}>
        {"withheld" in w
          ? <p className="text-[12.5px] text-muted-foreground">{w.withheld}.</p>
          : <Body w={w} order={view.order} currency={currency} />}
      </div>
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

function Body({ w, order, currency }: { w: IncomeWindow; order: string[]; currency: string }) {
  const links = incomeLinks(w);
  const title = linkTitle(w);
  const colourOf = (key: string, kind: string) =>
    kind === "stream" && order.includes(key) ? slot(order.indexOf(key)) : "var(--muted-foreground)";
  return (
    <div className="flex flex-col gap-3 sm:gap-5">
      <div className="grid gap-3 sm:gap-5 lg:grid-cols-2">
        <div className="flex flex-col gap-3">
          <div>
            <Link href={links.income} title={title} data-slot="income-total" className="text-[28px] font-semibold leading-none hover:underline">
              <Money n={w.income} currency={currency} />
            </Link>
            {" "}<span className="ml-1 text-[12px] text-muted-foreground">a month</span>
          </div>
          {w.unsorted > 0.005 && (
            /* A LINE, NOT A BOXED CALLOUT: a phone has a screen budget, and the
               boxed form cost 65px for what is one sentence about the figure above
               it. The warning tone and the icon stay; the claim is the same. */
            <p data-slot="unsorted-income" className={cn("flex items-start gap-1.5 text-[12.5px]", TONE_TEXT.warn)}>
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>
                <Link href={links.unsorted} title={title} className="underline-offset-2 hover:underline">
                  <Money n={w.unsorted} currency={currency} /> of this income is still unsorted
                </Link>
                {" "}and is not in any stream.
              </span>
            </p>
          )}
          {w.overItemised > 0.005 && (
            <p data-slot="over-itemised" className="text-[12px] text-muted-foreground">
              The streams below add up to <Money n={w.overItemised} currency={currency} /> more than the income,
              typically a refund filed under a spending category.
            </p>
          )}
          <ul data-slot="income-streams" className="flex flex-col gap-1.5">
            {w.rows.map((r) => {
              const inner = (
                <>
                  <span className="size-2 shrink-0 rounded-[2px]" style={{ background: colourOf(r.key, r.kind) }} aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{r.label}</span>
                  {/* `share` is a fraction (income-flow.ts) and `pct` takes a percentage. */}
                  <span className="tnum text-muted-foreground">{pct(r.share * 100, 0)}</span>
                  <span className="tnum w-24 text-right"><Money n={r.amount} currency={currency} /></span>
                </>
              );
              const cls = "flex items-center gap-2 text-[13px]";
              return (
                <li key={r.key} data-kind={r.kind}>
                  {r.kind === "unsorted"
                    ? <Link href={links.unsorted} title={title} className={cn(cls, "hover:underline")}>{inner}</Link>
                    : r.categoryId
                      ? <Link href={links.stream(r.categoryId)} title={title} className={cn(cls, "hover:underline")}>{inner}</Link>
                      : <span className={cls}>{inner}</span>}
                </li>
              );
            })}
          </ul>
        </div>
        <IncomeByStream window={w} order={order} currency={currency} />
      </div>
    </div>
  );
}

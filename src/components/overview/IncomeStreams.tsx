"use client";
import { useId, useState } from "react";
import Link from "next/link";
import { AlertTriangle, CalendarCheck, CalendarDays, Sigma } from "lucide-react";
import { Section } from "@/components/ui/section";
import { Money } from "@/components/ui/money";
import { ViewSwitch, type ViewOption } from "@/components/ui/view-switch";
import { IncomeByStream } from "@/components/charts/IncomeByStream";
import { bucketColor } from "@/lib/buckets";
import { pct, monthLabel } from "@/lib/format";
import { spanOf } from "@/lib/overview-period";
import { bankDataNote } from "@/lib/pillars";
import { slot, TONE_TEXT } from "@/components/ui/tone";
import { incomeLinks } from "@/lib/income-links";
import type { IncomeChoice, IncomeFlows, IncomeWindow } from "@/lib/income-flow";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   WHERE THE MONEY COMES FROM, THEN WHERE IT GOES (khipu-private#420, ADR-0030).

   The Overview leads with income by Income stream, because a reader asks where
   money comes from before where it goes, then a chain that subtracts its way to
   what is left. Both are over the same window, chosen by one switch: year to
   date, last month, or the monthly average of the last twelve closed months.
   The three windows arrive together (`getIncomeFlow`), so the switch is a state
   change here and the URL follows by `replaceState`, as the timeframe does.

   NOTHING IS FOLDED. Income that is not a stream is a named row (unsorted, filed
   under a spending Category, not itemised) and says so in the sentence above the
   list; spending nobody has sorted is its own term of the chain, between
   investing and what is left. A reader sees what the figure does not know.

   EVERY FIGURE IS A LINK to the Transactions All tab already filtered
   (`lib/income-links.ts`), so any number can be checked against its rows.
--------------------------------------------------------------------------- */

const VIEWS: ViewOption<IncomeChoice>[] = [
  { key: "ytd", label: "Year to date", icon: CalendarDays },
  { key: "last", label: "Last month", icon: CalendarCheck },
  { key: "avg", label: "Monthly average", icon: Sigma },
];

const PARAM = "income";

const spanWords = (w: IncomeWindow) =>
  w.choice === "last" ? monthLabel(w.months[0]!)
    : `${w.perMonth ? "a month over " : ""}${w.months.length} closed month${w.months.length === 1 ? "" : "s"}`
      + (w.uncovered ? ` · ${bankDataNote(w.uncovered)}` : "");

export function IncomeStreams({ flows, initial, currency }: { flows: IncomeFlows; initial: IncomeChoice; currency: string }) {
  const [choice, setChoice] = useState<IncomeChoice>(initial);
  const w = flows.windows[choice];
  const pick = (next: IncomeChoice) => {
    setChoice(next);
    /* THE URL CARRIES THE CHOICE, written without navigating: a navigation would
       recompute the whole overview to redraw this one section. */
    const url = new URL(window.location.href);
    if (next === "ytd") url.searchParams.delete(PARAM); else url.searchParams.set(PARAM, next);
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  };

  return (
    <Section title="Where your money comes from"
      /* NOT ON A PHONE: it wrapped the header onto a third row, and the span is
         already said by the switch's own selection and by the figures' links. */
      badges={"income" in w && <span className="hidden text-[12px] text-muted-foreground sm:inline">{spanWords(w)}</span>}
      actions={<ViewSwitch views={VIEWS} value={choice} onChange={pick} label="Income window" />}>
      {"withheld" in w
        ? <p className="text-[12.5px] text-muted-foreground">{w.withheld}.</p>
        : <Body w={w} order={flows.order} currency={currency} />}
    </Section>
  );
}

/**
 * WHAT A LINK OPENS, when the figure beside it is not the rows themselves. The
 * monthly average links to the whole span it is taken over, so the rows that open
 * add up to the span's total and not to the average; the title says so rather
 * than leave the reader to find out by comparing totals.
 */
const linkTitle = (w: IncomeWindow): string | undefined =>
  w.perMonth
    ? `Opens all ${w.months.length} closed months this monthly average is taken over; their total is ${w.months.length} times the figure shown.`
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
            <Link href={links.income} title={title} data-slot="income-total" className="tnum text-[28px] font-semibold leading-none hover:underline">
              <Money n={w.income} currency={currency} />
            </Link>
            {/* THE WINDOW ON THE TOTAL: this section's switch is not the page's timeframe, so two
                totals labelled alike disagreed with nothing to say why. */}
            {" "}<span className="ml-1 text-[12px] text-muted-foreground">{w.perMonth ? "a month" : "in total"} · {spanOf(w.months)}</span>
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
      <Chain w={w} currency={currency} />
    </div>
  );
}

/** One term of the chain, as a link to its transactions. */
function Term({ label, n, href, colour, currency, op, title }: {
  label: string; n: number; href?: string; colour: string; currency: string; op?: string; title?: string;
}) {
  const body = (
    <>
      <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <span className="size-2 rounded-[2px]" style={{ background: colour }} aria-hidden />{label}
      </span>
      <span className="tnum text-[16px] font-semibold"><Money n={n} currency={currency} /></span>
    </>
  );
  return (
    <li data-slot="chain-term" data-op={op} className="flex min-w-[96px] flex-1 items-start gap-2">
      {op && <span aria-hidden className="mt-4 text-[14px] text-muted-foreground">{op}</span>}
      {href
        ? <Link href={href} title={title} className="flex flex-col gap-0.5 hover:underline">{body}</Link>
        : <span className="flex flex-col gap-0.5">{body}</span>}
    </li>
  );
}

function Chain({ w, currency }: { w: IncomeWindow; currency: string }) {
  const links = incomeLinks(w);
  const title = linkTitle(w);
  const c = w.chain;
  const toggle = useId();
  return (
    <div>
      {/* ON A PHONE THE CHAIN IS ONE LINE UNTIL ASKED FOR, and the line carries the
          figure it ends in. The Overview has a screen budget (the phone ceiling in
          `tests/smoke.spec.ts`), the chain is two rows of terms, and "left over" is
          the one a reader came for. A CSS-only toggle, not a second copy of the
          chain and not state: a hidden checkbox `peer`, so server markup and the
          first paint are the same, there is no flash on a wide screen, and every
          term is still in the DOM once. From `sm` up the checkbox and its label do
          not exist and the chain is always drawn. */}
      <input id={toggle} type="checkbox" className="peer sr-only sm:hidden" aria-label="Show how income becomes what is left" />
      <label htmlFor={toggle} data-slot="chain-toggle"
        className="flex cursor-pointer items-baseline justify-between gap-3 text-[12px] text-muted-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring sm:hidden">
        <span>Income to what is left</span>
        <span className={cn("tnum text-[14px] font-semibold text-foreground", c.leftOver < 0 && TONE_TEXT.neg)}>
          <Money n={c.leftOver} currency={currency} /> left over
        </span>
      </label>
      <p className="mb-2 hidden text-[12px] text-muted-foreground sm:block">
        From income to what is left{w.perMonth ? ", a month" : ""}, {spanOf(w.months)}; unsorted spending is its own term.
      </p>
      <ol data-slot="cash-flow-chain" className="mt-2 hidden flex-wrap items-start gap-x-3 gap-y-3 peer-checked:flex sm:mt-0 sm:flex">
        <Term label="Income" n={c.income} href={links.income} title={title} colour="var(--foreground)" currency={currency} />
        <Term op="−" label="Committed" n={c.committed} href={links.committed} title={title} colour={bucketColor("fixed")} currency={currency} />
        <Term op="−" label="Discretionary" n={c.discretionary} href={links.discretionary} title={title} colour={bucketColor("variable")} currency={currency} />
        <Term op="−" label="Invested" n={c.invested} href={links.invested} title={title} colour={bucketColor("invest")} currency={currency} />
        <Term op="−" label="Not yet sorted" n={c.uncategorised} href={links.uncategorised} title={title} colour="var(--muted-foreground)" currency={currency} />
        {/* LEFT OVER HAS NO LINK, ON PURPOSE. It is income less four kinds of
            outflow, a difference of two sets of rows, and the All tab filters one set
            (a direction, a Category or a Bucket) at a time: no filter lists the rows
            that make it. Its four terms beside it are each linked. */}
        <li data-slot="chain-term" data-op="=" className="flex min-w-[96px] flex-1 items-start gap-2">
          <span aria-hidden className="mt-4 text-[14px] text-muted-foreground">=</span>
          <span className="flex flex-col gap-0.5">
            <span className="text-[11px] text-muted-foreground">Left over</span>
            <span className={cn("tnum text-[16px] font-semibold", c.leftOver < 0 && TONE_TEXT.neg)}>
              <Money n={c.leftOver} currency={currency} />
            </span>
          </span>
        </li>
      </ol>
    </div>
  );
}

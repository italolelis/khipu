"use client";
import type { ReactNode } from "react";

import { Cords, type Cord } from "@/components/charts/Cords";
import { Hero } from "@/components/ui/hero";
import { Money, WithAmounts } from "@/components/ui/money";
import { TONE_TEXT } from "@/components/ui/tone";
import { LEFT_OVER, bucketMeta } from "@/lib/buckets";
import { monthLabel, pct } from "@/lib/format";
import { netSalesNote } from "@/lib/net-sales";
import { ownTransfersNote } from "@/lib/own-transfers";
import type { YearTotals } from "@/lib/baseline";
import { incomeLinks, spanOfMonths } from "@/lib/income-links";
import { asPrinted, moneyFlow, type MoneyFlow as Flow } from "@/lib/pillars";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   The overview's lead figure, and the picture of how it was reached:

     Left over  =  Money in  −  Fixed  −  Day-to-day  −  Invested

   LEFT OVER LEADS (#105, ADR-0039): the page opens on the money that was given no job.
   The figure is `leftOver` (`lib/selectors.ts`), the one function the Cashflow reads
   too, reached through `moneyFlow` (`lib/pillars.ts`) with the lines it judges each
   part against.

   THE SUBTRACTION IS DRAWN, NOT TILED (ADR-0048). It was a row of three tiles, Money in,
   Spent and Invested, and the reader did the sum. As cords off one trunk (`charts/Cords`)
   the parts are lengths of one whole, Spent comes apart into the half that was decided
   before the month began and the half that was not, and what is left over is the last
   cord. The four add up to Money in to the unit, because `asPrinted` rounds them so.

   OVER THE WINDOW THE READER PICKS, a typical month of it. The timeframe is in the
   greeting above; the score beside the figure does not follow it.

   EACH CORD IS A WAY IN, not only a figure: it opens the Transactions tab filtered to
   the window and to its Bucket, so the amount can be checked against its rows. Left over
   has no link, because it is a difference between sets of rows and the tab filters one
   set at a time.
--------------------------------------------------------------------------- */

/* WHAT EACH NOTE SAYS. Its share of income, always, so the four read as one whole. A
   line missed is said as MONEY A MONTH, because that is what a reader can act on:
   "€120 a month over 30%" is a sum to cut, where "33%, over 30%" was a figure to
   interpret. A line kept is not mentioned: "within" on every cord would be words that
   say nothing. */

/**
 * A line missed, in money a month, SAID in words because colour alone is not an
 * accessible signal (docs/concepts/design.md § Typography and colour).
 */
function Gap({ amount, side, line, c }: { amount: number; side: "over" | "short of"; line: number; c: string }) {
  /* Past the line by less than a unit of currency, "€0 a month over" would read
     as a contradiction, so the sum gives way to "just" rather than rounding into one. */
  const by = Math.round(amount) >= 1 ? <><Money n={amount} currency={c} /> a month</> : "just";
  return <span className={cn("tnum", TONE_TEXT.warn)}>{by} {side} {pct(line, 0)}</span>;
}

type Span = { year: YearTotals } | { withheld: string };

const flowOf = (span: Span, investTarget: number): Flow =>
  "withheld" in span ? { kind: "withheld", reason: span.withheld } : moneyFlow(span.year, investTarget);

/**
 * THE LEAD FIGURE: Left over, a typical month of the window, as the page's `hero`.
 *
 * A `Hero`, so it is the page's `h1` and its figure is the first `hero-value` on
 * the route. A window with nothing to measure is the same hero with its reason
 * (`withheld`), never a zero: nothing was left over of nothing, and a reader
 * cannot tell that from a month that broke even.
 *
 * `over` is the window's months in words ("May–Jul 2026"), which the note names so
 * the figure says what it is a typical month OF; a custom range and a preset read
 * alike. `pending`: a newer window is on its way, so this is dimmed.
 */
export function leftOverHero(
  span: Span, investTarget: number, c: string,
  { over, pending = false }: { over?: string; pending?: boolean } = {},
): ReactNode {
  const f = flowOf(span, investTarget);
  if (f.kind === "withheld") return <Hero label="Left over in a typical month" withheld={f.reason} />;
  const shown = asPrinted(f);
  const one = f.months === 1 && "year" in span ? span.year.ids[0] : undefined;
  const income = <Money n={shown.income} currency={c} />;
  const came = one ? "came in" : <>comes in{over && <>, {over}</>}</>;
  return (
    <div aria-busy={pending || undefined} className={cn("transition-opacity", pending && "opacity-50")}>
      <Hero label={one ? `Left over in ${monthLabel(one)}` : "Left over in a typical month"}
        value={<Money n={shown.left} currency={c} />}
        note={shown.left < 0
          ? <>More went out than the {income} that {came}.</>
          : <><span className="tnum">{pct(shown.leftShare, 0)}</span> of the {income} that {came}. It was neither spent nor invested.</>} />
    </div>
  );
}

/** Where a typical month of the window went, as cords. Null when there is nothing to measure: the hero says why. */
export function MoneyFlowCords({ span, investTarget, currency: c, pending = false }: {
  span: Span; investTarget: number; currency: string;
  /** A newer window is on its way, so this one is dimmed. */
  pending?: boolean;
}) {
  const f = flowOf(span, investTarget);
  if (f.kind === "withheld") return null;
  const shown = asPrinted(f);
  const window = spanOfMonths("year" in span ? span.year.ids : []);
  const links = window ? incomeLinks(window) : undefined;
  const share = (n: number) => <span className="tnum">{pct(n, 0)}</span>;
  const bucket = (key: "fixed" | "variable" | "invest") => {
    const { color, knot } = bucketMeta(key);
    return { key, color, knot };
  };

  const cords: Cord[] = [
    {
      ...bucket("fixed"), label: "Fixed costs", amount: shown.fixed, href: links?.committed,
      note: f.fixed.within ? <>{share(shown.fixedShare)} of income</>
        : <>{share(shown.fixedShare)}, <Gap amount={f.fixed.over} side="over" line={f.fixed.limit} c={c} /></>,
    },
    {
      ...bucket("variable"), label: "Day-to-day", amount: shown.dayToDay, href: links?.discretionary,
      note: f.dayToDay.within ? <>{share(shown.dayToDayShare)} of income</>
        : <>{share(shown.dayToDayShare)}, <Gap amount={f.dayToDay.over} side="over" line={f.dayToDay.limit} c={c} /></>,
    },
    {
      ...bucket("invest"), label: "Invested", amount: shown.invested, href: links?.invested,
      note: f.invested.withheld
        /* ABOVE 100% THERE IS NO SHARE TO PRINT (ADR-0028); the reason stands where it was. */
        ? f.invested.withheld
        : f.invested.met ? <>{share(shown.investedShare)}, target {pct(f.invested.target, 0)} met</>
          : <>{share(shown.investedShare)}, <Gap amount={f.invested.short} side="short of" line={f.invested.target} c={c} /></>,
    },
    {
      key: "left", label: LEFT_OVER.label, amount: shown.left, color: LEFT_OVER.color, knot: LEFT_OVER.knot,
      note: <>{share(shown.leftShare)} given no job</>,
    },
  ];

  return (
    <div aria-busy={pending || undefined} className={cn("flex flex-col gap-4 transition-opacity", pending && "opacity-50")}>
      <Cords moneyIn={shown.income} cords={cords} currency={c} inHref={links?.income} />
      <FlowNotes flow={f} currency={c} />
    </div>
  );
}

/** What the window holds that none of the cords do, when it holds any of it. */
function FlowNotes({ flow: f, currency: c }: { flow: Extract<Flow, { kind: "known" }>; currency: string }) {
  if (!f.netSales && !f.ownTransfers && !f.ownGapMonths) return null;
  return (
    <p data-slot="flow-notes" className="max-w-[72ch] text-base text-pretty text-muted-foreground">
      {f.netSales ? <><WithAmounts text={netSalesNote(f.netSales, c)} /> </> : null}
      {f.ownTransfers ? <><WithAmounts text={ownTransfersNote(f.ownTransfers)} /> </> : null}
      {f.ownGapMonths
        ? <>{f.ownGapMonths === 1 ? "One month is" : `${f.ownGapMonths} months are`} left out of these figures for it.</>
        : null}
    </p>
  );
}

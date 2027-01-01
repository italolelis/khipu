"use client";

import { DayToDay } from "@/components/cashflow/DayToDay";
import { IncomeStreams } from "@/components/cashflow/IncomeStreams";
import { MonthColumns } from "@/components/charts/MonthColumns";
import { leftOverHero } from "@/components/overview/MoneyFlow";
import { Money, WithAmounts } from "@/components/ui/money";
import { Page } from "@/components/ui/page";
import { Callout } from "@/components/ui/section";
import { Stat } from "@/components/ui/stat";
import { bucketColor } from "@/lib/buckets";
import { pct } from "@/lib/format";
import { netSalesNote } from "@/lib/net-sales";
import { ownTransfersNote } from "@/lib/own-transfers";
import { asPrinted, windowFlow } from "@/lib/pillars";
import type { CashflowTrend as Trend } from "@/services/cashflow";

/* ---------------------------------------------------------------------------
   CASHFLOW'S TREND TAB (ADR-0038, #106): the closed months in a row.

   A CLIENT FILE BECAUSE IT HANDS THE CHART A FUNCTION, which month a column opens, and a
   function cannot cross from a server component.

   ITS FIGURE IS THE WINDOW'S TYPICAL MONTH, and not the newest month's. The Month tab
   answers "what happened in November"; this one answers "what is a month here, and which
   way is it moving", so it leads with what a month leaves over, averaged over the same
   twelve closed months the overview's tiles and the health score read (`getCashflow`'s
   trend reading, `moneyFlow` for the arithmetic). Same functions, so the two pages cannot
   put two different "left over" figures on one household.

   NO TIMEFRAME PICKER HERE. The overview owns the window (one picker, every look-back card
   follows it); a second picker on a tab of Cashflow would be a second implementation of
   a control the redesign is removing duplicates of. CLOSED MONTHS ONLY: a month still running
   is not drawn. THE WINDOW IS THE SCORE'S OWN TWELVE, which never names months that ended without
   closing (that is a calendar window's `open`, and the Overview's picker is where one is chosen), so
   the span in the label is what says which months these are.
--------------------------------------------------------------------------- */

export function CashflowTrend({ currency, trend }: { currency: string; trend: Trend }) {
  const { resolved, year, flow, dayToDay, income, investTarget } = trend;
  const span = "withheld" in resolved ? resolved : { year };
  const f = windowFlow(resolved, year, investTarget);
  /* THE HERO IS THE OVERVIEW'S (`leftOverHero`), NOT A SECOND ONE. This tab rebuilt it inline,
     with its own label and a note that spelled out the three terms the stat row says anyway, so
     the two pages could have printed different words for one figure (#113 review). */
  const hero = leftOverHero(span, investTarget, currency, { over: "span" in resolved ? resolved.span : undefined });
  /* THE MONTHS ARE THE FIGURE'S OWN PICTURE, and each opens its month: this tab says which
     way a month here is moving, and the Month tab is where one of them is read. ONE MONTH IS NOT A
     TREND: its figures are the tiles, and one column across the page says nothing they do not. */
  const months = flow.length > 1
    ? <MonthColumns months={flow} currency={currency} height={280} hrefOf={(m) => `/cashflow?month=${m}`} />
    : undefined;
  if (f.kind === "withheld") {
    return <Page hero={hero} figure={months} />;
  }
  const shown = asPrinted(f);

  return (
    <Page
      hero={hero}
      notices={(f.netSales || f.ownTransfers) && (
        <>
          {/* PLAIN TEXT WITH AMOUNTS IN IT, so `WithAmounts` marks them for privacy mode. */}
          {f.netSales ? <Callout variant="info"><WithAmounts text={netSalesNote(f.netSales, currency)} /></Callout> : null}
          {f.ownTransfers ? (
            <Callout variant="info">
              <WithAmounts
                text={`${ownTransfersNote(f.ownTransfers)}${f.ownGapMonths
                  ? ` ${f.ownGapMonths === 1 ? "One month is" : `${f.ownGapMonths} months are`} left out of these figures for it.`
                  : ""}`}
              />
            </Callout>
          ) : null}
        </>
      )}
      stats={(
        <>
          <Stat label="Money in" accent="var(--foreground)"
            value={<Money n={shown.income} currency={currency} />} note="a month" />
          <Stat label="Spent" accent={bucketColor("variable")}
            value={<Money n={shown.spent} currency={currency} />}
            note={<><span className="tnum">{pct(shown.spentShare, 0)}</span> of income</>} />
          <Stat label="Invested" accent={bucketColor("invest")}
            {...(f.invested.withheld
              ? { withheld: f.invested.withheld }
              : {
                value: <Money n={shown.invested} currency={currency} />,
                note: <>
                  <span className="tnum">{pct(shown.investedShare, 0)}</span> of income ·{" "}
                  {f.invested.met ? `target ${pct(f.invested.target, 0)} met` : `target ${pct(f.invested.target, 0)} not met`}
                </>,
              })} />
        </>
      )}
      figure={months}
    >
      {/* THE TWO LISTS BEHIND THE FIGURE, over its own months: what came in, by stream, and what
          the day-to-day part went on. */}
      <div className="grid items-start gap-x-16 gap-y-10 sm:gap-y-16 lg:grid-cols-2">
        <IncomeStreams view={income} currency={currency} />
        <DayToDay view={{ year, flow, dayToDay }} currency={currency} />
      </div>
    </Page>
  );
}

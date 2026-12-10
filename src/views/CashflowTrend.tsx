"use client";
import { PiggyBank, ShoppingBag, Wallet } from "lucide-react";
import { MonthlyFlow, INCOME_COLOR } from "@/components/charts/MonthlyFlow";
import { leftOverHero } from "@/components/overview/MoneyFlow";
import { Money, WithAmounts } from "@/components/ui/money";
import { Page } from "@/components/ui/page";
import { Callout, Section } from "@/components/ui/section";
import { Stat } from "@/components/ui/stat";
import { bucketColor } from "@/lib/buckets";
import { pct } from "@/lib/format";
import { netSalesNote } from "@/lib/net-sales";
import { ownTransfersNote } from "@/lib/own-transfers";
import { asPrinted, moneyFlow, type MoneyFlow } from "@/lib/pillars";
import type { CashflowTrend as Trend } from "@/services/cashflow";

/* ---------------------------------------------------------------------------
   CASHFLOW'S TREND TAB (ADR-0038, #106): the closed months in a row.

   A CLIENT FILE ONLY BECAUSE IT READS `INCOME_COLOR` out of the chart module, which is one: a
   constant imported from a "use client" module into a server one is a reference to it, not the
   value.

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
  const { resolved, year, flow, investTarget } = trend;
  /* A WINDOW WITH NO CLOSED MONTH SAYS ITS OWN REASON ("no month has closed yet"), which is more
     use than the flow's generic one; otherwise the flow is judged by `moneyFlow`. */
  const span = "withheld" in resolved ? resolved : { year };
  const f: MoneyFlow = "withheld" in resolved
    ? { kind: "withheld", reason: resolved.withheld }
    : moneyFlow(year, investTarget);
  /* THE HERO IS THE OVERVIEW'S (`leftOverHero`), NOT A SECOND ONE. This tab rebuilt it inline,
     with its own label and a note that spelled out the three terms the stat row says anyway, so
     the two pages could have printed different words for one figure (#113 review). */
  const hero = leftOverHero(span, investTarget, currency, { over: "span" in resolved ? resolved.span : undefined });
  const months = (
    <Section title="Month by month" description="Income against what went out, closed months only.">
      <MonthlyFlow months={flow} currency={currency} />
    </Section>
  );
  if (f.kind === "withheld") {
    return <Page hero={hero}>{months}</Page>;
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
          <Stat label="Money in" icon={Wallet} accent={INCOME_COLOR}
            value={<Money n={shown.income} currency={currency} />} note="a month" />
          <Stat label="Spent" icon={ShoppingBag} accent={bucketColor("variable")}
            value={<Money n={shown.spent} currency={currency} />}
            note={<><span className="tnum">{pct(shown.spentShare, 0)}</span> of income</>} />
          <Stat label="Invested" icon={PiggyBank} accent={bucketColor("invest")}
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
    >
      {months}
    </Page>
  );
}

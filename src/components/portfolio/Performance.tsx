"use client";
import { useMemo, useState, type ReactNode } from "react";
import { Callout, Section } from "@/components/ui/section";
import { Stat } from "@/components/ui/stat";
import { Stamp } from "@/components/ui/stamp";
import { coverageOfPoints } from "@/lib/coverage";
import { StatRow } from "@/components/ui/page";
import { SERIES_COLOR, TONE_TEXT } from "@/components/ui/tone";
import { ViewSwitch } from "@/components/ui/view-switch";
import { TimeSeries, type Series } from "@/components/charts/TimeSeries";
import { formatDate, money, pct } from "@/lib/format";
import { thin } from "@/lib/value-curve";
import { cn } from "@/lib/utils";
import { Money } from "@/components/ui/money";
import { Dt } from "@/components/ui/date-text";
import { useDateFormat } from "@/components/ui/date-format";
import type { Performance as Perf, RiskFigures } from "@/lib/performance";
import { returnsWindow, type ReturnsKey } from "@/lib/returns-window";
import { RANGE_KEYS } from "@/lib/time-range";
import { rangeViews } from "./time-range-options";

/** The shared four plus Returns' own All, which is not a window and so has no shared key. */
const VIEWS = [
  ...rangeViews(RANGE_KEYS),
  { key: "all" as const, label: "All" },
];

/**
 * What the curve leaves out, for the page's notices slot. ONE callout, not one per warning:
 * every warning says the same thing in a different way, that this curve does not cover
 * everything, and stacking them made two full-width banners saying overlapping things. A
 * reader who skips the first will skip the second.
 */
export function performanceNotice(p: Perf): ReactNode {
  return p.warnings.length > 0 && (
    <Callout variant="warn">
      <p className="font-medium">What this curve leaves out</p>
      <ul className="mt-1 flex list-disc flex-col gap-1 pl-4">
        {p.warnings.map((w, i) => <li key={i}>{w}</li>)}
      </ul>
    </Callout>
  );
}

/** The three figures of the whole record, for the page's stats slot. */
export function performanceStats(p: Perf, currency: string): ReactNode {
  return (
    <>
      {/* A TRADE WITH NO RATE (khipu-private#162) withholds every figure built on what was
          paid in, with the reason the performance pass gave. */}
      {p.tradesWithheld
        ? <Stat label="Time-weighted return" withheld={p.tradesWithheld} />
        : <Stat
            label="Time-weighted return" value={pct(p.twr)}
            tone={p.twr >= 0 ? "pos" : "neg"}
            note={p.twrAnnualised !== undefined
              ? `since inception · ${pct(p.twrAnnualised)} a year`
              : "since inception · under a year"}
          />}
      {/* THE TILE THIS TICKET EXISTS FOR. It printed "—" with the caption
          "annualised, counts when you paid in" — a description of the figure
          that was not there, which reads as a broken tile rather than as a
          missing input. The condition comes from the solver, because only it
          knows which of three things happened. */}
      {p.tradesWithheld
        ? <Stat label="Your return (money-weighted)" withheld={p.tradesWithheld} />
        : "rate" in p.mwr
        ? <Stat
            label="Your return (money-weighted)"
            value={pct(p.mwr.rate)}
            tone={p.mwr.rate >= 0 ? "pos" : "neg"}
            note="annualised, counts when you paid in"
          />
        : <Stat label="Your return (money-weighted)" withheld={p.mwr.withheld} />}
      {p.tradesWithheld
        ? <Stat label="Gain" withheld={p.tradesWithheld} />
        : <Stat
            label="Gain" value={<Money n={p.absoluteGain} currency={currency} />}
            tone={p.absoluteGain >= 0 ? "pos" : "neg"}
            note={<>on <Money n={p.totalInvested} currency={currency} /> paid in</>}
          />}
    </>
  );
}

export function Performance({ p, currency }: { p: Perf; currency: string }) {
  const df = useDateFormat();
  const [range, setRange] = useState<ReturnsKey>("all");

  const win = useMemo(
    () => returnsWindow(p.points, p.benchmark, range, new Date()),
    [p.points, p.benchmark, range],
  );

  /* A TRADE WITH NO RATE (khipu-private#162) leaves its money out of the walk and its
     quantity in. Each point's VALUE is still right — shares held times a price —
     so the value line stays; the invested line, the growth index rebased from
     the broken return index and the window return and benchmark badge built on
     them are not drawn, and the reason stands where they would have been. */
  const broken = p.tradesWithheld;

  const valueSeries: Series[] = [
    {
      key: "value", label: "Worth", color: SERIES_COLOR.portfolio,
      points: thin(win.points).map((x) => ({ date: x.date, value: x.value })),
    },
  ];
  if (!broken) {
    valueSeries.push({
      key: "invested", label: "Paid in", color: SERIES_COLOR.reference,
      points: thin(win.points).map((x) => ({ date: x.date, value: x.invested })),
    });
  }

  // The index is rebased to the START OF THE VISIBLE WINDOW, not to inception.
  // A one-year view showing a line that begins at 340 is answering a question
  // nobody asked.
  const growthSeries: Series[] = [{
    key: "twr", label: "Your investments", color: SERIES_COLOR.portfolio,
    points: thin(win.growth),
  }];
  if (!broken && win.benchmark) {
    growthSeries.push({
      key: "bench", label: p.benchmark!.label, color: SERIES_COLOR.reference,
      points: thin(win.benchmark),
    });
  }

  return (
    <div className="flex flex-col gap-10 sm:gap-16">
      <Section
        title={broken ? "Portfolio value" : "Value and money paid in"}
        description={<>{broken ? "" : "The space between the two lines is the gain. "}Rebuilt from your
          trades: each day values the shares you held <em>that day</em>, not today&apos;s.</>}
        actions={<ViewSwitch label="Chart range" views={VIEWS} value={range} onChange={setRange} />}
      >
        {win.tooLittle
          ? <TooLittle scope={win.scope} />
          : <TimeSeries series={valueSeries} gap format={(n) => money(n, currency)} />}
        {/* WHAT THE CURVE WAS BUILT FROM, whether or not anything was missing. The
            warnings callout above still names the accounts it cannot rebuild; this
            is the constant case, so a clean curve says it is clean rather than
            saying nothing. Built from `p.points` — the same array the line is
            drawn from, so the stamp cannot describe a different series. */}
        <Stamp covers="days" {...coverageOfPoints(p.points)} />
      </Section>

      {broken
        ? <Callout variant="warn">{broken}</Callout>
        : (
          <Section
            /* THE COMPARISON IS THE HEADING, WITH ITS WINDOW. It was a badge beside "Growth,
               rebased to 100". Both sides are computed over the visible range, so "ahead by
               14.2%" means something different over a week than over the whole history, and
               it sits below tiles that are all since inception. */
            title={win.benchTwr === undefined ? "Growth, starting at 100"
              : `${win.twr >= win.benchTwr ? "Ahead of" : "Behind"} ${p.benchmark!.label} by `
                + `${pct(Math.abs(win.twr - win.benchTwr))} over ${win.scope}`}
            description={win.benchmark
              ? "Both start at 100. Money you added neither helps nor hurts here, so this compares "
                + "the investments themselves. The benchmark has its dividends reinvested."
              : "Money you added neither helps nor hurts here, so this is the investments themselves."}
          >
            {win.tooLittle
              ? <TooLittle scope={win.scope} />
              : <TimeSeries series={growthSeries} format={(n) => n.toFixed(0)} baseline={100} />}
          </Section>
        )}

      {/* RISK HAS ITS OWN HEADING, BECAUSE IT HAS ITS OWN WINDOW. These sat in the chart's
          card with a paragraph saying the range above does not move them; a heading that
          says "since your first trade" needs no paragraph. */}
      <Section title="How rough the ride was"
        description="Since your first trade, whatever range the charts show. Each comparison names the days both series cover.">
        <StatRow>
          {/* Both are measured on the return index, which a refused trade breaks. */}
          {p.tradesWithheld
            ? <Stat label="Max drawdown" withheld={p.tradesWithheld} />
            : <Stat
                label="Max drawdown" value={pct(p.maxDrawdown)} tone="warn"
                note={p.maxDrawdownFrom
                  ? `${formatDate(p.maxDrawdownFrom, df)} → ${formatDate(p.maxDrawdownTo, df)}`
                  : "peak to trough"}
              >
                <Versus p={p} pick={(f) => pct(f.maxDrawdown)} />
              </Stat>}
          {p.tradesWithheld
            ? <Stat label="Volatility" withheld={p.tradesWithheld} />
            : <Stat label="Volatility" value={pct(p.volatility, 1)} note="annualised, from daily moves">
                <Versus p={p} pick={(f) => pct(f.volatility, 1)} />
              </Stat>}
          <Stat
            label="Dividends received" value={<Money n={p.dividendsReceived} currency={currency} />}
            note="included in the gain above"
          />
        </StatRow>
        {p.worstDay && p.bestDay && (
          <p className="text-base text-muted-foreground">
            Worst day <span className={cn("font-medium tnum", TONE_TEXT.neg)}>{pct(p.worstDay.pct)}</span> on{" "}
            <Dt iso={p.worstDay.date} />, best day{" "}
            <span className={cn("font-medium tnum", TONE_TEXT.pos)}>{pct(p.bestDay.pct)}</span> on <Dt iso={p.bestDay.date} />.
          </p>
        )}
      </Section>
    </div>
  );
}

/* ---------------------------------------------------------------------------
   The benchmark's own figure, beside yours.

   A VOLATILITY FIGURE ON ITS OWN IS NOT A FACT A READER CAN USE. It became one
   the moment there was something beside it. Found in testing on a real
   portfolio: more volatile than its benchmark AND less deeply fallen — a
   genuinely different story from either number alone, and one neither tile
   could tell before.

   THE WINDOW IS PRINTED IN EVERY TILE, AND THAT REPETITION IS DELIBERATE. Both
   figures here come from `compareRisk`, over the days the two series share —
   never from the tile's own headline, which covers the portfolio's whole
   history on the portfolio's own day set. On a benchmark that starts where the
   portfolio does the two windows nearly coincide and the pair agrees with the
   headline to a decimal — which is exactly what makes it dangerous. A benchmark
   with a later start pulls them apart without changing a single label, so each
   tile states its own scope rather than borrowing the caption's.

   YOUR figure is repeated inside the comparison for the same reason. Printing
   only the benchmark's would invite the reader to compare it against the big
   number above, which is measured over a different set of days — the exact
   mistake this ticket exists to prevent, reintroduced by the layout.
--------------------------------------------------------------------------- */
function Versus({ p, pick }: { p: Perf; pick: (f: RiskFigures) => string }) {
  const df = useDateFormat();
  if (!p.risk) {
    /* NOTHING TO COMPARE IS A SENTENCE, not an empty space. Three benchmark
       candidates are configured and one has no prices at all, so "no
       comparison" is a state a real reader reaches — and an absent line reads
       as a feature that failed rather than as a gap in the data. */
    return (
      <p className="mt-1.5 border-t border-border/60 pt-1.5 text-sm text-muted-foreground">
        {p.benchmark
          ? `Too little overlap with ${p.benchmark.label} to compare risk.`
          : "No benchmark resolved, so there is nothing to compare this against."}
      </p>
    );
  }

  const { risk } = p;
  return (
    <p className="mt-1.5 border-t border-border/60 pt-1.5 text-sm text-muted-foreground"
      title={`Both figures measured over the ${risk.days.toLocaleString()} days `
        + `${formatDate(risk.from, df)} to ${formatDate(risk.to, df)} that the portfolio and `
        + `${p.benchmark!.label} both cover. `
        + "Computed over two different day sets, this comparison would be meaningless."}>
      <span className="tnum">{risk.days.toLocaleString()}</span> shared days —{" "}
      you <span className="font-semibold tnum text-foreground">{pick(risk.portfolio)}</span>,{" "}
      {p.benchmark!.label} <span className="font-semibold tnum text-foreground">
        {pick(risk.benchmark)}
      </span>
    </p>
  );
}

/* A short window with under two days in it says so. Drawing the whole history
   under a Day label, which this used to do, answered a question nobody asked. */
function TooLittle({ scope }: { scope: string }) {
  return (
    <p className="py-10 text-center text-base text-muted-foreground">
      Not enough days of history yet to draw {scope}. Pick a longer range.
    </p>
  );
}

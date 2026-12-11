"use client";
import { useMemo, useState } from "react";
import { Callout } from "@/components/ui/section";
import { History, TrendingDown } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Stat } from "@/components/ui/stat";
import { Stamp } from "@/components/ui/stamp";
import { coverageOfPoints } from "@/lib/coverage";
import { StatRow } from "@/components/ui/page";
import { SERIES_COLOR } from "@/components/ui/tone";
import { ViewSwitch } from "@/components/ui/view-switch";
import { TimeSeries, type Series } from "@/components/charts/TimeSeries";
import { formatDate, moneyCompact, pct } from "@/lib/format";
import { Money } from "@/components/ui/money";
import { Dt } from "@/components/ui/date-text";
import { useDateFormat } from "@/components/ui/date-format";
import type { Performance as Perf, RiskFigures } from "@/lib/performance";
import { returnsWindow, type ReturnsKey } from "@/lib/returns-window";
import { RANGE_KEYS } from "@/lib/time-range";
import { rangeViews } from "./time-range-options";

/**
 * Slots are fixed, never cycled: the portfolio is always chart-1, the
 * benchmark always chart-4. Changing the range must not repaint a series.
 */
const PORTFOLIO = SERIES_COLOR.portfolio;
const BENCHMARK = SERIES_COLOR.benchmark;
const INVESTED = SERIES_COLOR.invested;

/** The shared four plus Returns' own All, which is not a window and so has no shared key. */
const VIEWS = [
  ...rangeViews(RANGE_KEYS),
  { key: "all" as const, label: "All", icon: History },
];

export function Performance({ p, currency }: { p: Perf; currency: string }) {
  const df = useDateFormat();
  const [range, setRange] = useState<ReturnsKey>("all");

  const win = useMemo(
    () => returnsWindow(p.points, p.benchmark, range, new Date()),
    [p.points, p.benchmark, range],
  );

  // Downsample for rendering only. Seven years of daily points is ~2,500 path
  // segments per series, far beyond what a 700px-wide chart can show.
  const thin = <T,>(xs: T[], target = 400) => {
    const step = Math.max(1, Math.floor(xs.length / target));
    const out = xs.filter((_, i) => i % step === 0);
    if (xs.length && out.at(-1) !== xs.at(-1)) out.push(xs.at(-1)!);
    return out;
  };

  /* A TRADE WITH NO RATE (khipu-private#162) leaves its money out of the walk and its
     quantity in. Each point's VALUE is still right — shares held times a price —
     so the value line stays; the invested line, the growth index rebased from
     the broken return index and the window return and benchmark badge built on
     them are not drawn, and the reason stands where they would have been. */
  const broken = p.tradesWithheld;

  const valueSeries: Series[] = [
    {
      key: "value", label: "Portfolio value", color: PORTFOLIO, area: true,
      points: thin(win.points).map((x) => ({ date: x.date, value: x.value })),
    },
  ];
  if (!broken) {
    valueSeries.push({
      key: "invested", label: "Money paid in", color: INVESTED, dashed: true,
      points: thin(win.points).map((x) => ({ date: x.date, value: x.invested })),
    });
  }

  // The index is rebased to the START OF THE VISIBLE WINDOW, not to inception.
  // A one-year view showing a line that begins at 340 is answering a question
  // nobody asked.
  const growthSeries: Series[] = [{
    key: "twr", label: "Portfolio (time-weighted)", color: PORTFOLIO,
    points: thin(win.growth),
  }];
  if (!broken && win.benchmark) {
    growthSeries.push({
      key: "bench", label: p.benchmark!.label, color: BENCHMARK,
      points: thin(win.benchmark),
    });
  }

  return (
    <div className="flex flex-col gap-5">
      {/* ONE callout, not one per warning.
          Every warning here says the same thing in a different way — this
          curve does not cover everything — and stacking them made two
          full-width amber banners saying overlapping things, which the
          roadmap's visual pass flagged and nobody fixed. A reader who skips
          the first will skip the second. */}
      {p.warnings.length > 0 && (
        <Callout variant="warn">
          <p className="font-medium">What this curve leaves out</p>
          <ul className="mt-1 flex list-disc flex-col gap-1 pl-4">
            {p.warnings.map((w, i) => <li key={i}>{w}</li>)}
          </ul>
        </Callout>
      )}

      <StatRow>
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
      </StatRow>

      {/* Risk sits UNDER the chart, beside the shape it describes. Drawdown
          and volatility are properties of the line; printed above it they were
          three more tiles competing with the return. */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2.5">
            <CardTitle>{broken ? "Portfolio value" : "Value and money paid in"}</CardTitle>
            <div className="ml-auto">
              <ViewSwitch label="Chart range" views={VIEWS} value={range} onChange={setRange} />
            </div>
          </div>
          <p className="text-[12.5px] leading-relaxed text-muted-foreground">
            {broken ? "" : "The gap between the two lines is the gain. "}Reconstructed from actual
            trade history — each day values the shares you held <em>that day</em>, not today&apos;s.
          </p>
        </CardHeader>
        <CardContent>
          {/* A VALUE THAT WENT NEGATIVE IS NOT DRAWN, unlike the unconvertible-trade
              case above where each point's value is still right: here the quantities
              themselves are what cannot be held, so the line would show a portfolio
              worth less than nothing. The reason names the instruments. */}
          {p.curveWithheld
            ? <Callout variant="warn">{broken}</Callout>
            : win.tooLittle
            ? <TooLittle scope={win.scope} />
            : <TimeSeries series={valueSeries} format={(n) => moneyCompact(n, currency)} />}
          {/* WHAT THE CURVE WAS BUILT FROM, whether or not anything was missing. The
              warnings callout above still names the accounts it cannot rebuild; this
              is the constant case, so a clean curve says it is clean rather than
              saying nothing. Built from `p.points` — the same array the line is
              drawn from, so the stamp cannot describe a different series. */}
          {!p.curveWithheld && (
            <Stamp covers="days" {...coverageOfPoints(p.points)} className="pt-2" />
          )}
        </CardContent>
        <CardContent className="pt-0">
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
              label="Dividends and interest received" value={<Money n={p.dividendsReceived} currency={currency} />}
              note="included in the gain above"
            />
          </StatRow>
          {/* THESE TILES SIT UNDER THE CHART RANGE AND ARE NOT MOVED BY IT.
              Every figure here is since inception; the chart range reshapes the
              curve and nothing else. That was already true and unstated, and it
              became a trap once the monthly matrix started naming its own scope
              — two scopes have to be labelled rather than inferred from which
              control they happen to sit near, and the matrix is a rail row away
              now rather than a scroll, which makes inferring it easier still.

              UNDER the tiles, not over them. A caveat above the figure it
              qualifies is the exact shape docs/concepts/design.md's page contract exists to
              prevent, and being inside a card does not exempt it. */}
          <p className="pt-3 text-[11.5px] text-muted-foreground">
            The three headline figures are since inception — the chart range reshapes the curve
            above and does not move them. The benchmark comparisons name their own window, which
            is the days both series cover and is not the same period.
          </p>
        </CardContent>
      </Card>

      {broken
        ? (p.curveWithheld ? null : <Callout variant="warn">{broken}</Callout>)
        : (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center gap-2.5">
              <CardTitle>Growth, rebased to 100</CardTitle>
              {/* THE ONE FIGURE ON THIS SCREEN THE CHART RANGE DOES MOVE, so it is the
                  one that most needs to say so. Both sides are computed over the
                  visible window, so "ahead by 14.2%" silently means something
                  different over a week than over the whole history — and it sits beside six tiles and a
                  table that are all since inception. */}
              {!broken && win.benchTwr !== undefined && (
                /* `whitespace-normal`, AGAINST THE PRIMITIVE'S DEFAULT AND ON PURPOSE.
                   A badge is short by definition and rightly refuses to wrap; this one
                   carries a whole clause — "ahead of FTSE All-World by 12.9% over the
                   whole history" — which measures 346px and cannot be shortened without
                   dropping the scope, the part it exists to state.

                   FOUND WHILE MEASURING THE FRAME, and it predates it: unwrapped, the
                   clause is a 346px floor under this page, and the content column on a
                   412px phone is 322px. So this has been scrolling the whole document
                   sideways on any phone narrower than about 440px since the badge was
                   added — the shipped rail costs a phone no width at all, so it neither
                   caused this nor hid it. The clause wraps; the rest of the app's
                   badges still do not. */
                <Badge variant={win.twr >= win.benchTwr ? "secondary" : "outline"}
                  className="whitespace-normal">
                  {win.twr >= win.benchTwr ? "ahead of" : "behind"} {p.benchmark!.label} by{" "}
                  {pct(Math.abs(win.twr - win.benchTwr))} over {win.scope}
                </Badge>
              )}
            </div>
            <p className="text-[12.5px] leading-relaxed text-muted-foreground">
              Time-weighted, so contributions neither help nor hurt — this compares the{" "}
              <strong>investments</strong>, which is the only fair comparison against an index.
              The benchmark uses adjusted closes, with its dividends reinvested.
            </p>
          </CardHeader>
          <CardContent>
            {win.tooLittle
              ? <TooLittle scope={win.scope} />
              : <TimeSeries series={growthSeries} format={(n) => n.toFixed(0)} baseline={100} />}
          </CardContent>
        </Card>
        )}

      {/* THE MATRIX IS ITS OWN READING NOW, and it used to be here — after both
          charts, "the densest thing on the page and the most detailed reading of
          the same index", which was the right ORDER and still 450px of a view that
          measured 2,498. Fifteen columns decomposing one index is a question a
          reader arrives wanting and nothing else, and it is also the widest table
          in the app: the frame's breakpoint was derived from it, so giving it a
          screen of its own is giving that measurement something to protect. See
          `PORTFOLIO_VIEWS` in `lib/navigation.ts`. */}

      {p.worstDay && p.bestDay && (
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-[11.5px] text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <TrendingDown className="size-3.5 text-[var(--neg)]" aria-hidden />
            Worst day <span className="font-semibold tnum text-[var(--neg)]">{pct(p.worstDay.pct)}</span>
            on <Dt iso={p.worstDay.date} />
          </span>
          <span>
            Best day <span className="font-semibold tnum text-[var(--pos)]">{pct(p.bestDay.pct)}</span>
            {" "}on <Dt iso={p.bestDay.date} />
          </span>
        </div>
      )}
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
      <p className="mt-1.5 border-t border-border/60 pt-1.5 text-[10.5px] text-muted-foreground">
        {p.benchmark
          ? `Too little overlap with ${p.benchmark.label} to compare risk.`
          : "No benchmark resolved, so there is nothing to compare this against."}
      </p>
    );
  }

  const { risk } = p;
  return (
    <p className="mt-1.5 border-t border-border/60 pt-1.5 text-[10.5px] leading-snug text-muted-foreground"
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
    <p className="py-10 text-center text-[12.5px] text-muted-foreground">
      Not enough days of history yet to draw {scope}. Pick a longer range.
    </p>
  );
}

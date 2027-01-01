"use client";
import { TimeSeries, type Series } from "@/components/charts/TimeSeries";
import { SERIES_COLOR } from "@/components/ui/tone";
import { Money } from "@/components/ui/money";
import { money } from "@/lib/format";
import type { ValueCurve as Curve } from "@/lib/value-curve";

/* ---------------------------------------------------------------------------
   The picture of the portfolio's own figure: what it was worth beside what was paid in,
   with the space between them tinted, because that space is the gain.

   STREAMED IN BEHIND THE PAGE. The line is the performance walk (331ms measured), and the
   figure, the allocation and the table need none of it, so the page answers first and
   this arrives in a slot of the same height.
--------------------------------------------------------------------------- */

const HEIGHT = 280;

export function ValueCurve({ curve, currency }: { curve: Curve | null; currency: string }) {
  if (!curve) {
    return (
      <p className="max-w-[62ch] text-base text-pretty text-muted-foreground">
        No line over time yet: it is rebuilt from trades, and none have been imported.
      </p>
    );
  }
  const series: Series[] = [{
    key: "value", label: "Worth", color: SERIES_COLOR.portfolio,
    points: curve.points.map((p) => ({ date: p.date, value: p.value })),
  }];
  if (!curve.withheld) {
    series.push({
      key: "invested", label: "Paid in", color: SERIES_COLOR.reference,
      points: curve.points.map((p) => ({ date: p.date, value: p.invested })),
    });
  }
  const { total } = curve;
  const end = curve.points.at(-1)!.value;
  /* Half a percent is rounding and the hour a price arrived. Past it, two different sums. */
  const short = total > 0 && Math.abs(total - end) / total > 0.005;
  return (
    <div className="flex flex-col gap-4">
      <TimeSeries series={series} height={HEIGHT} gap format={(n) => money(n, currency)} />
      {curve.withheld && <p className="max-w-[62ch] text-base text-pretty text-muted-foreground">{curve.withheld}</p>}
      {short && (
        <p className="max-w-[62ch] text-base text-pretty text-muted-foreground">
          The line is rebuilt from trades and ends at <Money n={end} currency={currency} />.
          {curve.leavesOut.length > 0
            ? <> It leaves out positions with no trades on record, at {listed(curve.leavesOut)}.</>
            : <> Positions with no trades or no price history are not in it.</>}
        </p>
      )}
    </div>
  );
}

const listed = (names: string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** The slot while the walk runs: the height of what replaces it, so nothing below moves. */
export function ValueCurvePending() {
  return <div aria-busy="true" aria-label="Drawing the value over time" style={{ height: HEIGHT + 32 }}
    className="rounded-lg bg-surface-2" />;
}

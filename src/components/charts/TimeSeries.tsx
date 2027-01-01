"use client";
import { useMemo, useState, type CSSProperties } from "react";
import { WithAmounts } from "@/components/ui/money";
import { useDateFormat } from "@/components/ui/date-format";
import { formatDate, monthLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import { spread, timeSeries, xOf, yOf, type Series } from "./time-series-model";
import { useChartPrivacy } from "./privacy";

/* ---------------------------------------------------------------------------
   A line chart on ONE axis.

   One axis is the whole design constraint. Portfolio value in euros and a
   rebased growth index are different units, so they get two charts rather than
   two y-scales — a dual axis lets the author choose where the lines cross and
   is the single most misleading thing a chart can do. This component has no
   second one to pass.

   EACH LINE IS NAMED AT ITS END, with the figure it ends on, so no reader matches a
   colour to a key; on a phone, where the end of the line is the edge of the screen, the
   names sit above it. Pointing at the chart puts that day's figures in the same labels
   and names the day under the crosshair, so there is no box covering the line.

   TWO LINES ARE A DIFFERENCE, and `gap` tints it: money paid in against what it is worth
   is a chart about the space between them.

   DRAWN FROM A PURE MODEL IN THE SERVER'S MARKUP (`time-series-model.ts`, ADR-0048), not
   by the chart library: that measured itself in the browser, so the chart was empty until
   it had, and a line that changes while it is on screen replayed its entrance.
--------------------------------------------------------------------------- */

export type { Series } from "./time-series-model";

type Props = {
  series: Series[];
  height?: number;
  /** Formats values in the labels and on the axis. */
  format: (n: number) => string;
  /** Drawn as a horizontal reference, e.g. 100 on a rebased index. */
  baseline?: number;
  /** Tint what the first line has over the second. */
  gap?: boolean;
  /** Formats the x value. Without one a long run prints months and a short one days. */
  xFormat?: (date: string) => string;
  /**
   * A level worth seeing against the line — what was paid, say. UNLIKE
   * `baseline` it does not stretch the domain: a cost 15% above a day's range
   * would flatten the day into a stripe to make room for one dashed line. It is
   * drawn only when it falls inside the range the line already needs, and the
   * caller says so in words when it does not.
   */
  marker?: { value: number; label: string };
};

/** Past this many days the axis names months. */
const LONG = 120;
/** Two lines of label, as a share of a 260px chart. */
const APART = 21;

export function TimeSeries({ series, height = 260, format, baseline, gap = false, xFormat, marker }: Props) {
  const privateText = useChartPrivacy();
  const df = useDateFormat();
  const [at, setAt] = useState<number | null>(null);
  const m = useMemo(() => timeSeries(series, baseline), [series, baseline]);
  if (!m) return <p className="py-10 text-center text-base text-muted-foreground">Not enough data yet.</p>;

  const n = m.dates.length;
  const days = (Date.parse(m.dates.at(-1)!) - Date.parse(m.dates[0]!)) / 86_400_000;
  const name = (d: string) => xFormat ? xFormat(d) : days > LONG ? monthLabel(d) : formatDate(d, df);
  const i = at === null ? null : Math.min(at, n - 1);
  const labelY = spread(m.lines.map((l) => l.last.y), APART);
  const markerIn = marker && marker.value >= m.lo && marker.value <= m.hi;

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-4 sm:grid-cols-[auto_minmax(0,1fr)_minmax(0,136px)]">
        <dl className="col-span-2 flex flex-wrap gap-x-6 gap-y-1 sm:relative sm:order-3 sm:col-span-1 sm:block">
          {m.lines.map((l, k) => {
            const value = i === null ? l.last.value : l.points[i]?.value;
            return (
              <div key={l.key} data-line={l.key} style={{ "--y": `${labelY[k]}%` } as CSSProperties}
                className="sm:absolute sm:inset-x-0 sm:top-(--y) sm:-translate-y-1/2">
                <dt className="flex items-center gap-2 text-sm text-muted-foreground">
                  <span aria-hidden className="h-0.5 w-3 shrink-0" style={{ background: l.color }} />{l.label}
                </dt>
                <dd className="text-xl font-semibold tnum">{value === undefined ? "–" : <WithAmounts text={format(value)} />}</dd>
              </div>
            );
          })}
        </dl>
        <div aria-hidden className="-my-2.5 flex flex-col-reverse justify-between text-sm text-muted-foreground sm:order-1"
          style={{ height: height + 20 }}>
          {m.ticks.map((t) => <span key={t} className="tnum">{privateText(format(t))}</span>)}
        </div>
        <div aria-hidden data-slot="plot" className="relative touch-pan-y sm:order-2" style={{ height }}
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            if (box.width > 0) setAt(Math.round(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * (n - 1)));
          }}
          onPointerLeave={() => setAt(null)}>
          <div className="absolute inset-0 flex flex-col justify-between">
            {m.ticks.map((t) => <span key={t} className="h-px bg-border" />)}
          </div>
          <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible"
            fill="none" strokeLinejoin="round" strokeLinecap="round">
            {gap && m.between && <path d={m.between} style={{ fill: m.lines[0]!.color, fillOpacity: 0.14 }} />}
            {m.under && <path d={m.under} style={{ fill: m.lines[0]!.color, fillOpacity: 0.08 }} />}
            {baseline !== undefined && <Level y={yOf(m, baseline)} />}
            {markerIn && <Level y={yOf(m, marker.value)} dashed />}
            {[...m.lines].reverse().map((l) => (
              <path key={l.key} d={l.path} vectorEffect="non-scaling-stroke" strokeWidth={l.key === m.lines[0]!.key ? 3 : 2}
                style={{ stroke: l.color }} />
            ))}
          </svg>
          {i !== null && (
            <>
              <span className="absolute inset-y-0 w-px bg-foreground/40" style={{ left: `${xOf(n, i)}%` }} />
              {m.lines.map((l) => l.points[i] && (
                <span key={l.key} className="absolute size-2.5 -translate-1/2 rounded-full border-2 border-background"
                  style={{ left: `${xOf(n, i)}%`, top: `${yOf(m, l.points[i]!.value)}%`, background: l.color }} />
              ))}
            </>
          )}
          <div data-slot="time-axis" className="absolute inset-x-0 top-full mt-2 h-5 text-sm whitespace-nowrap text-muted-foreground">
            {i === null
              ? m.marks.map((k, j) => (
                <span key={k.date} className={cn("absolute",
                  j === 0 ? "left-0" : j === m.marks.length - 1 ? "right-0" : "-translate-x-1/2 max-sm:hidden")}
                  style={j > 0 && j < m.marks.length - 1 ? { left: `${k.x}%` } : undefined}>
                  {name(k.date)}
                </span>
              ))
              /* The day the crosshair is on, kept inside the plot at either end. */
              : <span className="absolute font-semibold text-foreground"
                  style={{ left: `${xOf(n, i)}%`, transform: `translateX(-${xOf(n, i)}%)` }}>
                  {xFormat ? xFormat(m.dates[i]!) : formatDate(m.dates[i]!, df)}
                </span>}
          </div>
        </div>
      </div>
      <span aria-hidden className="h-4" />
      {/* THE MARKER IS NAMED UNDER THE CHART, NOT ON IT. A label on the line sat
          wherever the price crossed it and was unreadable exactly then. And a
          marker OFF the chart is said, not dropped — a reader who expects the
          dashed line and finds none would conclude it is not there. */}
      {marker && (
        <p className="text-sm text-muted-foreground">
          {markerIn
            ? <>Dashed line: <WithAmounts text={marker.label} />.</>
            : <><WithAmounts text={marker.label.charAt(0).toUpperCase() + marker.label.slice(1)} />, is{" "}
                {marker.value > m.hi ? "above" : "below"} the range drawn.</>}
        </p>
      )}
    </div>
  );
}

function Level({ y, dashed = false }: { y: number; dashed?: boolean }) {
  return (
    <path d={`M0 ${y * 10}H1000`} vectorEffect="non-scaling-stroke" strokeWidth={1.5} strokeDasharray={dashed ? "4 4" : undefined}
      style={{ stroke: "var(--reference)" }} />
  );
}

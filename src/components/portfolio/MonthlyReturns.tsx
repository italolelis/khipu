"use client";
import { Section, Empty } from "@/components/ui/section";
import { TONE_VAR } from "@/components/ui/tone";
import { MONTHS_SHORT } from "@/lib/format";
import { COVERAGE_WARN, type MonthReturn, type YearReturns } from "@/lib/returns";
import { Stamp } from "@/components/ui/stamp";
import { coverageOfYears } from "@/lib/coverage";
import { cn } from "@/lib/utils";

/* ---------------------------------------------------------------------------
   WHAT A YEAR ACTUALLY FELT LIKE.

   "139.7% since inception" says nothing about 2022. This table says −18.8%,
   and it says it as −5.9, −2.0, +5.2, −2.9, −5.2, −4.7, +12.8 — which is the
   answer to a question one number cannot answer at any precision.

   EVERY FIGURE COMES FROM THE INDEX THE CHART ABOVE IS DRAWN FROM. Not a
   parallel computation that agrees today: the same array, walked by
   `monthlyReturns`. Two screens that can disagree about one portfolio
   eventually will.

   THREE THINGS THIS TABLE REFUSES TO DO, each of them the easy thing:

   1. PRINT A ZERO WHERE THERE IS NO MEASUREMENT. A blank cell is a month the
      portfolio did not exist for, or one that has not finished. `0.0%` is a
      month that was measured and did not move. Rendering all three the same
      way tells the reader the portfolio was flat through 2019.
   2. ANNUALISE A PART-YEAR. The competitor screen this was taken from prints
      −100.00% for a year with seven months missing. Seven months of returns
      are seven months of returns; the row says how many it has.
   3. LET THE CHART RANGE NEAR IT. The curve on the Returns reading is scoped by
      a range control and this table is not, so both say their scope out loud rather than
      leaving the reader to infer which control moves which figure. THAT MATTERS
      MORE SINCE THIS BECAME ITS OWN READING, not less: the two used to share a
      screen, so a reader could at least see that only one of them had a control.
      Here the control is out of sight and the last position they left it in is
      not, which is a better reason to say "since inception" than proximity was.

   COLOUR CARRIES THE SHAPE, THE MINUS SIGN CARRIES THE FACT. The tint is what
   makes a bad year visible before any digit is read, and it is never the only
   signal: every negative month is written with a minus, so the table survives
   both colour blindness and a monochrome print.

   NOT `DataTable`, which the component registry otherwise makes mandatory for
   anything tabular. That component is a paged, sortable, searchable list of
   ROWS, and every one of those affordances is wrong here: seven rows need no
   pagination, chronological order is the only order a returns matrix has, and
   there is nothing to search. Its column model is one column per FIELD, and
   this table's columns are twelve instances of one field. The prior art is the
   Cashflow view's figures table, which hand-rolls for the same reason.

   THE COVERAGE THRESHOLD IS NOT A PREFERENCE, though AGENTS.md asks that
   thresholds be read from preferences and `concentrationWarn` sets the
   precedent. That one is a POLICY — the user's own view of how concentrated is
   too concentrated, and it drives a signal on the overview. This one is a
   rendering rule about how much missing data is worth a glyph, and no reader
   wants a settings field for it. The count itself is never thresholded.
--------------------------------------------------------------------------- */

/**
 * Two tints: up and down. Not a heat map, and that is a rule rather than a
 * preference.
 *
 * The first version scaled the alpha by `|pct| / 8`, which is a handsome
 * gradient and is docs/concepts/design.md § Typography and colour breaking: "Colour is for
 * direction and status, **never for magnitude**." The magnitude is already in
 * the cell, in digits, to a tenth of a point — a second, coarser, less accurate
 * encoding of the same quantity on top of it buys nothing and invites the
 * reader to compare two shades instead of two numbers.
 *
 * What the colour is for is what the spec asked for and no more: "positive and
 * negative months differ in colour, so the shape of a year reads before any
 * digit does." Two tints do that. 2022 is still a red row at a glance.
 */
const UP = `color-mix(in oklab, ${TONE_VAR.pos} 22%, transparent)`;
const DOWN = `color-mix(in oklab, ${TONE_VAR.neg} 22%, transparent)`;

function tint(pct: number): string | undefined {
  if (pct === 0) return undefined;                 // measured and flat: no tint
  return pct > 0 ? UP : DOWN;
}

/** One figure, signed, at one decimal. `−0.0` is a lie; fold it to zero. */
function num(pct: number): string {
  const r = Math.round(pct * 10) / 10;
  return `${r > 0 ? "+" : ""}${r.toFixed(1)}`;
}

const gap = (m: { unpriced?: number; held?: number }) =>
  m.unpriced && m.held ? (m.unpriced / m.held) * 100 : 0;

export function MonthlyReturns({ rows }: { rows: YearReturns[] }) {
  if (!rows.length) {
    return (
      <Section title="Monthly returns" description="Time-weighted, since inception.">
        <Empty>
          No finished month yet. A month appears here once it has ended — a figure covering
          twelve days of it, set beside full months, would not be comparable with them.
        </Empty>
      </Section>
    );
  }

  const anyGap = rows.some((r) => gap(r) > COVERAGE_WARN
    || r.months.some((m) => m && gap(m) > COVERAGE_WARN));

  return (
    <Section
      title="Monthly returns, since inception"
      description={<>
        Percentages, time-weighted, so a month you paid money into does not read as a month of
        gain. Each figure is the same growth index the curve on{" "}
        <strong>Returns</strong> is drawn from — but this table covers everything, and is{" "}
        <strong>not</strong>{" "}moved by that view&apos;s chart range. A blank cell is a month
        with no portfolio in it or a month that has not finished; a month that was measured and
        did not move reads <span className="tnum">0.0</span>.
        {anyGap && <> Figures marked <Gapped labelled /> were computed with more than a tenth
          of the holdings unpriced; hover any figure for what it was built from.</>}
      </>}
    >
      {/* THIRTEEN COLUMNS ON A 412px SCREEN. It scrolls sideways, and the year
          column is pinned so a row never loses the only label that says which
          year it is — the failure mode the spec names. The month headers are in
          a normal header row: the table is at most a dozen rows tall, so it
          never scrolls out of view vertically. */}
      {/* No horizontal padding on the scroll container. With it, a scrolled
          cell slides into the padding strip to the LEFT of the pinned year
          column and shows as a coloured sliver beside the label. */}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-[12px]">
          <thead>
            <tr className="text-[10.5px] tracking-wide text-muted-foreground uppercase">
              <th scope="col"
                className="sticky left-0 z-10 border-r border-b border-border bg-card px-2 py-2 text-left">
                Year
              </th>
              {MONTHS_SHORT.map((m) => (
                <th key={m} scope="col" className="border-b border-border px-2 py-2 text-right">
                  {m}
                </th>
              ))}
              <th scope="col" className="border-b border-border px-2 py-2 text-right">Year</th>
              <th scope="col" className="border-b border-border px-2 py-2 text-right">
                Cumulative
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.year}>
                <th scope="row"
                  className="sticky left-0 z-10 border-r border-b border-border bg-card px-2 py-1.5 text-left font-semibold tnum">
                  {r.year}
                  {/* A part-year is marked in the row header, where it qualifies
                      every figure in the row rather than just the total. */}
                  {r.incomplete && (
                    <span className="ml-1 text-[10px] font-normal text-muted-foreground"
                      title="Fewer than twelve months — this row is not comparable with a full year, and nothing here is annualised to make it look like one.">
                      part
                    </span>
                  )}
                </th>

                {r.months.map((m, i) => (
                  <Cell key={i} m={m} label={`${MONTHS_SHORT[i]} ${r.year}`} />
                ))}

                {/* THE YEAR FIGURE INHERITS ITS WORST MONTH'S GAP. It was
                    computed and not rendered in the first cut, which let 2020 —
                    reconstructed with up to twelve of thirty-one holdings
                    unpriced — print a clean +16.9 beside years built from
                    almost everything. A row cannot look whole when a cell in it
                    is not. */}
                <td
                  className={cn("border-b border-border px-2 py-1.5 text-right font-semibold tnum",
                    gap(r) > COVERAGE_WARN && "italic")}
                  style={{ background: tint(r.total) }}
                  title={(r.incomplete
                    ? `${r.months.filter(Boolean).length} months of ${r.year}, compounded — not a full year and not annualised into one.`
                    : `All twelve months of ${r.year}, compounded.`) + coverage(r)}
                >
                  {num(r.total)}
                  {gap(r) > COVERAGE_WARN && <Gapped />}
                </td>
                <td
                  className="border-b border-border px-2 py-1.5 text-right tnum text-muted-foreground"
                  title={`Growth since inception at the end of the last finished month of ${r.year}.`}
                >
                  {num(r.cumulative)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* THE SAME STAMP THE CURVE GETS, in the unit this table is in. The glyphs in
          the cells mark the figures built with a gap; this says how many rows have
          one at all — including when none do, which the glyphs cannot say because
          their absence is also what a clean table looks like. */}
      <Stamp covers="years" {...coverageOfYears(rows)} />

    </Section>
  );
}

function Cell({ m, label }: { m: MonthReturn | undefined; label: string }) {
  /* ABSENCE IS RENDERED AS ABSENCE. No dash: a dash is a character, it sits on
     the baseline where a figure would, and in a grid of numbers it reads as
     "nothing happened" rather than "nothing was measured". */
  if (!m) {
    return <td className="border-b border-border px-2 py-1.5" aria-label={`${label}: no data`} />;
  }

  /* THE MARK IS THRESHOLDED; THE COUNT NEVER IS. Two thirds of the months here
     have some unpriced holding and most of those are three out of forty, so a
     mark on every one of them is wallpaper — but a reader who asks a specific
     cell what it is built from must get the specific answer, not silence
     because the gap fell under a display threshold. So `coverage` is written
     into every affected cell's title and only the glyph waits for the rule. */
  const short = gap(m) > COVERAGE_WARN;
  return (
    <td
      className={cn("border-b border-border px-2 py-1.5 text-right tnum", short && "italic")}
      style={{ background: tint(m.pct) }}
      title={`${label}: ${num(m.pct)}%${coverage(m)}`}
    >
      {num(m.pct)}
      {short && <Gapped />}
    </td>
  );
}

/** What a figure was computed from, when that is less than the whole portfolio. */
function coverage(m: { unpriced?: number; held?: number }): string {
  if (!m.unpriced || !m.held) return "";
  return ` — computed with up to ${m.unpriced} of ${m.held} holdings unpriced, so it `
    + "describes the rest of the portfolio rather than all of it.";
}

/** The coverage mark. A glyph, not a colour — the tint already means return. */
function Gapped({ labelled = false }: { labelled?: boolean }) {
  /* In the table it rides beside a figure whose `title` already explains it, so
     it is decoration and hidden. In the description it IS the explanation, and
     hiding it there leaves a screen reader with "Cells marked were computed
     with…" — a sentence about a symbol it was not told about. */
  return labelled
    ? <span className="align-super text-[9px] text-muted-foreground" role="img"
        aria-label="a small circle">◦</span>
    : <span aria-hidden className="ml-0.5 align-super text-[9px] text-muted-foreground">◦</span>;
}

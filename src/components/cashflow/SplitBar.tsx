import { CompositionBar } from "@/components/charts/CompositionBar";
import { Money } from "@/components/ui/money";
import { pct } from "@/lib/format";

/* ---------------------------------------------------------------------------
   "Where every euro went", as a bar and four columns of figures (ADR-0039, #117).

   THE FIRST READING OF THE CARD, because the question is "how much", and a
   Sankey answers it by making the reader trace a ribbon to a label. One bar
   says the proportions at a glance and the columns under it say the amounts
   without tracing anything. The Sankey stays as the card's second reading for
   whoever wants the flow drawn.

   PRESENTATIONAL ON PURPOSE. Every figure arrives finished: Left over comes
   from `leftOver` (`lib/selectors.ts`), the same function the Overview leads
   with, so this file subtracts nothing. What it owns is the one thing a view
   can get wrong silently — the bar's scale.

   THE BAR IS SCALED TO WHAT WAS SPENT WHEN THAT EXCEEDS WHAT CAME IN. A month
   that spent more than it earned has a negative Left over, and a segment cannot
   be negative: the bar then carries the three spending segments only, filling
   it, and the column still states the negative in full. Clamping the figure
   instead was the alternative, and it would have hidden money paid from
   reserves — design.md: a negative is kept, never clamped.

   THE BAR IS `charts/CompositionBar`, NOT DIVS (#113 review). It was a flex row of `div`s
   sized by `flex-grow`, which is the composition bar ADR-0007 retired and AGENTS.md
   keeps out of `components/charts/`. A chart's figures have to exist without its
   drawing, so the drawn parts are repeated as an `sr-only` list, which is also what a
   test reads: Recharts lays out in the browser and the server's markup has no segments.

   EACH COLUMN'S ROWS ARE `data-record`: their names are the reader's own
   Categories, and the word budget counts prose, not data.
--------------------------------------------------------------------------- */

export type SplitColumn = {
  key: string;
  label: string;
  /** One line under the label saying what the column is. */
  note: string;
  color: string;
  total: number;
  rows: Array<{ name: string; amount: number }>;
};

export function SplitBar({
  columns, cameIn, sources, currency,
}: {
  columns: SplitColumn[];
  /** Net income. Passed, not summed from `sources`: a month reconstructed by hand has a total with nothing behind it. */
  cameIn: number;
  /** Who the money came from. Named only when there are several: one payer is the total again. */
  sources: Array<{ source: string; amount: number }>;
  currency: string;
}) {
  /* Only positive columns take a share of the bar. */
  const drawn = columns.filter((c) => c.total > 0);
  const whole = drawn.reduce((n, c) => n + c.total, 0);

  return (
    <div className="flex flex-col gap-4">
      <p data-slot="split-sources" className="flex flex-wrap gap-x-5 gap-y-1 text-[12.5px] text-muted-foreground">
        <span>Came in <b className="font-semibold text-foreground"><Money n={cameIn} currency={currency} /></b></span>
        {sources.length > 1 && sources.map((s) => (
          <span key={s.source} data-record>
            {s.source} <b className="font-semibold text-foreground"><Money n={s.amount} currency={currency} /></b>
          </span>
        ))}
      </p>

      <CompositionBar
        parts={drawn.map((c) => ({ key: c.key, label: c.label, value: c.total, color: c.color }))}
        sum={whole} currency={currency} height={14}
      />
      <ul className="sr-only" aria-label={`Split of ${columns.map((c) => c.label).join(", ")}`}>
        {drawn.map((c) => (
          <li key={c.key} data-slot="split-segment" data-column={c.key}>
            {c.label} {pct((c.total / whole) * 100, 0)}
          </li>
        ))}
      </ul>

      <div className="grid gap-x-6 gap-y-6 sm:grid-cols-2 lg:grid-cols-4">
        {columns.map((c) => (
          <section key={c.key} data-slot="split-column" data-column={c.key} className="min-w-0">
            <header className="flex items-baseline justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-[12.5px] font-medium">
                <span className="size-2.5 shrink-0 rounded-[2px]" style={{ background: c.color }} aria-hidden />
                {c.label}
              </h3>
              <span data-slot="split-total" className="font-semibold tnum"><Money n={c.total} currency={currency} /></span>
            </header>
            <p className="pb-2 text-[12px] text-muted-foreground">{c.note}</p>
            {c.rows.length > 0 && (
              <ul data-slot="split-rows" className="border-t border-border">
                {c.rows.map((r) => (
                  <li key={r.name} data-record
                    className="flex items-baseline justify-between gap-3 border-b border-border py-1.5 text-[12.5px]">
                    <span className="min-w-0 truncate" title={r.name}>{r.name}</span>
                    <span className="shrink-0 tnum"><Money n={r.amount} currency={currency} /></span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

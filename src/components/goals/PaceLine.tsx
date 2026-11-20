import { Dt } from "@/components/ui/date-text";
import { TONE_TEXT } from "@/components/ui/tone";
import { Money } from "@/components/ui/money";
import type { Pace } from "@/lib/goals";

/* ---------------------------------------------------------------------------
   What has actually been arriving, and over what.

   THE WINDOW IS PRINTED BESIDE THE FIGURE, EVERY TIME. A one-off windfall inside
   an unnamed window reads as a habit, so the two are never rendered apart —
   including when there is no figure, where the window says what was looked at.

   A WINDFALL IS NAMED AS ONE. When irregular money outweighs the standing money
   the line says so and gives the largest credit, because "€1,000 a month" with
   nothing after it is the claim the reader will act on and the data does not
   support. Cents are shown for the same reason `GoalCard` shows them.
--------------------------------------------------------------------------- */

export function PaceLine({ pace, currency }: { pace: Pace; currency: string }) {
  const range = <><Dt iso={pace.window.from} /> to <Dt iso={pace.window.to} /></>;

  if ("withheld" in pace) {
    return (
      <p className="text-[11.5px] leading-relaxed text-muted-foreground" data-pace="withheld">
        Arriving: {pace.withheld} ({range}).
      </p>
    );
  }

  const fmt = (n: number) => <Money n={n} currency={currency} decimals />;
  const { standing, irregular } = pace;

  return (
    <div className="flex flex-col gap-0.5 text-[11.5px] text-muted-foreground" data-pace="figure">
      <span>
        <strong className="font-medium text-foreground">{fmt(pace.perMonth)}</strong>{" "}
        a month arriving, over {pace.window.firstTransaction
          ? `the ${pace.window.months.toFixed(1)} months since its first transaction`
          : `the last ${pace.window.months} months`} ({range})
      </span>
      {standing.total > 0 && (
        <span>{fmt(standing.perMonth)} a month of it is a standing transfer.</span>
      )}
      {irregular.largest && (
        <span className={pace.lumpy ? TONE_TEXT.warn : undefined}>
          {pace.lumpy ? "Mostly one-off money, not a habit: " : "Also one-off: "}
          {fmt(irregular.total)} in {irregular.count} {irregular.count === 1 ? "credit" : "credits"},
          the largest {fmt(irregular.largest.amount)} on <Dt iso={irregular.largest.date} />.
        </span>
      )}
      {pace.unconverted > 0 && (
        <span>
          {pace.unconverted} {pace.unconverted === 1 ? "credit" : "credits"} left out — no
          exchange rate available.
        </span>
      )}
    </div>
  );
}

import type { CSSProperties } from "react";
import { Money } from "@/components/ui/money";
import { money as moneyText } from "@/lib/format";
import type { CardBuilder } from "@/wrapped/types";
import { SURFACES } from "../surfaces";
import { digitsOf, Figure, Fray, Knots, knotRows, Pendant, placesFor, Primary } from "../cords";
import { dayMonth, monthName } from "../copy";

/* ---------------------------------------------------------------------------
   Card 6: the year month by month (proposal § 5, Months; #154).

   EVERY COUNTED MONTH IS A CORD, TO SCALE, the longest being the month the most
   was spent in. The cutoff's month is drawn frayed: it is real spending, counted to
   the Wrapped cutoff, and it is NEVER RANKED, because 22 days of December would be
   the quietest month nearly every year (decision 6). The facts already chose the
   biggest and quietest among whole months only; this card only says so.

   NO BIGGEST OR QUIETEST WITH FEWER THAN TWO WHOLE MONTHS. The heading then says
   what the card shows rather than naming a month, and the reason is in "How we
   know". A month with no transactions at all is not in the facts, so it is not
   drawn: an empty slot would read as a month of no spending.

   THE NAMED MONTHS CARRY KNOTS, spelling their figures' first two digits in the
   places of the longest month (`placesFor`), as on the money card.
--------------------------------------------------------------------------- */

const rise = (d: number) => ({ "--d": `${d}s` }) as CSSProperties;

export const months: CardBuilder = ({ facts }) => {
  const m = facts.months;
  if (!m || m.spend.length === 0) return null;
  const s = SURFACES.rose;
  const { currency, window: w } = facts;
  const ranked = m.ranked.kind === "known" ? m.ranked : null;
  const named = ranked ? [ranked.biggest, ranked.quietest] : [];
  const amountOf = (month: string) => m.spend.find((x) => x.month === month)?.amount ?? 0;
  const partial = m.spend.find((x) => x.partial);
  const headline = ranked
    ? `You spent the most in ${monthName(ranked.biggest)} and the least in ${monthName(ranked.quietest)}`
    : null;
  const label = (x: { month: string; partial: boolean }) =>
    x.partial ? `${monthName(x.month)}, to ${dayMonth(w.through)}` : monthName(x.month);

  /* Cords hang from one primary cord, evenly spaced across twelve slots. */
  const H = 84;
  const peak = Math.max(...m.spend.map((x) => x.amount));
  const { unit, labels } = placesFor(peak);
  const rows = knotRows(12, named.map((n) => digitsOf(amountOf(n), unit)));
  const X = (i: number) => 17 + i * (80 / Math.max(1, Math.max(11, m.spend.length - 1)));

  const how = [
    "What you spent each month, fixed and everyday spending, with each cord drawn to scale against the largest.",
    ...(partial
      ? [`${monthName(partial.month)}'s cord is frayed because the year was wrapped on ${dayMonth(w.through)}, before the month ended. It is never named the biggest or the quietest month.`]
      : []),
    ...(m.spend.filter((x) => !x.partial).length < w.wholeMonths.length ? ["A month with no transactions at all is not drawn."] : []),
    ...(m.ranked.kind === "withheld" ? [`No month is named the biggest or the quietest: ${m.ranked.reason}.`] : []),
    ...(ranked && peak > 0 ? ["The knots on the two named months spell each figure to its first two digits."] : []),
  ].join(" ");

  return {
    id: "months",
    title: "Month by month",
    surface: s,
    body: (
      <>
        <h2 className="wr-rise">{headline ? `${headline}.` : "Your spending, month by month."}</h2>
        {peak > 0 ? (
          <div style={{ marginTop: "4cqh" }}>
            <Figure w={100} h={102} labels={[
              ...m.spend.map((x, i) => ({
                x: X(i), y: 6 + H + 4, t: monthName(x.month).slice(0, 1),
                a: `c${named.includes(x.month) ? " b" : ""}`,
              })),
              ...(named.length ? [{ x: 13, y: rows.mid[0] ?? 0, t: labels[0], a: "r" }, { x: 13, y: rows.mid[1] ?? 0, t: labels[1], a: "r" }] : []),
            ]}>
              <Primary x1={2} y={6} x2={98} color={s.fg} ply={s.bg} />
              {m.spend.map((x, i) => {
                const len = (x.amount / peak) * H;
                const isNamed = named.includes(x.month);
                const col = x.month === ranked?.biggest ? s.cords[1]! : x.month === ranked?.quietest ? s.cords[2]! : s.cords[0]!;
                return (
                  <g key={x.month} opacity={isNamed || !ranked ? 1 : 0.42}>
                    <Pendant x={X(i)} y0={6} len={len} color={col} w={isNamed ? 1.5 : 1.1} at={0.15 + i * 0.05} ply={s.bg} />
                    {x.partial ? <Fray x={X(i)} y={6 + len} color={s.cords[0]!} /> : null}
                    {isNamed ? <Knots x={X(i)} rows={rows} digits={digitsOf(x.amount, unit)} color={col} ring={s.bg} at={0.6 + i * 0.03} w={1.5} /> : null}
                  </g>
                );
              })}
            </Figure>
          </div>
        ) : null}
        {ranked ? (
          <p className="wr-lede wr-rise wr-foot" style={rise(1.1)}>
            {monthName(ranked.biggest)} <Money n={amountOf(ranked.biggest)} currency={currency} /> · {monthName(ranked.quietest)} <Money n={amountOf(ranked.quietest)} currency={currency} />
          </p>
        ) : null}
        {ranked && partial ? (
          <p className="wr-small wr-rise" style={rise(1.2)}>
            {monthName(partial.month)} is counted to {dayMonth(w.through)}, so it is not ranked.
          </p>
        ) : null}
      </>
    ),
    srList: [
      ...m.spend.map((x) => `${label(x)}: ${moneyText(x.amount, currency)}`),
      ...(headline ? [headline] : []),
    ],
    how,
  };
};

import type { CSSProperties } from "react";
import { Money } from "@/components/ui/money";
import { money as moneyText } from "@/lib/format";
import { CountUp } from "@/components/wrapped/CountUp";
import type { CardBuilder } from "@/wrapped/types";
import { SURFACES } from "../surfaces";
import { Figure, Pendant, Primary } from "../cords";
import { count, CUTOFF, dayMonth, monthName, signedPercent } from "../copy";

/* ---------------------------------------------------------------------------
   Card 8: the investments (proposal § 5, Portfolio; #156).

   TIME-WEIGHTED, AND THE CARD SAYS SO BEHIND "HOW WE KNOW". The figure is the
   return index, not the balance: a year of monthly contributions would otherwise
   read as growth. The face says "your investments returned", which is what a
   time-weighted return measures.

   SKIPPED, NEVER ESTIMATED. The facts carry a reason when the portfolio could not
   report a return (nothing held, a part-priced day, a position no trade rebuilds);
   the builder then returns null and the story has no investments card at all
   (user story 53). The reason stays in the snapshot for the API.

   THE CORDS ARE THE MONTHS, TO ONE SCALE. One pendant per whole month held,
   rising from the primary cord when the month gained and hanging below it when it
   lost; the longest cord is the month furthest from zero and every other is drawn
   against it, so the lengths compare. December, the cutoff's month, is partial and
   not drawn. No knots: these are twelve small percentages, not a figure to spell.

   A LEFT-OUT LINE IS NOT A DASH. Withheld dividends leave their line off the face
   and put the reason in "How we know"; a single month held is not a best and a
   worst, so that line goes too.
--------------------------------------------------------------------------- */

const rise = (d: number) => ({ "--d": `${d}s` }) as CSSProperties;

const MID = 40;        // the primary cord, in figure units
const REACH = 30;      // the longest month's cord
const short = (month: string) => monthName(month).slice(0, 3);

export const portfolio: CardBuilder = ({ year, facts }) => {
  const p = facts.portfolio;
  if (!p || p.kind !== "known") return null;
  const s = SURFACES.sage;
  const { currency, window: w } = facts;
  const twr = signedPercent(p.twr);

  const widest = Math.max(0, ...p.months.map((m) => Math.abs(m.pct)));
  const scale = widest > 0 ? REACH / widest : 0;
  const step = p.months.length > 1 ? 86 / (p.months.length - 1) : 0;
  const xOf = (i: number) => (p.months.length > 1 ? 7 + i * step : 50);

  const swing = p.bestMonth && p.worstMonth
    ? `Your best month was ${monthName(p.bestMonth.month)} (${signedPercent(p.bestMonth.pct)}) `
      + `and your worst was ${monthName(p.worstMonth.month)} (${signedPercent(p.worstMonth.pct)})`
    : null;
  const d = p.dividends;

  const cutoffMonth = w.through.slice(0, 7);
  const how = [
    `This is a time-weighted return from ${dayMonth(w.from)} to ${CUTOFF}:`,
    "money you paid in or took out does not count as growth, and dividends count as return.",
    ...(p.months.length
      ? ["Each cord is a month you held investments, drawn to the same scale: above the line they rose that month, below it they fell.",
        `${monthName(cutoffMonth)} is not drawn, because the year stops at ${CUTOFF}.`]
      : []),
    d.kind === "known"
      ? "Dividends count each day a payer paid you, net of tax withheld where your broker reports it."
      : `There is no dividend total for ${year}: ${d.reason}.`,
  ].join(" ");

  return {
    id: "portfolio",
    title: "Your investments",
    /* --- #160 --- */ shareable: true, /* --- end #160 --- */
    surface: s,
    body: (
      <>
        <h2 className="wr-rise">Your investments returned</h2>
        <div className="wr-fig wr-rise" style={{ ...rise(0.15), fontSize: "25cqw", color: s.accent, marginTop: "2cqh" }}><CountUp text={twr} delay={0.15} /></div>
        {p.months.length ? (
          <div style={{ marginTop: "3cqh" }}>
            <Figure w={100} h={84} labels={p.months.map((m, i) => ({ x: xOf(i), y: 76, t: short(m.month), a: "c" }))}>
              <Primary x1={2} y={MID} x2={98} color={s.fg} ply={s.bg} />
              {p.months.map((m, i) => (
                <Pendant key={m.month} x={xOf(i)} y0={MID} len={-m.pct * scale}
                  color={m.pct >= 0 ? s.cords[0] : s.cords[1]} w={1.7} at={0.2 + i * 0.06} ply={s.bg} sway={0.4} />
              ))}
            </Figure>
          </div>
        ) : null}
        {swing ? <p className="wr-lede wr-rise" style={rise(1.1)}>{swing}.</p> : null}
        {d.kind === "known" ? (
          <p className="wr-lede wr-rise" style={{ ...rise(1.2), marginTop: "auto" }}>
            {d.count === 0
              ? "You received no dividends."
              : <>You received {count(d.count, "dividend payment")}, <Money n={d.total} currency={currency} /> in total.</>}
          </p>
        ) : null}
      </>
    ),
    srList: [
      `Your investments returned ${twr} from ${dayMonth(w.from)} to ${CUTOFF}`,
      ...p.months.map((m) => `${monthName(m.month)}: ${signedPercent(m.pct)}`),
      ...(p.bestMonth && p.worstMonth ? [
        `Your best month was ${monthName(p.bestMonth.month)}, ${signedPercent(p.bestMonth.pct)}`,
        `Your worst month was ${monthName(p.worstMonth.month)}, ${signedPercent(p.worstMonth.pct)}`,
      ] : []),
      ...(d.kind === "known"
        ? [d.count === 0 ? "You received no dividends"
          : `You received ${count(d.count, "dividend payment")}, ${moneyText(d.total, currency)} in total`]
        : []),
    ],
    how,
  };
};

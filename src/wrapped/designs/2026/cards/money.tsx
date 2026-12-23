import type { CSSProperties } from "react";
import { Money } from "@/components/ui/money";
import { money as moneyText } from "@/lib/format";
import type { CardBuilder } from "@/wrapped/types";
import { SURFACES } from "../surfaces";
import { digitsOf, Figure, Knots, knotRows, Pendant, placesFor, Primary } from "../cords";
import { count, dayMonth, lastCounted, listOf, monthName, percent } from "../copy";

/* ---------------------------------------------------------------------------
   Card 2: money in, money out, and the savings rate (proposal § 5, Money).

   THE RATE IS ADR-0028's, the one Cashflow shows: what went into savings and
   investments divided by money in. The prototype's "How we know" described a
   different rate (income minus spending, over income), which would have put a
   figure on this card that no other screen in the app agrees with. The text below
   says what the figure is.

   A LEFT-OUT LINE IS NOT A DASH (§ 6). When this year's rate is withheld the card
   shows no percentage at all, and last year's goes with it, since there is
   nothing to compare it to. When only last year's is withheld (a source that
   started this year, a month typed in by hand in one window and not the other),
   its line is left off. Each reason is in "How we know", one tap away.

   AMOUNTS GO THROUGH `<Money>`, so privacy mode masks them here as it does
   everywhere else. The screen-reader list keeps the figure, as every list does.
--------------------------------------------------------------------------- */

const rise = (d: number) => ({ "--d": `${d}s` }) as CSSProperties;

/** Which whole months cost more than came in, named; null when there are no whole months to speak of. */
function overLine(over: string[], whole: string[]): string | null {
  if (whole.length === 0) return null;
  if (over.length === 0) {
    const span = whole.length === 1 ? `in ${monthName(whole[0]!)}`
      : `in every month from ${monthName(whole[0]!)} to ${monthName(whole.at(-1)!)}`;
    return `You spent no more than you earned ${span}`;
  }
  if (over.length === 1) return `${monthName(over[0]!)} was the only month you spent more than you earned`;
  if (over.length <= 3) return `You spent more than you earned in ${listOf(over.map(monthName))}`;
  return `You spent more than you earned in ${over.length} months`;
}

/* --- #158 --- */
/* THE POPULATION LINE (proposal § 8) is a national statistic from the reader's
   jurisdiction pack, frozen with the year. It measures saving differently from
   Khipu (saving over disposable income, not investing over money in), so it sits
   under the figures as a rough comparison, and "How we know" says so. No pack
   figure, no line: never a placeholder. */
const longDate = (iso: string) => new Date(`${iso}T00:00:00Z`)
  .toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const oneDecimal = (n: number) => `${n.toLocaleString("en-GB", { maximumFractionDigits: 1 })}%`;
/* --- end #158 --- */

export const money: CardBuilder = ({ year, facts, benchmarks }) => {
  const s = SURFACES.indigo;
  const { money: m, currency, window: w } = facts;
  const rate = m.savingsRate.kind === "known" ? percent(m.savingsRate.value) : null;
  const before = rate && m.lastYearSavingsRate.kind === "known" ? percent(m.lastYearSavingsRate.value) : null;
  const over = overLine(m.monthsSpentOverIncome, w.wholeMonths);

  /* The cords: In and Out to one scale, the longer one 112 units. Knots spell each
     figure's first two digits in the larger figure's places (`placesFor`). */
  const top = Math.max(m.moneyIn, m.spent);
  const L = 112;
  const { unit, labels } = placesFor(top);
  const din = digitsOf(m.moneyIn, unit), dout = digitsOf(m.spent, unit);
  const rows = knotRows(12, [din, dout]);
  const lin = top > 0 ? (m.moneyIn / top) * L : 0;
  const lout = top > 0 ? (m.spent / top) * L : 0;

  const last = lastCounted(w) ?? w.through;
  /* --- #158 --- */
  const pop = benchmarks?.householdSavingRate;
  const population = pop
    ? `Households in ${pop.countryName} saved ${oneDecimal(pop.value)} of their disposable income in ${pop.period}, according to ${pop.source}`
    : null;
  /* --- end #158 --- */
  const how = [
    `Money in is what reached your income categories from ${dayMonth(w.from)} to ${dayMonth(last)} ${year}.`,
    "Spent is your fixed and everyday spending over the same days; what you moved into savings and investments is not in it.",
    "Your savings rate is what went into savings and investments divided by money in, the same rate Cashflow shows for a month.",
    ...(facts.intro.unconverted
      ? [`These amounts leave out ${count(facts.intro.unconverted, "transaction")} in a currency with no exchange rate on ${facts.intro.unconverted === 1 ? "its" : "their"} day.`]
      : []),
    ...(m.savingsRate.kind === "withheld" ? [`There is no savings rate for ${year}: ${m.savingsRate.reason}.`] : []),
    ...(rate && m.lastYearSavingsRate.kind === "withheld" ? [`${year - 1}'s rate is left out: ${m.lastYearSavingsRate.reason}.`] : []),
    ...(top > 0 ? ["The two cords are drawn to the same scale, and the knots spell each figure to its first two digits."] : []),
    /* --- #158 --- */
    ...(pop ? [`The ${pop.countryName} figure is ${pop.source}'s for ${pop.period}, published ${longDate(pop.published)} (${pop.url}): ${pop.measures}.`
      + " It measures saving differently from your savings rate, so treat it as a rough comparison."] : []),
    /* --- end #158 --- */
  ].join(" ");

  return {
    id: "money",
    title: "Money in, money out",
    /* --- #160 --- */ shareable: true, /* --- end #160 --- */
    surface: s,
    body: (
      <>
        <h2 className="wr-rise">You earned <Money n={m.moneyIn} currency={currency} /> and spent <Money n={m.spent} currency={currency} />.</h2>
        <div className="wr-split" style={{ marginTop: "3cqh" }}>
          {top > 0 ? (
            <Figure w={48} h={128} labels={[
              { x: 21, y: rows.mid[0] ?? 0, t: labels[0], a: "r" }, { x: 21, y: rows.mid[1] ?? 0, t: labels[1], a: "r" },
              { x: 26, y: 6 + lin, t: "In", a: "c b" }, { x: 38, y: 6 + lout, t: "Out", a: "c b" },
            ]}>
              <Primary x1={14} y={4} x2={46} color={s.fg} ply={s.bg} />
              <Pendant x={26} y0={4} len={lin} color={s.cords[0]} w={1.5} at={0.2} ply={s.bg} />
              <Pendant x={38} y0={4} len={lout} color={s.cords[2]} w={1.5} at={0.35} ply={s.bg} />
              <Knots x={26} rows={rows} digits={din} color={s.cords[0]} ring={s.bg} at={0.5} />
              <Knots x={38} rows={rows} digits={dout} color={s.cords[2]} ring={s.bg} at={0.7} />
            </Figure>
          ) : <div />}
          <div className="wr-stack">
            {rate ? (
              <>
                <p className="wr-lede wr-rise" style={rise(0.9)}>You saved</p>
                <div className="wr-fig wr-rise" style={{ ...rise(0.95), fontSize: "23cqw", color: s.accent }}>{rate}</div>
                <p className="wr-lede wr-rise" style={rise(1.1)}>
                  of what you earned.{before ? ` In ${year - 1} it was ${before}.` : ""}
                </p>
              </>
            ) : null}
            {over ? <p className="wr-lede wr-rise" style={rise(1.2)}>{over}.</p> : null}
          </div>
        </div>
        {/* --- #158 --- */}
        {population ? <p className="wr-small wr-foot wr-rise" style={rise(1.3)}>{population}.</p> : null}
        {/* --- end #158 --- */}
      </>
    ),
    srList: [
      `Money in: ${moneyText(m.moneyIn, currency)}`,
      `Spent: ${moneyText(m.spent, currency)}`,
      ...(rate ? [`You saved ${rate} of what you earned`] : []),
      ...(before ? [`In ${year - 1} it was ${before}`] : []),
      ...(over ? [over] : []),
      /* --- #158 --- */
      ...(population ? [population] : []),
      /* --- end #158 --- */
    ],
    how,
  };
};

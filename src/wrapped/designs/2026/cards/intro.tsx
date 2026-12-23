import type { CSSProperties } from "react";
import type { CardBuilder } from "@/wrapped/types";
import { SURFACES } from "../surfaces";
import { Figure, Fray, Pendant, Primary } from "../cords";
import { count, dayMonth, lastCounted, listOf, monthName, unconvertedLine } from "../copy";

/* ---------------------------------------------------------------------------
   Card 1: what the story rests on (proposal § 5, Intro).

   HOW MANY TRANSACTIONS AND SOURCES, AND THE ONE CAVEAT. A reader who knows the
   story counts 1,284 transactions from three sources can judge every card after
   it. The caveat is the partial month left out because a monthly total claims it
   (`facts.intro.partialMonthLeftOut`), and the Sources whose last sync failed when
   the year was wrapped (#153): the story counts each of those up to the sync before.

   THE CORDS ARE ALL ONE LENGTH. The prototype hung each month's spending here,
   to scale, but version 1 of the facts holds no month-by-month series, and a cord
   whose length cannot be defended is not drawn. Equal cords say only "this many
   months", which the facts do hold; the frayed one is the cutoff's month. The
   Months card draws the lengths, from its own facts.
--------------------------------------------------------------------------- */

const rise = (d: number) => ({ "--d": `${d}s` }) as CSSProperties;

export const intro: CardBuilder = ({ year, facts, syncFailures = [] }) => {
  const s = SURFACES.cream;
  const { intro: i, window: w } = facts;
  const months = [...w.wholeMonths, ...(w.partialMonth ? [w.partialMonth] : [])];
  const basis = `${count(i.transactions, "transaction")} from ${count(i.sources, "source")}`;
  const last = lastCounted(w);
  const counted = last ? `Counted from ${dayMonth(w.from)} to ${dayMonth(last)} ${year}` : null;
  const left = i.partialMonthLeftOut;
  const caveat = left
    ? `${monthName(left.month)} is left out: ${listOf(left.coveredBy)} ${left.coveredBy.length === 1 ? "gives" : "give"} it as one monthly total, which cannot be cut at ${dayMonth(w.through)}.`
    : null;
  const unsynced = syncFailures.length
    ? `${listOf(syncFailures)} could not be synced when you wrapped your year, so ${syncFailures.length === 1 ? "it is counted up to its" : "they are counted up to their"} last sync.`
    : null;
  /* A total short by lines it could not convert is a coverage gap like the two above (#152 review). */
  const unconverted = unconvertedLine(i.unconverted);
  /* The Actor could not sync (review of #153): the whole story rests on the last sync before it. */
  const skipped = i.syncSkipped
    ? "Your sources were not synced when you wrapped your year, so each is counted up to its last sync."
    : null;

  return {
    id: "intro",
    title: "Your year in money",
    surface: s,
    body: (
      <>
        <Figure w={100} h={60}>
          <Primary x1={2} y={3} x2={98} color={s.fg} ply={s.bg} />
          {months.map((m, n) => {
            const x = 7 + n * (86 / Math.max(1, 11));
            const frayed = m === w.partialMonth;
            return (
              <g key={m}>
                <Pendant x={x} y0={3} len={44} color={s.cords[n % s.cords.length]!} w={1.15} at={0.1 + n * 0.05} ply={s.bg} />
                {frayed ? <Fray x={x} y={47} color={s.cords[3]} /> : null}
              </g>
            );
          })}
        </Figure>
        <div className="wr-fig wr-rise" style={{ ...rise(0.5), fontSize: "36cqw", marginTop: "3cqh" }}>{year}</div>
        <h2 className="wr-rise" style={rise(0.65)}>Your year in money.</h2>
        <p className="wr-lede wr-rise" style={rise(0.8)}>Based on {basis}.</p>
        <div className="wr-foot wr-rise" style={rise(0.95)}>
          {counted ? <p className="wr-small">{counted}.</p> : null}
          {caveat ? <p className="wr-small">{caveat}</p> : null}
          {skipped ? <p className="wr-small">{skipped}</p> : null}
          {unsynced ? <p className="wr-small">{unsynced}</p> : null}
          {unconverted ? <p className="wr-small">{unconverted}</p> : null}
        </div>
      </>
    ),
    srList: [
      `Your ${year} in money`,
      basis,
      ...(counted ? [counted] : []),
      ...(caveat ? [caveat.replace(/\.$/, "")] : []),
      ...(skipped ? [skipped.replace(/\.$/, "")] : []),
      ...(unsynced ? [unsynced.replace(/\.$/, "")] : []),
      ...(unconverted ? [unconverted.replace(/\.$/, "")] : []),
    ],
    how: `Every transaction dated from ${dayMonth(w.from)} to ${dayMonth(last ?? w.through)} ${year}, from every source you have connected or imported. `
      + "Each cord at the top is one month. They are all the same length, because this card counts months and does not measure them."
      + (w.partialMonth ? ` The frayed cord is ${monthName(w.partialMonth)}, counted to ${dayMonth(w.through)}.` : ""),
  };
};

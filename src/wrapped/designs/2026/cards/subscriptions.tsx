import type { CSSProperties } from "react";
import { Money } from "@/components/ui/money";
import { money as moneyText } from "@/lib/format";
import { CountUp } from "@/components/wrapped/CountUp";
import type { CardBuilder } from "@/wrapped/types";
import { SURFACES } from "../surfaces";
import { Figure, Pendant, Primary } from "../cords";
import { count, CUTOFF, dayMonth, windowWords } from "../copy";

/* ---------------------------------------------------------------------------
   Card 7: the subscriptions you track (#155, proposal § 5 and § 13.1).

   WHAT THEY COST A YEAR, NOT WHAT WAS PAID IN IT. The owner settled this (§ 13.1):
   the figure is the `perYear` Subscriptions shows, summed, and the card says "a
   year" so it cannot be read as the year's payments. A subscription with no price
   yet is counted and named as left out; a cost the facts withheld leaves the face,
   with its reason behind "How we know".

   THE CORDS ARE ALL ONE LENGTH. The prototype hung each subscription's cost to
   scale, but the facts hold the total, not each one's price, and a cord whose
   length cannot be defended is not drawn. Equal cords say "this many", which the
   facts do hold. Past `MAX_CORDS` they would be a smear, so the drawing is left
   out and the number carries the card.

   THE NEWEST ONE'S NAME IS THE READER'S (`READER_NAMED`); this card is not one of
   the shareable four.
--------------------------------------------------------------------------- */

const rise = (d: number) => ({ "--d": `${d}s` }) as CSSProperties;

const MAX_CORDS = 24;

export const subscriptions: CardBuilder = ({ year, facts }) => {
  const sub = facts.subscriptions;
  if (!sub) return null;
  const s = SURFACES.cream;
  const { currency, window: w } = facts;
  const n = sub.count;
  const cost = sub.costPerYear.kind === "known" ? sub.costPerYear.value : null;
  const since = sub.newest.since.startsWith(`${year}-`) ? dayMonth(sub.newest.since) : `${dayMonth(sub.newest.since)} ${sub.newest.since.slice(0, 4)}`;
  const newest = `The newest is ${sub.newest.name}, since ${since}`;
  const costLead = n === 1 ? "It costs" : "Together they cost";
  const unpriced = sub.unpriced > 0
    ? cost !== null
      ? `That leaves out ${sub.unpriced} with no price yet`
      : `${sub.unpriced} ${sub.unpriced === 1 ? "has" : "have"} no price yet`
    : null;
  const active = `${n === 1 ? "subscription was" : "subscriptions were"} active in ${year}`;
  const cords = n <= MAX_CORDS;

  const how = [
    `The subscriptions you keep track of on the Subscriptions page that were running at any point ${windowWords(w)}, including any that ended during the year.`,
    `The cost is what they cost a year, not what you paid during it: each one's price over a year, added together, in ${currency} at ${CUTOFF}.`,
    ...(sub.costPerYear.kind === "withheld" ? [`There is no cost a year: ${sub.costPerYear.reason}.`] : []),
    ...(sub.unpriced > 0 && cost !== null ? [`${count(sub.unpriced, "subscription")} with no price yet ${sub.unpriced === 1 ? "is" : "are"} counted and not costed.`] : []),
    ...(cords ? ["Each cord is one subscription. They are all the same length, because this card counts them and does not measure them."] : []),
  ].join(" ");

  return {
    id: "subscriptions",
    title: "Subscriptions",
    surface: s,
    body: (
      <>
        <div className="wr-fig wr-rise" style={{ ...rise(0.2), fontSize: "44cqw" }}><CountUp text={n.toLocaleString("en-GB")} delay={0.2} /></div>
        <h2 className="wr-rise" style={rise(0.3)}>{active}.</h2>
        {cords ? (
          <div style={{ marginTop: "4cqh" }}>
            <Figure w={100} h={56}>
              <Primary x1={4} y={4} x2={96} color={s.fg} ply={s.bg} />
              {Array.from({ length: n }, (_, i) => (
                <Pendant key={i} x={n === 1 ? 50 : 8 + i * (84 / (n - 1))} y0={4} len={46}
                  color={s.cords[i % s.cords.length]!} w={1.4} at={0.1 + i * 0.05} ply={s.bg} />
              ))}
            </Figure>
          </div>
        ) : null}
        <div className="wr-foot">
          {cost !== null ? (
            <p className="wr-lede wr-rise" style={rise(1)}>{costLead} <Money n={cost} currency={currency} /> a year.</p>
          ) : null}
          {unpriced ? <p className="wr-small wr-rise" style={rise(1.05)}>{unpriced}.</p> : null}
          <p className="wr-small wr-rise" style={rise(1.1)}>{newest}.</p>
        </div>
      </>
    ),
    srList: [
      `${n.toLocaleString("en-GB")} ${active}`,
      ...(cost !== null ? [`${costLead} ${moneyText(cost, currency)} a year`] : []),
      ...(unpriced ? [unpriced] : []),
      newest,
    ],
    how,
  };
};

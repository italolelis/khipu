import type { CSSProperties } from "react";
import { Money } from "@/components/ui/money";
import { money as moneyText } from "@/lib/format";
import { CountUp } from "@/components/wrapped/CountUp";
import type { CardBuilder } from "@/wrapped/types";
import { SURFACES } from "../surfaces";
import { Figure, Knots, knotRows, Pendant } from "../cords";
import { lastCounted, numberWord, windowWords } from "../copy";

/* ---------------------------------------------------------------------------
   Card 4: the place you went most, and the place you spent the most (#155,
   proposal § 5, Merchant).

   A VISIT IS A DAY YOU PAID THERE. The facts count distinct days, not payments
   (`lib/wrapped/merchants.ts`), and the card says so: "You paid there on 148
   days", never "148 visits" with no word on what a visit is.

   ONE CORD, KNOTTED, NOT MEASURED. There is one figure to draw and nothing to
   compare it with, so the cord's length says nothing; its knots spell the count,
   one row per decimal place, each row labelled. "How we know" spells the knots out.

   THE RHYTHM IS A ROUNDED RATE, IN WORDS, AND ONLY WHEN IT IS AT LEAST TWO. "About
   three a week" is the count over the weeks counted. Below two a week it is said a
   month; below two a month it is not said, because "about one a month" reads as a
   habit the count does not show.

   NAMES ARE THE READER'S DATA (`READER_NAMED`). They are on this card's face, and
   this card is not one of the shareable four (proposal § 11).
--------------------------------------------------------------------------- */

const rise = (d: number) => ({ "--d": `${d}s` }) as CSSProperties;

const DAY = 86_400_000;
/** Each place: its word, singular and plural, and its label beside the knots. */
const PLACES = [["hundred", "hundreds", "100s"], ["ten", "tens", "10s"], ["one", "ones", "1s"]] as const;

/** "about three a week", "about four a month", or null when the rate is under two a month. */
function rhythmOf(days: number, from: string, to: string): string | null {
  const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY + 1;
  if (!(span > 0)) return null;
  const perWeek = Math.round(days / (span / 7));
  if (perWeek >= 2) return `about ${numberWord(perWeek)} a week`;
  const perMonth = Math.round(days / (span / (365.25 / 12)));
  return perMonth >= 2 ? `about ${numberWord(perMonth)} a month` : null;
}

export const merchant: CardBuilder = ({ year, facts }) => {
  const m = facts.merchant;
  if (!m) return null;
  const s = SURFACES.terra;
  const { currency, window: w } = facts;
  const { name, days } = m.mostVisited;
  const last = lastCounted(w) ?? w.through;
  const rhythm = rhythmOf(days, w.from, last);
  const spent = m.mostSpent.kind === "known" ? m.mostSpent : null;
  const same = spent?.name === name;

  /* The knots: the count's own places, highest nearest the top. */
  const digits = String(days).split("").map(Number);
  const places = PLACES.slice(PLACES.length - digits.length);
  const rows = knotRows(36, [digits]);
  const spelled = digits.map((d, i) => `${d} ${places[i]![d === 1 ? 0 : 1]}`);
  const knotted = spelled.length > 1 ? `${spelled.slice(0, -1).join(", ")} and ${spelled.at(-1)}` : spelled[0];

  const spentLine = spent
    ? same ? "It is also where you spent the most" : `You spent the most at ${spent.name}`
    : null;

  const how = [
    "A visit is a day you paid there, however many payments you made that day.",
    "Places are grouped the way Subscriptions groups merchants, so two spellings of one shop count as one.",
    `The cord's knots spell ${days}: ${knotted}.`,
    `The place you spent the most at is ranked on your fixed and everyday spending ${windowWords(w)}, the spending the money card counts.`,
    ...(m.mostSpent.kind === "withheld" ? [`No place is named for the most money: ${m.mostSpent.reason}.`] : []),
    ...(spent && m.unconverted > 0
      ? [`${m.unconverted} ${m.unconverted === 1 ? "payment is" : "payments are"} left out of the amounts, because ${m.unconverted === 1 ? "its currency" : "their currencies"} had no exchange rate on the day.`]
      : []),
  ].join(" ");

  return {
    id: "merchant",
    title: "Where you went",
    surface: s,
    body: (
      <>
        <h2 className="wr-rise">Your most visited place was {name}.</h2>
        <div className="wr-split" style={{ gridTemplateColumns: "30% 1fr", marginTop: "3cqh" }}>
          <Figure w={30} h={124} labels={rows.mid.map((y, i) => ({ x: 17, y, t: places[i]![2], a: "lm" }))}>
            <Pendant x={12} y0={0} len={122} color={s.cords[0]} w={1.6} at={0.1} ply={s.bg} />
            <Knots x={12} rows={rows} digits={digits} color={s.cords[1]} ring={s.bg} at={0.3} w={1.6} />
          </Figure>
          <div className="wr-stack">
            <div className="wr-fig wr-rise" style={{ ...rise(0.4), fontSize: "34cqw", color: s.accent }}><CountUp text={days.toLocaleString("en-GB")} delay={0.4} /></div>
            <p className="wr-lede wr-rise" style={rise(0.6)}>
              {days === 1 ? "day" : "days"} you paid there{rhythm ? `, ${rhythm}` : ""}.
            </p>
          </div>
        </div>
        {spent ? (
          <p className="wr-lede wr-rise wr-foot" style={rise(1)}>
            {spentLine}: <Money n={spent.amount} currency={currency} />.
          </p>
        ) : null}
      </>
    ),
    srList: [
      `Your most visited place was ${name}`,
      `You paid there on ${days.toLocaleString("en-GB")} ${days === 1 ? "day" : "days"}${rhythm ? `, ${rhythm}` : ""}`,
      ...(spent ? [`${spentLine}: ${moneyText(spent.amount, currency)}`] : []),
    ],
    how,
  };
};

import type { CSSProperties } from "react";
import type { TravelFacts } from "@/lib/wrapped/facts";
import type { CardBuilder } from "@/wrapped/types";
import { SURFACES } from "../surfaces";
import { digitsOf, Figure, Knots, knotRows, Pendant, placesFor, Primary } from "../cords";
import { countryName, dayMonth, lastCounted, listOf } from "../copy";

/* ---------------------------------------------------------------------------
   Card 5: where you paid (proposal § 9, #157).

   THREE VERSIONS, CHOSEN BY THE FACTS, NEVER BY A GUESS:
     - abroad: a recorded country that is not home. The counts lead, and the
       country abroad with the most days is named;
     - home: every recorded country is home ("1 country all year: Germany"). When
       the count is a floor, a Source may have paid abroad unrecorded, so the card
       says what is known ("You paid in at least 1 country: Germany") and makes no
       claim about the whole year;
     - none: no payment had a recorded country, so the facts carry no `travel`
       and the card is left out. A home year on no evidence is a claim the data
       cannot make.

   "AT LEAST" IS THE FACTS' `atLeast`: a Source cannot record a country, or what a
   foreign payment charged, or only started to partway through the year. It is said once, next to
   the count it qualifies, so "at least 5 countries and 3 currencies" never makes
   an exact currency count read as a floor, or the reverse.

   NO RESIDENCE, NO HOME. When the reader has not set a country of residence the
   card counts countries and lists their days and calls none of them home or
   abroad, and names no "most visited": it would be home, most likely, said as if
   it were a trip (AGENTS.md: if the jurisdiction is unknown, say nothing about it).

   THE CORDS: one per country abroad, its length the days paid there, to scale.
   Only the named country carries knots, because only it has a figure in the
   caption; the four with the most days are drawn, so the labels stay legible,
   and the list holds every one. Country names are on the face and in the list,
   never on a share image (`SHARE_ALLOW_LIST` holds the count and its "at least" only).
--------------------------------------------------------------------------- */

const rise = (d: number) => ({ "--d": `${d}s` }) as CSSProperties;
const DRAWN = 4;
const L = 66;

const countries = (n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? "country" : "countries"}`;
const currencies = (n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? "currency" : "currencies"}`;
const days = (n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? "day" : "days"}`;

/** The heading's counts, with "at least" against the count it qualifies and nowhere else. */
function counts(t: TravelFacts): string {
  const c = countries(t.countries.count), k = currencies(t.currencies.codes.length);
  if (t.countries.atLeast && t.currencies.atLeast) return `You paid in at least ${c} and ${k}`;
  if (t.countries.atLeast) return `You paid in ${k} and at least ${c}`;
  if (t.currencies.atLeast) return `You paid in ${c} and at least ${k}`;
  return `You paid in ${c} and ${k}`;
}

/* "DID NOT RECORD EVERY", NOT "CANNOT RECORD": a Source on the list either cannot, or only
   started recording partway through the year (`facts.ts`, travel). Both leave payments with
   no country, and that is all the sentence claims. */
const CAVEAT = "Some of your Sources did not record where every payment was made, so there may be more";

function howOf(
  year: number, facts: Parameters<CardBuilder>[0]["facts"], t: TravelFacts, drawn: number, abroad: number, topDays: number | null,
): string {
  const last = lastCounted(facts.window) ?? facts.window.through;
  return [
    "A country counts only when your bank records where you paid. Khipu never works it out from a shop's name or a currency.",
    `A day counts when you made at least one payment in that country, from ${dayMonth(facts.window.from)} to ${dayMonth(last)} ${year}. Refunds and moves between your own accounts are not payments.`,
    `Currencies are the ones your payments were made in, plus ${facts.currency}, the currency Khipu reports in.`,
    ...(t.noCountry.length ? [`${listOf(t.noCountry)} did not record where every payment was made, so there may be more countries.`] : []),
    ...(t.noOriginalAmount.length
      ? [`${listOf(t.noOriginalAmount)} did not record what every payment in another currency charged, so there may be more currencies.`] : []),
    ...(t.home === null ? ["Your country of residence is not set, so no country is called home or abroad."] : []),
    ...(abroad > 0 ? [
      "Each cord is a country, its length the days you paid there, to scale.",
      ...(topDays !== null ? [`The knots on the longest spell its days${topDays >= 100 ? " to the first two digits" : ""}.`] : []),
      ...(abroad > drawn ? [`The ${drawn} with the most days are drawn.`] : []),
    ] : []),
  ].join(" ");
}

export const travel: CardBuilder = ({ year, facts }) => {
  const t = facts.travel;
  if (!t || t.days.length === 0) return null;
  const s = SURFACES.indigo;
  const home = t.home ? countryName(t.home) : null;
  const homeYear = t.home !== null && t.days.every((d) => d.country === t.home);
  const caveat = t.countries.atLeast ? CAVEAT : null;
  const listed = t.days.map((d) => `${countryName(d.country)}${d.country === t.home ? ", home" : ""}: ${days(d.days)} with a payment`);

  if (homeYear) {
    const homeDays = t.days[0]!.days;
    const floor = t.countries.atLeast;
    const lead = floor ? `You paid in at least 1 country: ${home}` : `1 country all year: ${home}`;
    /* One currency at home is the reporting currency itself: not worth a line. */
    const more = t.currencies.codes.length > 1
      ? `You paid in ${t.currencies.atLeast ? "at least " : ""}${currencies(t.currencies.codes.length)}` : null;
    return {
      id: "travel",
      title: "Close to home",
      surface: s,
      body: (
        <>
          {floor ? (
            <h2 className="wr-rise">{lead}.</h2>
          ) : (
            <>
              <div className="wr-fig wr-rise" style={{ fontSize: "44cqw", color: s.accent }}>1</div>
              <h2 className="wr-rise" style={rise(0.1)}>country all year: {home}.</h2>
            </>
          )}
          <Figure w={100} h={30} labels={[{ x: 2, y: 4, t: `${home}, home`, a: "l" }]}>
            <Primary x1={2} y={16} x2={98} color={s.fg} ply={s.bg} />
          </Figure>
          <p className="wr-lede wr-rise" style={rise(0.9)}>You paid on {days(homeDays)} there.</p>
          {more ? <p className="wr-lede wr-rise" style={rise(1)}>{more}.</p> : null}
          {caveat ? <p className="wr-small wr-foot wr-rise" style={rise(1.1)}>{caveat}.</p> : null}
        </>
      ),
      srList: [lead, `${home}: ${days(homeDays)} with a payment`, ...(more ? [more] : []), ...(caveat ? [caveat] : [])],
      how: howOf(year, facts, t, 0, 0, null),
    };
  }

  /* Abroad, or every country when there is no home to stand outside of. */
  const away = t.days.filter((d) => d.country !== t.home);
  const top = t.home !== null ? away[0] : undefined;
  const drawn = away.slice(0, DRAWN);
  const max = Math.max(1, ...drawn.map((d) => d.days));
  const { unit, labels } = placesFor(max);
  const topDigits = top ? digitsOf(top.days, unit) : [];
  const rows = knotRows(15, top ? [topDigits] : []);
  const x = (i: number) => (drawn.length === 1 ? 56 : 24 + (i * 66) / (drawn.length - 1));
  const len = (n: number) => (n / max) * L;
  const named = top ? `Outside ${home}, you paid on the most days in ${countryName(top.country)}: ${top.days}` : null;
  const heading = counts(t);

  return {
    id: "travel",
    title: "Where you paid",
    surface: s,
    body: (
      <>
        <h2 className="wr-rise">{heading}.</h2>
        <div style={{ marginTop: "4cqh" }}>
          <Figure w={100} h={96} labels={[
            ...(home ? [{ x: 2, y: 2, t: `${home}, home`, a: "l" }] : []),
            ...(top ? [{ x: 16, y: rows.mid[0] ?? 0, t: labels[0], a: "r" }, { x: 16, y: rows.mid[1] ?? 0, t: labels[1], a: "r" }] : []),
            ...drawn.map((d, i) => ({ x: x(i), y: 13 + len(d.days), t: `${countryName(d.country)}: ${d.days}`, a: `c${d === top ? " b" : ""}` })),
          ]}>
            <Primary x1={2} y={10} x2={98} color={s.fg} ply={s.bg} />
            {drawn.map((d, i) => (
              <Pendant key={d.country} x={x(i)} y0={10} len={len(d.days)} color={d === top ? s.cords[1] : s.cords[0]}
                w={1.4} at={0.2 + i * 0.1} ply={s.bg} />
            ))}
            {top ? <Knots x={x(0)} rows={rows} digits={topDigits} color={s.cords[1]} ring={s.bg} at={0.5} w={1.4} /> : null}
          </Figure>
        </div>
        {named ? <p className="wr-lede wr-foot wr-rise" style={rise(1.1)}>{named}.</p> : null}
        {caveat ? <p className={`wr-small wr-rise${named ? "" : " wr-foot"}`} style={rise(1.2)}>{caveat}.</p> : null}
      </>
    ),
    srList: [heading, ...listed, ...(named ? [named] : []), ...(caveat ? [caveat] : [])],
    how: howOf(year, facts, t, drawn.length, away.length, top?.days ?? null),
  };
};

import type { CSSProperties } from "react";
import type { CardBuilder } from "@/wrapped/types";
import { SURFACES } from "../surfaces";
import { listOf, percent, signedPercent } from "../copy";
import { artFor } from "../animals";
import { AnimalSvg, WeaveFrame } from "../animals/kit";
import { NAMES } from "./personality";

/* ---------------------------------------------------------------------------
   Card 10: the summary, the story's last card (#160, proposal § 10).

   NOTHING NEW. Every line here was on an earlier card, from the same facts, so
   the summary cannot disagree with the story it closes; "How we know" says so.
   The headline is the animal, so a snapshot wrapped before the personality
   existed has no summary (a builder returns null, the card is skipped).

   A LINE WHOSE FIGURE IS NOT THERE IS NOT THERE. A withheld savings rate or
   return, a card absent from the snapshot: the line goes, and with it the column
   heading when its column is empty. Never a dash, never a zero.

   NAMES ARE ON THE FACE, NOT ON THE SHARE IMAGE. The top Categories and the most
   visited place are the reader's own words (`READER_NAMED`); the story is theirs
   to read, and the image drawn when they share this card is built from the
   allow-list in `lib/wrapped/share.ts`, which carries none of them by default.
--------------------------------------------------------------------------- */

const rise = (d: number) => ({ "--d": `${d}s` }) as CSSProperties;
const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

export const summary: CardBuilder = ({ year, facts }) => {
  const p = facts.personality;
  if (!p) return null;
  const s = SURFACES.cream;
  const animal = p.result.kind === "animal" ? p.result.animal : null;
  const { name: artName, art } = artFor(animal);
  const name = animal ? `The ${NAMES[animal]}` : "The Egg";

  const categories = (facts.categories?.top ?? []).map((c) => c.name);
  const rate = facts.money.savingsRate.kind === "known" ? percent(facts.money.savingsRate.value) : null;
  const twr = facts.portfolio?.kind === "known" ? signedPercent(facts.portfolio.twr) : null;

  /* The year in counts: [the figure, the words after it, the sentence for a screen reader]. */
  const counts: [string, string, string][] = [];
  const t = facts.travel?.countries;
  if (t) {
    const n = plural(t.count, "country", "countries");
    counts.push([`${t.atLeast ? "at least " : ""}${t.count.toLocaleString("en-GB")}`, t.count === 1 ? "country" : "countries",
      `You paid in ${t.atLeast ? "at least " : ""}${n}`]);
  }
  const subs = facts.subscriptions;
  if (subs) counts.push([subs.count.toLocaleString("en-GB"), subs.count === 1 ? "subscription" : "subscriptions",
    `You had ${plural(subs.count, "subscription", "subscriptions")}`]);
  const visited = facts.merchant?.mostVisited;
  if (visited) counts.push([visited.days.toLocaleString("en-GB"), `${visited.days === 1 ? "day" : "days"} at ${visited.name}`,
    `You paid at ${visited.name} on ${plural(visited.days, "day", "days")}`]);

  return {
    id: "summary",
    title: `Your ${year}, wrapped`,
    surface: s,
    shareable: true,
    body: (
      <>
        <div className="wr-sum-head wr-rise">
          <div className="wr-sum-art"><WeaveFrame><AnimalSvg name={artName} art={art} /></WeaveFrame></div>
          <div>
            <div className="wr-fig" style={{ fontSize: "17cqw" }}>{year}</div>
            <p className="wr-lede" style={{ margin: 0 }}><b>{name}</b></p>
          </div>
        </div>
        {categories.length || counts.length ? (
          <div className="wr-sum-cols wr-rise" style={rise(0.3)}>
            {categories.length ? (
              <div><p className="wr-small">Top categories</p><ol>{categories.map((c) => <li key={c}>{c}</li>)}</ol></div>
            ) : null}
            {counts.length ? (
              <div><p className="wr-small">Your year</p><ul>
                {counts.map(([n, words]) => <li key={words}><b>{n}</b> {words}</li>)}
              </ul></div>
            ) : null}
          </div>
        ) : null}
        {rate || twr ? (
          <div className="wr-sum-cols wr-sum-big wr-rise" style={rise(0.45)}>
            {rate ? <div><p className="wr-small">Saved</p><div className="wr-fig">{rate}</div></div> : null}
            {twr ? <div><p className="wr-small">Investments</p><div className="wr-fig">{twr}</div></div> : null}
          </div>
        ) : null}
        <p className="wr-small wr-foot">Khipu Wrapped {year}</p>
      </>
    ),
    srList: [
      `Your ${year}, wrapped: ${animal ? `the ${NAMES[animal]}` : "the Egg"}`,
      ...(categories.length ? [`Your top categories: ${listOf(categories)}`] : []),
      ...(rate ? [`You saved ${rate} of what you earned`] : []),
      ...(twr ? [`Your investments returned ${twr}`] : []),
      ...counts.map(([, , said]) => said),
    ],
    how: "Everything on this card appears earlier in the story, from the same figures.",
  };
};

import type { CSSProperties } from "react";
import type { CardBuilder } from "@/wrapped/types";
import { SURFACES } from "../surfaces";
import { Cord, Figure } from "../cords";
import { dayMonth, lastCounted, percent } from "../copy";

/* ---------------------------------------------------------------------------
   Card 3: where the money went (proposal § 5, Categories; #154).

   FIVE TOP-LEVEL CATEGORIES, EACH A SHARE OF WHAT WAS SPENT. The shares are of
   `money.spent`, the figure the card before this one states, so the two cards can
   never disagree about what "spending" is. They need not add up to 100: what is not
   in the five, and spending with no Category, is the rest. Each cord's LENGTH is its
   share, against the largest of the five, so the drawing is to scale.

   THE RISE IS A COMPARISON, AND A COMPARISON MAY BE LEFT OUT (§ 6). When the years
   are not like for like there is no line at all, not a dash, and the reason is in
   "How we know". When they are and nothing rose, that is a fact about the year rather
   than a gap, but it is not said on the face: a Category the reader first spent on
   this year has no percentage, so "you spent less on all of these" could be false.
   "How we know" says exactly what was compared.

   THE NAME IS THE READER'S, AS TYPED. It is not lower-cased the way the prototype did
   ("more on travel"): a Category called "ING fees" or "Kita" would be misspelled.
--------------------------------------------------------------------------- */

const rise = (d: number) => ({ "--d": `${d}s` }) as CSSProperties;

export const categories: CardBuilder = ({ year, facts }) => {
  const c = facts.categories;
  if (!c || c.top.length === 0) return null;
  const s = SURFACES.ochre;
  const w = facts.window;
  const lead = c.top[0]!;
  const change = c.biggestChange;
  const rose = change.kind === "known" ? `You spent ${percent(change.rise)} more on ${change.name} than in ${year - 1}` : null;

  /* One row per Category, 24 units apart, hanging off a vertical primary cord. */
  const max = Math.max(...c.top.map((t) => t.share));
  const L = 88;
  const rows = c.top.map((t, i) => ({ ...t, y: 13 + i * 24, len: max > 0 ? (t.share / max) * L : 0 }));
  const height = 13 + (rows.length - 1) * 24 + 9;

  const last = lastCounted(w) ?? w.through;
  const how = [
    `Your five biggest top-level categories from ${dayMonth(w.from)} to ${dayMonth(last)} ${year}, each as a share of everything you spent: fixed and everyday spending, not what you moved into savings and investments.`,
    "A subcategory counts toward its parent.",
    ...(c.uncategorised > 0.005 ? ["Some of your spending has no category: it counts toward the total and is not ranked."] : []),
    ...(max > 0 ? ["Each cord's length is that category's share, drawn to scale against the largest."] : []),
    ...(change.kind === "known"
      ? [`The rise is against the same days of ${year - 1}, among the five, for categories you also spent on then.`]
      : change.kind === "none-rose"
        ? [`None of your top five that you also spent on in ${year - 1} cost more than in the same days of ${year - 1}.`]
        : [`The change against ${year - 1} is left out: ${change.reason}.`]),
  ].join(" ");

  return {
    id: "categories",
    title: "Your top five",
    surface: s,
    body: (
      <>
        <h2 className="wr-rise">You spent the most on {lead.name}.</h2>
        <div style={{ marginTop: "4cqh" }}>
          <Figure w={100} h={height} labels={rows.map((r, i) => ({ x: 6, y: r.y - 9.5, t: `${i + 1}  ${r.name} · ${percent(r.share)}`, a: "l" }))}>
            <Cord d={`M3 1 Q 2 ${height / 2} 3 ${height - 1}`} color={s.fg} w={1.8} at={0} ply={s.bg} />
            {rows.map((r, i) => (
              <Cord key={r.name} d={`M3 ${r.y} Q ${3 + r.len / 2} ${r.y + 1.2} ${3 + r.len} ${r.y}`}
                color={s.cords[i]!} w={2.4} at={0.15 + i * 0.12} ply={s.bg} />
            ))}
          </Figure>
        </div>
        {rose ? <p className="wr-lede wr-rise wr-foot" style={rise(1.2)}>{rose}.</p> : null}
      </>
    ),
    srList: [
      ...c.top.map((t, i) => `${i + 1}. ${t.name}, ${percent(t.share)} of what you spent`),
      ...(rose ? [rose] : []),
    ],
    how,
  };
};

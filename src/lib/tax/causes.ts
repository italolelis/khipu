/* ---------------------------------------------------------------------------
   A WITHHELD LINE'S CAUSES, AS A READER SEES THEM. Pure and generic: a pack
   writes causes (`WithheldCause`), and this turns them into the short list the
   drawer shows and the one line a card, the CSV and the API carry.

   GROUPED BY WHAT FILLS THEM. Seventeen securities with no type are one thing to
   do, so they are one entry naming seventeen subjects and one action, never
   seventeen clauses. Causes with no fix group by their headline, then by their
   sentence, so a duplicate said by two rules is said once.

   NO SENTENCE IS BUILT FROM ANOTHER. The old reason joined each rule's problems
   with semicolons and appended "and N more", and a fix that already ended in a
   full stop gained a second one. A cause here is a whole sentence or a headline,
   and the summary only ever counts.
--------------------------------------------------------------------------- */

import type { CauseFix, CauseSubject, WithheldCause } from "./types";

export type CauseGroup = {
  /** The cause's own sentence when it stands alone; the shared headline when several collapse. */
  headline: string;
  /** Every distinct subject named, in first-seen order. */
  subjects: string[];
  kind: CauseSubject["kind"] | null;
  count: number;
  fix: CauseFix | null;
};

const NOUNS: Record<CauseSubject["kind"], [string, string]> = {
  account: ["account", "accounts"],
  security: ["security", "securities"],
  loan: ["loan", "loans"],
  property: ["property", "properties"],
  payment: ["payment", "payments"],
  coin: ["coin", "coins"],
  year: ["year", "years"],
  purchase: ["purchase", "purchases"],
};

const keyOf = (c: WithheldCause): string =>
  c.fix ? `fix:${c.fix.kind}:${c.fix.label}` : c.group ? `group:${c.group}` : `text:${c.text}`;

const stop = (s: string): string => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

/** The causes, collapsed: one group per fix, else per headline, else per sentence, in first-seen order. */
export function causeGroups(causes: WithheldCause[]): CauseGroup[] {
  const by = new Map<string, { causes: WithheldCause[]; subjects: string[] }>();
  for (const c of causes) {
    const k = keyOf(c);
    let g = by.get(k);
    if (!g) { g = { causes: [], subjects: [] }; by.set(k, g); }
    if (c.about && g.subjects.includes(c.about.name)) continue;
    if (!c.about && g.causes.some((x) => x.text === c.text)) continue;
    g.causes.push(c);
    if (c.about) g.subjects.push(c.about.name);
  }
  return [...by.values()].map(({ causes: cs, subjects }) => {
    const first = cs[0]!;
    const many = cs.length > 1;
    return {
      headline: many ? first.group ?? first.fix?.label ?? stop(first.text) : stop(first.text),
      subjects,
      kind: first.about?.kind ?? null,
      count: cs.length,
      fix: first.fix ?? null,
    };
  });
}

/** One group as one sentence: its own when alone, "17 securities: no confirmed type." when collapsed. */
export function groupSentence(g: CauseGroup): string {
  if (g.count === 1 || !g.kind) return stop(g.headline);
  const noun = NOUNS[g.kind][1];
  const h = g.headline.replace(/\.$/, "");
  return `${g.count} ${noun}: ${h.charAt(0).toLowerCase()}${h.slice(1)}.`;
}

/** The causes in one line, for a card, the CSV and the API: the first group, and how many more there are. */
export function causeSummary(causes: WithheldCause[]): string {
  const groups = causeGroups(causes);
  if (!groups.length) return "";
  const head = groupSentence(groups[0]!);
  const rest = groups.length - 1;
  return rest ? `${head} And ${rest} more cause${rest === 1 ? "" : "s"}.` : head;
}

/** The first thing the reader can do, for the one primary action. */
export function firstFix(causes: WithheldCause[]): CauseFix | null {
  return causes.find((c) => c.fix)?.fix ?? null;
}

/** A cause with no subject and no fix, for a rule that has one plain sentence to say. */
export const because = (text: string, fix?: CauseFix): WithheldCause => ({ about: null, text: stop(text), ...(fix ? { fix } : {}) });

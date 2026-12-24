/* ---------------------------------------------------------------------------
   WHAT A SHARE IMAGE IS DRAWN FROM (#160, docs/research/wrapped-proposal.md § 11).

   AN ALLOW-LIST OF PATHS, NOT A SNAPSHOT WITH THE SECRETS FILTERED OUT. The image
   is drawn from `ShareInputs` and nothing else, and `shareInputs` builds one by
   copying the value at each listed path into a flat map keyed by that path. So a
   field a later ticket adds to the facts is NOT on the image until someone writes
   its path here, and a reviewer reads one list to know everything a shared image
   can say. A deny-list fails the other way: the new field is shared until somebody
   remembers to forbid it.

   TWO LISTS. `SHARE_ALLOW_LIST` (in `./facts.ts`, beside the shape it points into)
   is what the reader ticks on the sheet: ratios, counts, month names, and the one
   name the reader wrote, the top Category, which starts unticked. `SHARE_FRAME` is
   the animal and its traits: Khipu's reading of the year, never a word the reader's
   own data wrote, and no figure.

   ONE IMAGE PER SHAREABLE CARD. Each item names the cards whose image may carry it,
   and `SHARE_CARDS` says which images carry the frame: the personality's and the
   summary's, where the animal is the subject. A money card shared with a beaver on
   it says something the card did not.

   NEVER AN AMOUNT, A MERCHANT, AN ACCOUNT OR A COUNTRY NAME. Nothing on either
   list points at one, `share.test.ts` poisons every other corner of a snapshot to
   prove it, and a path must end at ONE value (a number, a string, a boolean, or a
   list of strings): a path naming a whole section is dropped rather than copied, so a
   typo on the list cannot hand the image a subtree.

   A WITHHELD FIGURE IS LEFT OFF. A rate is listed as its Figure's `value`, which a
   withheld Figure does not have, so the path resolves to nothing and the image has
   one line fewer. Never a dash and never a zero on a picture someone else will see.
--------------------------------------------------------------------------- */
import { READER_NAMED, SHARE_ALLOW_LIST, type ShareCard, type WrappedFacts } from "./facts";

export type { ShareCard };

/** Paths the personality's and the summary's images carry: the animal (or the Egg) and its traits. */
export const SHARE_FRAME = [
  "personality.result.kind",
  "personality.result.animal",
  "personality.result.traits",
] as const;

/** The cards that share an image, and whether that image carries the frame. */
export const SHARE_CARDS: Readonly<Record<ShareCard, { frame: boolean }>> = {
  money: { frame: false },
  portfolio: { frame: false },
  personality: { frame: true },
  summary: { frame: true },
};

export const isShareCard = (s: string): s is ShareCard => Object.hasOwn(SHARE_CARDS, s);

/** A value the image may hold: one figure, one name, a qualifier ("at least"), or a list of trait keys. */
export type ShareValue = number | string | boolean | readonly string[];

export type ShareInputs = {
  year: number;
  /** Which card's image this is. */
  card: ShareCard;
  /** Each allow-listed path that resolved to a value, keyed by the path. Nothing else. */
  facts: Partial<Record<string, ShareValue>>;
};

/** The value at `path`, own properties only, so `__proto__` or `constructor` reach nothing. */
function at(facts: WrappedFacts, path: string): unknown {
  let v: unknown = facts;
  for (const key of path.split(".")) {
    if (v === null || typeof v !== "object" || !Object.hasOwn(v, key)) return undefined;
    v = (v as Record<string, unknown>)[key];
  }
  return v;
}

const leaf = (v: unknown): v is ShareValue =>
  (typeof v === "number" && Number.isFinite(v))
  || typeof v === "string"
  || typeof v === "boolean"
  || (Array.isArray(v) && v.every((x) => typeof x === "string"));

/** Whether a path is one READER_NAMED lists, `*` matching any index. */
export function readerNamed(path: string): boolean {
  return READER_NAMED.some((pattern) =>
    new RegExp(`^${pattern.replace(/\./g, "\\.").replace(/\*/g, "\\d+")}$`).test(path));
}

/** The allow-list items `card`'s image may carry, in the list's order. */
export const shareItemsFor = (card: ShareCard) => SHARE_ALLOW_LIST.filter((s) => s.cards.includes(card));

/**
 * What `card`'s share image for `snapshot` is drawn from: the frame when that card
 * carries it, plus each path on the card's allow-list that `on` names. A name in
 * `on` that is not on the list, or not on this card's part of it, is ignored.
 */
export function shareInputs(snapshot: { year: number; facts: WrappedFacts }, card: ShareCard, on: readonly string[]): ShareInputs {
  const ticked = new Set(on);
  const paths = [
    ...(SHARE_CARDS[card].frame ? SHARE_FRAME : []),
    ...shareItemsFor(card).filter((s) => ticked.has(s.fact)).flatMap((s) => [s.fact, ...(s.with ?? [])]),
  ];
  const facts: ShareInputs["facts"] = {};
  for (const path of paths) {
    const v = at(snapshot.facts, path);
    if (leaf(v)) facts[path] = Array.isArray(v) ? [...v] : v;
  }
  return { year: snapshot.year, card, facts };
}

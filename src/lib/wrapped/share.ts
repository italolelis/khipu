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
   is what the reader ticks on the sheet: ratios, a count, and the one name, the top
   Category, which starts unticked. `SHARE_FRAME` is what every image carries, the
   animal and its traits: Khipu's reading of the year, never a word the reader's
   own data wrote, and no figure.

   NEVER AN AMOUNT, A MERCHANT, AN ACCOUNT OR A COUNTRY NAME. Nothing on either
   list points at one, `share.test.ts` poisons every other corner of a snapshot to
   prove it, and a path must end at ONE value (a number, a string, a boolean, or a
   list of strings): a path naming a whole section is dropped rather than copied, so a
   typo on the list cannot hand the image a subtree.

   A WITHHELD FIGURE IS LEFT OFF. A rate is listed as its Figure's `value`, which a
   withheld Figure does not have, so the path resolves to nothing and the image has
   one line fewer. Never a dash and never a zero on a picture someone else will see.
--------------------------------------------------------------------------- */
import { READER_NAMED, SHARE_ALLOW_LIST } from "./facts";
import type { WrappedFacts } from "./facts";

/** Paths every share image carries: the animal (or the Egg) and its traits. */
export const SHARE_FRAME = [
  "personality.result.kind",
  "personality.result.animal",
  "personality.result.traits",
] as const;

/** A value the image may hold: one figure, one name, a qualifier ("at least"), or a list of trait keys. */
export type ShareValue = number | string | boolean | readonly string[];

export type ShareInputs = {
  year: number;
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

/**
 * What the share image for `snapshot` is drawn from: the frame, plus each path on
 * the allow-list that `on` names. A name in `on` that is not on the list is ignored.
 */
export function shareInputs(snapshot: { year: number; facts: WrappedFacts }, on: readonly string[]): ShareInputs {
  const ticked = new Set(on);
  const paths = [...SHARE_FRAME, ...SHARE_ALLOW_LIST.filter((s) => ticked.has(s.fact)).flatMap((s) => [s.fact, ...(s.with ?? [])])];
  const facts: ShareInputs["facts"] = {};
  for (const path of paths) {
    const v = at(snapshot.facts, path);
    if (leaf(v)) facts[path] = Array.isArray(v) ? [...v] : v;
  }
  return { year: snapshot.year, facts };
}

import { invalidate } from "@/lib/cache";
import { DEFAULT_PREFERENCES, effectiveHorizon, type Preferences } from "@/lib/preferences";
import { today } from "@/lib/subscriptions/cadence";
import type { Scope } from "@/lib/scope";

export { DEFAULT_PREFERENCES } from "@/lib/preferences";
export type { Preferences, RiskTolerance } from "@/lib/preferences";

/* ---------------------------------------------------------------------------
   The user profile.

   One place that answers "who is this, and what do they want the numbers to
   mean". Two groups, and the split matters:

     IDENTITY    currency, residence. Changes what figures ARE.
     PREFERENCES thresholds and display. Changes what counts as worth flagging.

   A third group, the jurisdiction pack's tax questions and the marginal rate
   derived from them, left with the Tax pack (#177, ADR-0044). Residence stays
   as a plain fact about the reader: nothing in core reasons about tax from it.

   EVERY FIELD HAS A DEFENSIBLE DEFAULT. A profile that is entirely
      untouched must still produce a working app. Preferences are therefore
      merged over defaults, so a key added in a later version appears without a
      migration and an old stored blob never breaks.
--------------------------------------------------------------------------- */

/**
 * The reporting currency for a profile nobody has saved.
 *
 * NAMED ONCE, AND THAT IS THE POINT OF THE CONSTANT. It used to be spelled
 * `"EUR"` here and again as a `coalesce` inside each adapter's
 * `sql/base-currency.sql`, whose own comment warned in capitals that "THE TWO
 * MUST KEEP AGREEING, SO THE DEFAULT IS SPELLED THE SAME WAY". khipu-private#174 deleted
 * that query; this is the surviving copy.
 */
const DEFAULT_CURRENCY = "EUR";

export type Profile = {
  /** Read-only here — it comes from the Auth0 account. Edit it under Account, behind the avatar menu. */
  owner: string | null;
  currency: string;
  /** ISO 3166-1 alpha-2 country of residence, or null when the reader has not said. */
  residence: string | null;
  taxNotes: string | null;
  /**
   * What the reader does for a living, in their words, or null (#57, ADR-0037). An
   * About-you fact beside residence, not a preference: the reader confirms it per
   * Tax year. Its one reader, the Work expense proposal, left with #175; the field
   * stays, as every profile field does (#170).
   */
  occupation: string | null;
  preferences: Preferences;
};

const parseJson = <T,>(raw: string | null | undefined, fallback: T): T => {
  if (!raw) return fallback;
  try {
    return { ...fallback, ...(JSON.parse(raw) as object) } as T;
  } catch {
    return fallback;
  }
};

/**
 * The reporting currency, when that is the only field the caller wants.
 *
 * IT EXISTS BECAUSE `Reporting.baseCurrency()` DOES NOT ANY MORE. khipu-private#143 put that
 * method on the reporting port for one stated reason — the rollup needs the
 * base as a bound parameter, and `getProfile` was synchronous across fifty-odd
 * call sites — and khipu-private#174 is the batch that removed the reason. Two reads of
 * `meta.currency` with two spellings of the `EUR` default is a disagreement
 * nobody would find until a report and the settings page printed different
 * currencies, so there is one read of the column and one default, and they are
 * both here.
 *
 * IT READS THE ROW AND NOT THE `Profile`, which is the whole of why it is a
 * second function rather than reaching for `.currency` on one. A `Profile` also
 * needs the `users` row; the rollup wants three letters. One query.
 */
export async function getBaseCurrency(scope: Scope): Promise<string> {
  return (await scope.store.meta.read())?.currency ?? DEFAULT_CURRENCY;
}

export async function getProfile(scope: Scope): Promise<Profile> {
  /* TWO READS IN PARALLEL RATHER THAN IN SEQUENCE. They are independent, and
     this function is called on nearly every page — on Postgres a sequential
     pair is two round trips where one will do, and on SQLite the `Promise.all`
     costs nothing because both resolve already-computed values.

     THE NAME LIVES ON THE IDENTITY, NOT HERE. It used to be a free-text field
     on this form AND a field on the Auth0 account, which meant two answers to
     one question and no rule about which won. */
  const [m, user] = await Promise.all([
    scope.store.meta.read(),
    scope.store.users.current(),
  ]);
  const residence = m?.residence ?? null;
  const preferences = parseJson<Preferences>(m?.preferences, DEFAULT_PREFERENCES);

  return {
    owner: user?.name ?? user?.email ?? null,
    currency: m?.currency ?? DEFAULT_CURRENCY,
    residence,
    taxNotes: m?.taxNotes ?? null,
    occupation: m?.occupation ?? null,
    preferences,
  };
}

export type ProfilePatch = Partial<{
  currency: string;
  residence: string | null;
  taxNotes: string | null;
  occupation: string | null;
  preferences: Partial<Preferences>;
}>;

export async function saveProfile(scope: Scope, patch: ProfilePatch): Promise<Profile> {
  const current = await getProfile(scope);
  const next = {
    currency: patch.currency ?? current.currency,
    residence: patch.residence !== undefined ? patch.residence : current.residence,
    taxNotes: patch.taxNotes !== undefined ? patch.taxNotes : current.taxNotes,
    /* A blank occupation is none, whatever the caller sent: a box the reader emptied
       must read as "not said", never as an occupation of nothing. */
    occupation: patch.occupation !== undefined ? (patch.occupation?.trim() || null) : current.occupation,
    preferences: JSON.stringify({ ...current.preferences, ...(patch.preferences ?? {}) }),
    updatedAt: new Date().toISOString().slice(0, 10),
  };

  /* THE WHOLE NEXT STATE IS SENT, NOT THE PATCH. Every field above is resolved
     against `current` first, so this is a full write of the columns this form
     owns rather than a partial one — which is what lets the port's `save` drop
     only `undefined` and keep `null`, and what makes "clear the residence"
     expressible at all. `src/domain/meta.ts` § MetaPatch argues the split: the
     merging is policy and happens here, the columns are storage and happen
     there. */
  await scope.store.meta.save(next);
  invalidate();
  return getProfile(scope);
}

/**
 * The profile as prose, for the analysis layer.
 *
 * Deliberately omits anything the model cannot act on. Risk tolerance and
 * horizon are included because they change what advice is appropriate; the
 * display preferences are not, because they change nothing about the finances.
 */
export function profileBrief(p: Profile): string {
  const bits: string[] = [`Reporting currency ${p.currency}.`];
  bits.push(
    `Risk tolerance: ${p.preferences.riskTolerance}. ` +
    `Investment horizon: about ${effectiveHorizon(p.preferences, today()).years} years.`,
  );
  bits.push(
    `They target a ${p.preferences.targetSavingsRate}% savings rate and an emergency fund ` +
    `covering ${p.preferences.emergencyMonths} months of living costs.`,
  );
  if (p.taxNotes) bits.push(`In their own words: ${p.taxNotes}`);
  return bits.join(" ");
}

/* ---------------------------------------------------------------------------
   THE PROFILE, AS A SERVICE (khipu-private#257, ADR-0009): who the figures are for, what the
   tax packs ask, and the thresholds and display choices that decide what counts
   as worth flagging.

   ONE WRITE, A MERGE. `saveProfile` (lib/profile.ts) already merges over what is
   stored, so a patch of one preference cannot clobber the tax answers the caller
   never loaded; `updateProfile` is that merge with its Permission, its audit row
   and `dry_run`. The server action's own check (a manual marginal rate between
   0 and 100) moved in with it, because the same rule has to hold for an agent.

   WHAT IS REFUSED, AND WHY HERE. The spec validates shapes; this refuses the
   values a shape cannot say. A currency is three capitals and a residence two,
   because both are keys into tables (rates, jurisdiction packs) and a lowercase
   or free-text value would resolve to nothing and read as "no tax regime" or "no
   rate", silently. A preference number must be finite: the thresholds are
   compared with `>`, and `NaN` makes every comparison false, which is a flag that
   never fires.

   `setRailState` IS THE SAME WRITE FOR ONE KEY, AND IS NOT IN THE SPEC. The rail's
   width is a display choice the browser makes on every toggle; it is reachable
   over the API as `preferences.sidebar` through `PATCH /profile`, so a client that
   wants it loses nothing, and a second endpoint for it would be a second contract
   over the same column. It is an Operation (so it carries the Permission) with
   `changed` false: an audit row for every toggle of a sidebar would bury the rows
   that matter. It is its own Operation rather than the action calling
   `updateProfile` because that is what the action's comment already argued for the
   UI side: no revalidation, a note for the next visit.
--------------------------------------------------------------------------- */
import {
  getProfile as readProfile, saveProfile, type Profile, type ProfilePatch,
} from "@/lib/profile";
import { AUTO_RULE_CONFIDENCES, type RailState } from "@/lib/preferences";
import { OCCUPATION_MAX } from "@/lib/profile-cards";
import { COMMON_CURRENCIES } from "@/lib/money/common-currencies";
import { currencyName } from "@/lib/money/currency";
import { GENERIC, JURISDICTIONS } from "@/lib/tax/registry";
import { defineOperation, OperationRefused, type Ctx } from "./operation";

export type { Profile, ProfilePatch };

export const getProfile = defineOperation({
  name: "getProfile",
  permission: "khipu.profile.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<Profile> => readProfile(ctx.scope),
});

const RISK = ["conservative", "moderate", "aggressive"];
const RAIL: RailState[] = ["auto", "open", "icon"];
const DATES = ["iso", "dmy-slash", "dmy-dot", "mdy-slash", "long"];

/* AN OCCUPATION IS A FEW WORDS, AND IS CAPPED because it is later placed in a model's
   prompt as a fact (ADR-0037). The cap is the Operation's, so an agent over the API
   meets the same limit as the Settings box. Measured after trimming. It is declared in
   `lib/profile-cards.ts` because the card needs it too and that file is DB-free. */

function check(patch: ProfilePatch): void {
  if (patch.currency !== undefined && !/^[A-Z]{3}$/.test(patch.currency)) {
    throw new OperationRefused("A currency is three capital letters, such as EUR.");
  }
  if (patch.residence != null && !/^[A-Z]{2}$/.test(patch.residence)) {
    throw new OperationRefused("A residence is a two-letter country code, such as DE, or null for none.");
  }
  if (patch.occupation != null && patch.occupation.trim().length > OCCUPATION_MAX) {
    throw new OperationRefused(`An occupation is at most ${OCCUPATION_MAX} characters.`);
  }
  if (patch.marginalRateSource !== undefined && !["derived", "manual"].includes(patch.marginalRateSource)) {
    throw new OperationRefused("marginalRateSource is derived or manual.");
  }
  if (patch.marginalRateSource === "manual") {
    const r = patch.marginalRate;
    if (r != null && (!Number.isFinite(r) || r < 0 || r > 100)) {
      throw new OperationRefused("Marginal rate must be between 0 and 100.");
    }
  }
  for (const [key, value] of Object.entries(patch.preferences ?? {})) {
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new OperationRefused(`${key} must be a finite number.`);
    }
  }
  const p = patch.preferences;
  /* THE RETIREMENT PLAN IS REFUSED HERE, ON THE WAY IN: a bad date or rate, once stored,
     is shown back as the reader's plan and read by the horizon too. The projection that
     first refused these left core with Goals (#173); the fields and their ranges stayed,
     because a later feature will read them. The date is checked as a real day ("2026-02-30" has the
     shape and is not one); empty means none. */
  if (p?.retirementDate !== undefined && p.retirementDate !== "") {
    const d = p.retirementDate;
    const real = /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
    if (!real) throw new OperationRefused("retirementDate is a real date as YYYY-MM-DD, or empty for none.");
  }
  if (p?.expectedRealReturn !== undefined && p.expectedRealReturn <= -100) {
    throw new OperationRefused("expectedRealReturn must be above -100 (percent a year).");
  }
  if (p?.retirementMonthlyFunding !== undefined && p.retirementMonthlyFunding < 0) {
    throw new OperationRefused("retirementMonthlyFunding cannot be negative.");
  }
  if (p?.targetRetirementIncome !== undefined && p.targetRetirementIncome < 0) {
    throw new OperationRefused("targetRetirementIncome cannot be negative.");
  }
  if (p?.withdrawalRate !== undefined && (p.withdrawalRate <= 0 || p.withdrawalRate > 100)) {
    throw new OperationRefused("withdrawalRate must be above 0 and at most 100 (percent of the pot a year).");
  }
  if (p?.riskTolerance !== undefined && !RISK.includes(p.riskTolerance)) {
    throw new OperationRefused(`riskTolerance is one of ${RISK.join(", ")}.`);
  }
  if (p?.sidebar !== undefined && !RAIL.includes(p.sidebar)) {
    throw new OperationRefused(`sidebar is one of ${RAIL.join(", ")}.`);
  }
  if (p?.autoRuleConfidence !== undefined && !AUTO_RULE_CONFIDENCES.includes(p.autoRuleConfidence)) {
    throw new OperationRefused(`autoRuleConfidence is one of ${AUTO_RULE_CONFIDENCES.join(", ")}.`);
  }
  if (p?.dateFormat !== undefined && !DATES.includes(p.dateFormat)) {
    throw new OperationRefused(`dateFormat is one of ${DATES.join(", ")}.`);
  }
}

/** The profile after the write, and whether the write changed anything. */
export const updateProfile = defineOperation({
  name: "updateProfile",
  permission: "khipu.profile.write",
  kind: "write",
  target: () => "profile",
  changed: (out: { changed: boolean }) => out.changed,
  run: async (ctx: Ctx, patch: ProfilePatch): Promise<{ profile: Profile; changed: boolean }> => {
    check(patch);
    const before = await readProfile(ctx.scope);
    const profile = await saveProfile(ctx.scope, patch);
    return { profile, changed: JSON.stringify(before) !== JSON.stringify(profile) };
  },
});

/** Remember the rail's state and nothing else. UI only; see the header. */
export const setRailState = defineOperation({
  name: "setRailState",
  permission: "khipu.profile.write",
  kind: "write",
  changed: () => false,
  run: async (ctx: Ctx, input: { rail: RailState }): Promise<{ rail: RailState }> => {
    check({ preferences: { sidebar: input.rail } });
    await saveProfile(ctx.scope, { preferences: { sidebar: input.rail } });
    return { rail: input.rail };
  },
});

/* ---------------------------------------------------------------------------
   FIRST RUN (khipu-private#307, from khipu-private#303): the one short step a new person meets after their
   first sign-in, asking which currency and which country.

   "FIRST" IS THE ABSENCE OF A SAVED PROFILE ROW, AND NOT THE ABSENCE OF A
   CURRENCY. `meta.currency` is NOT NULL DEFAULT `EUR` in both schemas and the
   profile falls back to `EUR` when there is no row, so "no currency" is never
   observable: a test on it would send every user through, the owner included.
   What IS observable is the row itself, which `MetaRepository.read` returns as
   `undefined` precisely "when the form has never been saved" (src/domain/meta.ts).
   A user who has ever saved a profile (a real database holds one) has a
   row and is never asked. Answering the step SAVES the row, so it cannot recur,
   and no second flag exists to drift from the data it describes.

   SELF-HOSTED NEEDS NO SPECIAL CASE: the owner's row exists. A brand-new install
   with no row is asked once, which is the case that truly lacks a profile.
--------------------------------------------------------------------------- */

export type FirstRun = {
  needed: boolean;
  currencies: ReadonlyArray<{ code: string; name: string }>;
  /** What the tax packs declare, plus the honest "Somewhere else". `XX` is the fallback. */
  countries: ReadonlyArray<{ code: string; name: string }>;
};

/** The words for the fallback pack. Plain: it is what a beginner reads in a dropdown. */
export const SOMEWHERE_ELSE = "Somewhere else";

export const getFirstRun = defineOperation({
  name: "getFirstRun",
  permission: "khipu.profile.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<FirstRun> => ({
    needed: (await ctx.scope.store.meta.read()) === undefined,
    currencies: COMMON_CURRENCIES.map((code) => ({ code, name: currencyName(code) })),
    countries: [
      ...JURISDICTIONS.map((j) => ({ code: j.code, name: j.name })),
      { code: GENERIC.code, name: SOMEWHERE_ELSE },
    ],
  }),
});

/** Save the two answers. Somewhere else (`XX`) stores no residence, so Khipu says nothing about tax. */
export const completeFirstRun = defineOperation({
  name: "completeFirstRun",
  permission: "khipu.profile.write",
  kind: "write",
  target: () => "profile",
  changed: () => true,
  run: async (ctx: Ctx, input: { currency: string; country: string }): Promise<{ profile: Profile }> => {
    if (!COMMON_CURRENCIES.includes(input.currency)) {
      throw new OperationRefused("Pick a currency from the list.");
    }
    const known = input.country === GENERIC.code || JURISDICTIONS.some((j) => j.code === input.country);
    if (!known) throw new OperationRefused("Pick a country from the list, or Somewhere else.");
    const profile = await saveProfile(ctx.scope, {
      currency: input.currency,
      residence: input.country === GENERIC.code ? null : input.country,
    });
    return { profile };
  },
});

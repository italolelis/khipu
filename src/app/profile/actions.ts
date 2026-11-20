"use server";
import { currentScope } from "@/lib/auth/current";
import type { RailState } from "@/lib/preferences";
import type { MarginalEstimate } from "@/lib/tax/types";
import { OperationRefused, sessionContext } from "@/services/operation";
import {
  completeFirstRun, setRailState as setRail, updateProfile, type ProfilePatch,
} from "@/services/profile";

/**
 * The first-run step's one write (khipu-private#307): currency and country, through `completeFirstRun`,
 * which refuses what is not on its lists. No `revalidatePath`: the view calls
 * `useRefresh()`, as AGENTS.md says to pair a mutation, and the layout then finds a saved
 * profile and draws the page the person was heading to.
 */
export async function completeFirstRunAction(
  input: { currency: string; country: string },
): Promise<{ ok: true } | { ok: false; message: string }> {
  const scope = await currentScope();
  try {
    await completeFirstRun(sessionContext(scope), input);
    return { ok: true };
  } catch (e) {
    if (e instanceof OperationRefused) return { ok: false, message: e.message };
    throw e;
  }
}

/* ---------------------------------------------------------------------------
   THE PROFILE'S ADAPTERS (khipu-private#257). They moved out of `app/actions.ts` because that
   file also holds `setCategory`, which reaches the transactions actions, and a
   moved feature's adapter directory may import only its Service.

   Takes a structured patch rather than a FormData because the tax section is
   dynamic: the fields depend on the selected jurisdiction, so the server cannot
   know their names ahead of time. What is allowed in the patch, and the marginal
   rate's 0-100 bound, are `updateProfile`'s.

   A PARTIAL PATCH, AND NO `revalidatePath` (khipu-private#436). Each Financial profile card sends
   only its own members and `updateProfile` merges them, so this takes whatever subset
   it is handed. The cards pair the call with `useRefresh()` (AGENTS.md § Performance,
   rule 3): every route is `force-dynamic`, so a revalidation here only made the
   action's reply wait for the whole dashboard to re-render.
--------------------------------------------------------------------------- */

export async function saveProfileAction(patch: ProfilePatch): Promise<{
  ok: boolean; message: string; estimate?: MarginalEstimate | null;
}> {
  const scope = await currentScope();
  try {
    const { profile: saved } = await updateProfile(sessionContext(scope), patch);
    const rate = saved.marginalRate;
    return {
      ok: true,
      message: rate != null
        ? `Saved. Marginal rate ${rate.toFixed(1)}%${saved.marginalRateSource === "derived" ? " (estimated)" : ""}.`
        : "Saved.",
      estimate: saved.estimate,
    };
  } catch (e) {
    if (e instanceof OperationRefused) return { ok: false, message: e.message };
    throw e;
  }
}

/**
 * Remember the rail's state, and NOTHING ELSE.
 *
 * Writing `auto` is not offered and the type does not forbid it: `auto` is the
 * state of never having been asked, and this action only runs because someone
 * was.
 *
 * Its own action rather than `saveProfileAction`, because it sends only its own
 * member: the input is a rail state, so a caller cannot slip another preference in
 * through a display toggle, and `saveProfileAction`'s reply (the marginal-rate
 * estimate) is of no use here. The rail has already moved on the client; this is a
 * note for the next visit, paired with `useRefresh()` (AGENTS.md § Performance, rule 3).
 */
export async function setRailState(rail: RailState): Promise<{ ok: true }> {
  const scope = await currentScope();
  await setRail(sessionContext(scope), { rail });
  return { ok: true };
}

/**
 * One display preference, as it is changed (Settings → Preferences).
 *
 * The page saves on change, so this runs per switch. Its own action rather than
 * `saveProfileAction` for `setRailState`'s reason: it sends only its own member,
 * not a patch a caller composes. The page
 * pairs it with `useRefresh()` (AGENTS.md § Performance, rule 3). Through
 * `updateProfile`, so there is still one write path, and a partial patch merges
 * over what is stored, so it cannot clobber the tax answers or the other switches.
 *
 * NOT `privacyMode` and NOT `compactNumbers`: the first is the eye's
 * (`setPrivacyMode`), and the second does nothing yet (ROADMAP § 4), so the page
 * no longer offers it.
 */
export type PreferencePatch = Partial<Pick<NonNullable<ProfilePatch["preferences"]>,
  "defaultTab" | "dateFormat" | "aiEnabled" | "autoRuleConfidence">>;

export async function savePreferenceAction(
  patch: PreferencePatch,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const scope = await currentScope();
  /* ONLY THE KEYS THAT ARRIVED. `saveProfile` spreads the patch over what is
     stored, so a key present as `undefined` overwrites the stored answer, and
     JSON then drops it: the reader's date format would vanish because they
     flipped the AI switch. The allow-list also keeps this action from writing a
     key the page does not offer. */
  const preferences = Object.fromEntries(
    (["defaultTab", "dateFormat", "aiEnabled", "autoRuleConfidence"] as const)
      .filter((k) => patch[k] !== undefined).map((k) => [k, patch[k]]),
  ) as PreferencePatch;
  try {
    await updateProfile(sessionContext(scope), { preferences });
    return { ok: true };
  } catch (e) {
    if (e instanceof OperationRefused) return { ok: false, message: e.message };
    throw e;
  }
}

/**
 * The reporting currency, and NOTHING ELSE (khipu-private#433). It is a display choice, so its
 * picker is on Preferences, but `currency` is a profile member and goes through
 * `updateProfile` like everything else: a one-key merge patch, so the Financial
 * profile form's answers are never rewritten by a person changing how figures read.
 * No `revalidatePath`, though every figure is expressed in it: the view pairs the
 * call with `useRefresh()` (AGENTS.md § Performance, rule 3), and every route is
 * `force-dynamic`, so revalidating here would only make the reply wait for a full
 * re-render of a page the client is about to refresh anyway.
 */
export async function saveCurrencyAction(
  currency: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const scope = await currentScope();
  try {
    await updateProfile(sessionContext(scope), { currency });
    return { ok: true };
  } catch (e) {
    if (e instanceof OperationRefused) return { ok: false, message: e.message };
    throw e;
  }
}

/**
 * Privacy mode on or off, and NOTHING ELSE (khipu-private#376) — through `updateProfile`, the same
 * Operation the Settings form writes, so there is one write path and no new Operation.
 *
 * Its own action rather than `saveProfileAction` for `setRailState`'s reason: it sends only
 * its own member, so the eye in the app bar cannot carry anything else. The frame has
 * already flipped on the client and pairs this with `useRefresh()` (AGENTS.md § Performance, rule 3). A one-key preferences patch
 * merges over what is stored, so it cannot clobber the other switches.
 */
export async function setPrivacyMode(on: boolean): Promise<{ ok: true }> {
  const scope = await currentScope();
  await updateProfile(sessionContext(scope), { preferences: { privacyMode: on } });
  return { ok: true };
}

/**
 * The five retirement assumptions, saved from the projected-pot card (khipu-private#434, ADR-0033), and
 * NOTHING ELSE: a five-key preferences patch through `updateProfile`, which merges over what
 * is stored, so the tax answers and every other switch survive. No new Operation.
 *
 * Its own action rather than `saveProfileAction` for `setRailState`'s reason: it sends only
 * its own members, and the card pairs it with `useRefresh()` (AGENTS.md § Performance,
 * rule 3). Every key is named, so a caller cannot slip a sixth preference in
 * through this door.
 */
export async function saveRetirementPlanAction(plan: {
  retirementDate: string; expectedRealReturn: number; retirementMonthlyFunding: number;
  targetRetirementIncome: number; withdrawalRate: number;
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const scope = await currentScope();
  const { retirementDate, expectedRealReturn, retirementMonthlyFunding, targetRetirementIncome, withdrawalRate } = plan;
  try {
    await updateProfile(sessionContext(scope), {
      preferences: { retirementDate, expectedRealReturn, retirementMonthlyFunding, targetRetirementIncome, withdrawalRate },
    });
    return { ok: true };
  } catch (e) {
    if (e instanceof OperationRefused) return { ok: false, message: e.message };
    throw e;
  }
}

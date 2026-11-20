import { adviceInputsHash, previewAdvicePrompt } from "./advice";
import { getAiConfig, recordCall } from "./config";
import { proposeGoals } from "./goal-proposals";
import { cashContextFrom } from "@/lib/goals";
import { EMERGENCY_PURPOSE, cashAccountsFrom, debtsFrom, goalLadder, type Candidate, type NotApplicable } from "@/lib/goals/ladder";
import { investFrom } from "@/lib/goals/idle-plan";
import { sinkingFundFor } from "@/lib/goals/irregular";
import { financeDataFor, retirementReadingFor } from "@/lib/goals/read";
import {
  checkGoalProposals, ladderHash, type CheckedGoalProposals, type GoalProposal,
} from "@/lib/goals/proposals";
import { memo } from "@/lib/cache";
import { getProfile } from "@/lib/profile";
import type { Scope } from "@/lib/scope";
import { computeCashPosition } from "@/lib/signals";
import { getCredentials } from "@/lib/sources/credentials";
import { effectiveHorizon } from "@/lib/preferences";
import { today } from "@/lib/subscriptions/cadence";
import { getJurisdiction } from "@/lib/tax/registry";

/* ---------------------------------------------------------------------------
   SUGGESTED GOALS: THE LADDER, THE MODEL, THE VALIDATOR, AND THE CACHE (khipu-private#288).

   Three steps, and only the middle one is a model's:
     1. `goalLadder` computes the candidates, in TypeScript, from the app's own
        surplus, living cost, jurisdiction pack and existing Goals;
     2. `proposeGoals` asks which to take up, in what order, and why;
     3. `checkGoalProposals` decides what the reader may see.
   Nothing here creates a Goal. Accepting is `createGoal`, by a click (khipu-private#289).

   THE CACHE IS THE `advice` TABLE, under its own scope key, for the reason that
   table exists: one row per (user, scope), replaced whole, keyed on a hash of the
   inputs. A new table would be the same aggregate with another name. The row is
   written only for a set that PASSED the validator; a rejected set is returned
   to the caller and never stored, so a bad generation cannot displace a good one.

   THE MODEL ALSO READS THE ADVICE SNAPSHOT (khipu-private#292), the text Settings discloses
   (`previewAdvicePrompt`), so its own input hash joins the key (`keyFor`): a set
   written against figures that have since moved is stale whichever half moved.

   STALE, NOT REGENERATED. `getCachedGoalSuggestions` recomputes the ladder (pure,
   cheap, no model) and compares hashes; it never calls a model, so nothing
   generates on page load. A ladder that can no longer be computed (no closed
   month of cashflow) reads as stale too: the stored figures rest on something
   that is gone.
--------------------------------------------------------------------------- */

const SCOPE = "goal-suggestions";

export type GoalSuggestions = CheckedGoalProposals & {
  /** The kinds considered and not offered, with why: shown under the proposals. */
  notApplicable: NotApplicable[];
  currency: string;
  model: string;
  costUsd: number;
};

export type CachedGoalSuggestions = Omit<GoalSuggestions, "rejected"> & {
  generatedAt: number;
  /** The inputs have moved since this was generated. */
  stale: boolean;
};

type Ladder = {
  candidates: Candidate[];
  notApplicable: NotApplicable[];
  existing: Array<{ name: string; purpose: string | null }>;
  profile: { riskTolerance: string; horizonYears: number; dependants: number };
  currency: string;
};

/**
 * THE KEY A STORED SET IS WRITTEN AND CHECKED WITH: the candidates exactly, plus the
 * advice snapshot's own input hash, since the model read both. One function, for the
 * reason `advice.ts` § inputsHashFor gives. It runs only when a job runs or a stored
 * set is being checked, never on a Goals page with nothing stored.
 */
async function keyFor(scope: Scope, l: Ladder): Promise<string> {
  return ladderHash(l.candidates, l.profile, await adviceInputsHash(scope));
}

/**
 * What the ladder is, or the reason it cannot be computed or is empty, computed
 * ONCE PER REQUEST: the panel read, the refusal check and the staleness compare
 * each need it, and each walks the cash position. A write that follows
 * (`acceptGoalSuggestion`) calls `computeLadder` instead, because a memoised
 * ladder from before the write would be the stale one.
 */
export function ladderFor(scope: Scope): Promise<Ladder | { withheld: string }> {
  return memo(`goal-ladder:${scope.userId}`, () => computeLadder(scope));
}

/** The ladder, computed now, never from a memo. */
export async function computeLadder(scope: Scope): Promise<Ladder | { withheld: string }> {
  const [position, profile, data, stored] = await Promise.all([
    computeCashPosition(scope), getProfile(scope), financeDataFor(scope), scope.store.goals.list(),
  ]);
  /* `purpose` is not on the read model's Goal; the stored rows carry it. */
  const existingGoals = stored.map((g) => ({ name: g.name, purpose: g.purpose }));
  const p = profile.preferences;
  const day = today();
  const horizon = effectiveHorizon(p, day);
  const [{ sinking, payments }, retirement] = await Promise.all([
    sinkingFundFor(scope, profile.currency, day, position.living), retirementReadingFor(scope, data, p, day),
  ]);
  const ladder = goalLadder({
    cash: cashContextFrom(data, position),
    living: position.living,
    emergencyMonths: p.emergencyMonths,
    dependants: p.dependants,
    currency: profile.currency,
    jurisdiction: getJurisdiction(profile.residence),
    existing: existingGoals,
    horizonYears: horizon.years,
    debts: debtsFrom(data),
    accounts: cashAccountsFrom(data),
    highInterestRate: p.highInterestRate,
    idle: { total: position.idle.total, accounts: position.idle.accounts.length, rate: p.idleCashRate },
    riskTolerance: p.riskTolerance, invest: investFrom(data),
    sinking, payments, retirement: { projection: retirement.projection, shortfall: retirement.shortfall },
    today: day,
  });
  if ("withheld" in ladder) return ladder;
  if (ladder.candidates.length === 0) {
    return { withheld: "there is nothing to propose: the emergency fund is covered and no surplus is left over" };
  }
  const shape = { riskTolerance: p.riskTolerance, horizonYears: horizon.years, dependants: p.dependants };
  return {
    candidates: ladder.candidates, notApplicable: ladder.notApplicable, existing: existingGoals,
    profile: shape, currency: profile.currency,
  };
}

/** What a caller must be told BEFORE a job is claimed, or null when it can run. */
export async function whyNotSuggest(scope: Scope): Promise<string | null> {
  if (!(await getProfile(scope)).preferences.aiEnabled) {
    return "AI analysis is switched off in your preferences.";
  }
  const creds = await getCredentials(scope, "openrouter").catch(() => null);
  if (!creds?.apiKey) return "OpenRouter is not connected.";
  const l = await ladderFor(scope);
  return "withheld" in l ? `Goals cannot be suggested yet: ${l.withheld}.` : null;
}

/**
 * Generate, or serve what is stored when the inputs have not moved.
 * Returns the validator's verdict whole: a rejection is a result, not a throw.
 */
export async function generateGoalSuggestions(
  scope: Scope, apiKey: string,
): Promise<GoalSuggestions & { reused: boolean }> {
  const l = await ladderFor(scope);
  if ("withheld" in l) throw new Error(`Goals cannot be suggested yet: ${l.withheld}.`);

  const key = await keyFor(scope, l);
  const row = await scope.store.advice.find(SCOPE);
  if (row?.inputsHash === key) {
    try {
      const stored = JSON.parse(row.payload) as GoalSuggestions;
      return { ...stored, notApplicable: stored.notApplicable ?? [], rejected: null, reused: true };
    } catch { /* an unreadable row is a miss */ }
  }

  const cfg = await getAiConfig(scope);
  const r = await proposeGoals({ apiKey, models: cfg.adviseModels, candidates: l.candidates, profile: l.profile,
    notApplicable: l.notApplicable, snapshot: await previewAdvicePrompt(scope),
  });
  await recordCall(scope, "goals", r, l.candidates.length);

  const checked = checkGoalProposals(l.candidates, l.existing, r.data.proposals);
  const out: GoalSuggestions = { ...checked, notApplicable: l.notApplicable, currency: l.currency, model: r.model, costUsd: r.costUsd };
  if (!checked.rejected) {
    await scope.store.advice.upsert({
      scope: SCOPE, payload: JSON.stringify(out), inputsHash: key, model: r.model,
      costUsd: r.costUsd, generatedAt: Math.floor(Date.now() / 1000),
    });
  }
  return { ...out, reused: false };
}

/** The last accepted set, flagged stale when the inputs have moved. Never calls a model. */
export async function getCachedGoalSuggestions(scope: Scope): Promise<CachedGoalSuggestions | null> {
  const row = await scope.store.advice.find(SCOPE);
  if (!row) return null;
  let stored: GoalSuggestions;
  try { stored = JSON.parse(row.payload) as GoalSuggestions; } catch { return null; }
  const l = await ladderFor(scope);
  const { rejected: _r, ...rest } = stored;
  void _r;
  return {
    ...rest, notApplicable: rest.notApplicable ?? [], generatedAt: row.generatedAt,
    stale: "withheld" in l || (await keyFor(scope, l)) !== row.inputsHash,
  };
}

/** Has the reader already taken up the emergency candidate? Then the screen hides it and lifts the lock. */
export async function emergencyTakenUp(scope: Scope): Promise<boolean> {
  return (await scope.store.goals.list()).some((g) => g.purpose === EMERGENCY_PURPOSE);
}

export type { GoalProposal };

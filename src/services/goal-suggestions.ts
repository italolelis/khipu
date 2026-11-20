/* ---------------------------------------------------------------------------
   SUGGESTED GOALS, AS A SERVICE (khipu-private#288, ADR-0013). Asking is a job; reading what
   was last accepted is a read. The figures are `goalLadder`'s and the order is
   checked by `checkGoalProposals`; this file wires them to the job machinery the
   three category suggestions already use and adds nothing to either.

   THE MODEL ONLY PROPOSES. Nothing here writes a Goal. The one write is the
   `ai_calls` metering row and the cached result; a Goal lands in `createGoal`,
   called by a human or by the owner's token (ADR-0011).

   PERMISSIONS. `khipu.ai.write` spends the owner's money, and the companion
   `khipu.goals.read` is because the result carries living costs and surplus in
   its `basis` lines, which a token that cannot read Goals must not read through a
   proposal (the argument `ai.ts` makes for the transaction reads). The read is
   `khipu.goals.read` for the same reason.

   A PRECONDITION THAT CANNOT BE MET REFUSES BEFORE A JOB IS CLAIMED: AI switched
   off, no key, or no ladder to propose from. Each says what is missing.
--------------------------------------------------------------------------- */
import {
  computeLadder, emergencyTakenUp, generateGoalSuggestions, getCachedGoalSuggestions, whyNotSuggest, type CachedGoalSuggestions,
} from "@/lib/ai/goal-suggestions";
import { EMERGENCY_FIRST_REASON } from "@/lib/goals/proposals";
import { EMERGENCY_PURPOSE } from "@/lib/goals/ladder";
import { saveGoal } from "@/lib/goals/records";
import { hasCredentials } from "@/lib/sources/credentials";
import { apiKeyOf, guarded } from "./ai";
import { defineJobOperation } from "./jobs";
import { defineOperation, OperationRefused, type Ctx } from "./operation";

export const GOAL_SUGGESTION_JOB_KIND = "ai-goals";

/**
 * Ask the model which Goals to take up first, from the computed candidates.
 * Nothing is created. Unchanged inputs are answered from the stored result.
 */
export const suggestGoals = guarded(
  defineJobOperation<void>({
    name: "suggestGoals",
    permission: "khipu.ai.write",
    jobKind: GOAL_SUGGESTION_JOB_KIND,
    phase: "Asking the model which Goals to take up…",
    work: async (scope) => {
      const r = await generateGoalSuggestions(scope, await apiKeyOf(scope));
      const { reused: _u, ...result } = r;
      void _u;
      const n = r.proposals.length;
      return {
        message: r.rejected ?? (r.reused
          ? "Nothing has moved since the last suggestions."
          : `${n} Goal${n === 1 ? "" : "s"} proposed.`),
        result,
      };
    },
  }),
  ["khipu.goals.read"],
  async (ctx) => {
    const why = await whyNotSuggest(ctx.scope);
    if (why) throw new OperationRefused(why);
  },
);

/** The last accepted suggestions, `stale` when the inputs have moved; `null` when none. */
export const getGoalSuggestions = defineOperation({
  name: "getGoalSuggestions",
  permission: "khipu.goals.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<CachedGoalSuggestions | null> =>
    getCachedGoalSuggestions(ctx.scope),
});

/**
 * WHAT THE GOALS SCREEN'S ASSIST NEEDS IN ONE READ (khipu-private#289): the stored set, whether
 * a model key exists, and the reason a press would be refused, if it would. UI-only:
 * an API caller reads `getGoalSuggestions` and learns a refusal by trying.
 *
 * `unavailable` IS A SENTENCE, NOT A FLAG, so the panel states why rather than
 * drawing an empty box. It never calls a model.
 */
export type GoalSuggestionsPanel = {
  suggestions: CachedGoalSuggestions | null;
  connected: boolean;
  unavailable: string | null;
  /** A Goal made from the emergency candidate exists: the row is not offered and the lock is lifted. */
  emergencyTakenUp: boolean;
};

export const getGoalSuggestionsPanel = defineOperation({
  name: "getGoalSuggestionsPanel",
  permission: "khipu.goals.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<GoalSuggestionsPanel> => {
    const [suggestions, connected, unavailable, taken] = await Promise.all([
      getCachedGoalSuggestions(ctx.scope), hasCredentials(ctx.scope, "openrouter"), whyNotSuggest(ctx.scope),
      emergencyTakenUp(ctx.scope),
    ]);
    return { suggestions, connected, unavailable, emergencyTakenUp: taken };
  },
});

/**
 * ACCEPT ONE SUGGESTION: the click that creates a Goal (khipu-private#286, ADR-0013).
 *
 * THE GOAL IS BUILT FROM THE CANDIDATE AS IT IS NOW, never from the stored
 * proposal the reader was looking at. The screen's figures can be hours old and
 * its "stale" flag was computed at page load; a Goal created from them would
 * carry a figure Khipu no longer stands behind. So this recomputes the ladder,
 * finds the candidate by id, and refuses with a stated reason when it is gone.
 * It is `createGoal`'s own path (`saveGoal`), with no funding source: progress
 * is withheld with the reason every unfunded Goal carries.
 */
export const acceptGoalSuggestion = defineOperation<{ candidateId: string }, { id: string; name: string }>({
  name: "acceptGoalSuggestion",
  permission: "khipu.goals.write",
  kind: "write",
  target: (_in, out) => `goal:${out.id}`,
  run: async (ctx, { candidateId }) => {
    const l = await computeLadder(ctx.scope);
    if ("withheld" in l) {
      throw new OperationRefused(`That suggestion no longer applies: ${l.withheld}.`);
    }
    const c = l.candidates.find((x) => x.id === candidateId);
    if (!c) {
      throw new OperationRefused("That suggestion no longer applies: Khipu does not compute it any more. Ask again.");
    }
    /* EMERGENCY FIRST BINDS ACCEPTS TOO. The validator refuses a proposal SET that
       does not lead with the buffer, but a reader can still click the third row
       of a set, or dismiss the first. Capacity is not tolerance: while the
       CURRENT ladder still carries an emergency candidate, nothing else is
       accepted from here. A Goal made by hand through the form is not a
       suggestion and is not bound (`createGoal`). */
    if (c.kind !== "emergency" && l.candidates.some((x) => x.kind === "emergency")) {
      throw new OperationRefused(EMERGENCY_FIRST_REASON);
    }
    const r = await saveGoal(ctx.scope, null, {
      name: c.name, target: c.target, targetDate: c.by ?? null, fundedBy: [],
    });
    if (!r.ok) throw new OperationRefused(r.message);
    /* THE PURPOSE IS HOW THE LADDER KNOWS THIS CANDIDATE IS TAKEN UP: without it
       the emergency row would be offered again (duplicate Goals) and the lock on
       every other suggestion would last until the buffer is actually met. */
    if (c.kind === "emergency") await ctx.scope.store.goals.update(r.id, { purpose: EMERGENCY_PURPOSE });
    return { id: r.id, name: r.name };
  },
});

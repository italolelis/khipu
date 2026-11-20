"use server";
import { revalidatePath } from "next/cache";
import { currentScope } from "@/lib/auth/current";
import type { RuleDraft, RuleImpact } from "@/lib/rules";
import { OperationRefused, sessionContext } from "@/services/operation";
import { plural } from "@/lib/format";
import {
  createRule, deleteRule, getRuleDrift, listRuleCategories, reapplyRules, updateRule,
  validateRulePattern,
} from "@/services/rules";

/* ---------------------------------------------------------------------------
   Editing a categorisation rule, which until now could not be done at all.

   A rule could be CREATED from a transaction row — "rule from this merchant" —
   and that was the whole of it. No edit, no delete, and a settings screen whose
   help text said to use `npm run rules`, a script offering `add` and `apply`
   and nothing else. A pattern typed slightly wrong was permanent short of
   opening the database, and the only route back was a second rule at a lower
   priority, which is how a ruleset becomes something nobody can read.

   EVERY WRITE RE-RUNS THE RULESET AND SAYS WHAT MOVED. A rule is retroactive by
   definition: it files every transaction already imported, not just the next
   one. Saving without re-running is the CLI's two-step, and the second step is
   the one people forget.
--------------------------------------------------------------------------- */

type Result = { ok: true; message: string } | { ok: false; message: string };

/** A refusal is an answer to the reader; anything else is a bug and propagates. */
const fail = (e: unknown): Result => {
  if (e instanceof OperationRefused) return { ok: false, message: e.message };
  throw e;
};

const paths = () => {
  revalidatePath("/");
  revalidatePath("/settings");
  revalidatePath("/transactions");
  revalidatePath("/cashflow");
};

/**
 * What a write moved, told apart from what it merely swept up.
 *
 * THE SECOND NUMBER IS THE HONEST ONE. Every write re-runs the whole ruleset,
 * and history had been drifting from that ruleset for as long as nobody ran the
 * CLI's `apply` — a database was found owing 1,700 rows. Reporting the
 * total against a one-character pattern fix would credit that edit with a bulk
 * change it did not make, which is the shape of over-claiming this codebase
 * cares most about.
 */
const moved = (total: number, adrift: number) => {
  if (total === 0) return "No transactions changed category.";
  const one = (n: number) => plural(n, "transaction");
  if (adrift === 0) return `${one(total)} re-filed.`;
  return (
    `${one(total)} re-filed — including ${one(Math.min(adrift, total))} that were ` +
    `already out of step with your rules before this change.`
  );
};

/**
 * Checked here as well as on save, so the form can refuse before the round trip.
 *
 * The duplication is deliberate and one-directional: this is a convenience, and
 * `saveRule` is the check. A client that skipped this would still be refused.
 *
 * IT RESOLVES A SCOPE DESPITE READING NOTHING (khipu-private#154). This was the other
 * action in the app that answered a caller with no session, and the reason to
 * close it is that the claim is false rather than that the answer is
 * dangerous: this is form validation for the rule editor in `/settings`, only
 * ever reached by a signed-in reader, so declaring it public — which is the
 * other way the audit accepts an action — would have been a statement about
 * this endpoint that is not true. "Every action asks who is calling" is worth
 * more as a property of the whole surface than the line it costs here.
 *
 * AND NOT BECAUSE OF THE REGEX, which is the reason this comment gave first
 * and got wrong. `checkPattern` CONSTRUCTS the pattern and never runs it
 * against a subject, so there is no backtracking to provoke and no ReDoS to
 * prevent — a wrong reason is worse than none, because the next reader
 * disproves it and takes the rule out with it.
 *
 * THE COST IS ONE SESSION RESOLUTION PER KEYSTROKE, and it is real:
 * `src/components/settings/RulesTable.tsx` calls this from `onChange` with no
 * debounce, so every character typed into a pattern field now also resolves a
 * session — `auth0.getSession()` in hosted mode. It is acceptable because each
 * of those characters already pays a server action's round trip, so the
 * addition is a fraction of a cost already being paid, not a new one. The
 * debounce that would remove both is a separate change and has not been made.
 *
 * Nothing here reads the scope, which is why it is not passed on.
 */
export async function validatePattern(pattern: string): Promise<string | null> {
  const ctx = sessionContext(await currentScope());
  const r = await validateRulePattern(ctx, { pattern });
  return r.ok ? null : r.reason;
}

/** The categories a rule may point at, for the editor's dropdown. */
export async function rulePickerCategories() {
  return listRuleCategories(sessionContext(await currentScope()), undefined);
}

export async function upsertRule(id: number | null, draft: RuleDraft): Promise<Result> {
  const ctx = sessionContext(await currentScope());
  try {
    const r = id ? await updateRule(ctx, { id, patch: draft }) : await createRule(ctx, draft);
    paths();
    return {
      ok: true,
      message: `${id ? "Rule saved" : "Rule created"} · ${moved(r.recategorised, r.alreadyAdrift)}`,
    };
  } catch (e) { return fail(e); }
}

/** What a delete would release. Always call this first and show it. */
export async function previewRuleDelete(id: number): Promise<RuleImpact> {
  const ctx = sessionContext(await currentScope());
  return (await deleteRule(ctx, { id }, { dryRun: true })).impact;
}

export async function removeRule(id: number): Promise<Result> {
  const ctx = sessionContext(await currentScope());
  try {
    const r = await deleteRule(ctx, { id });
    paths();
    return { ok: true, message: `Rule deleted · ${moved(r.recategorised, r.alreadyAdrift)}` };
  } catch (e) { return fail(e); }
}


/**
 * Bring history back in line with the ruleset, deliberately.
 *
 * THIS IS `npm run rules -- apply`, WHICH NOBODY REMEMBERED TO RUN. It was
 * always the second half of a two-step and always separate from the first, so
 * a rule added months ago could describe transactions it had never been run
 * over. The count is shown on the screen now rather than waiting to be
 * discovered in the middle of an unrelated edit.
 */
export async function applyRulesToHistory(): Promise<Result> {
  const ctx = sessionContext(await currentScope());
  try {
    const { recategorised: n } = await reapplyRules(ctx, undefined);
    paths();
    return {
      ok: true,
      message: n === 0
        ? "Everything already matches your rules."
        : `${plural(n, "transaction")} brought back in line.`,
    };
  } catch (e) { return fail(e); }
}

/** How far history has drifted from the ruleset. A read. */
export async function historyDrift(): Promise<number> {
  return (await getRuleDrift(sessionContext(await currentScope()), undefined)).drift;
}

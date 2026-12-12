import { requireOwned, type Scope } from "@/lib/scope";
import { isIsoDate } from "@/lib/holding-period";
import { inPlanYears, MAX_PLAN_YEAR, MIN_PLAN_YEAR } from "@/lib/input-bounds";
import type { AccountKind } from "@/lib/schema";
import { FUNDABLE_KINDS, FUNDING_REFUSAL } from "./kinds";

/* ---------------------------------------------------------------------------
   Writing a Goal down.

   SCOPE-TAKING FUNCTIONS HERE, THIN ACTIONS OVER THEM — the shape Property
   already has, and it is not tidiness. A `"use server"` action resolves its own
   identity from a session cookie, so nothing that lives inside one can be
   exercised without a browser. The refusals below are the whole safety of this
   feature and each one is a sentence a reader will meet; they belong somewhere
   a unit test can reach them.

   NOTHING HERE WRITES PROGRESS. There is nowhere to write it to.

   EVERY FUNCTION IS NOW ASYNC — wip/147-ai-goals, onto `scope.store.goals`
   (`src/domain/goals.ts`). `refuseFunding` reads `scope.store.accounts.list()`
   and `scope.store.goals.funding()` rather than a query filtered to the ids in
   question, because both tables are bounded by how many the reader has
   created rather than by imported history — the same growth test
   `src/domain/goals.ts` argues at length, and cheaper than a new read for a
   handful of rows. `relink` became `scope.store.goals.setFunding`, one
   transactional write on the port instead of a hand-rolled one on `scope.db`.
--------------------------------------------------------------------------- */

export type GoalDraft = {
  name: string;
  target: number;
  targetDate?: string | null;
  /** Account ids. Empty is legitimate — the Goal then withholds its progress. */
  fundedBy: string[];
};

export type Refusal = { ok: false; message: string };
export type Saved = { ok: true; id: string; name: string };

function validate(draft: GoalDraft): Refusal | { ok: true; value: {
  name: string; target: number; targetDate: string | null;
} } {
  const name = draft.name.trim();
  if (!name) return { ok: false, message: "Give the goal a name." };
  if (!Number.isFinite(draft.target) || draft.target <= 0) {
    return { ok: false, message: "A target has to be a positive amount." };
  }
  /* A DATE IN THE PAST IS ALLOWED AND A MALFORMED ONE IS NOT. A missed date is a
     real state the reader needs to see; refusing it would mean deleting the Goal
     in order to record that it was missed. */
  const targetDate = draft.targetDate?.trim() || null;
  if (targetDate && !isIsoDate(targetDate)) {
    return { ok: false, message: "A target date has to be a real date." };
  }
  /* A YEAR-9999 DATE IS A REAL DATE AND STILL A WRONG ONE. The monthly pace walks
     the calendar to it, one step a month, and past December 9999 `addMonths`
     returns a string that sorts BELOW the date, so the walk never met it and ran
     to the end of the Date range before throwing. */
  if (targetDate && !inPlanYears(targetDate)) {
    return {
      ok: false,
      message: `A target date has to fall between ${MIN_PLAN_YEAR} and ${MAX_PLAN_YEAR}.`,
    };
  }
  return { ok: true, value: { name, target: draft.target, targetDate } };
}

/**
 * Can these accounts fund this Goal? Reads only — decides nothing about writing.
 *
 * SEPARATE FROM THE WRITE, and that separation is the fix for a real defect.
 * This used to clear the Goal's links first and validate after, so a refused
 * edit returned its message having already stripped the Funding source: the
 * reader saw "cannot fund a goal", cancelled, and found the Goal reporting no
 * progress at all. It arrived at the exact state this feature exists to make
 * legible, by way of an error.
 */
export async function refuseFunding(
  scope: Scope, goalId: string | null, ids: string[],
): Promise<string | null> {
  if (!ids.length) return null;

  const accounts = await scope.store.accounts.list();
  const usable = accounts.filter((a) => ids.includes(a.id));

  if (ids.some((id) => !usable.some((a) => a.id === id))) {
    return "One of those accounts is not yours, or no longer exists.";
  }

  /* `accounts.kind` is a plain text column, so a row written before the enum
     existed can hold anything. Narrowing rather than casting means an
     unrecognised kind is refused, which is the safe direction — and the reason
     comes from the one record that has to name every kind. */
  const wrong = usable.find((a) => !FUNDABLE_KINDS.has(a.kind as AccountKind));
  if (wrong) {
    return `${wrong.name} cannot fund a goal — ${FUNDING_REFUSAL[wrong.kind as AccountKind]}.`;
  }

  const links = await scope.store.goals.funding();
  const taken = links.filter((l) => ids.includes(l.accountId) && l.goalId !== goalId);
  if (taken.length) {
    const names = usable.filter((a) => taken.some((t) => t.accountId === a.id)).map((a) => a.name);
    return `${names.join(", ")} already funds another goal. An account can fund only one, `
      + "or the same money would count toward both.";
  }
  return null;
}

/**
 * Create a Goal, or edit one.
 *
 * ONE FUNCTION FOR BOTH, because the refusals are identical and two copies of
 * them is two places for a rule to go missing from. `id` decides which.
 */
export async function saveGoal(
  scope: Scope, id: string | null, draft: GoalDraft,
): Promise<Refusal | Saved> {
  const checked = validate(draft);
  if (!checked.ok) return checked;

  const ids = [...new Set(draft.fundedBy)].filter(Boolean);
  if (id) {
    /* `requireOwned` TAKES A SYNCHRONOUS LOOKUP, so the store's own async read
       is awaited FIRST and the already-resolved row is handed to it as a
       closure. Passing the async `find` straight through would make `!row`
       test a Promise object, which is always truthy — the ownership check
       would silently pass for a goal that does not exist or is not this
       scope's. */
    const row = await scope.store.goals.find(id);
    requireOwned(scope, () => row);
  }

  const refused = await refuseFunding(scope, id, ids);
  if (refused) return { ok: false, message: refused };

  /* `note` IS NOT IN THIS PATCH. The draft used to carry one the form never
     sends, so `undefined` became `null` and every edit silently erased a note
     the reader had written. A field no surface can set has no business being
     writable. */
  const goalId = id ?? (await scope.store.goals.create(checked.value)).id;

  if (id) {
    await scope.store.goals.update(id, checked.value);
  }

  await scope.store.goals.setFunding(goalId, ids);
  return { ok: true, id: goalId, name: checked.value.name };
}

export async function deleteGoal(scope: Scope, id: string): Promise<{ name: string }> {
  const found = await scope.store.goals.find(id);
  const row = requireOwned(scope, () => found);

  // The funding links go by cascade. Nothing else references a Goal, and no
  // Transaction is claimed by one — the accounts are left exactly as they are.
  await scope.store.goals.remove(id);
  return { name: row.name };
}

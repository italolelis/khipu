/* ---------------------------------------------------------------------------
   THE GOAL ENDPOINTS (khipu-private#252), over the SAME Operations the Goals page calls
   (`src/services/goals.ts`): `planGoals` decides whether progress is known, and
   this file only says so.

   WHEN THIS WITHHOLDS, each reason being `planGoals`' own:
     - a Goal with no funding source has no progress rather than a progress of
       zero, and so no remaining and no monthly figure;
     - `required_per_month` is withheld for a met, overdue or open-ended Goal,
       never zeroed, because zero reads as "this needs nothing from you";
     - `total_progress` is withheld when EVERY goal is, since the domain's sum of
       nothing is zero. When only some are, it is KNOWN for the rest and
       `excluded` names the goals it misses, which is the glossary's rule for
       a total that left something out.

   PATCH IS A MERGE PATCH: an absent member is left as stored, `target_date: null`
   clears the date, and the Operation does the merge so the page and the API
   cannot differ in what "change only the target" does to the funding.
--------------------------------------------------------------------------- */
import {
  createGoal as createGoalOp, deleteGoal as deleteGoalOp, getGoals as getGoalsOp,
  updateGoal as updateGoalOp, type GoalChange,
} from "@/services/goals";
import { money, moneyFigure } from "../figure";
import { need, type Handler } from "../handler-types";
import { memberLocation, writeCall, deleted } from "./writes";

export const getGoals: Handler<"getGoals"> = async ({ ctx }) => {
  const { plan, currency: cur, fundable } = await getGoalsOp(need(ctx), undefined);
  const noneKnown = plan.goals.length > 0 && plan.goals.every((g) => g.progress === null);
  return {
    status: 200,
    body: {
      base_currency: cur,
      total_target: moneyFigure(plan.totalTarget, cur),
      total_progress: moneyFigure(
        noneKnown ? { withheld: "no goal has a funding source with a known balance, so no progress can be totalled" }
          : plan.totalProgress,
        cur,
      ),
      items: plan.goals.map((g) => ({
        id: g.id, name: g.name, target: money(g.target, cur), target_date: g.targetDate ?? null,
        progress: moneyFigure(g.progress ?? { withheld: g.withheld ?? "progress cannot be stated" }, cur),
        remaining: moneyFigure("amount" in g.remaining ? g.remaining.amount : g.remaining, cur),
        required_per_month: moneyFigure("perMonth" in g.funding ? g.funding.perMonth : g.funding, cur),
        months_to_target: "months" in g.funding ? g.funding.months : null,
        funded_by: g.fundedBy,
        unconverted: g.unconvertible.map((u) => ({ name: u.name, balance: money(u.balance, u.currency) })),
        met: g.met, overdue: g.overdue,
      })),
      excluded: plan.excluded,
      fundable_accounts: fundable.map((a) => ({
        id: a.id, name: a.name, currency: a.currency, taken_by: a.takenBy,
      })),
    },
  };
};

export const createGoal: Handler<"createGoal"> = async ({ request, ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await createGoalOp(need(ctx), {
    name: body.name, target: body.target, targetDate: body.target_date ?? null, fundedBy: body.funded_by ?? [],
  }, w.options);
  return {
    status: 201,
    body: { ...out, ...w.marker() },
    headers: { location: memberLocation(request, out.id), ...w.headers() },
  };
};

export const updateGoal: Handler<"updateGoal"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const change: GoalChange = {};
  if (body.name !== undefined) change.name = body.name;
  if (body.target !== undefined) change.target = body.target;
  if (body.target_date !== undefined) change.targetDate = body.target_date;
  if (body.funded_by !== undefined) change.fundedBy = body.funded_by;
  const out = await updateGoalOp(need(ctx), { id: path.id, change }, w.options);
  return { status: 200, body: { ...out, ...w.marker() }, headers: w.headers() };
};

export const deleteGoal: Handler<"deleteGoal"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await deleteGoalOp(need(ctx), { id: path.id }, w.options);
  return deleted(w, path.id, out);
};

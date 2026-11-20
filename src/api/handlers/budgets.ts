/* ---------------------------------------------------------------------------
   THE BUDGET ENDPOINTS (khipu-private#252), over the SAME Operations the Budget page calls
   (`src/services/budgets.ts`), so a screen and an agent cannot disagree about
   whether a plan fits the income.

   WHEN THIS WITHHOLDS, AND WHY: with no income stated or observed, `unallocated`,
   `projected_surplus` and the projected savings rate are WITHHELD. The domain
   returns `income − budgeted` over an income of zero, which is a negative number
   that reads as "the plan overspends by exactly its own total" — a claim about a
   plan nobody has measured. A budget total is KNOWN even when there are none:
   a count of nothing is zero, not a dash.

   THE AI PLAN IS A `202` AT A JOB, like the other three suggestions; its result
   is read from `GET /jobs/{id}/result` and converted there. An acceptance is an
   event: `200` with counts.
--------------------------------------------------------------------------- */
import {
  acceptBudgets as acceptBudgetsOp, clearBudget as clearBudgetOp, getBudgets as getBudgetsOp,
  requestBudgetPlan as requestBudgetPlanOp, setBudget as setBudgetOp, suggestBudgets as suggestBudgetsOp,
} from "@/services/budgets";
import { money, moneyFigure, numberFigure, type Withhold } from "../figure";
import { need, type Handler } from "../handler-types";
import { starts } from "./ai";
import { writeCall, deleted } from "./writes";

const NO_INCOME: Withhold = {
  withheld: "no income is stated on the profile or observed in the transactions, so the plan has nothing to be measured against",
};

export const getBudgets: Handler<"getBudgets"> = async ({ ctx }) => {
  const d = await getBudgetsOp(need(ctx), undefined);
  const s = d.summary;
  const cur = s.currency;
  const noIncome = s.expectedIncome <= 0;
  const budgeted = new Map(d.categories.filter((c) => c.budget && c.budget > 0).map((c) => [c.id, c]));
  return {
    status: 200,
    body: {
      base_currency: cur,
      expected_income: moneyFigure(noIncome ? NO_INCOME : s.expectedIncome, cur),
      income_source: s.incomeSource.toUpperCase() as "PROFILE" | "OBSERVED" | "NONE",
      total_budgeted: moneyFigure(s.totalBudgeted, cur),
      budgeted_count: s.budgetedCount,
      sub_limit_count: s.subLimits,
      unallocated: moneyFigure(noIncome ? NO_INCOME : s.unallocated, cur),
      projected_surplus: moneyFigure(noIncome ? NO_INCOME : s.projectedSurplus, cur),
      projected_savings_rate: numberFigure(noIncome ? NO_INCOME : s.projectedSavingsRate),
      // A setting on the profile (an input the owner chose), not a measurement, so a plain number rather than a Figure.
      target_savings_rate: s.targetSavingsRate,
      items: [...budgeted.values()].map((c) => ({
        category_id: c.id, name: c.name, monthly: money(c.budget!, cur),
        sub_limit_of: c.parentId && budgeted.has(c.parentId) ? c.parentId : null,
      })),
      unbudgeted: s.unbudgeted.map((u) => ({
        category_id: u.categoryId, name: u.name, typical: money(u.typical, cur),
      })),
      contradictions: s.contradictions.map((c) => ({
        parent_id: c.parentId, parent_name: c.parentName,
        parent_budget: money(c.parentBudget, cur), children_total: money(c.childrenTotal, cur),
        over: money(c.over, cur),
        children: c.children.map((k) => ({
          category_id: k.id, name: k.name, monthly: money(k.monthly, cur), sub_limit_of: c.parentId,
        })),
        reading: c.flag,
      })),
      under_pressure: d.pressure.map((p) => ({
        category_id: p.categoryId, name: p.name, budget: money(p.budget, cur),
        committed: money(p.committed, cur), over: money(p.over, cur), share: p.share,
        items: p.items.map((i) => ({ label: i.label, monthly: money(i.monthly, cur) })),
      })),
    },
  };
};

export const setBudget: Handler<"setBudget"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await setBudgetOp(need(ctx), { categoryId: path.category_id, monthly: body.monthly }, w.options);
  return {
    status: 200,
    body: { category_id: out.categoryId, monthly: money(out.monthly, out.currency), ...w.marker() },
    headers: w.headers(),
  };
};

export const clearBudget: Handler<"clearBudget"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await clearBudgetOp(need(ctx), { categoryId: path.category_id }, w.options);
  return deleted(w, path.category_id, out);
};

export const suggestBudgets: Handler<"suggestBudgets"> = async ({ ctx }) => {
  const out = await suggestBudgetsOp(need(ctx), undefined);
  return {
    status: 200,
    body: {
      items: out.suggestions.map((s) => ({
        category_id: s.categoryId, name: s.name, monthly: money(s.monthly, out.currency), months: s.months,
      })),
    },
  };
};

export const requestBudgetPlan = starts<"requestBudgetPlan">(requestBudgetPlanOp);

export const acceptBudgets: Handler<"acceptBudgets"> = async ({ ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await acceptBudgetsOp(need(ctx), {
    picks: body.picks.map((p) => ({ categoryId: p.category_id, monthly: p.monthly })),
  }, w.options);
  return { status: 200, body: { ...out, ...w.marker() }, headers: w.headers() };
};

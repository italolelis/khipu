import type { Scope } from "@/lib/scope";
import { today } from "@/lib/subscriptions/cadence";
import { addMonths } from "@/lib/holding-period";
import { memo } from "@/lib/cache";
import { subscriptionExpectations } from "./sources/subscriptions";
import { propertyExpectations } from "./sources/property";
import {
  budgetPressure, committedByCategory, expectedByMonth,
  type BudgetPressure, type CommittedByCategory, type ExpectedMonth,
} from "./outlook";
import { listCategories } from "@/lib/categories";
import { descendantIds, type Nestable, canTakeChildren } from "@/lib/category-tree";
import { monthsOfScope, type ScopedMonth } from "./ladder";
import type {
  CommitmentScope, ExcludedCharge, ExpectationSource, ExpectedCharge, Expectations,
} from "./types";

/* ---------------------------------------------------------------------------
   The registry, and the two questions the rest of the app asks it.

   ADDING A SOURCE IS ONE FILE PLUS ONE LINE HERE. That is the same contract
   `SourceAdapter` has for banks, and it is the reason this is a registry rather
   than a function that knows about subscriptions: a loan schedule, a savings
   standing order or a tax instalment is the same shape of fact, and none of them
   should require touching the budget screen to appear in it.
--------------------------------------------------------------------------- */

/* ONE LINE PER SOURCE, which is the whole promise of the port: adding property to
   the cashflow forecast is this line plus one file, and nothing that consumes
   `ExpectedCharge` had to change. */
export const EXPECTATION_SOURCES: ExpectationSource[] = [
  subscriptionExpectations,
  propertyExpectations,
];

export type { ExcludedCharge, ExpectedCharge, Expectations, ExpectedMonth, BudgetPressure };

/** How far ahead anything projects by default. A year of a yearly cycle. */
export const HORIZON_MONTHS = 12;

/**
 * Every expected charge in the window, from every source.
 *
 * Memoised per request: the budget screen, the cashflow screen and the overview
 * all want it, and each source walks its own schedule to produce it.
 */
export function expectations(
  scope: Scope, months = HORIZON_MONTHS, from = today(),
): Promise<Expectations> {
  /* THE PROMISE IS MEMOISED, NOT THE FORECAST — the same way round as
     `allPeriods` in `src/db/rollup.ts`, and for the reason recorded there:
     several callers on one page join the first walk instead of each starting
     their own, and caching the resolved value would need an await inside
     `memo`. */
  return memo(`expected:${scope.userId}:${from}:${months}`, async () => {
    const to = addMonths(from, months);
    const charges: ExpectedCharge[] = [];
    const excluded: ExcludedCharge[] = [];
    for (const source of EXPECTATION_SOURCES) {
      const found = await source.expected(scope, from, to);
      charges.push(...found.charges);
      excluded.push(...found.excluded);
    }
    charges.sort((a, b) => a.date.localeCompare(b.date));
    excluded.sort((a, b) => a.date.localeCompare(b.date));
    return { charges, excluded };
  });
}

/**
 * Just the charges that made it into the total.
 *
 * Kept because most callers genuinely only want the total — the budget screen
 * has nothing to say about a charge it could not convert. Anything that RENDERS
 * a total must use `expectations` instead and name what was left out.
 */
export async function expectedCharges(
  scope: Scope, months = HORIZON_MONTHS, from = today(),
): Promise<ExpectedCharge[]> {
  return (await expectations(scope, months, from)).charges;
}

/** The months in the window, as YYYY-MM, starting with the current one. */
export function horizonMonths(months = HORIZON_MONTHS, from = today()): string[] {
  return Array.from({ length: months }, (_, i) => addMonths(`${from.slice(0, 8)}01`, i).slice(0, 7));
}

/** What is already spoken for, month by month. Cashflow's forward view. */
export async function outlookByMonth(
  scope: Scope, months = HORIZON_MONTHS, from = today(),
): Promise<ExpectedMonth[]> {
  return expectedByMonth(
    await expectedCharges(scope, months, from), horizonMonths(months, from),
  );
}

/**
 * One scope's months, for the pages that label a figure with its scope (#118).
 *
 * THE OVERVIEW AND SUBSCRIPTIONS READ THIS, AND THE COMMITTED TAB'S LADDER READS THE SAME LIST.
 * Their timeline used to come from a separate forecast in each subscription's own currency, so
 * the figure beside "subscriptions" on those pages and the "subscriptions" rung on Cashflow were
 * two computations that happened to agree for a reader with one currency. Now one function
 * answers, converted at the same rates, and what could not be converted is counted beside it:
 * `leftOut` names each commitment in THIS scope that is in no month, once each, so the page can
 * say its figure is short rather than leave the reader to find out on Cashflow.
 */
export async function committedOfScope(
  scope: Scope, which: CommitmentScope, months = HORIZON_MONTHS, from = today(),
): Promise<{ months: ScopedMonth[]; leftOut: ExcludedCharge[] }> {
  const [outlook, { excluded }] = await Promise.all([
    outlookByMonth(scope, months, from), expectations(scope, months, from),
  ]);
  const things = new Map<string, ExcludedCharge>();
  for (const e of excluded) {
    const key = `${e.sourceId}|${e.ref}`;
    if (e.scope === which && !things.has(key)) things.set(key, e);
  }
  return { months: monthsOfScope(outlook, which), leftOut: [...things.values()] };
}

/**
 * Budgets that their own committed spending already fills or exceeds.
 *
 * The point of connecting the two: a budget screen alone can only report that
 * last month went over. This says a budget CANNOT be met — the contracts signed
 * against it already cost more than it allows — which is a fact about the
 * future, and the only kind of budget finding worth acting on before the money
 * has gone.
 *
 * A PARENT CATEGORY'S BUDGET IS FILLED BY ITS CHILDREN'S COMMITMENTS TOO (khipu-private#77),
 * because it caps the whole area. A subscription filed on `Streaming` eats the
 * `Entertainment` budget above it just as surely, and reading only the charges
 * keyed on the parent's own id would say a budget can be met when it cannot —
 * which is the one direction this finding must never err in.
 */
export async function budgetsUnderPressure(
  scope: Scope, months = HORIZON_MONTHS, from = today(),
): Promise<BudgetPressure[]> {
  const budgets = (await scope.store.reports.budgetLines())
    .map((b) => ({ categoryId: b.categoryId, name: b.category, budget: b.monthly }));

  return budgetPressure(
    budgets,
    rolledUp(
      committedByCategory(await expectedCharges(scope, months, from), months),
      await listCategories(scope),
    ),
  );
}

/**
 * The same committed run-rates, with each Parent category also carrying its
 * children's.
 *
 * DONE HERE RATHER THAN IN `committedByCategory`, which is pure and knows
 * nothing about a tree, and rather than in `budgetPressure`, whose signature is
 * the shape three tests read. A fresh map and fresh item arrays: the entries
 * from the source map are shared with whatever else holds it, and a parent
 * accumulating into its child's array would give the child its siblings' items.
 */
function rolledUp(committed: CommittedByCategory, all: Nestable[]): CommittedByCategory {
  const out: CommittedByCategory = new Map(committed);
  for (const c of all) {
    /* Asked rather than re-derived: one level is the tree's rule, not this
       loop's, and khipu-private#71 asks that no surface hold its own copy of it. */
    if (!canTakeChildren(all, c.id)) continue;
    const ids = descendantIds(all, c.id);
    if (ids.length === 1) continue;

    const items = ids.flatMap((id) => committed.get(id)?.items ?? []);
    if (!items.length) continue;
    out.set(c.id, {
      monthly: ids.reduce((n, id) => n + (committed.get(id)?.monthly ?? 0), 0),
      items: [...items].sort((a, b) => b.monthly - a.monthly),
    });
  }
  return out;
}

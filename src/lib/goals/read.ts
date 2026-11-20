import { getFinanceData } from "@/db/queries";
import { memo } from "@/lib/cache";
import type { Scope } from "@/lib/scope";
import type { FinanceData } from "@/lib/schema";
import { today } from "@/lib/subscriptions/cadence";
import type { Preferences } from "@/lib/preferences";
import { retirementReading } from "./retirement";
import { cashContextFrom, goalsFrom, paceWindow, type CashPositionLike } from "./index";

/* ---------------------------------------------------------------------------
   THE GOALS PLAN, READ ONCE PER REQUEST.

   The Goals page and the overview's findings both need the plan, and the plan
   is the verdict: Reachable is a property of the whole set against one surplus,
   so a finding that recomputed it would be a second definition of "off track"
   that could disagree with the card it links to. Both read here.

   THE CASH POSITION ARRIVES AS AN ARGUMENT rather than being read, because it
   lives in `lib/signals`, which is a caller of this file — importing it back
   would close a cycle. Each caller already holds the position it was about to
   use, and they hold the same one (`cashPositionOf`), so the memo key carries no
   part of it. Memoised on the promise, per request, for the reason `cache.ts`
   gives; nothing here outlives the render.
--------------------------------------------------------------------------- */

/**
 * THE READ MODEL, ONCE PER REQUEST FOR THE GOALS PAGE. `/goals` mounts both
 * readings, so `getGoals` (through the plan) and `getRetirement` each asked for
 * `getFinanceData` in the same render: the whole read model twice, concurrently.
 * Both come here, so the second caller gets the first's promise.
 */
export function financeDataFor(scope: Scope) {
  return memo(`finance-data:${scope.userId}`, () => getFinanceData(scope));
}

/** Every Goal with its progress, pace and verdict, in the reporting currency. */
export function goalsPlanFor(scope: Scope, position: CashPositionLike) {
  return memo(`goals-plan:${scope.userId}`, async () => {
    const data = await financeDataFor(scope);
    const currency = data.meta.currency ?? "EUR";
    const now = today();

    /* PACE IS READ FROM TRANSACTIONS, over the accounts that fund a Goal and the
       window `paceWindow` names — never from the balances `plan` already holds.
       One read for every Goal, filtered per Goal inside `planGoals`; an account
       funds at most one, so nothing is fetched twice. */
    const funding = [...new Set(data.goals.flatMap((g) => g.fundedBy))];
    const window = paceWindow(now);
    const credits = funding.length === 0 ? [] : await scope.store.reports.fundingCredits(
      funding, window.from, window.to, currency,
    );
    /* WHEN EACH FUNDING ACCOUNT'S HISTORY BEGINS, so a young account is divided by
       its own age and not by six months (`lib/goals/pace`). */
    const firsts = new Map((funding.length === 0 ? [] : await scope.store.reports.firstTransactions(funding))
      .map((r) => [r.accountId, r.date] as const));
    return { data, currency, plan: goalsFrom(data, now, credits, cashContextFrom(data, position), firsts) };
  });
}

/**
 * THE RETIREMENT READING, ONCE PER REQUEST. Its callers are the Retirement panel, the
 * Goal ladder's retirement gap and the overview's retirement finding, and `/goals` and
 * `/insights` each mount more than one of them; each used to run `retirementReading`
 * itself, which is the projection, the shortfall, a read of the stored state provision
 * and an FX load, repeated. They also have to AGREE, to the cent, so they read one value.
 *
 * Keyed on the reader and the day. The preferences are not in the key because they
 * do not change within a request; the panel's what-if edits happen in the browser and
 * never reach this read.
 */
export function retirementReadingFor(
  scope: Scope, data: FinanceData, preferences: Preferences, day: string,
) {
  return memo(`retirement-reading:${scope.userId}:${day}`, () => retirementReading(scope, data, preferences, day));
}

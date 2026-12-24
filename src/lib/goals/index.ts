import { LIQUID_KINDS, type FinanceData } from "@/lib/schema";
import { today } from "@/lib/subscriptions/cadence";
import { FUNDABLE_KINDS } from "./kinds";
import type { PaceCredit } from "./pace";
import { planGoals, type GoalInput, type GoalPlan } from "./plan";
import type { CashContext } from "./reach";

export * from "./kinds";
export * from "./pace";
export * from "./plan";
export * from "./reach";
export * from "./provision";
export * from "./projection";
export * from "./state-income";
export * from "./shortfall";

/* ---------------------------------------------------------------------------
   Turning the read model into what `planGoals` takes.

   ONE DEFINITION OF "WHAT IS BEHIND A GOAL", used by the page and by the text
   handed to the model. Those were always going to be two call sites, and two
   implementations of the same sum is how a page and an AI prompt come to
   disagree about the reader's own money — with the prompt being the copy nobody
   ever looks at.

   Conversion is NOT done here. `baseBalance` is computed once, where the read
   model is built, and arrives already null when no rate exists. Converting a
   second time in this file would mean a second place that could get the
   date wrong.
--------------------------------------------------------------------------- */

/** Map the read model onto the pure function's input. */
export function goalInputs(
  data: Pick<FinanceData, "goals" | "accounts">,
  /** Credits into any account, for Pace; absent means they were not read. */
  credits?: PaceCredit[],
  /** Earliest transaction per account, for Pace's window. */
  firstTransactions: ReadonlyMap<string, string> = new Map(),
): GoalInput[] {
  const byId = new Map(data.accounts.map((a) => [a.id, a]));

  return data.goals.map((g) => ({
    id: g.id,
    name: g.name,
    target: g.target,
    targetDate: g.targetDate,
    /* `readPace` keeps only the credits into THIS Goal's accounts. */
    credits,
    /* THE SOURCE'S HISTORY BEGINS WHEN ITS OLDEST ACCOUNT'S DOES: a young account
       funding beside an old one is still six months of Goal. */
    firstTransaction: g.fundedBy.flatMap((id) => firstTransactions.get(id) ?? []).sort()[0] ?? null,
    /* A LINK TO AN ACCOUNT THAT NO LONGER EXISTS IS DROPPED, not carried as a
       hole. The cascade on the table means this should be unreachable; if it
       ever is reached, a Goal quietly losing one of two funding accounts is
       better than the whole page throwing — and a Goal that loses its only one
       falls through to the withheld path, which says so. */
    funding: g.fundedBy.flatMap((id) => {
      const a = byId.get(id);
      if (!a) return [];
      /* `balanceWithheld` MEANS NOBODY HAS A BALANCE: the read model's 0 for such
         an account is a placeholder, and summed it reads as "nothing saved". The
         same field `netWorth()` reads, never a missing `balanceSource`, which a
         fixture or an older caller also leaves out (`lib/schema.ts`); keyed on
         that, an account net worth counts would be withheld here. */
      const known = a.balanceWithheld === undefined;
      return [{
        id: a.id, name: a.name, currency: a.currency,
        balance: known ? a.balance : null, baseBalance: known ? a.baseBalance : null,
      }];
    }),
  }));
}

/**
 * What the Goals section reads, from the read model.
 *
 * THE CLOCK IS READ HERE AND NOWHERE DEEPER. `planGoals` takes `today` so that
 * every date-dependent figure is assertable from literals; this is the one place
 * allowed to ask what day it actually is, and callers may override it — which is
 * what makes a page and a test able to disagree about the date on purpose.
 */
export function goalsFrom(
  data: Pick<FinanceData, "goals" | "accounts">,
  when = today(),
  credits?: PaceCredit[],
  cash?: CashContext,
  firstTransactions?: ReadonlyMap<string, string>,
): GoalPlan {
  return planGoals(goalInputs(data, credits, firstTransactions), when, cash);
}

/** What `computeCashPosition` hands over, narrowed to what Reachable reads. */
export type CashPositionLike = {
  /** Monthly living costs: fixed plus variable, from the baseline. */
  living: number;
  runway: { liquid: number; target: number } | null;
  metrics: { surplus: number } | null;
};

export const NO_CLOSED_MONTH =
  "there is no closed month of cashflow yet, so the monthly surplus is not known";

/**
 * The surplus and the emergency target, from the app's ONE definition of each.
 *
 * NOTHING IS DERIVED HERE. `metrics.surplus` is the typical closed month of
 * `lib/baseline` and `runway.target` is `preferences.emergencyMonths`; both come
 * through `computeCashPosition`, the same read the emergency-fund signal and
 * `GET /cash-position` use, so this page cannot disagree with them.
 *
 * ONE ADJUSTMENT, AND IT IS FOR DOUBLE COUNTING: liquid money that is a Goal's
 * Funding source is that Goal's progress, and counting it again as the buffer
 * would let the same euro satisfy both. It is taken out of what the buffer holds.
 * An unconvertible funding account has no base balance to take out and is left
 * alone, which can only understate the gap, never overstate the buffer.
 */
export function cashContextFrom(
  data: Pick<FinanceData, "goals" | "accounts">, position: CashPositionLike,
): CashContext {
  if (!position.metrics) return { withheld: NO_CLOSED_MONTH };
  const funding = new Set(data.goals.flatMap((g) => g.fundedBy));
  const earmarked = data.accounts
    .filter((a) => funding.has(a.id) && LIQUID_KINDS.has(a.kind))
    .reduce((sum, a) => sum + (a.baseBalance ?? 0), 0);
  const { runway } = position;
  return {
    surplus: position.metrics.surplus,
    emergency: runway && position.living > 0
      ? { target: position.living * runway.target, liquid: Math.max(0, runway.liquid - earmarked) }
      : { withheld: "no living costs on record, so there is no emergency-fund target to size" },
  };
}

/**
 * Every account that could fund a Goal, each saying which Goal already has it.
 *
 * ONE LIST WITH `takenBy`, NOT A LIST PER GOAL. An account funds at most one
 * Goal and the database refuses the second link, so a picker must not offer one
 * that is spoken for — but the Goal being edited has to keep its own. Filtering
 * on the server per Goal would mean the add form and each edit form receive
 * different arrays; carrying the claim on the row lets one list answer both,
 * and lets the form say WHICH goal has it rather than silently omitting it.
 */
export function fundableAccounts(data: Pick<FinanceData, "accounts" | "goals">) {
  const takenBy = new Map<string, string>();
  for (const g of data.goals) for (const id of g.fundedBy) takenBy.set(id, g.name);

  return data.accounts
    .filter((a) => FUNDABLE_KINDS.has(a.kind))
    .map((a) => ({
      id: a.id,
      name: a.name,
      currency: a.currency,
      /** The Goal already funded by this account, or null. */
      takenBy: takenBy.get(a.id) ?? null,
    }));
}

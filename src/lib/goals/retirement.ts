import { loadFxRates } from "@/lib/money/currency";
import type { Preferences } from "@/lib/preferences";
import type { Scope } from "@/lib/scope";
import type { FinanceData } from "@/lib/schema";
import { projectPot, type Projection, type ProjectionAssumptions } from "./projection";
import { provisionFrom, type Provision } from "./provision";
import { shortfallAgainstTarget, type Shortfall, type ShortfallAssumptions } from "./shortfall";
import { stateIncomeFrom, type StateIncome } from "./state-income";

/* ---------------------------------------------------------------------------
   THE RETIREMENT READING, AT THE READER'S OWN DEFAULTS: provision, state income,
   the projection (khipu-private#65) and the shortfall (khipu-private#66) over it. ONE READ for the two
   callers that need it, `getRetirement` and the Goal ladder (khipu-private#294), so the gap a
   Goal is sized against is the very one the Retirement panel shows, from the same
   preferences, with no second copy of the defaults to drift.
--------------------------------------------------------------------------- */

export type RetirementReading = {
  provision: Provision;
  stateIncome: StateIncome;
  projection: Projection;
  assumptions: ProjectionAssumptions;
  shortfallAssumptions: ShortfallAssumptions;
  shortfall: Shortfall;
};

export async function retirementReading(
  scope: Scope, data: FinanceData, preferences: Preferences, day: string,
): Promise<RetirementReading> {
  const currency = data.meta.currency ?? "EUR";
  const provision = provisionFrom(data);
  const assumptions: ProjectionAssumptions = {
    realReturn: preferences.expectedRealReturn,
    monthlyFunding: preferences.retirementMonthlyFunding,
    retirementDate: preferences.retirementDate || null,
  };
  const shortfallAssumptions: ShortfallAssumptions = {
    targetMonthlyIncome: preferences.targetRetirementIncome,
    withdrawalRate: preferences.withdrawalRate,
  };
  const projection = projectPot({ provision: provision.items, assumptions, today: day });
  /* READ BESIDE THE READ MODEL, NOT THROUGH IT (khipu-private#63): `getFinanceData` has no
     state provision in it, so nothing it feeds — net worth first — can sum one. */
  const stateIncome = stateIncomeFrom(
    await scope.store.stateProvisions.list(), currency, { rates: await loadFxRates(scope), on: day },
  );
  const shortfall = shortfallAgainstTarget({
    projection, stateItems: stateIncome.items, currency, assumptions: shortfallAssumptions,
  });
  return { provision, stateIncome, projection, assumptions, shortfallAssumptions, shortfall };
}

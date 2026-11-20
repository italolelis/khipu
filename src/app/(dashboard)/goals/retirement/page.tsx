import { Retirement } from "@/views/Retirement";
import { currentScope } from "@/lib/auth/current";
import { getCurrencyOptions } from "@/services/accounts";
import { getRetirement } from "@/services/goals";
import { sessionContext } from "@/services/operation";

export const dynamic = "force-dynamic";

/* THE RETIREMENT TAB READS THE PROVISION AND NOTHING ELSE (ADR-0030). The goals,
   their progress and the AI suggestion read belong to the Goals tab and none of
   them runs to draw this one. */
export default async function RetirementPage() {
  const ctx = sessionContext(await currentScope());
  const [r, currencies] = await Promise.all([getRetirement(ctx, undefined), getCurrencyOptions(ctx, undefined)]);
  return (
    <Retirement
      provision={r.provision} stateIncome={r.stateIncome} assumptions={r.assumptions} today={r.today}
      shortfallAssumptions={r.shortfallAssumptions} currency={r.currency} currencies={currencies}
    />
  );
}

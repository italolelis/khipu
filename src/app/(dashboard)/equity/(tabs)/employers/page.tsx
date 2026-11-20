import { EquityEmployers } from "@/views/EquityEmployers";
import { currentScope } from "@/lib/auth/current";
import { getCurrencyOptions } from "@/services/accounts";
import { getEmployers } from "@/services/equity";
import { sessionContext } from "@/services/operation";

export const dynamic = "force-dynamic";

/* THE EMPLOYERS TAB READS THE EMPLOYER LIST AND NOTHING ELSE (ADR-0030). The
   Grants tab's `getEquityOverview` derives every grant's schedule, scenario and
   curve; none of that is on this screen, so none of it runs. */
export default async function EquityEmployersPage() {
  const ctx = sessionContext(await currentScope());
  const [employers, currencies] = await Promise.all([
    getEmployers(ctx, undefined), getCurrencyOptions(ctx, undefined),
  ]);
  return <EquityEmployers employers={employers} currencies={currencies} />;
}

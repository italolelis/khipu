import { Stub } from "@/views/Stub";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { getSubscriptions } from "@/services/subscriptions";

export const dynamic = "force-dynamic";

export default async function InsurancePage() {
  const scope = await currentScope();
  const policies = (await getSubscriptions(sessionContext(scope))).filter((s) => s.kind === "insurance");
  return (
    <>
      <Stub
        title="Insurance"
        blurb="The half a bank statement cannot show: sum insured, excess, what is covered, who benefits. Premiums, renewal dates and notice periods already live in Subscriptions — a policy is a recurring commitment with cover attached, so this will read those same rows rather than asking you to enter each policy twice."
        consumes={["subscriptions", "transactions"]} present={policies.length}
      />
    </>
  );
}

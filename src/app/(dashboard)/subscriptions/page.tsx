import { Subscriptions } from "@/views/Subscriptions";
import { currentScope } from "@/lib/auth/current";
import { getCurrencyOptions } from "@/services/accounts";
import { sessionContext } from "@/services/operation";
import { getSubscriptionsPage } from "@/services/subscriptions";

export const dynamic = "force-dynamic";

/* A caller of the Service (khipu-private#253): the page used to read the finance model, the
   categories and three subscription analyses itself. One Operation answers all of
   it, so the screen and `GET /subscriptions` cannot disagree about what is listed. */
export default async function SubscriptionsPage() {
  const ctx = sessionContext(await currentScope());
  const [data, currencies] = await Promise.all([
    getSubscriptionsPage(ctx, undefined), getCurrencyOptions(ctx, undefined),
  ]);
  return (
    <>
      <Subscriptions
        subscriptions={data.subscriptions}
        insights={data.insights}
        timeline={data.timeline}
        timelineLeftOut={data.timelineLeftOut}
        timelineCurrency={data.currency}
        categories={data.categories}
        accounts={data.accounts}
        currencyOptions={currencies}
      />
    </>
  );
}

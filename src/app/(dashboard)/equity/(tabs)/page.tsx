import { redirectLegacyTab } from "@/components/chrome/legacy-tab-redirect";
import { Equity } from "@/views/Equity";
import { currentScope } from "@/lib/auth/current";
import { getCurrencyOptions } from "@/services/accounts";
import { getEquityOverview } from "@/services/equity";
import { sessionContext } from "@/services/operation";

export const dynamic = "force-dynamic";

export default async function EquityPage(
  { searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> },
) {
  const search = await searchParams;

  /* AN OLD `?view=` LINK BELONGS ON ITS ROUTE (ADR-0030). Permanent, because the
     bookmark should be rewritten; before any read, because it needs none. Only a
     fragment cannot be done here, and `SectionTabs` does that in the browser. */
  redirectLegacyTab("equity", search);

  const scope = await currentScope();

  /* ---------------------------------------------------------------------------
     SCOPED TO ONE COMPANY, FROM THE URL.

     IN THE URL RATHER THAN IN COMPONENT STATE, because it selects which data the
     page is about — so it survives a reload, comes back with the back button, and
     is a link somebody can send themselves. The column toggle on the table is the
     opposite case and stays local: it picks a few columns of the same rows.

     PARSED STRICTLY. `?employer=drop%20table` must not reach a query, and an id
     for a company that does not exist must show the whole page rather than an
     empty one pretending to be a filter — the Service resolves the name and
     reports null when it cannot.
  --------------------------------------------------------------------------- */
  const raw = search.employer;
  const asked = Number(Array.isArray(raw) ? raw[0] : raw);
  const only = Number.isSafeInteger(asked) && asked > 0 ? asked : null;

  /* TODAY AND THE CONVERSIONS ARE THE SERVICE'S (`getEquityOverview` says why). */
  const ctx = sessionContext(scope);
  const [data, currencies] = await Promise.all([
    getEquityOverview(ctx, { employerId: only }), getCurrencyOptions(ctx, undefined),
  ]);
  return <Equity data={data} currencies={currencies} />;
}

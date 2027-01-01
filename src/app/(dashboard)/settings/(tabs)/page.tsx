import { SettingsShell } from "@/components/settings/SettingsShell";
import { Page, PageTitle } from "@/components/ui/page";
import { MarketDataCard } from "@/components/settings/MarketDataCard";
import { BankApplicationCard } from "@/components/settings/BankApplicationCard";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { expectPanel, getSettings } from "@/services/settings";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   Settings → Providers, the first tab and so the bare `/settings` since Connections
   left for Sources (#116, ADR-0038; `/settings/providers` redirects here through
   `MOVED_ROUTES`): the keys for services Khipu borrows, a price feed and the bank
   Aggregator's application. The model key and its choice of models were here until
   Khipu stopped calling a model (#180).

   NO ROWS HANDED OVER TO THE MARKET-DATA CARD. It reads `/internal/securities`
   when it mounts; this page reads two integers (`securityCoverage`) for the hint,
   because the hint cannot wait for a table.
--------------------------------------------------------------------------- */

export default async function SettingsProvidersPage() {
  const { coverage, bankApplication, redirect } = expectPanel(
    await getSettings(sessionContext(await currentScope()), { panel: "providers" }), "providers");

  return (
    <Page title={<PageTitle>Settings</PageTitle>}>
      {/* "MATCHED", NOT "PRICED", AND THE NUMBER DID NOT CHANGE. This counts
          instruments resolved to a listing; the card's own badge counts the ones
          that also hold closes. Both were called "priced" and could differ by a
          few, which is two honest figures contradicting each other in one word. */}
      <SettingsShell
        panel="providers"
        hint={<>{coverage.resolved} of {coverage.total} investments are matched to a price.</>}
      >
        <MarketDataCard />
        {/* LAST, AND THE ONLY CARD THAT NAMES THE BANK AGGREGATOR (#83). It is a setup done once, so it sits
            below the one a reader returns to, which also keeps the first screen inside the word budget. */}
        <BankApplicationCard application={bankApplication} redirect={redirect} />
      </SettingsShell>
    </Page>
  );
}

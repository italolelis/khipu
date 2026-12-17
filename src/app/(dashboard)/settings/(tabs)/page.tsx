import { SettingsShell } from "@/components/settings/SettingsShell";
import { Page, PageTitle } from "@/components/ui/page";
import { OpenRouterCard } from "@/components/settings/OpenRouterCard";
import { MarketDataCard } from "@/components/settings/MarketDataCard";
import { BankApplicationCard } from "@/components/settings/BankApplicationCard";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { expectPanel, getSettings } from "@/services/settings";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   Settings → Providers, the first tab and so the bare `/settings` since Connections
   left for Sources (#116, ADR-0038; `/settings/providers` redirects here through
   `MOVED_ROUTES`): a price feed and a model, the same shape of thing twice
   ("paste a key from somebody else's service and say what to do with it").

   NO ROWS HANDED OVER TO THE MARKET-DATA CARD. It reads `/internal/securities`
   when it mounts; this page reads two integers (`securityCoverage`) for the hint,
   because the hint cannot wait for a table.
--------------------------------------------------------------------------- */

export default async function SettingsProvidersPage() {
  const { connections, aiConfig, spend, coverage, bankApplication, redirect } = expectPanel(
    await getSettings(sessionContext(await currentScope()), { panel: "providers" }), "providers");
  const conns = new Map(connections.map((c) => [c.sourceId, c]));

  return (
    <Page title={<PageTitle>Settings</PageTitle>}>
      {/* "MATCHED", NOT "PRICED", AND THE NUMBER DID NOT CHANGE. This counts
          instruments resolved to a listing; the card's own badge counts the ones
          that also hold closes. Both were called "priced" and could differ by a
          few, which is two honest figures contradicting each other in one word. */}
      <SettingsShell
        panel="providers"
        hint={<>{coverage.resolved}/{coverage.total} matched{coverage.misrouted ? ` · ${coverage.misrouted} ${coverage.misrouted === 1 ? "coin" : "coins"} at the wrong provider` : ""} · {spend.calls ? <span data-privacy-exempt="ai-spend">${spend.totalUsd.toFixed(2)}</span> : "no model"}</>}
      >
        <MarketDataCard />
        <OpenRouterCard
          connection={conns.get("openrouter") ?? null}
          categoriseModels={aiConfig.categoriseModels.join(", ")}
          adviseModels={aiConfig.adviseModels.join(", ")}
          spend={spend}
        />
        {/* LAST, AND THE ONLY CARD THAT NAMES THE BANK AGGREGATOR (#83). It is a setup done once, so it sits
            below the two a reader returns to, which also keeps the first screen inside the word budget. */}
        <BankApplicationCard application={bankApplication} redirect={redirect} />
      </SettingsShell>
    </Page>
  );
}

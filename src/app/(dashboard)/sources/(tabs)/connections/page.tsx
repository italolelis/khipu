import { Connections } from "@/views/Connections";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { expectPanel, getSettings } from "@/services/settings";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   Sources → Connections, the third tab (#116, ADR-0038). It was Settings' first
   tab and the bare `/settings`.

   READS ITS OWN PANEL AND NOTHING ELSE (khipu-private#413): the connection list, the
   descriptors of the institutions that have an API, and the bank application the
   inline Providers step draws. `getSettings({ panel: "connections" })` keeps its name
   because the Operation is the API's and the panel list is Settings' own type; only the
   route moved. The tab strip is in `(tabs)/layout.tsx`.

   WHERE THE BANK'S CALLBACK LANDS. `/banks/callback` is the redirect URI the reader
   whitelisted at the vendor and it did not move; it sends the reader here afterwards
   (`bankConsentReturnUrl`) with `?bank=` and `?reason=`, which this page hands to the
   view as codes.
--------------------------------------------------------------------------- */

export default async function SourcesConnectionsPage({ searchParams }: {
  searchParams: Promise<{ bank?: string; reason?: string; source?: string }>;
}) {
  const reading = expectPanel(
    await getSettings(sessionContext(await currentScope()), { panel: "connections" }), "connections");
  const { bank: outcome, reason, source } = await searchParams;
  return <Connections reading={reading} result={{ outcome, reason, source }} />;
}

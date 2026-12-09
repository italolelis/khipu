import Link from "next/link";
import { Section } from "@/components/ui/section";
import { SettingsShell } from "@/components/settings/SettingsShell";
import { Page, PageTitle } from "@/components/ui/page";
import { SourceCard } from "@/components/settings/SourceCard";
import { BankRow } from "@/components/settings/BankRow";
import { BankResultNotice } from "@/components/settings/BankResultNotice";
import { ConnectBankPanel } from "@/components/settings/ConnectBankPanel";
import { defaultCountry, resultNotice } from "@/components/settings/bank-model";
import { currentScope } from "@/lib/auth/current";
import { sessionContext } from "@/services/operation";
import { expectPanel, getSettings } from "@/services/settings";

export const dynamic = "force-dynamic";

/* ---------------------------------------------------------------------------
   Settings → Connections, the first tab and so the bare `/settings`.

   READS ITS OWN PANEL AND NOTHING ELSE (khipu-private#413): the connection list and the
   descriptors of the institutions that have an API. The tab strip is in
   `(tabs)/layout.tsx` and the title-only exemption in `lib/page-contract.ts`.

   A COUNT OF INSTITUTIONS, NOT OF STORED CREDENTIALS, and the difference is the
   reason this reading was renamed: a headline once read "3 sources" above a
   section reading "2 live". Counted over the descriptors the section actually
   draws, so the hint and the cards below it cannot disagree.

   A TITLE AND NO HERO CARD, and no description under it: the sentence it would
   carry is the panel's blurb, forty pixels below.

   BANKS READ THROUGH THE READER'S OWN APPLICATION (#83) SIT BESIDE THE API SOURCES
   in the same section: both are "connected, and Khipu fetches on its own". Their
   rows are records (the word budget skips them) and their 14-day renewal notice is
   INSIDE THE ROW, because a Settings route leads with a title and has no `notices`
   slot, and a notice is about one bank. "Connect a bank" is its own section below,
   and the callback's one-time result is the first thing on the page.
--------------------------------------------------------------------------- */

export default async function SettingsConnectionsPage({ searchParams }: {
  searchParams: Promise<{ bank?: string; reason?: string; source?: string }>;
}) {
  const { connections, apiSources, bankApplication, bank, residence } = expectPanel(
    await getSettings(sessionContext(await currentScope()), { panel: "connections" }), "connections");
  const { bank: outcome, reason, source } = await searchParams;
  const conns = new Map(connections.map((c) => [c.sourceId, c]));
  /* A COUNT OF THE CONNECTIONS DRAWN BELOW: the API sources that are live, and the banks that are. */
  const live = apiSources.filter((a) => conns.get(a.id)?.status === "connected").length
    + bank.connections.filter((b) => b.state === "connected").length;
  const total = apiSources.length + bank.connections.length;
  const canConnect = bankApplication.state === "connected" && bank.connect.available;
  const fallbackCountry = defaultCountry(residence);

  return (
    <Page title={<PageTitle>Settings</PageTitle>}>
      <SettingsShell panel="connections" hint={`${live} of ${total} live`}>
        {(outcome === "connected" || outcome === "refused") && (
          <BankResultNotice outcome={outcome} message={resultNotice(outcome, reason, bank.connections.find((b) => b.sourceId === source)?.bankName ?? null)} />
        )}
        {/* SAID ONCE, FOR THE WHOLE READING. It used to be said here AND inside
            bunq's setup hint in different words, which is how a guarantee starts
            reading as marketing. */}
        <Section
          title="Connected"
          description="Khipu checks the details work before saving them, encrypts them on this machine, and never sends them back to your browser."
        >
          {apiSources.map((a) => (
            <SourceCard
              key={a.id} id={a.id} name={a.name} description={a.description}
              setupHint={a.setupHint} fields={a.credentialFields}
              capabilities={a.capabilities as unknown as Record<string, boolean>}
              backfill={a.backfill}
              connection={conns.get(a.id) ?? null}
            />
          ))}
          {bank.connections.map((b) => (
            <BankRow key={b.sourceId} row={b} canConnect={canConnect} fallbackCountry={fallbackCountry} />
          ))}
        </Section>

        <ConnectBankPanel application={bankApplication} connect={bank.connect} residence={residence} />

        {/* ONE LINE WHERE THERE WERE THREE PARAGRAPHS AND A CATALOGUE. A LINK, NOT
            A MENTION: five of seven Sources arrive as a Statement, so for most
            readers this line is the answer rather than a footnote to it. */}
        <p className="text-[12.5px] leading-relaxed text-muted-foreground">
          Most banks have no API. If yours is not above, export a statement and{" "}
          <Link href="/import" className="underline">bring it in under Import</Link>.
        </p>
      </SettingsShell>
    </Page>
  );
}

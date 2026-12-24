"use client";

import Link from "next/link";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Section } from "@/components/ui/section";
import { BankApplicationCard } from "@/components/settings/BankApplicationCard";
import { BankResultNotice } from "@/components/settings/BankResultNotice";
import { BankRow } from "@/components/settings/BankRow";
import { ConnectBankPanel } from "@/components/settings/ConnectBankPanel";
import { SourceCard } from "@/components/settings/SourceCard";
import { defaultCountry, resultNotice } from "@/components/settings/bank-model";
import { plural } from "@/lib/format";
import type { SettingsPanelData } from "@/services/settings";

/* ---------------------------------------------------------------------------
   Sources › Connections: the credentials Khipu fetches with on its own (#116,
   ADR-0038). It was Settings' first tab and the bare `/settings`.

   IT MOVED BECAUSE IT IS HOW DATA GETS IN, not how the app behaves. "Is my data
   current, and how do I bring more in?" took Accounts for the question, Import for a
   file and Settings for a credential; the credential is the third tab of the one
   page that answers it, beside the accounts it keeps current.

   THE PROVIDERS STEP A BANK NEEDS IS ON THIS PAGE. A bank is read through the
   reader's own application at a vendor (ADR-0016), and until that application has
   passed its Test there is no list of banks to offer. The panel used to say so and
   link to Settings → Providers, which sent the reader out of the thing they were
   doing to configure something and back. The step is `BankApplicationCard`, the
   Providers panel's own component and not a copy, so the vendor's name stays in the
   one file that may carry it and the three steps cannot drift between two versions.
   Once the application works the card is replaced by the list of banks; it stays on
   Providers, which is where it is managed afterwards.

   THE FIGURE IS A COUNT OF THE CONNECTIONS DRAWN BELOW IT, and a count of none is
   `0`, not a dash: nothing here is unknown, the answer is none. It counts
   institutions, not stored credentials (the connection list also holds the model
   provider and the price feed, and neither is a bank), so "3 sources" cannot appear
   above a list reading "2 live". Before this tab had a figure it was a title and a
   hint beside the heading, and a route that reports a count it can defend leads
   with it instead of joining `TITLE_ROUTES`.

   BANKS READ THROUGH THE READER'S OWN APPLICATION SIT BESIDE THE API SOURCES, and
   their 14-day renewal notice is inside the row, because a notice is about one bank.
   The callback's one-time result is the first thing on the page.

   A PLAIN FUNCTION OF ITS PROPS, so a server render can draw it. The page resolves
   the session and reads the panel; `result` is what the bank's callback put in the
   query, and only ever picks among fixed sentences (`resultNotice`).
--------------------------------------------------------------------------- */

export type ConnectionsReading = Omit<Extract<SettingsPanelData, { panel: "connections" }>, "panel">;

export function Connections({ reading, result }: {
  reading: ConnectionsReading;
  /** The callback's query: an outcome, a reason code and the Source it was for. Codes, never text. */
  result: { outcome?: string; reason?: string; source?: string };
}) {
  const { connections, apiSources, bankApplication, bank, residence } = reading;
  const conns = new Map(connections.map((c) => [c.sourceId, c]));
  const live = apiSources.filter((a) => conns.get(a.id)?.status === "connected").length
    + bank.connections.filter((b) => b.state === "connected").length;
  const total = apiSources.length + bank.connections.length;
  const canConnect = bankApplication.state === "connected" && bank.connect.available;
  const outcome = result.outcome === "connected" || result.outcome === "refused" ? result.outcome : null;

  return (
    <Page
      hero={<Hero label="Live connections" value={String(live)} note={`of ${plural(total, "connection")} Khipu can fetch from on its own`} />}
      notices={outcome && (
        <BankResultNotice
          outcome={outcome}
          message={resultNotice(outcome, result.reason, bank.connections.find((b) => b.sourceId === result.source)?.bankName ?? null)}
        />
      )}
    >
      {/* SAID ONCE, FOR THE WHOLE READING. It used to be said here AND inside bunq's
          setup hint in different words, which is how a guarantee starts reading as
          marketing. */}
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
          <BankRow key={b.sourceId} row={b} canConnect={canConnect} fallbackCountry={defaultCountry(residence)} />
        ))}
      </Section>

      {bankApplication.state === "connected"
        ? <ConnectBankPanel application={bankApplication} connect={bank.connect} residence={residence} />
        : <BankApplicationCard application={bankApplication} redirect={bank.connect} />}

      {/* ONE LINE WHERE THERE WERE THREE PARAGRAPHS AND A CATALOGUE. A LINK, NOT A
          MENTION: five of seven Sources arrive as a Statement, so for most readers
          this line is the answer rather than a footnote to it. */}
      <p className="text-[12.5px] leading-relaxed text-muted-foreground">
        Most banks have no API. If yours is not above, export a statement and{" "}
        <Link href="/sources/import" className="underline">bring it in under Import</Link>.
      </p>
    </Page>
  );
}

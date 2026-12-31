"use client";

import Link from "next/link";
import { Upload } from "lucide-react";
import { SyncButton } from "@/components/chrome/sync-button";
import { Button } from "@/components/ui/button";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Callout, Section } from "@/components/ui/section";
import { Stat } from "@/components/ui/stat";
import { Dt } from "@/components/ui/date-text";
import { AccountsTable } from "@/components/accounts/AccountsTable";
import { NoData } from "@/views/NoData";
import { plural } from "@/lib/format";
import type { AccountOverview } from "@/lib/accounts";
import type { CurrencyOption } from "@/lib/money/currency";
import type { Freshness } from "@/lib/source-freshness";

/* ---------------------------------------------------------------------------
   Sources: every account, how it arrives and how fresh it is (#103, ADR-0038).

   IT IS THE ACCOUNTS PAGE, MOVED AND RE-LED. Answering "is my data current?" took
   four places, and this page was the one whose two own columns (how an account
   arrives, and its newest day) were the answer, under a figure that was a count of
   accounts. The count is now the provenance line, and the figure is the question.

   THE FIGURE IS THE OLDEST DATA AND ITS AGE, or "All current" with the latest day.
   Which one is decided by `freshness`, which `getAccountsOverview` computed with the
   same `sourceFreshness` the rail's count reads, so this page cannot say "All
   current" beside a "1 stale" in the rail. The age is only shown when something is
   stale: an age on current data is a number that does not matter (user story 5).

   NO BALANCE ANYWHERE ON THIS PAGE. The accounts page's headline claim, which still
   holds, was that a total balance here would be a second definition of net worth; the
   page went further and drew every account's balance, so the same argument now removes
   the column (`AccountsTable`) and the three tiles and the notice that were about it:
   "balance known", the unreadable accounts' names and the missing exchange rates. Those
   are Net worth's to say, because Net worth is where a balance is drawn.

   WHAT A SOURCE IS, HERE. The glossary's: an institution, reached by one or more
   Routes. Accounts added by hand belong to no Source and no Route, so they are counted
   in the provenance line apart from the institutions, and are never stale
   (`lib/source-freshness.ts`). The group they sit in is named "Added by hand", which
   is a group in the table and would be a bank in this figure.

   IMPORT AND CONNECTIONS ARE ITS NEIGHBOURING TABS (#116). The sentence that used
   to sit under the table, because they were reached from here by a link, is gone:
   the strip above the page says the same thing and is on every tab. The empty state
   keeps its links, because there the strip is the only other pointer and a reader
   with no accounts is the one who most needs to be told what to do next.
--------------------------------------------------------------------------- */

export function Sources({ accounts, currencies, freshness }: {
  accounts: AccountOverview[];
  /** Built server-side; the table's picker needs the whole list. */
  currencies: CurrencyOption[];
  /** Which Sources are stale and the page's headline, from `sourceFreshness`. */
  freshness: Freshness;
}) {
  if (!accounts.length) {
    /* THE TABLE STILL RENDERS, with no rows and therefore no columns. Making an
       account by hand is a thing the table owns, and a reader with none is the
       one most likely to want it — so replacing the table outright with an empty
       state is how that affordance would have vanished along with the rows. */
    return (
      <NoData label="Sources" unit="accounts">
        <p>
          A Source is an institution Khipu gets data from: a bank, a broker, an exchange.
          Most arrive on their own. Connect one, or import a statement, and the accounts
          it names appear here with how each arrives and when it last had a day of data.
        </p>
        {/* THE UPLOAD FIRST, BECAUSE MOST ACCOUNTS ARRIVE THAT WAY. Five of the
            seven institutions this app knows are file-based, so a reader with no
            accounts is more likely to be holding an export than credentials. */}
        <p>
          <Link href="/sources/import" className="underline">Bring a statement in</Link>, connect a
          bank under <Link href="/sources/connections" className="underline">Connections</Link>, or add an
          account by hand below.
        </p>
        <AccountsTable accounts={accounts} currencies={currencies} freshness={freshness} />
      </NoData>
    );
  }

  /* COUNTED THE WAY THE TABLE GROUPS, so a reader can check the line by counting
     headings. Accounts added by hand are not an institution and are counted apart. */
  const institutions = new Set(
    accounts.filter((a) => a.institution).map((a) => a.institutionLabel),
  ).size;
  const byHand = accounts.filter((a) => !a.institution).length;
  const places = plural(institutions, "institution");
  const provenance = institutions === 0
    ? `${plural(accounts.length, "account")}, all added by hand`
    : byHand === 0 ? `${plural(accounts.length, "account")} at ${places}`
    : `${plural(accounts.length, "account")} at ${places}, ${byHand} added by hand`;

  const { headline } = freshness;
  /* WHAT TO DO ABOUT IT, BESIDE HOW OLD IT IS (ADR-0048). Sync and upload were two glyphs in a
     bar across every page; this is the page that says why a reader would press either. */
  const act = (
    <span className="flex flex-wrap items-center justify-end gap-2">
      <SyncButton />
      <Button asChild variant="outline"><Link href="/sources/import"><Upload aria-hidden />Import a file</Link></Button>
    </span>
  );
  const hero = headline.kind === "stale" ? (
    <Hero
      label={`Oldest data · ${headline.label}`}
      value={plural(headline.ageDays, "day")}
      note={`${freshness.stale.length} of ${freshness.sources.length} stale · ${provenance}`}
    >{act}</Hero>
  ) : headline.kind === "current" ? (
    <Hero
      label="Sources"
      value="All current"
      note={<>latest day <Dt iso={headline.latest} /> · {provenance}</>}
    >{act}</Hero>
  ) : (
    <Hero
      label="Sources"
      withheld={
        "Nothing here arrives by a file or a sync, so no Source has a day to date. "
        + "Import a statement or connect a bank and this will say how old it is."
      }
    >{act}</Hero>
  );

  const byRoute = (origin: AccountOverview["origin"]) => accounts.filter((a) => a.origin === origin).length;

  return (
    <Page
      hero={hero}
      notices={freshness.undated.length > 0 && (
        <Callout variant="warn">
          {freshness.undated.join(", ")} {freshness.undated.length === 1 ? "has" : "have"} no
          transactions yet, so there is no day to date {freshness.undated.length === 1 ? "it" : "them"} by.
        </Callout>
      )}
      stats={<>
        {/* HOW THE ACCOUNTS ARRIVE, as counts: they are complete, they are checkable
            against the table by counting rows, and they say what the reader has to
            do to bring each kind up to date. */}
        <Stat label="By sync" value={String(byRoute("api"))} note="update when you press Sync" />
        <Stat label="By file" value={String(byRoute("csv"))} note="only change when you upload one" />
        <Stat label="By hand" value={String(byRoute("manual"))} note="yours alone, never stale" />
      </>}
    >
      <Section
        title="Every account"
        description="Latest day is the column to watch: an account you update by file looks exactly as current as a synced one until you read it."
      >
        <AccountsTable accounts={accounts} currencies={currencies} freshness={freshness} />
      </Section>
    </Page>
  );
}

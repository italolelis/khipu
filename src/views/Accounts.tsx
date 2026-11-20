"use client";

import Link from "next/link";
import { Hero } from "@/components/ui/hero";
import { Page } from "@/components/ui/page";
import { Callout, Section } from "@/components/ui/section";
import { Stat } from "@/components/ui/stat";
import { AccountsTable } from "@/components/accounts/AccountsTable";
import { NoData } from "@/views/NoData";
import type { AccountOverview } from "@/lib/accounts";
import type { CurrencyOption } from "@/lib/money/currency";

/* ---------------------------------------------------------------------------
   Every account, and how each one updates.

   THE FIGURE IS A COUNT, AND A TOTAL BALANCE WOULD BE THE WRONG ONE HERE — not
   merely a stylistic choice, so the argument is worth having in full. Three
   reasons, any one of which is sufficient:

     · Net worth already owns "everything you own". A second total, computed on
       this page from a different set of rows, is a second definition of that
       figure — and the two would disagree the day an account had no rate,
       which is the "two sources disagree" failure with nobody to notice it.
     · A balance here is the newest SNAPSHOT in the account's own currency, at
       its own date. Summing snapshots taken on different days is not a
       statement about any one moment.
     · Some currencies have no rate at all, so a total would silently leave
       accounts out — and a total that quietly left something out is as wrong
       as one that counted it at par.

   A COUNT HAS NONE OF THOSE PROBLEMS. It is complete, it is checkable against
   the table below by counting rows, and it is the thing a reader arrives asking:
   which accounts does this app think I have.

   WHICH IS WHY WHAT CANNOT BE READ IS A TILE, NOT A CAVEAT ON THE COUNT. The
   count leaves nothing out; the balance column does. So "Balance known — 9 of
   12" makes the gap a figure of its own, and the accounts making up the
   difference are named directly above it rather than left to be inferred from a
   column of dashes. It sits in the hero card, with the tile it qualifies, for
   the reason the card exists: beside the table it could be scrolled away from
   the claim it is about.

   THE TWO WAYS OF HAVING NO BALANCE ARE DIFFERENT FACTS and each account says
   which. "Nothing has been imported for it" and "there is no rate for its
   currency" send the reader to different places, and the table one level down
   carries a comment about the amber-and-false version that said the wrong one.

   THE NAMES DO NOT FOLD, and one sentence rather than a list is why they can
   afford not to. A `Callout` with a `title` collapses its body, which would put
   the names one click away — and the name of an account appears nowhere else in
   the text of this page, because the table renders it as the value of an input.
   So the exclusion would be stated and the excluded would be unnamed. Net
   worth's unconvertible callout is the precedent and it does not fold either.
   The cost is length, so the names are grouped by reason into a sentence
   instead of one line each: a dozen accounts with no snapshot is a clause, not
   a dozen lines against a 160-word budget.

   THE STALENESS INSTRUCTION IS THE COPY THAT SURVIVED THE MOVE. This reading
   arrived under Settings with two sentences; the one explaining that accounts
   are grouped by bank described a mechanism the grouping already shows, and is
   gone. The one naming the column to watch tells a reader something the screen
   cannot show them, and stays.
--------------------------------------------------------------------------- */

/** Account names, as a reader would say them. */
const names = (list: AccountOverview[]) => list.map((a) => a.name).join(", ");

export function Accounts({ accounts, currencies, baseCurrency }: {
  accounts: AccountOverview[];
  /** Built server-side; the table's picker needs the whole list. */
  currencies: CurrencyOption[];
  /** What the totals elsewhere are in, so a row can say when it is not in that. */
  baseCurrency: string;
}) {
  if (!accounts.length) {
    /* THE TABLE STILL RENDERS, with no rows and therefore no columns. Making an
       account by hand is a thing the table owns, and a reader with none is the
       one most likely to want it — so replacing the table outright with an empty
       state is how that affordance would have vanished along with the rows. */
    return (
      <NoData label="Accounts" unit="accounts">
        <p>
          An account is one balance held in one place — a current account, a savings
          pot, a broker. Most arrive on their own: connect a bank or import a
          statement, and the accounts it names appear here with what each holds and
          when it was last touched.
        </p>
        {/* THE UPLOAD FIRST, BECAUSE MOST ACCOUNTS ARRIVE THAT WAY. Five of the
            seven institutions this app knows are file-based, so a reader with no
            accounts is more likely to be holding an export than credentials —
            which is the whole argument for `/import` having an address at all. */}
        <p>
          <Link href="/import" className="underline">Bring a statement in</Link>, connect a
          bank under <Link href="/settings" className="underline">Settings</Link>, or add an
          account by hand below.
        </p>
        <AccountsTable
          accounts={accounts} currencies={currencies} baseCurrency={baseCurrency}
        />
      </NoData>
    );
  }

  /* COUNTED THE WAY THE TABLE GROUPS, so a reader can check the note by counting
     headings. Hand-made accounts are not an institution and are counted
     separately: `institutionLabel(null)` is "Added by hand", which is a group in
     the table and would be a bank in this figure. */
  const institutions = new Set(
    accounts.filter((a) => a.institution).map((a) => a.institutionLabel),
  ).size;
  const byHand = accounts.filter((a) => !a.institution).length;
  const byFile = accounts.filter((a) => a.origin === "csv").length;

  const places = `${institutions} ${institutions === 1 ? "institution" : "institutions"}`;
  const note = institutions === 0 ? "all added by hand"
    : byHand === 0 ? `at ${places}`
    : `at ${places}, and ${byHand} added by hand`;

  /* A BALANCE THIS PAGE CAN READ NEEDS A SNAPSHOT AND A RATE. `baseBalance` is
     null when either is missing, which is why the two are separated again here
     rather than reported as one absence: the reasons are not the same thing to
     the reader, and only one of them is fixed by uploading a file. */
  const unread = accounts.filter((a) => a.baseBalance == null);
  const noSnapshot = unread.filter((a) => a.balance == null);
  /* NO BALANCE IS NOT NO DATA, and this said it was: "Nothing has been
     imported yet for … Trading 212 Invest" over 3,600 transactions and eleven
     positions. Written when every account was a bank account. Three facts
     now, each with its own sentence — genuinely empty, positions but no cash
     figure, and transactions but no stated balance. */
  const empty = noSnapshot.filter((a) => !a.transactions && !a.positions);
  const holding = noSnapshot.filter((a) => a.positions);
  const active = noSnapshot.filter((a) => a.transactions && !a.positions);
  const noRate = unread.filter((a) => a.balance != null);
  const known = accounts.length - unread.length;
  const derived = accounts.filter((a) => a.balanceSource === "derived").length;

  return (
    <Page
      hero={
        <Hero label="Accounts" value={String(accounts.length)} note={note} />
      }
      notices={unread.length > 0 && (
        <Callout variant="warn">
          {unread.length === 1 ? "One account has" : `${unread.length} accounts have`}{" "}
          no balance to read.
          {empty.length > 0 && (
            <> Nothing has been imported yet for {names(empty)}.</>
          )}
          {holding.length > 0 && (
            <>
              {" "}{names(holding)} {holding.length === 1 ? "holds" : "hold"} positions, but no
              cash balance is reported — the positions still count in net worth.
            </>
          )}
          {active.length > 0 && (
            <>
              {" "}{names(active)} {active.length === 1 ? "has" : "have"} transactions, but no
              balance was stated in what was imported.
            </>
          )}
          {noRate.length > 0 && (
            <>
              {" "}No exchange rate is available for{" "}
              {[...new Set(noRate.map((a) => a.currency))].join(", ")}, so{" "}
              {names(noRate)} {noRate.length === 1 ? "is" : "are"} in no total.
            </>
          )}
        </Callout>
      )}
      stats={<>
        {/* "REPORTS ONE" STOPPED BEING TRUE, and the note is where it showed. Some
            balances are now Khipu's arithmetic over the account's own rows rather
            than the institution's figure — see `lib/balances.ts` — so a tile
            claiming every account reports one would be wrong about however many
            derive. Each row says which it is; this says how many. */}
        <Stat
          label="Balance known"
          value={`${known} of ${accounts.length}`}
          note={unread.length > 0 ? "the rest are named above"
            : derived > 0 ? `${derived} summed from transactions`
            : "every account reports one"}
          tone={unread.length === 0 ? "pos" : "warn"}
        />
        <Stat
          label="Updated by file"
          value={String(byFile)}
          note="only change when you upload one"
        />
      </>}
    >
      <Section
        title="Every account"
        description="Last activity is the column to watch: an account you update by file looks exactly as current as a connected one until you read it."
      >
        <AccountsTable
          accounts={accounts} currencies={currencies} baseCurrency={baseCurrency}
        />
      </Section>
    </Page>
  );
}

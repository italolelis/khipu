import { isFileAdapter } from "@/lib/sources/types";
import { getAdapter, institutionLabel } from "@/lib/sources/registry";
import { derivedBalances } from "@/lib/balances";
import { positionsByAccount } from "@/lib/portfolio";
import { mintedSourceLabel } from "@/lib/aggregators/identity";
import { aggregatorBanks } from "@/lib/aggregators/banks";
import { noBalanceReason } from "@/lib/aggregators/feed-report";
import { convert, convertibleCurrencies, loadFxRates, normaliseCurrency } from "@/lib/money/currency";
import type { BalanceSource } from "@/lib/schema";
import { today } from "@/lib/clock";
import { sourceFreshness, type Freshness, type FreshnessAccount, type StaleThresholds } from "@/lib/source-freshness";
import type { Scope } from "@/lib/scope";
import { memo } from "@/lib/cache";
import { accountLabel } from "@/lib/transactions/account-label";
import type { PaletteDirectory } from "@/lib/command-palette";

/* ---------------------------------------------------------------------------
   Every account, and how it got here.

   ACCOUNTS APPEARED WITHOUT ANYONE CREATING THEM. Twelve of them exist because
   an importer decided they should, named by whatever the bank happened to call
   them — "Main", "USD", "Food and Drinks" — and until now there was nowhere in
   the app to see the list, rename anything, or find out which institution a
   name belonged to. Four of those are bunq sub-accounts and nothing said so.

   PROVENANCE IS THE POINT. "Where did this come from" has three answers that
   behave completely differently:

     · an API account re-syncs, so a name you change here is a name the next
       sync may change back;
     · a CSV account only updates when you upload a file, so it can go stale
       silently and look current;
     · a hand-made account is yours alone — nothing will ever correct it, and
       nothing will ever bring it back if you delete it.

   Those distinctions decide what is safe to do to each row, so they are shown
   rather than left to be inferred from the name.
--------------------------------------------------------------------------- */

export type AccountOrigin = "api" | "csv" | "manual";

export type AccountOverview = {
  id: string;
  name: string;
  kind: string;
  currency: string;
  /** Adapter id, for grouping. Null on hand-made accounts. */
  institution: string | null;
  /** Display name of the institution. */
  institutionLabel: string;
  origin: AccountOrigin;
  /**
   * How the SOURCE identifies this account — an IBAN from ING, an account id
   * from bunq. Not called `iban` because it is only sometimes one, and a field
   * named for the case you happened to look at first is how a bunq account id
   * ends up rendered under a heading that says IBAN.
   */
  externalId: string | null;
  transactions: number;
  /** Newest transaction date, which is how you spot a stale CSV account. */
  lastActivity: string | null;
  balance: number | null;
  /** The same figure in the reporting currency, or null when no rate exists. */
  baseBalance: number | null;
  /** Whether a rate exists at all — the difference between "≈ €900" and
   *  "left out of the totals", which the reader must be able to tell. */
  convertible: boolean;
  balanceAsOf: string | null;
  /**
   * Where the balance came from, or null when there is none.
   *
   * IT HAS TO BE SAID, because a derived figure and a bank-reported one are the
   * same number in the same column and they are not the same claim. Before this
   * the account showed a dash, and khipu-private#114's own argument for the third option was
   * that a derived balance "would need to be explicit that a derived balance is
   * derived, since the current `—` at least does not lie".
   */
  balanceSource: BalanceSource | null;
  /**
   * What a derived balance was summed from — row count and earliest date.
   *
   * PROVENANCE, IN THE SHAPE THIS APP ALREADY USES FOR IT. `ui/stamp.tsx` says
   * what the value chart was built from whether or not anything was missing; this
   * is the same idea for a figure whose correctness depends entirely on how far
   * back the rows reach. A reader who imported one year can see that they did.
   */
  derivedFrom: { rows: number; from: string; across: string } | null;
  /**
   * WHY THERE IS NO BALANCE, when the bank said (#82, decision 1). A bank read through
   * the Aggregator that sends no booked balance has it withheld, and this names what
   * it sent instead ("only ITAV, an available balance"); with no report, the plain fact
   * that none is recorded. A sentence whenever `balance` is null, and null only when
   * there is a balance: the same representation as `FinanceData`'s, which is not zero.
   */
  balanceWithheld: string | null;
  /**
   * The fraction of the account that is the reader's, for tax forms (#47), as
   * they set it; null when they have not, and the pack's default applies.
   */
  ownershipShare: number | null;
  /**
   * What the account holds besides its cash, in the reporting currency.
   *
   * THE BALANCE IS CASH, AND ON AN INVESTMENT ACCOUNT CASH IS THE LEAST OF IT.
   * A Kraken account that had spent its deposit on three coins read "€0" here —
   * accurate, and the reader's first question was whether the sync had failed.
   * Net worth counts the positions as holdings, so they are not added to the
   * balance; they are stated beside it. Valued by `positionsByAccount`, the one
   * rule net worth counts them by, so this page cannot disagree with it.
   */
  positions: { count: number; value: number } | null;
  /** Unix seconds of the most recent import that touched this source. */
  lastImport: number | null;
  lastImportFile: string | null;
};

/** How an account's data arrives, which decides what is safe to change. */
export function originOf(sourceKey: string | null, institution: string | null): AccountOrigin {
  // The app mints `manual-*` itself; an importer's key is `${sourceId}-${ext}`
  // and no adapter is called "manual", so the prefix cannot collide.
  if (!sourceKey || sourceKey.startsWith("manual-")) return "manual";
  const adapter = institution ? getAdapter(institution) : null;
  /* `isFileAdapter`, NOT `kind === "csv"`, and the two are not the same set: a
     `pdf` adapter is a file the reader exported too. Read against `csv` alone, the
     first PDF Source would have produced accounts labelled "syncs — Updates
     automatically" that only ever change when somebody uploads something, and an
     "Updated by file" count on `/accounts` that under-reported them. Latent today
     — all five file adapters are `csv` — and the kind of latent that surfaces as a
     wrong sentence about somebody's money rather than as an error. */
  /* A BANK READ THROUGH THE AGGREGATOR has no adapter but does sync: its key was
     minted from the vendor's entry (`identity.ts`), and calling its accounts
     "added by hand" would offer to edit figures the next sync rewrites (#82). */
  if (!adapter && mintedSourceLabel(institution) !== null) return "api";
  return adapter && isFileAdapter(adapter) ? "csv" : adapter ? "api" : "manual";
}

export async function accountsOverview(
  scope: Scope, baseCurrency = "EUR",
): Promise<AccountOverview[]> {
  /* khipu-private#147. ONE READ REPLACES THE RAW `scope.db.$client.prepare` THAT USED TO BE
     HERE. `src/domain/reporting.ts` § AccountOverviewRow carries the argument
     for why it is five correlated subqueries rather than a join, and why the
     reported balance it returns is never the derived one this function layers
     on next. */
  const rows = await scope.store.reports.accountOverview();

  const convertible = (await convertibleCurrencies(scope));
  /* THE SAME FUNCTION `db/queries.ts` CALLS, so the two readers cannot disagree
     about what an account holds. They already ask the same question two ways —
     a correlated subquery here, a map built from one read there — and a third
     definition of "and if nobody reported one, work it out" is how the Accounts
     route and net worth would come to print different figures for one account. */
  const derived = await derivedBalances(scope);
  /* ONE READ FOR THE WHOLE LIST, beside the two reads above it. Each row below
     converts at its OWN snapshot date, so what is needed is the whole published
     series and not one date's rates. */
  const rates = (await loadFxRates(scope));

  /* THE BANKS CONNECTED THROUGH THE AGGREGATOR: their own names (the label stored
     on connecting) and what their last fetch said about each account's balance. */
  const banks = await aggregatorBanks(scope);

  const positions = positionsByAccount(await scope.store.holdings.list());

  return rows.map((r) => {
    const d = derived.get(r.id);
    /* A DERIVED FIGURE OUTRANKS A STORED ROW ON A SOURCE THAT CANNOT REPORT ONE,
       which sounds backwards and is not. The adapter declares `balances:
       "derives"` precisely because its export has no balance column, so a row in
       the table for it did not come from the institution — it is a hand repair, of
       unknown date and unknown method. The derivation is the same arithmetic done
       every time it is read, so it cannot go stale the way that row will. On the
       a real database the two agree to the cent, which is the reassuring version
       of this argument. Where the source DOES report, nothing is derived at all
       and this is never reached. */
    const balance = d ? d.balance : r.balance;
    const balanceAsOf = d ? d.date : r.balanceAsOf;

    return {
      ...r,
      balance,
      balanceAsOf,
      origin: originOf(r.sourceKey, r.institution),
      institutionLabel: (r.institution ? banks.get(r.institution)?.label : null) ?? institutionLabel(r.institution),
      convertible: convertible.has(normaliseCurrency(r.currency)),
      balanceSource: d ? "derived" as const : r.balance == null ? null : "reported" as const,
      derivedFrom: d ? { rows: d.rows, from: d.from, across: d.across } : null,
      balanceWithheld: balance == null
        ? noBalanceReason(r.institution ? banks.get(r.institution)?.feed ?? null : null, r.institution, r.sourceKey)
        : null,
      /* WITHOUT `atCost`: this page states the figure and the count, and its fixtures and the API's shape
         carry those two. */
      positions: positions.has(r.id) ? { count: positions.get(r.id)!.count, value: positions.get(r.id)!.value } : null,
      // At the balance's OWN date. A March snapshot valued at today's rate is a
      // different number, and not one anybody asked for.
      baseBalance: balance == null ? null
        : convert(balance, r.currency, baseCurrency,
                  balanceAsOf ?? new Date().toISOString().slice(0, 10), rates),
    };
  });
}

/**
 * An account, as `sourceFreshness` reads one. THE ONE MAPPING, so the page (which has
 * the full `AccountOverview`) and the rail's count (which has the lean row) feed the
 * function the same way and cannot disagree about what a Source is.
 *
 * A SOURCE IS ITS INSTITUTION, keyed on the adapter id and named by the label when
 * there is one. The rail's count needs no name and passes the id for both.
 */
export function freshnessAccount(a: {
  institution: string | null; institutionLabel?: string; origin: AccountOrigin; lastActivity: string | null;
}): FreshnessAccount {
  return {
    source: a.institution ?? "", label: a.institutionLabel ?? a.institution ?? "",
    route: a.origin, latest: a.lastActivity,
  };
}

/**
 * Which Sources are stale, for the rail (#103). The caller memoises it per request
 * (`services/overview.ts`): this runs in the frame, on every route.
 *
 * IT READS `accountActivity`, NOT `accountOverview` (#113 review). It was called "one lean
 * read" and was the page's own: five correlated subqueries per account, one of which
 * freshness needs. The narrow read is the Source's key, its institution and its newest day,
 * which is all `freshnessAccount` maps, and no balance, position or rate.
 */
export async function staleSourceFreshness(scope: Scope, thresholds: StaleThresholds): Promise<Freshness> {
  const rows = await accountActivity(scope);
  return sourceFreshness(
    rows.map((r) => freshnessAccount({
      institution: r.institution, origin: originOf(r.sourceKey, r.institution), lastActivity: r.lastActivity,
    })),
    today(), thresholds,
  );
}

/**
 * The frame's one read of the reader's accounts, MEMOISED PER REQUEST because two things
 * in the frame read it: the stale count above and the palette's directory below. Two
 * calls on every route would be the same query twice for the same answer.
 */
const accountActivity = (scope: Scope) =>
  memo(`account-activity:${scope.userId}`, () => scope.store.reports.accountActivity());

/**
 * Every account and Source by the name a reader knows it by, for the command palette
 * (#112). The account as Transactions' rows name it ("Wise EUR", `accountLabel`), and
 * each Source once. An account added by hand has no Source, so it adds none.
 */
export async function accountDirectory(scope: Scope): Promise<PaletteDirectory> {
  const rows = await accountActivity(scope);
  const sourceName = (institution: string | null) => mintedSourceLabel(institution) ?? institutionLabel(institution);
  const sources = new Map<string, string>();
  for (const r of rows) {
    if (r.institution && originOf(r.sourceKey, r.institution) !== "manual" && !sources.has(r.institution)) {
      sources.set(r.institution, sourceName(r.institution));
    }
  }
  return {
    accounts: rows.map((r) => ({ id: r.id, label: accountLabel(sourceName(r.institution), r.name) })),
    sources: [...sources].map(([key, label]) => ({ key, label })).sort((a, b) => a.label.localeCompare(b.label)),
  };
}

/** What deleting an account would take with it. Shown before, never after. */
export async function accountImpact(scope: Scope, id: string) {
  const account = await scope.store.accounts.find(id);
  if (!account) return null;

  /* khipu-private#147. ONE QUERY FOR THE THREE COUNTS, replacing three round trips that used
     to interpolate a table NAME into `$client.prepare`. `src/domain/reporting.ts`
     § AccountCounts is the whole answer; nothing here re-reads the account row,
     which the line above already has. */
  const counts = await scope.store.reports.accountCounts(id);

  return {
    name: account.name,
    origin: originOf(account.sourceKey, account.institution),
    transactions: counts.transactions,
    balances: counts.balances,
    holdings: counts.holdings,
  };
}

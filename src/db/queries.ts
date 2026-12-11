import { getProfile } from "@/lib/profile";
import { convert, loadFxRates } from "@/lib/money/currency";
import type { Scope } from "@/lib/scope";
import { hasSignInProvider } from "@/lib/auth/config";
import { memo } from "@/lib/cache";
import { resolvedSymbols, securityKeyFor, type SecurityIdentity } from "@/lib/prices/sync";
import { parseAccountKind, type BalanceSource, type FinanceData } from "@/lib/schema";
import { recentPeriods } from "./rollup";
import { derivedBalances } from "@/lib/balances";
import { aggregatorBanks } from "@/lib/aggregators/banks";
import { noBalanceReason } from "@/lib/aggregators/feed-report";
import { listOtherLoans, listProperties } from "@/lib/property";

/** What an account with no feed report says about its missing balance. */

/**
 * Read the whole dashboard shape out of SQLite.
 *
 * Returns exactly the `FinanceData` the components already consume, so the
 * database swap is invisible above this line. When transaction-derived periods
 * arrive they materialise into `period_lines` and surface here unchanged.
 */
export function getFinanceData(scope: Scope, opts: { periods?: number } = {}): Promise<FinanceData> {
  /* HOW MANY MONTHS OF `periods` THE CALLER WANTS, twelve by default.

     Zero is for the pages that never read them, and Cashflow is the one that
     matters: it asks `monthIndex` and `periodFor` for exactly the months it
     shows, so a default window here would ride along unread — which it did,
     and the page shipped 69 months (57 index + 12 window) to render one.

     The window is part of the memo key. Two callers in one request asking for
     different windows would otherwise get whichever ran first, silently. */
  const periods = opts.periods ?? 12;
  /* THE PROMISE IS WHAT IS MEMOISED, NOT THE READ MODEL, and `rollup.ts` §
     allPeriods carries the argument: caching the promise means the second and
     third caller in a request join the first read rather than starting their
     own, which is the whole reason `memo` exists. */
  return memo(`financeData:${scope.userId}:${periods}`, () => buildFinanceData(scope, periods));
}

/**
 * THIS FUNCTION IS ASYNC, AND khipu-private#147 IS THE BATCH THAT FINISHES THE SWEEP khipu-private#143
 * STARTED.
 *
 * khipu-private#143's scope was the reporting core: the rollup, the reads it needs, and the
 * allocations view. It became async because `recentPeriods` did, and an async
 * function whose caller must await it is a signature change that propagates —
 * which is exactly why ADR-0004 specifies the sweep happen module by module
 * with `db` still on `Scope` underneath in the meantime.
 *
 * WHAT WAS STILL ON THE QUERY BUILDER, BY BATCH: `meta`, `holdings` and the
 * price symbol resolution moved in khipu-private#146; properties and their loans in khipu-private#144;
 * `readGoals` is khipu-private#148's, and stays exactly as this batch found it — see the
 * function below. EVERYTHING ELSE IN THIS FILE IS khipu-private#147: `meta`, the account
 * list, the reported balance per account, one-offs, holdings and pensions all
 * now read through `scope.store`.
 */
async function buildFinanceData(scope: Scope, periodCount: number): Promise<FinanceData> {
  /* Today's rate, unlike an account balance which is converted at the rate on
     its own snapshot date. A property is carried at cost — a historic figure in
     its own currency — and there is no single date to value it at, so today's
     rate is the honest choice and the one a reader would check against. */
  const asOfToday = new Date().toISOString().slice(0, 10);
  const m = await scope.store.meta.read();
  const profile = (await getProfile(scope));
  /* ONE READ FOR THE WHOLE READ MODEL. Every account, every loan and every
     property below converts, each at its own date, and this function is already
     the place that reads all of them — so the rate table is read here, once,
     and the conversions below it are arithmetic. */
  const rates = (await loadFxRates(scope));
  /* READ ONCE AND USED TWICE, WHICH `memo` WOULD ALSO HAVE GIVEN. It is spelled
     out here rather than left to the cache because this function assembles the
     whole read model and two `await`s inside one object literal read as two
     reads — and `memo` does not cache outside a React request, so in a script
     or a test it would genuinely have been two. */
  const [properties, otherLoans] = await Promise.all([
    listProperties(scope), listOtherLoans(scope),
  ]);
  const accounts = await scope.store.accounts.list();

  /* Resolved tickers, in one read, overrides included — `resolvedSymbols` is
     the merge and re-implementing it here is how a hand-corrected listing gets
     read at the global one. `securities` is a SHARED table and the override is
     per user, which is exactly why the merge has to be somebody's job. */
  // Awaited since khipu-private#146, which is the batch the note above assigned "the price
  // symbol resolution" to. The read itself is unchanged: the shared
  // `securities` resolution with this reader's overrides laid over it.
  const symbols = await resolvedSymbols(scope);
  /* KEYED BY `securityKeyFor`, NOT BY ISIN. A coin has no ISIN, so keying on
     one answered "this instrument cannot be priced at all" for a holding that
     had just been priced — and that is the answer the positions table turns
     into a prompt to type the value in by hand, every month, for ever. */
  const symbolFor = (h: SecurityIdentity) =>
    symbols.get(securityKeyFor(h)) ?? null;
  /* khipu-private#147. `reports.latestBalances()` REPLACES A BULK SELECT OF EVERY BALANCE
     EVER RECORDED, reduced to "the latest per account" by ordering the read
     ascending and letting the last write in the loop below win. That reduction
     is now the database's: one row per account, already the newest. */
  const latestBalances = await scope.store.reports.latestBalances();

  const latest = new Map<string, { date: string; balance: number; source: BalanceSource }>();
  for (const b of latestBalances) {
    latest.set(b.accountId, { date: b.date, balance: b.balance, source: "reported" });
  }
  /* AND THE ONES NOBODY REPORTED, WHICH IS NOT THE SAME AS THE ONES THAT ARE ZERO.
     `balance: latest.get(a.id)?.balance ?? 0` below reads a missing snapshot as
     nothing, so an account holding thousands of euros of cash was absent from net worth
     and read as an empty account — because Trade Republic's export carries no
     balance column and the adapter honestly declined to invent one. `lib/balances.ts`
     sums the rows instead, and states the five preconditions under which that is
     honest rather than a plausible number.

     IT OVERWRITES A STORED ROW RATHER THAN DEFERRING TO ONE, and the argument is in
     `lib/accounts.ts` beside the same merge: a source that declares `"derives"` has
     no balance column, so a row in the table for it did not come from the
     institution. Where a source DOES report, nothing is derived and this loop is
     empty for it. */
  for (const [id, d] of await derivedBalances(scope)) {
    latest.set(id, { date: d.date, balance: d.balance, source: "derived" });
  }

  /* WHY AN ACCOUNT WITH NO BALANCE HAS NONE, said once here so net worth can name it
     rather than sum the `0` below. The reason a bank gave is in the feed report its
     Connection stored; an account with no such report (typed in, a file import,
     a bank that has not synced) gets the plain fact. Same lookup as the Accounts
     read, through `withheldReasonFor`. */
  const banks = await aggregatorBanks(scope);
  const withheldFor = (a: { id: string; institution: string | null; sourceKey: string | null }) =>
    latest.has(a.id) ? undefined
      : noBalanceReason(a.institution ? banks.get(a.institution)?.feed ?? null : null, a.institution, a.sourceKey);

  /* A WINDOW, NOT THE WHOLE HISTORY. This was every month — 57 of them, 81.2 kB
     of a 90.3 kB read model — handed to every page that calls this, including
     the four that never look at `periods` at all. Nothing here wants more than
     six; see the note at the top of rollup.ts for who wants what.

     Cashflow is the one screen that needs an arbitrary month, and it no longer
     comes through here: it asks for `monthIndex` and `periodFor` directly. */
  const allPeriods: FinanceData["periods"] =
    periodCount > 0 ? await recentPeriods(scope, periodCount) : [];

  const budgets = await scope.store.reports.budgetLines();
  /* khipu-private#147. THREE READ-ONLY AGGREGATES, EACH A PLAIN `list()` LIKE
     `accounts.list()` ABOVE — no join, nothing derived, so each is a
     repository read rather than a report. `src/domain/oneoffs.ts` and
     `src/domain/pensions.ts` argue why neither takes writes yet. */
  const [oneOffs, holdings, pensions, storedPeriods] = await Promise.all([
    scope.store.oneOffs.list(), scope.store.holdings.list(), scope.store.pensions.list(),
    scope.store.periods.list(),
  ]);
  /* A one-off is stored against `periods.id`, and every screen names a month by
     its key. Passed through unmapped, it would match no month at all. */
  const monthOf = new Map(storedPeriods.map((p) => [p.id, p.key]));

  return {
    meta: {
      // From the Auth0 account via getProfile, not from `meta` — the name is
      // part of the identity now, and there is exactly one of it.
      owner: profile.owner ?? undefined,
      currency: m?.currency ?? "EUR",
      updatedAt: m?.updatedAt ?? undefined,
      marginalRate: profile.marginalRate ?? undefined,
      preferences: profile.preferences as unknown as Record<string, unknown>,
    },
    periods: allPeriods,
    oneOffs: oneOffs.map((o) => ({
      label: o.label, amount: o.amount,
      periodId: o.periodId ? monthOf.get(o.periodId) : undefined,
      date: o.date ?? undefined, note: o.note ?? undefined,
    })),
    /* Joined for the display name; the id is what a period line matches on. The
       join is in `sql/budget-lines.sql`, one file per dialect — this was the
       only raw `$client.prepare` in this file and therefore the only thing in it
       that could not have worked on Postgres whatever else was migrated. */
    budgets,
    accounts: accounts.map((a) => ({
      id: a.id, name: a.name,
      institution: a.institution ?? undefined,
      // Parsed, not asserted: the cast that used to be here is what let the
      // port and the enum disagree about `credit` for as long as they did.
      kind: parseAccountKind(a.kind, a.name),
      currency: a.currency,
      balance: latest.get(a.id)?.balance ?? 0,
      /* WHICH KIND OF FIGURE THAT IS, so a page reporting it can say. Undefined
         means nobody has one, which `?? 0` above turns into a zero. The zero is
         left in place because every other reader of this model takes `balance` as
         a number; `balanceWithheld` below is what says it is a placeholder. */
      balanceSource: latest.get(a.id)?.source,
      /* NET WORTH'S ANSWER: the zero above is not a value, and `netWorth()`
         names this account instead of summing it. */
      balanceWithheld: withheldFor(a),
      // Converted at the rate on the balance's own date, not today's: a
      // snapshot from March valued at July's rate is a different number and
      // not one anybody asked for.
      baseBalance: convert(
        latest.get(a.id)?.balance ?? 0,
        a.currency,
        profile.currency,
        latest.get(a.id)?.date ?? new Date().toISOString().slice(0, 10),
        rates,
      ),
      asOf: latest.get(a.id)?.date ?? undefined,
      interestRate: a.interestRate ?? undefined,
      note: a.note ?? undefined,
    })),
    holdings: holdings.map((h) => ({
      id: h.id,
      name: h.name, isin: h.isin ?? undefined, accountId: h.accountId ?? undefined,
      value: h.value, shares: h.shares ?? undefined, costBasis: h.costBasis ?? undefined,
      assetClass: h.assetClass ?? undefined, geography: h.geography ?? undefined,
      marketValue: h.marketValue ?? undefined,
      marketValueAsOf: h.marketValueAsOf ?? undefined,
      /* "provider" or "manual". The hero dates the portfolio from the feed's
         own stamps, and a hand-entered figure is never restamped — so without
         this one manual valuation would age the whole page for ever. */
      marketValueSource: h.marketValueSource ?? undefined,
      /* WHETHER THIS INSTRUMENT CAN BE PRICED AT ALL, which is a different fact
         from whether it has been. A position with no market value might be
         waiting for tonight's sync, or it might have no ticker and be waiting
         for ever — and the screen offered the same "set value" prompt for both,
         so the only fix on offer was a figure to retype every month. */
      symbol: symbolFor(h) ?? undefined,
      securityId: securityKeyFor(h),
    })),
    /* DERIVED, NOT READ. Both of these come from lib/property, which runs each
       loan's amortisation schedule — because the tables these replaced stored a
       loan's ORIGINAL principal and `netWorth` summed it, so every repayment
       ever made was invisible. */
    loans: [...properties.flatMap((p) => p.loans), ...otherLoans]
      .map((l) => ({
        id: l.id, propertyId: l.propertyId, name: l.name, lender: l.lender,
        currency: l.currency, facility: l.facility, drawn: l.drawn,
        outstanding: l.outstanding, annualRate: l.annualRate,
        /* CONVERTED HERE, LIKE AN ACCOUNT BALANCE, and null when no rate
           exists. Summing these raw was the 1:1 assumption that lib/money says
           in capitals it exists to kill — reintroduced, for properties, four
           commits after it was fixed for accounts. */
        baseOutstanding: convert(l.outstanding, l.currency, profile.currency, asOfToday, rates),
      })),
    properties: properties.map((p) => ({
      id: p.id, name: p.name, countryCode: p.countryCode, use: p.use,
      status: p.status, currency: p.currency, atCost: p.atCost,
      value: p.value, valueBasis: p.valueBasis, debt: p.debt,
      paymentScheduleUnknown: p.paymentScheduleUnknown,
      baseValue: convert(p.value, p.currency, profile.currency, asOfToday, rates),
    })),
    pensions: pensions.map((p) => ({
      id: p.id, name: p.name, kind: p.kind ?? undefined, currentValue: p.currentValue,
      monthlyContribution: p.monthlyContribution ?? undefined,
      projectedValue: p.projectedValue ?? undefined,
      retirementDate: p.retirementDate ?? undefined,
      valueDate: p.valueDate ?? undefined, note: p.note ?? undefined,
    })),
    // wip/147-ai-goals: `readGoals` is now async, onto `scope.store.goals`.
    goals: await readGoals(scope),
    netWorthHistory: [],
  };
}

/**
 * Goals, each carrying the accounts that fund it.
 *
 * TWO QUERIES RATHER THAN A JOIN, because a join would repeat every Goal once
 * per funding account and the caller would have to fold it back — a shape that
 * silently loses a Goal with no funding source, which is precisely the one this
 * feature has to keep telling apart from a Goal with nothing in it.
 *
 * ASYNC SINCE wip/147-ai-goals, ONTO `scope.store.goals` — `list()` and
 * `funding()` are the same two reads as before, moved onto the port;
 * `src/domain/goals.ts` argues why both are whole-table folds rather than a
 * join, the same shape `periods.lines()` already sets.
 */
export async function readGoals(scope: Scope) {
  const links = await scope.store.goals.funding();

  return (await scope.store.goals.list())
    .map((g) => ({
      id: g.id,
      name: g.name,
      target: g.target,
      targetDate: g.targetDate ?? undefined,
      note: g.note ?? undefined,
      fundedBy: links.filter((l) => l.goalId === g.id).map((l) => l.accountId),
    }));
}

/**
 * Health counters for the status bar — cheap, and it makes state visible.
 *
 * THE ALLOW-LIST IS GONE BECAUSE THE INTERPOLATION IS. This used to build four
 * statements by interpolating a table NAME, with a hand-kept list of the four
 * tables that are safe to interpolate — "the table name is interpolated, so the
 * WHERE cannot be". `sql/counts.sql` names all four literally in one statement,
 * so there is no table name arriving from anywhere and nothing to allow. It is
 * also one round trip rather than four, which matters on Postgres, where each
 * would be a pool checkout on a path that runs on every page.
 */
export async function getDbStats(scope: Scope) {
  const counts = await scope.store.reports.counts();
  /* khipu-private#147. `imports.list` IS ALREADY NEWEST-FIRST, so the most recent run is
     its first row — the opposite end from the old `orderBy(asc(...)).at(-1)`,
     which walked the whole table oldest-first to reach the same row. */
  const [lastImport] = await scope.store.imports.list({ limit: 1 });
  /* ANYTHING SYNC CAN FETCH: a connected source, or a holding to price. Sync
     refreshes market data too, so a portfolio built only from imported
     statements still has something to press it for. */
  /* `listAll`: a bank connected only through the Aggregator syncs too (#82). */
  const syncable = (await scope.store.connections.listAll())
    .some((c) => c.status === "connected" && c.sourceId !== "openrouter")
    || (await scope.store.holdings.list()).length > 0;
  return {
    syncable,
    // Whether there is a session to end at all. False on a self-hosted
    // instance with no sign-in provider, where sign-out would do nothing.
    signedIn: hasSignInProvider(),
    transactions: counts.transactions,
    periods: counts.periods,
    accounts: counts.accounts,
    rules: counts.rules,
    lastImport: lastImport
      ? { source: lastImport.source, file: lastImport.fileName, at: lastImport.ranAt }
      : null,
  };
}

/**
 * The import and price repositories on Postgres. khipu-private#146.
 *
 * A FILE OF ITS OWN FOR THE REASON `../sqlite/sources.ts` GIVES: `./index.ts`
 * is the adapter's front door, every batch edits it, and khipu-private#146 adds eleven
 * repositories. Keeping them here leaves that file with one spread per store
 * and nothing reordered.
 *
 * NOTHING HERE CAN REACH SQLITE, and that is not a convention. `./index.ts`
 * carries the argument: `next.config.ts` lists `better-sqlite3` in
 * `serverExternalPackages`, so excluding it from the production image is
 * sufficient to make the SQLite adapter unreachable there — and a static import
 * of both adapters would defeat it. So this file imports the Postgres schema
 * and nothing else that touches storage, and `adapter-boundaries.test.ts` walks
 * the static graph to prove it.
 *
 * THE RUNNER IS PASSED IN RATHER THAN IMPORTED, AND THAT IS THE ONE STRUCTURAL
 * DECISION IN THIS FILE. `./index.ts` owns `onClient`, which binds Drizzle to
 * one checked-out client for the length of one callback — the guard, not merely
 * the pool: `drizzle(pool, { schema })` at module scope skips
 * `refuseTestRunWithoutOptIn`, the only thing standing between
 * `npx tsx --test <file>` in a shell with `DATABASE_HOST` exported and a test
 * suite writing into somebody's real Postgres. Taking the runner as a parameter
 * is also what makes `Store.transaction` work: inside one, `./index.ts` hands
 * over a runner bound to the TRANSACTION's client, so every write below lands
 * on the same backend as the open `BEGIN`.
 *
 * WRITES USE THE QUERY BUILDER AND READS THAT JOIN OR GROUP DO NOT — same split
 * as the SQLite half, which carries the argument.
 */
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import * as schema from "@/db/schema.pg";
import { advanceInOrder, differs, writer, type Pending } from "./counters";
import { APPLICATION_ROUTE } from "@/domain/aggregator";
import { MARKET_HOLDER } from "@/domain/precomputed";
import { DEFAULT_ROUTE, type Route } from "@/domain/connections";
import type {
  BalanceWrites,
  Close,
  ConnectionPatch,
  ConnectionStore,
  ConnectionSummary,
  Holding,
  HoldingStore,
  ImportWrites,
  NewBalance,
  NewClose,
  NewHolding,
  NewImport,
  /* -- wip/147-portfolio -- */
  PriceHistoryPoint,
  StoredSplit,
  /* -- end wip/147-portfolio -- */
  PriceSplits,
  Prices,
  PriceSummary,
  Resolution,
  Securities,
  Security,
  SecurityLabel,
  SecurityLabels,
  SecurityOverride,
  SecurityOverrides,
  SettingsStore,
  SplitEvent,
  StoredConnection,
  StoredImport,
  UserId,
  Valuation,
} from "@/domain/store";

/** Drizzle bound to one checked-out client. The shape `./index.ts` hands over. */
export type Tx = ReturnType<typeof drizzle<typeof schema, PoolClient>>;

/** How this file reaches the database: `./index.ts`'s `onClient`, or a transaction's. */
export type Runner = <T>(run: (tx: Tx) => Promise<T>) => Promise<T>;

/**
 * Drop the `undefined`s out of a patch, keeping the `null`s.
 *
 * The SQLite half carries the argument, which is `../../domain/meta.ts`'s:
 * `undefined` means "the caller said nothing" and `null` means "the caller
 * cleared it", and collapsing them makes a value a reader entered once vanish
 * on the next save with nothing on screen reporting it.
 */
function supplied<T extends object>(patch: T): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  );
}

/** The browser-safe columns of a connection. NO `secret`, here as in the type; shared by `list` and `listAll`. */
const summaryColumns = {
  sourceId: schema.connections.sourceId,
  route: schema.connections.route,
  label: schema.connections.label,
  fingerprint: schema.connections.fingerprint,
  status: schema.connections.status,
  statusDetail: schema.connections.statusDetail,
  lastTestedAt: schema.connections.lastTestedAt,
  lastSyncedAt: schema.connections.lastSyncedAt,
  feed: schema.connections.feed,
  lastDay: schema.connections.lastDay,
  keyRevokedAt: schema.connections.keyRevokedAt,
  rateLimitedAt: schema.connections.rateLimitedAt,
};

/** The scoped half: everything keyed on a user id. */
export function sourceRepositories(userId: UserId, onClient: Runner, pending?: Pending) {
  /* ADR-0043, #131: a write to this reader's own data advances its counters. */
  const writing = writer(onClient, userId, pending);
  return {
    connections: {
      async find(sourceId: string, route: Route = DEFAULT_ROUTE): Promise<StoredConnection | undefined> {
        // The whole row, ciphertext included, because the caller is about to
        // open the envelope. `list()` is the projection that cannot. The route
        // is in the predicate because a Source may hold one row per route (#79).
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.connections).where(and(
            eq(schema.connections.userId, userId),
            eq(schema.connections.sourceId, sourceId),
            eq(schema.connections.route, route),
          )).limit(1);
          return row;
        });
      },

      async save(sourceId: string, patch: ConnectionPatch, route: Route = DEFAULT_ROUTE): Promise<void> {
        const changes = supplied(patch);
        await onClient(async (tx) => {
          await tx.insert(schema.connections).values({ ...changes, userId, sourceId, route })
            .onConflictDoUpdate({
              target: [schema.connections.userId, schema.connections.sourceId, schema.connections.route],
              // `set: {}` is a syntax error in the builder and `save(id, {})` is
              // reachable — the SQLite half says why the no-op is this.
              set: Object.keys(changes).length ? changes : { sourceId },
            });
        });
      },

      async patch(sourceId: string, patch: ConnectionPatch, route: Route = DEFAULT_ROUTE): Promise<void> {
        const changes = supplied(patch);
        if (!Object.keys(changes).length) return;
        // Deliberately not an upsert — `../../domain/connections.ts` § patch.
        await onClient(async (tx) => {
          await tx.update(schema.connections).set(changes).where(and(
            eq(schema.connections.userId, userId),
            eq(schema.connections.sourceId, sourceId),
            eq(schema.connections.route, route),
          ));
        });
      },

      async remove(sourceId: string, route: Route = DEFAULT_ROUTE): Promise<void> {
        // The route's Consent goes with the row: `consents.connection_id` cascades.
        await onClient(async (tx) => {
          await tx.delete(schema.connections).where(and(
            eq(schema.connections.userId, userId),
            eq(schema.connections.sourceId, sourceId),
            eq(schema.connections.route, route),
          ));
        });
      },

      async list(): Promise<ConnectionSummary[]> {
        /* THE SECRET IS NOT IN THIS PROJECTION AND NOT IN THE TYPE — a
           `select()` here would put an AES envelope into an RSC payload and it
           would look exactly like this line. `api` ONLY: the SQLite half says why. */
        return onClient((tx) => tx.select(summaryColumns).from(schema.connections)
          .where(and(
            eq(schema.connections.userId, userId),
            eq(schema.connections.route, DEFAULT_ROUTE),
          ))
          .orderBy(asc(schema.connections.sourceId)));
      },

      async listAll(): Promise<ConnectionSummary[]> {
        // Every bank Connection on every route, never the application row.
        return onClient((tx) => tx.select(summaryColumns).from(schema.connections)
          .where(and(
            eq(schema.connections.userId, userId),
            ne(schema.connections.route, APPLICATION_ROUTE),
          ))
          .orderBy(asc(schema.connections.sourceId), asc(schema.connections.route)));
      },
    } satisfies ConnectionStore,

    holdings: {
      async list(filter: { accountIds?: string[]; assetClass?: string } = {}): Promise<Holding[]> {
        const predicates = [eq(schema.holdings.userId, userId)];
        // An empty account list means no rows, not every row — the SQLite half
        // says why the difference is a depot.
        if (filter.accountIds) {
          predicates.push(inArray(schema.holdings.accountId, filter.accountIds));
        }
        if (filter.assetClass !== undefined) {
          predicates.push(eq(schema.holdings.assetClass, filter.assetClass));
        }
        return onClient((tx) => tx.select().from(schema.holdings).where(and(...predicates))
          .orderBy(asc(schema.holdings.id)));
      },

      async replace(accountIds: string[], holdings: NewHolding[]): Promise<void> {
        /* THE DELETE AND THE INSERTS ARE ONE TRANSACTION ON ONE CLIENT.
           `tx.transaction` on the client already in hand, not a second checkout
           — `BEGIN` and the statements after it have to reach the same backend
           or the transaction is not one, which is the whole reason `onClient`
           binds Drizzle to one checked-out client rather than to the pool.

           NESTED INSIDE `store.transaction()` THIS BECOMES A SAVEPOINT, which
           is Drizzle's own behaviour for a nested `tx.transaction` on Postgres
           and is what lets the importer call this from inside its unit of work.

           ONE MULTI-ROW INSERT RATHER THAN A LOOP, which is where the two
           adapters diverge for a reason that is not style: on SQLite a
           statement per position is a function call, and here it is a round
           trip per position inside a held transaction. A rebuilt depot is
           dozens of rows. */
        await writing(["holdings"], (tx) => tx.transaction(async (inner) => {
          if (accountIds.length) {
            // Scoped on `user_id` as well as on the account set. This is the
            // method that deletes; the SQLite half says why belt and braces
            // belongs here.
            await inner.delete(schema.holdings).where(and(
              eq(schema.holdings.userId, userId),
              inArray(schema.holdings.accountId, accountIds),
            ));
          }

          // khipu-private#177 — identity-scoped delete for account-less positions. The
          // SQLite half carries the full argument: an account-less row has no
          // account for the delete above to reach, so a re-import used to
          // leave the old row behind and insert a second one on top of it.
          // `(name, isin)` is the closest thing to identity this table has
          // without a source column, and it only removes a row this same call
          // is about to reinsert — never another source's.
          const anchorless = holdings.filter((h) => h.accountId === null);
          if (anchorless.length) {
            const keys = new Set(anchorless.map((h) => `${h.name}\u0000${h.isin ?? ""}`));
            const existing = await inner.select({
              id: schema.holdings.id, name: schema.holdings.name, isin: schema.holdings.isin,
            }).from(schema.holdings).where(and(
              eq(schema.holdings.userId, userId),
              isNull(schema.holdings.accountId),
            ));
            const staleIds = existing
              .filter((row) => keys.has(`${row.name}\u0000${row.isin ?? ""}`))
              .map((row) => row.id);
            if (staleIds.length) {
              await inner.delete(schema.holdings).where(and(
                eq(schema.holdings.userId, userId),
                inArray(schema.holdings.id, staleIds),
              ));
            }
          }

          if (holdings.length) {
            await inner.insert(schema.holdings)
              .values(holdings.map((holding) => ({ ...holding, userId })));
          }
        }));
      },

      async replaceAll(holdings: NewHolding[]): Promise<void> {
        // Every position this scope holds. The SQLite half and the port both
        // argue why this is a second method rather than `replace([], rows)`.
        // One multi-row insert rather than a loop, for the round-trip reason
        // `replace` above gives.
        await writing(["holdings"], (tx) => tx.transaction(async (inner) => {
          await inner.delete(schema.holdings).where(eq(schema.holdings.userId, userId));
          if (holdings.length) {
            await inner.insert(schema.holdings)
              .values(holdings.map((holding) => ({ ...holding, userId })));
          }
        }));
      },

      async value(id: number, valuation: Valuation): Promise<void> {
        // Ownership in the WHERE clause, and no throw on no-row: the SQLite
        // half argues why a position replaced mid-sync should be skipped rather
        // than abort a price run.
        // Only when the valuation differs (`./counters.ts` § differs): a price
        // run re-values every holding, most at the figure they already had.
        await writing(["holdings"], async (tx) => tx.update(schema.holdings).set(valuation).where(and(
          eq(schema.holdings.userId, userId),
          eq(schema.holdings.id, id),
          differs(schema.holdings, valuation),
        )).returning({ id: schema.holdings.id }), (rows) => rows.length > 0);
      },

      /* -- wip/147-portfolio -- */
      async setManualValue(id: number, valuation: Valuation | null): Promise<void> {
        // `null` nulls all three columns. The SQLite half argues why this is a
        // second method rather than a wider parameter on `value` above.
        await writing(["holdings"], async (tx) => {
          await tx.update(schema.holdings).set(valuation ?? {
            marketValue: null, marketValueAsOf: null, marketValueSource: null,
          }).where(and(
            eq(schema.holdings.userId, userId),
            eq(schema.holdings.id, id),
          ));
        });
      },
      /* -- end wip/147-portfolio -- */
    } satisfies HoldingStore,

    balances: {
      async record(balance: NewBalance): Promise<void> {
        // `DO UPDATE` and not `DO NOTHING`: a source re-read on the same day
        // has the fresher figure. The SQLite half carries the trap.
        await onClient(async (tx) => {
          await tx.insert(schema.balances).values({ ...balance, userId })
            .onConflictDoUpdate({
              target: [schema.balances.accountId, schema.balances.date],
              set: { balance: balance.balance },
            });
        });
      },
    } satisfies BalanceWrites,

    imports: {
      async record(entry: NewImport): Promise<StoredImport> {
        /* `ranAt` FLOWS THROUGH UNCHANGED WHEN NAMED, AND THE SCHEMA'S OWN
           DEFAULT STAMPS "now" WHEN IT IS NOT — the SQLite half carries the
           argument for why anything reaches for this at all. */
        return onClient(async (tx) => {
          const [row] = await tx.insert(schema.imports)
            .values({ ...entry, userId }).returning();
          /* ALWAYS EXACTLY ONE ROW: an insert with no conflict target either
             inserts or throws. The assertion is that guarantee written down
             rather than a hope. */
          return row!;
        });
      },

      async list(filter: { source?: string; limit?: number } = {}): Promise<StoredImport[]> {
        const where = filter.source
          ? and(eq(schema.imports.userId, userId), eq(schema.imports.source, filter.source))
          : eq(schema.imports.userId, userId);
        return onClient((tx) => {
          const query = tx.select().from(schema.imports).where(where)
            // `id` breaks the tie: `ran_at` is a second and two imports finish
            // within one.
            .orderBy(desc(schema.imports.ranAt), desc(schema.imports.id));
          return filter.limit === undefined ? query : query.limit(filter.limit);
        });
      },
    } satisfies ImportWrites,
    /* khipu-private#146's PARTIAL `rules` WAS REMOVED IN THE MERGE, NOT MOVED. This batch
       needed `create` and `list` only — the importer classifies and does not
       edit — and khipu-private#145 implemented the whole of `RuleWrites` in `./index.ts`
       while migrating rule editing. One table, one repository: a partial object
       spread into the store beside a complete one is a coin toss decided by key
       order, and the losing side is a method that silently does not exist. */

    securityOverrides: {
      async list(): Promise<SecurityOverride[]> {
        return onClient((tx) => tx.select().from(schema.securityOverrides)
          .where(eq(schema.securityOverrides.userId, userId))
          .orderBy(asc(schema.securityOverrides.securityId)));
      },

      async set(securityId: string, symbol: string, setAt: string, provider: string): Promise<void> {
        await writing(["ownSecurities"], async (tx) => {
          await tx.insert(schema.securityOverrides)
            .values({ userId, securityId, symbol, setAt, provider })
            .onConflictDoUpdate({
              target: [schema.securityOverrides.userId, schema.securityOverrides.securityId],
              set: { symbol, setAt, provider },
            });
        });
      },

      async pin(securityId: string, symbol: string, setAt: string, provider: string): Promise<void> {
        // The one ignored conflict in this file, and it is not a mistake:
        // `../../domain/market.ts` § pin argues that a pin must never replace a
        // correction the reader made by hand.
        await writing(["ownSecurities"], async (tx) => {
          await tx.insert(schema.securityOverrides)
            .values({ userId, securityId, symbol, setAt, provider })
            .onConflictDoNothing();
        });
      },

      async clear(securityId: string): Promise<void> {
        await writing(["ownSecurities"], async (tx) => {
          await tx.delete(schema.securityOverrides).where(and(
            eq(schema.securityOverrides.userId, userId),
            eq(schema.securityOverrides.securityId, securityId),
          ));
        });
      },
    } satisfies SecurityOverrides,

    securityLabels: {
      async list(): Promise<SecurityLabel[]> {
        return onClient((tx) => tx.select().from(schema.securityLabels)
          .where(eq(schema.securityLabels.userId, userId))
          .orderBy(asc(schema.securityLabels.securityId)));
      },

      async record(
        label: { securityId: string; name: string; assetClass: string | null },
      ): Promise<void> {
        // The class incoming over stored, on this reader's own row; the SQLite
        // half and `../../domain/market.ts` § SecurityLabels.record say why.
        const set = {
          name: sql`excluded.name`,
          assetClass: sql`coalesce(excluded.asset_class, ${schema.securityLabels.assetClass})`,
        };
        await writing(["ownSecurities"], async (tx) => tx.insert(schema.securityLabels).values({ ...label, userId })
          .onConflictDoUpdate({
            target: [schema.securityLabels.userId, schema.securityLabels.securityId],
            set,
            // Only when something differs (`./counters.ts` § differs).
            setWhere: differs(schema.securityLabels, set),
          }).returning({ id: schema.securityLabels.securityId }), (rows) => rows.length > 0);
      },
    } satisfies SecurityLabels,

    settings: {
      async get(key: string): Promise<string | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select({ value: schema.appSettings.value })
            .from(schema.appSettings)
            .where(and(eq(schema.appSettings.userId, userId), eq(schema.appSettings.key, key)))
            .limit(1);
          return row?.value;
        });
      },

      async set(key: string, value: string): Promise<void> {
        await writing(["settings"], async (tx) => {
          await tx.insert(schema.appSettings).values({ userId, key, value })
            .onConflictDoUpdate({
              target: [schema.appSettings.userId, schema.appSettings.key],
              set: { value },
            });
        });
      },
    } satisfies SettingsStore,
  };
}

/* ============================ the shared tables ============================
   NO IDENTITY, AND NONE TO BE HAD. `../../domain/global.ts` argues why these
   are a second store rather than more fields on the first.
========================================================================== */

/**
 * Move the shared `market` counter on by one, on `tx`. ADR-0043, #132.
 *
 * ON THE TRANSACTION THE WRITE IS IN, never through a second `onClient`: that
 * is another checkout, outside the write's transaction, so a rolled-back write
 * would still have advanced it. Once per call, never per row. The SQLite copy
 * says why.
 */
export async function advanceMarket(tx: Pick<Tx, "insert">): Promise<void> {
  // AS THE LAST STATEMENT of the write's transaction, through the one lock
  // order: `./counters.ts` says why a counter is always the last lock taken.
  await advanceInOrder(tx, [{ holder: MARKET_HOLDER, name: "market" }]);
}

export function marketRepositories(onClient: Runner) {
  return {
    prices: {
      /* THE LIST IS ONE ARRAY PARAMETER (`sql.param`, or the template spreads
         it into one placeholder each, and 65,535 is the wire's limit). One
         lateral top-one per symbol walks the `(symbol, date)` primary key
         backwards to a single row, where grouping would read every close. */
      async latestMany(symbols: string[]): Promise<Map<string, Close>> {
        if (!symbols.length) return new Map();
        const { rows } = await onClient((tx) => tx.execute<Close & { symbol: string }>(sql`
          select asked.symbol, newest.date, newest.close, newest.currency
          from unnest(${sql.param(symbols)}::text[]) as asked(symbol)
          cross join lateral (
            select ${schema.prices.date}, ${schema.prices.close}, ${schema.prices.currency}
            from ${schema.prices} where ${schema.prices.symbol} = asked.symbol
            order by ${schema.prices.date} desc limit 1
          ) as newest`));
        return new Map(rows.map(({ symbol, ...close }) => [symbol, close]));
      },

      async lastDates(symbols: string[]): Promise<Map<string, string>> {
        if (!symbols.length) return new Map();
        const { rows } = await onClient((tx) => tx.execute<{ symbol: string; date: string }>(sql`
          select asked.symbol, newest.date
          from unnest(${sql.param(symbols)}::text[]) as asked(symbol)
          cross join lateral (
            select ${schema.prices.date}
            from ${schema.prices} where ${schema.prices.symbol} = asked.symbol
            order by ${schema.prices.date} desc limit 1
          ) as newest`));
        return new Map(rows.map((row) => [row.symbol, row.date]));
      },

      async closes(symbol: string): Promise<number> {
        /* `::int` IN THE QUERY, AND IT IS THE POINT OF THIS METHOD EXISTING ON
           THE PORT AT ALL. `count(*)` is `bigint` here and `pg` hands a
           `bigint` back as a STRING, so without the cast the benchmark picker
           compares `"101" >= 101` — true by coercion — and `"99" >= 101` —
           false — and works by accident until the day a string comparison goes
           the other way. `../../domain/reporting.ts` argues why the cast is in
           the SQL and not in a `Number()`, and Drizzle's own `count()` helper
           is rejected here for exactly that reason: it reaches its number with
           a `.mapWith(Number)`. */
        return onClient(async (tx) => {
          const [row] = await tx.select({ n: sql<number>`count(*)::int` })
            .from(schema.prices).where(eq(schema.prices.symbol, symbol));
          return row?.n ?? 0;
        });
      },

      /* -- wip/147-portfolio -- */
      async history(symbol: string): Promise<PriceHistoryPoint[]> {
        // Both price columns, untouched: `../../domain/market.ts` §
        // PriceHistoryPoint argues why the choice between them is the caller's.
        return onClient((tx) => tx.select({
          date: schema.prices.date,
          close: schema.prices.close,
          adjClose: schema.prices.adjClose,
          currency: schema.prices.currency,
        }).from(schema.prices)
          .where(eq(schema.prices.symbol, symbol))
          .orderBy(asc(schema.prices.date)));
      },

      /**
       * Several series in one round trip, which is why this method exists.
       *
       * `performance.ts` § loadSeries asked for 120 symbols one at a time and
       * spent 343 ms doing it — 2.86 ms of round trip each, 62% of
       * `analysePerformance`. The rows are the same rows; only the number of
       * statements changes.
       */
      async histories(symbols: string[]): Promise<Map<string, PriceHistoryPoint[]>> {
        const out = new Map<string, PriceHistoryPoint[]>();
        /* AN EMPTY LIST NEVER REACHES THE BUILDER: `in ()` is a syntax error
           here, and the case is real — a reader holding nothing traded. */
        if (!symbols.length) return out;

        const rows = await onClient((tx) => tx.select({
          symbol: schema.prices.symbol,
          date: schema.prices.date,
          close: schema.prices.close,
          adjClose: schema.prices.adjClose,
          currency: schema.prices.currency,
        }).from(schema.prices)
          .where(inArray(schema.prices.symbol, symbols))
          /* BOTH KEYS. Ordering by date alone interleaves the series, which
             every assertion about a latest close would survive and
             `closeAsOf`'s binary search would not. */
          .orderBy(asc(schema.prices.symbol), asc(schema.prices.date)));

        for (const { symbol, ...point } of rows) {
          const series = out.get(symbol);
          if (series) series.push(point);
          else out.set(symbol, [point]);
        }
        return out;
      },
      /* -- end wip/147-portfolio -- */

      /**
       * The newest close and the day count, for many symbols, in one round trip.
       *
       * THIS IS THE ADAPTER THE LOOP WAS EXPENSIVE ON. `listSecurities` asked
       * `latest` and then `closes` per security — 240 statements for the
       * 120 instruments, at the 2.86 ms a round trip khipu-private#189 measured
       * here. The rows are the same rows; only the number of statements
       * changes.
       */
      async summaries(symbols: string[]): Promise<Map<string, PriceSummary>> {
        const out = new Map<string, PriceSummary>();
        /* AN EMPTY LIST NEVER REACHES THE BUILDER: `in ()` is a syntax error
           here, and a reader holding nothing traded hits it on every load. */
        if (!symbols.length) return out;

        /* THE GROUP PRODUCES THE KEY AND THE JOIN FETCHES THE ROW, which is
           the same shape the SQLite adapter uses and for the same two reasons.
           "The newest close" is an argmax: `select symbol, max(date), close`
           is a refused statement here and a plausible wrong answer there, so
           neither adapter may write it. And the obvious alternative — a
           `row_number()` window over the partition — ranks every row in the
           table: measured at 296 ms against 21 ms for this, over 202,307
           closes, because the group and the join both walk `(symbol, date)`,
           which is the primary key.

           `::int` ON THE COUNT, IN THE QUERY. `count(*)` is `bigint` and `pg`
           returns a `bigint` as a STRING, so without this the field is `"1204"`
           from this adapter and `1204` from the other — rendered into a
           sentence, where the two look identical. `../../domain/reporting.ts`
           argues why the cast is here rather than in a mapper. */
        const rows = await onClient((tx) => {
          const newest = tx.select({
            symbol: schema.prices.symbol,
            days: sql<number>`count(*)::int`.as("days"),
            last: sql<string>`max(${schema.prices.date})`.as("last"),
          }).from(schema.prices)
            .where(inArray(schema.prices.symbol, symbols))
            .groupBy(schema.prices.symbol)
            .as("newest");

          return tx.select({
            symbol: schema.prices.symbol,
            date: schema.prices.date,
            close: schema.prices.close,
            currency: schema.prices.currency,
            days: newest.days,
          }).from(schema.prices)
            .innerJoin(newest, and(
              eq(schema.prices.symbol, newest.symbol),
              eq(schema.prices.date, newest.last),
            ));
        });

        for (const { symbol, ...summary } of rows) out.set(symbol, summary);
        return out;
      },

      async record(symbol: string, closes: NewClose[], currency: string): Promise<number> {
        if (!closes.length) return 0;
        /* ONE MULTI-ROW UPSERT RATHER THAN A LOOP, and here that is not a style
           preference: a history is hundreds of days, so a statement each is
           hundreds of round trips. The SQLite adapter loops because there a
           statement is a function call, and wraps the loop in a transaction for
           the fsync rather than for the round trips.

           `excluded` FOR ALL THREE COLUMNS, because the sync re-requests the
           last few days on every run precisely so a revised close lands, and
           `DO NOTHING` would freeze the first answer for ever. */
        await onClient((tx) => tx.transaction(async (inner) => {
          const set = {
            close: sql`excluded.close`,
            adjClose: sql`excluded.adj_close`,
            currency: sql`excluded.currency`,
          };
          const written = await inner.insert(schema.prices).values(closes.map((candle) => ({
            symbol, date: candle.date, close: candle.close,
            adjClose: candle.adjClose ?? null, currency,
          }))).onConflictDoUpdate({
            target: [schema.prices.symbol, schema.prices.date],
            set,
            setWhere: differs(schema.prices, set),
          });
          if (written.rowCount) await advanceMarket(inner);
        }));
        return closes.length;
      },
    } satisfies Prices,

    priceSplits: {
      /* -- wip/147-portfolio: `performance.ts` restates trade quantities across
         every symbol before it knows which ones it needs; see the port. -- */
      async list(): Promise<StoredSplit[]> {
        return onClient((tx) => tx.select({
          symbol: schema.splits.symbol, date: schema.splits.date, ratio: schema.splits.ratio,
        }).from(schema.splits).orderBy(asc(schema.splits.date)));
      },
      /* -- end wip/147-portfolio -- */

      async record(symbol: string, events: SplitEvent[]): Promise<void> {
        if (!events.length) return;
        await onClient((tx) => tx.transaction(async (inner) => {
          const set = { ratio: sql`excluded.ratio` };
          const written = await inner.insert(schema.splits)
            .values(events.map((event) => ({ symbol, date: event.date, ratio: event.ratio })))
            .onConflictDoUpdate({
              target: [schema.splits.symbol, schema.splits.date],
              set,
              setWhere: differs(schema.splits, set),
            });
          if (written.rowCount) await advanceMarket(inner);
        }));
      },
    } satisfies PriceSplits,

    securities: {
      async list(): Promise<Security[]> {
        return onClient((tx) => tx.select().from(schema.securities)
          .orderBy(asc(schema.securities.id)));
      },

      async find(id: string): Promise<Security | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.securities)
            .where(eq(schema.securities.id, id)).limit(1);
          return row;
        });
      },

      async upsert(
        security: { id: string; isin: string | null; name: string; assetClass: string | null },
      ): Promise<void> {
        await onClient((tx) => tx.transaction(async (inner) => {
          const written = await inner.insert(schema.securities).values(security)
            .onConflictDoUpdate({
              target: schema.securities.id,
              // Never the symbol, never the name, and never a class already
              // known: STORED over incoming, because this row is every reader's
              // and its class routes pricing. The SQLite half carries the
              // argument (ADR-0041), and why the `where` (#132).
              set: {
                assetClass: sql`coalesce(${schema.securities.assetClass}, excluded.asset_class)`,
              },
              setWhere: sql`${schema.securities.assetClass} is null and excluded.asset_class is not null`,
            }).returning({ id: schema.securities.id });
          if (written.length > 0) await advanceMarket(inner);
        }));
      },

      async resolve(id: string, resolution: Resolution): Promise<boolean> {
        // `resolveError` is cleared here and nowhere else: a security that has
        // just resolved must not keep the sentence explaining why it could not.
        // Only while `symbol IS NULL`: the port's compare-and-set (F-da5c13f792).
        // `RETURNING` is the statement's own answer to whether it wrote.
        return onClient((tx) => tx.transaction(async (inner) => {
          const written = await inner.update(schema.securities).set({ ...resolution, resolveError: null })
            .where(and(eq(schema.securities.id, id), isNull(schema.securities.symbol)))
            .returning({ id: schema.securities.id });
          if (written.length > 0) await advanceMarket(inner);
          return written.length > 0;
        }));
      },

      async fail(id: string, reason: string): Promise<void> {
        await onClient(async (tx) => {
          await tx.update(schema.securities).set({ resolveError: reason })
            .where(eq(schema.securities.id, id));
        });
      },
    } satisfies Securities,
  };
}

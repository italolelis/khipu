/**
 * The import and price repositories on SQLite. khipu-private#146.
 *
 * A FILE OF ITS OWN RATHER THAN SEVEN MORE BLOCKS IN `./index.ts`, and the
 * reason is about the diff rather than about the code. `./index.ts` is the
 * adapter's front door and is edited by every batch that migrates a caller;
 * khipu-private#146 adds seven scoped repositories and four global ones, which is more than
 * doubles the file. Keeping them here leaves `./index.ts` with one spread per
 * store and nothing reordered, so three branches landing in the same week
 * merge by hand rather than by arbitration. `../postgres/sources.ts` is the
 * same split for the same reason.
 *
 * WRITES USE THE QUERY BUILDER AND READS THAT JOIN OR GROUP DO NOT. ADR-0004
 * splits them on what is worth porting: CRUD "is worth nothing to port and gets
 * the convenience and the typechecking", while the queries carrying domain
 * knowledge go in `./sql/` as the artifact a Go rewrite hands to `sqlc`. The
 * reads in THIS file are all one table, no joins, nothing derived — which is
 * the line `../../domain/users.ts` and `../../domain/meta.ts` already drew for
 * an aggregate carrying its own single-row read. Everything that joins
 * `transactions` to `accounts` or groups them is on the reporting port instead;
 * `../../domain/reporting.ts` § khipu-private#146 lists which and why.
 *
 * EVERY METHOD IS `async` THOUGH `better-sqlite3` IS NOT. `./index.ts` carries
 * that argument in full: a half-async database layer means every caller has to
 * know which half it is in and the compiler cannot tell them, and it is also
 * what lets the adapter be chosen by a dynamic `import()` at all.
 */
/* scope-audit: reaches the client directly because this is part of the SQLite
   adapter — the module whose job is to be the connection this dialect answers
   from. `./index.ts` says why the adapter reuses the connection `@/db` already
   owns rather than opening a second one. */
import { db } from "./client";
import { advanceCounters, differs } from "./counters";
import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { APPLICATION_ROUTE } from "@/domain/aggregator";
import { MARKET_HOLDER } from "@/domain/precomputed";
import { DEFAULT_ROUTE, type Route } from "@/domain/connections";
import * as schema from "@/db/schema";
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

/**
 * Drop the `undefined`s out of a patch, keeping the `null`s.
 *
 * THE TWO CANNOT BE COLLAPSED, which is why this exists rather than a spread.
 * `undefined` means "the caller said nothing about this column" and `null`
 * means "the caller cleared it" — and the settings form genuinely clears a
 * field. `../../domain/meta.ts` argues it at length one table along: a patch
 * naming three columns must not blank the other eight, because the value a
 * reader entered once would vanish on the next save with nothing on screen
 * reporting it.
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
export function sourceRepositories(userId: UserId) {
  return {
    connections: {
      async find(sourceId: string, route: Route = DEFAULT_ROUTE): Promise<StoredConnection | undefined> {
        /* THE WHOLE ROW, CIPHERTEXT INCLUDED, because the caller is about to
           open the envelope. `list()` below is the projection that must not be
           able to — `../../domain/connections.ts` argues why they are two
           methods rather than one with a flag. THE ROUTE IS IN THE PREDICATE
           because a Source may hold one row per route (#79): without it bunq's
           API key and its Aggregator row would be one `find` away from each other. */
        return db.select().from(schema.connections).where(and(
          eq(schema.connections.userId, userId),
          eq(schema.connections.sourceId, sourceId),
          eq(schema.connections.route, route),
        )).get();
      },

      async save(sourceId: string, patch: ConnectionPatch, route: Route = DEFAULT_ROUTE): Promise<void> {
        const changes = supplied(patch);
        db.insert(schema.connections).values({ ...changes, userId, sourceId, route })
          .onConflictDoUpdate({
            target: [schema.connections.userId, schema.connections.sourceId, schema.connections.route],
            /* `set: {}` IS A SYNTAX ERROR IN THE BUILDER and `save(id, {})` is
               reachable — a caller asserting a connection exists. Re-setting
               the source id to the value it already holds is the no-op that
               keeps the statement legal. */
            set: Object.keys(changes).length ? changes : { sourceId },
          }).run();
      },

      async patch(sourceId: string, patch: ConnectionPatch, route: Route = DEFAULT_ROUTE): Promise<void> {
        const changes = supplied(patch);
        /* NOTHING TO WRITE MEANS NOTHING WRITTEN, and here that is genuinely a
           no-op rather than a no-op-shaped write: this is an UPDATE, so there
           is no row to bring into existence. */
        if (!Object.keys(changes).length) return;
        /* DELIBERATELY NOT AN UPSERT — `../../domain/connections.ts` § patch
           argues it. A row minted by `setStatus` would be a connection nobody
           configured, in the settings list, with no secret and no way to have
           got there. */
        db.update(schema.connections).set(changes).where(and(
          eq(schema.connections.userId, userId),
          eq(schema.connections.sourceId, sourceId),
          eq(schema.connections.route, route),
        )).run();
      },

      async remove(sourceId: string, route: Route = DEFAULT_ROUTE): Promise<void> {
        /* The route's Consent goes with the row: `consents.connection_id` cascades. */
        db.delete(schema.connections).where(and(
          eq(schema.connections.userId, userId),
          eq(schema.connections.sourceId, sourceId),
          eq(schema.connections.route, route),
        )).run();
      },

      async list(): Promise<ConnectionSummary[]> {
        /* THE SECRET IS NOT IN THIS PROJECTION AND NOT IN THE TYPE. AGENTS.md:
           credentials are "never returned to the browser — only a masked
           fingerprint". A `select()` here would put an AES envelope into an RSC
           payload, and it would look exactly like this line.

           `api` ONLY, which is what keeps every caller written before #79 true:
           `../../domain/connections.ts` § list says why a second route here would
           make the sync loop fetch a Source twice. */
        return db.select(summaryColumns).from(schema.connections)
          .where(and(
            eq(schema.connections.userId, userId),
            eq(schema.connections.route, DEFAULT_ROUTE),
          ))
          .orderBy(asc(schema.connections.sourceId)).all();
      },

      async listAll(): Promise<ConnectionSummary[]> {
        /* Every bank Connection on every route, and never the application row:
           it is the reader's credential, not a bank, and it has no Source. */
        return db.select(summaryColumns).from(schema.connections)
          .where(and(
            eq(schema.connections.userId, userId),
            ne(schema.connections.route, APPLICATION_ROUTE),
          ))
          .orderBy(asc(schema.connections.sourceId), asc(schema.connections.route)).all();
      },
    } satisfies ConnectionStore,

    holdings: {
      async list(filter: { accountIds?: string[]; assetClass?: string } = {}): Promise<Holding[]> {
        const predicates = [eq(schema.holdings.userId, userId)];
        /* AN EMPTY ACCOUNT LIST MEANS NO ROWS, NOT EVERY ROW, and the
           difference is a depot. `inArray(column, [])` is a false predicate in
           Drizzle, which is the answer this needs: the importer reads this to
           capture what is about to be deleted, so answering "everything" for
           "no accounts" would carry another source's enrichment onto this
           source's positions. */
        if (filter.accountIds) {
          predicates.push(inArray(schema.holdings.accountId, filter.accountIds));
        }
        if (filter.assetClass !== undefined) {
          predicates.push(eq(schema.holdings.assetClass, filter.assetClass));
        }
        // `id` is the only total order here and it is `NOT NULL`, so the
        // NULLs-first-on-SQLite divergence AGENTS.md records cannot reach it.
        return db.select().from(schema.holdings).where(and(...predicates))
          .orderBy(asc(schema.holdings.id)).all();
      },

      async replace(accountIds: string[], holdings: NewHolding[]): Promise<void> {
        /* THE DELETE AND THE INSERTS ARE ONE TRANSACTION, because landing the
           delete and losing the inserts is a portfolio of nothing — which reads
           on screen as a reader who has sold everything rather than as an
           import that failed. `../../domain/holdings.ts` argues why this is one
           method and why there is no way to append.

           NESTED INSIDE `store.transaction()`, THIS IS A SAVEPOINT AND NOT A
           SECOND TRANSACTION. `better-sqlite3`'s `.transaction()` issues
           `SAVEPOINT` rather than `BEGIN` when one is already open, so the
           importer calling this from inside its own unit of work is correct
           rather than an error — which is exactly how `planImport` reaches it. */
        db.transaction((tx) => {
          if (accountIds.length) {
            /* SCOPED ON `user_id` AS WELL AS ON THE ACCOUNT SET. The account
               ids were resolved above this port and each was checked, so the
               predicate is belt and braces — and this is the method that
               deletes, which is where belt and braces belongs. The version
               this replaced matched on an account-id PREFIX and therefore
               deleted another user's positions for the same source, with no
               error and nothing on screen to show it. */
            tx.delete(schema.holdings).where(and(
              eq(schema.holdings.userId, userId),
              inArray(schema.holdings.accountId, accountIds),
            )).run();
          }

          /* khipu-private#177 — AN ACCOUNT-LESS POSITION HAS NO ACCOUNT TO BE SCOPED BY, so
             the delete above never reaches it and a re-import of the same
             source used to leave the old row AND insert a new one — the exact
             shape AGENTS.md names: "Appending them triplicates the portfolio,
             which happened." `src/domain/holdings.ts` still documents why an
             empty `accountIds` deletes nothing at all: it is what stops one
             source's import sweeping up a DIFFERENT source's account-less
             row. So the delete here is scoped by IDENTITY instead of by
             account — `(name, isin)` — which only ever matches a row this
             same call is about to reinsert. A source that stops reporting a
             position keeps the stale row exactly as before; that half of the
             defect is unchanged and is the cost of having no source column on
             `holdings` to scope by instead. Two different sources sharing one
             account-less position under the identical name and ISIN would
             still collide — nothing in this schema can tell them apart — but
             no adapter in this codebase produces an account-less holding
             today, so the case this guards is the one khipu-private#177 exists for: the
             SAME source, re-imported. */
          const anchorless = holdings.filter((h) => h.accountId === null);
          if (anchorless.length) {
            const keys = new Set(anchorless.map((h) => `${h.name}\u0000${h.isin ?? ""}`));
            const existing = tx.select({
              id: schema.holdings.id, name: schema.holdings.name, isin: schema.holdings.isin,
            }).from(schema.holdings).where(and(
              eq(schema.holdings.userId, userId),
              isNull(schema.holdings.accountId),
            )).all();
            const staleIds = existing
              .filter((row) => keys.has(`${row.name}\u0000${row.isin ?? ""}`))
              .map((row) => row.id);
            if (staleIds.length) {
              tx.delete(schema.holdings).where(and(
                eq(schema.holdings.userId, userId),
                inArray(schema.holdings.id, staleIds),
              )).run();
            }
          }

          for (const holding of holdings) {
            tx.insert(schema.holdings).values({ ...holding, userId }).run();
          }
          advanceCounters(userId, ["holdings"]);
        });
      },

      async replaceAll(holdings: NewHolding[]): Promise<void> {
        /* EVERY POSITION THIS SCOPE HOLDS, not a per-source slice. `replace`
           above deliberately deletes almost nothing for an empty account set,
           so a clean sweep cannot be spelled that way —
           `../../domain/holdings.ts` argues why this is a second method and why
           the importer must never reach it. */
        db.transaction((tx) => {
          tx.delete(schema.holdings).where(eq(schema.holdings.userId, userId)).run();
          for (const holding of holdings) {
            tx.insert(schema.holdings).values({ ...holding, userId }).run();
          }
          advanceCounters(userId, ["holdings"]);
        });
      },

      async value(id: number, valuation: Valuation): Promise<void> {
        /* OWNERSHIP IN THE WHERE CLAUSE RATHER THAN CHECKED BEFOREHAND, for
           `src/lib/scope.ts` § requireOwned's reason. No throw on no-row here,
           unlike `accounts.update`: the caller is iterating the rows it just
           read through `list()`, so an absent row means the snapshot was
           replaced under it mid-sync — and the honest response to that is to
           write nothing for a position that no longer exists, not to abort a
           price run over it. */
        db.transaction(() => {
          /* Only when the valuation differs: a price run re-values every
             holding, and one at the figure it already had changes nothing
             (`./counters.ts` § differs). A plain UPDATE's `changes` is honest. */
          const r = db.update(schema.holdings).set(valuation).where(and(
            eq(schema.holdings.userId, userId),
            eq(schema.holdings.id, id),
            differs(schema.holdings, valuation),
          )).run();
          if (r.changes > 0) advanceCounters(userId, ["holdings"]);
        });
      },

      /* -- wip/147-portfolio -- */
      async setManualValue(id: number, valuation: Valuation | null): Promise<void> {
        // `null` nulls all three columns; `value` above has no such case.
        // See `../../domain/holdings.ts` for why this is a second method
        // rather than a wider parameter on that one.
        db.transaction(() => {
          db.update(schema.holdings).set(valuation ?? {
            marketValue: null, marketValueAsOf: null, marketValueSource: null,
          }).where(and(
            eq(schema.holdings.userId, userId),
            eq(schema.holdings.id, id),
          )).run();
          advanceCounters(userId, ["holdings"]);
        });
      },
      /* -- end wip/147-portfolio -- */
    } satisfies HoldingStore,

    balances: {
      async record(balance: NewBalance): Promise<void> {
        /* `DO UPDATE SET balance` AND NOT `DO NOTHING`. A source re-read on the
           same day has a fresher figure than the one stored, and ignoring the
           conflict would freeze the first answer of the day for ever — the same
           trap AGENTS.md records for the importer, two tables along. */
        db.insert(schema.balances).values({ ...balance, userId })
          .onConflictDoUpdate({
            target: [schema.balances.accountId, schema.balances.date],
            set: { balance: balance.balance },
          }).run();
      },
    } satisfies BalanceWrites,

    imports: {
      async record(entry: NewImport): Promise<StoredImport> {
        /* `ranAt` FLOWS THROUGH UNCHANGED WHEN THE CALLER NAMES ONE, AND THE
           SCHEMA'S OWN DEFAULT STAMPS "now" WHEN IT DOES NOT — `entry` is
           spread as-is, so an absent key never reaches the statement at all.
           `../../domain/imports.ts` § NewImport.ranAt argues why anything
           reaches for this: every production caller omits it. */
        return db.insert(schema.imports).values({ ...entry, userId }).returning().get();
      },

      async list(filter: { source?: string; limit?: number } = {}): Promise<StoredImport[]> {
        const where = filter.source
          ? and(eq(schema.imports.userId, userId), eq(schema.imports.source, filter.source))
          : eq(schema.imports.userId, userId);
        const query = db.select().from(schema.imports).where(where)
          // `id` breaks the tie: `ran_at` is a second and two imports of two
          // files finish within one.
          .orderBy(desc(schema.imports.ranAt), desc(schema.imports.id));
        return filter.limit === undefined ? query.all() : query.limit(filter.limit).all();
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
        return db.select().from(schema.securityOverrides)
          .where(eq(schema.securityOverrides.userId, userId))
          .orderBy(asc(schema.securityOverrides.securityId)).all();
      },

      async set(securityId: string, symbol: string, setAt: string, provider: string): Promise<void> {
        db.transaction(() => {
          db.insert(schema.securityOverrides)
            .values({ userId, securityId, symbol, setAt, provider })
            .onConflictDoUpdate({
              target: [schema.securityOverrides.userId, schema.securityOverrides.securityId],
              set: { symbol, setAt, provider },
            }).run();
          advanceCounters(userId, ["ownSecurities"]);
        });
      },

      async pin(securityId: string, symbol: string, setAt: string, provider: string): Promise<void> {
        /* THE ONE IGNORED CONFLICT IN THIS FILE, AND IT IS NOT A MISTAKE.
           `../../domain/market.ts` § pin argues it: resolution pins the answer
           here when a broker ticker steered it, because that ticker is evidence
           about this reader's listing and nobody else's — but a pin is not a
           correction the reader made, so it must never replace one that is. */
        db.transaction(() => {
          db.insert(schema.securityOverrides)
            .values({ userId, securityId, symbol, setAt, provider })
            .onConflictDoNothing().run();
          advanceCounters(userId, ["ownSecurities"]);
        });
      },

      async clear(securityId: string): Promise<void> {
        db.transaction(() => {
          db.delete(schema.securityOverrides).where(and(
            eq(schema.securityOverrides.userId, userId),
            eq(schema.securityOverrides.securityId, securityId),
          )).run();
          advanceCounters(userId, ["ownSecurities"]);
        });
      },
    } satisfies SecurityOverrides,

    securityLabels: {
      async list(): Promise<SecurityLabel[]> {
        return db.select().from(schema.securityLabels)
          .where(eq(schema.securityLabels.userId, userId))
          .orderBy(asc(schema.securityLabels.securityId)).all();
      },

      async record(
        label: { securityId: string; name: string; assetClass: string | null },
      ): Promise<void> {
        const labelSet = {
          name: label.name,
          assetClass: sql`coalesce(excluded.asset_class, ${schema.securityLabels.assetClass})`,
        };
        db.transaction(() => {
          const written = db.insert(schema.securityLabels).values({ ...label, userId })
            .onConflictDoUpdate({
              target: [schema.securityLabels.userId, schema.securityLabels.securityId],
              /* The class INCOMING over stored, on this reader's own row: the
                 trade-history pass carries none, and its null must not erase the
                 class this reader's holding once gave. `../../domain/market.ts`
                 § SecurityLabels.record. */
              set: labelSet,
              // Only when something differs (`./counters.ts` § differs).
              setWhere: differs(schema.securityLabels, labelSet),
            }).run();
          if (written.changes > 0) advanceCounters(userId, ["ownSecurities"]);
        });
      },
    } satisfies SecurityLabels,

    settings: {
      async get(key: string): Promise<string | undefined> {
        const row = db.select({ value: schema.appSettings.value }).from(schema.appSettings)
          .where(and(eq(schema.appSettings.userId, userId), eq(schema.appSettings.key, key)))
          .get();
        return row?.value;
      },

      async set(key: string, value: string): Promise<void> {
        db.transaction(() => {
          db.insert(schema.appSettings).values({ userId, key, value })
            .onConflictDoUpdate({
              target: [schema.appSettings.userId, schema.appSettings.key],
              set: { value },
            }).run();
          advanceCounters(userId, ["settings"]);
        });
      },
    } satisfies SettingsStore,
  };
}

/* ============================ the shared tables ============================
   NO IDENTITY, AND NONE TO BE HAD. `../../domain/global.ts` argues why these
   are a second store rather than more fields on the first: a repository
   hanging off a SCOPED store invites `WHERE user_id = ?` on a table that has no
   such column, and there is nothing here to write one with.
========================================================================== */

/**
 * Move the shared `market` counter on by one, on `tx`. ADR-0043, #132.
 *
 * EVERY CHANGE TO A SHARED INPUT CALLS THIS, inside its own
 * transaction and once per call, never per row: a batch of three hundred
 * closes is one change to the inputs, and a stored result is stale either way.
 */
export function advanceMarket(tx: Pick<typeof db, "insert">): void {
  const pc = schema.precomputedCounters;
  tx.insert(pc).values({ holder: MARKET_HOLDER, name: "market", value: 1 })
    .onConflictDoUpdate({ target: [pc.holder, pc.name], set: { value: sql`${pc.value} + 1` } })
    .run();
}

export function marketRepositories() {
  return {
    prices: {
      /* THE LIST ARRIVES AS ONE JSON PARAMETER, so no count of symbols reaches
         SQLite's bound-parameter limit. The correlated `max(date)` is one seek
         of the `(symbol, date)` primary key per symbol; see `summaries()` for
         why the close cannot be read beside the `max` in one grouping. */
      async latestMany(symbols: string[]): Promise<Map<string, Close>> {
        if (!symbols.length) return new Map();
        const rows = db.all<Close & { symbol: string }>(sql`
          select ${schema.prices.symbol}, ${schema.prices.date}, ${schema.prices.close},
                 ${schema.prices.currency}
          from json_each(${JSON.stringify(symbols)}) as asked
          join ${schema.prices} on ${schema.prices.symbol} = asked.value
           and ${schema.prices.date} =
               (select max(date) from prices where symbol = asked.value)`);
        return new Map(rows.map(({ symbol, ...close }) => [symbol, close]));
      },

      async lastDates(symbols: string[]): Promise<Map<string, string>> {
        if (!symbols.length) return new Map();
        const rows = db.all<{ symbol: string; date: string | null }>(sql`
          select value as symbol,
                 (select max(date) from prices where symbol = asked.value) as date
          from json_each(${JSON.stringify(symbols)}) as asked`);
        // `max` over no rows is null: no series, so no key.
        return new Map(rows.flatMap((row) => (row.date ? [[row.symbol, row.date] as const] : [])));
      },

      async closes(symbol: string): Promise<number> {
        /* `count(*)` WRITTEN OUT RATHER THAN THROUGH DRIZZLE'S `count()`
           HELPER, because that helper reaches its number with a `.mapWith(
           Number)` — a mapper, which is the one thing `../../domain/reporting.ts`
           forbids: "a mapper would make the port's guarantee depend on
           remembering to write one, and the next query would not have it".
           SQLite's `count` is already an integer, so there is nothing to cast;
           the Postgres copy carries `::int` IN THE QUERY for the same reason
           every count in `./sql/` does. */
        const row = db.select({ n: sql<number>`count(*)` })
          .from(schema.prices).where(eq(schema.prices.symbol, symbol)).get();
        return row?.n ?? 0;
      },

      /* -- wip/147-portfolio -- */
      async history(symbol: string): Promise<PriceHistoryPoint[]> {
        // Both price columns, untouched: `../../domain/market.ts` § PriceHistoryPoint
        // argues why the choice between them is the caller's.
        return db.select({
          date: schema.prices.date,
          close: schema.prices.close,
          adjClose: schema.prices.adjClose,
          currency: schema.prices.currency,
        }).from(schema.prices)
          .where(eq(schema.prices.symbol, symbol))
          .orderBy(asc(schema.prices.date)).all();
      },

      /**
       * Several series in one statement.
       *
       * THE LOOP THIS REPLACES WAS NEVER SLOW HERE, and the method exists on
       * this adapter anyway: a port is a contract before it is an
       * optimisation, `async-only.test.ts` compares the two adapters' method
       * surfaces, and a caller that had to ask which adapter it was talking to
       * in order to know whether batching was available would be the end of the
       * seam. The Postgres copy is where the 354 ms went.
       */
      async histories(symbols: string[]): Promise<Map<string, PriceHistoryPoint[]>> {
        /* `inArray` WITH AN EMPTY LIST IS A SQL ERROR ON ONE DIALECT AND A
           MATCH-NOTHING ON NEITHER, so the empty case never reaches the
           builder. `loadSeries` hits it whenever the reader holds nothing
           traded. */
        const out = new Map<string, PriceHistoryPoint[]>();
        if (!symbols.length) return out;

        /* ORDERED BY SYMBOL THEN DATE. The date alone would interleave the
           series and still pass every assertion about the newest close, while
           `closeAsOf`'s binary search read a curve that is not sorted. */
        const rows = db.select({
          symbol: schema.prices.symbol,
          date: schema.prices.date,
          close: schema.prices.close,
          adjClose: schema.prices.adjClose,
          currency: schema.prices.currency,
        }).from(schema.prices)
          .where(inArray(schema.prices.symbol, symbols))
          .orderBy(asc(schema.prices.symbol), asc(schema.prices.date)).all();

        for (const { symbol, ...point } of rows) {
          const series = out.get(symbol);
          if (series) series.push(point);
          else out.set(symbol, [point]);
        }
        return out;
      },
      /* -- end wip/147-portfolio -- */

      /**
       * The newest close and the day count, for many symbols, in one statement.
       *
       * THE LOOP THIS REPLACES WAS NOT FREE EVEN HERE. `histories()` above
       * argues that a batch read exists on this adapter as a contract rather
       * than as an optimisation; this one also removes 248 synchronous
       * statements from a page that draws 120 rows, which was 59 ms of the
       * 350 ms `/settings` cost when khipu-private#188 measured it.
       */
      async summaries(symbols: string[]): Promise<Map<string, PriceSummary>> {
        const out = new Map<string, PriceSummary>();
        /* `inArray` WITH AN EMPTY LIST IS A SQL ERROR ON ONE DIALECT AND A
           MATCH-NOTHING ON NEITHER, and the case is real: a reader who holds
           nothing traded draws this table every time. */
        if (!symbols.length) return out;

        /* THE NEWEST CLOSE IS AN ARGMAX AND NOT AN AGGREGATE, which is the one
           thing to get right here: `select symbol, max(date), close` is legal
           on SQLite and hands back a close from an arbitrary row of the group
           — a price wrong by however much the instrument has moved since, and
           entirely plausible on screen. So the group produces the KEY and the
           row is fetched by it.

           AND A WINDOW FUNCTION IS THE OBVIOUS SHAPE AND THE WRONG ONE, which
           only measurement says. `row_number() over (partition by symbol order
           by date desc)` reads identically, is one statement too, and takes
           296 ms over a real database's 202,307 closes because it ranks every row in
           the table; the group and the join take 21 ms, because both halves
           walk `(symbol, date)` — the primary key — and the join looks each
           newest row up by it. The loop this replaces was 59 ms, so the pretty
           version would have been a regression wearing a batch read's
           signature.

           BOTH DIALECTS SPELL THIS THE SAME WAY, deliberately. The one
           difference is the cast on the count, which Postgres needs and this
           does not — see `../../domain/market.ts` on `bigint` as a string. */
        const newest = db.select({
          symbol: schema.prices.symbol,
          days: sql<number>`count(*)`.as("days"),
          last: sql<string>`max(${schema.prices.date})`.as("last"),
        }).from(schema.prices)
          .where(inArray(schema.prices.symbol, symbols))
          .groupBy(schema.prices.symbol)
          .as("newest");

        const rows = db.select({
          symbol: schema.prices.symbol,
          date: schema.prices.date,
          close: schema.prices.close,
          currency: schema.prices.currency,
          days: newest.days,
        }).from(schema.prices)
          .innerJoin(newest, and(
            eq(schema.prices.symbol, newest.symbol),
            eq(schema.prices.date, newest.last),
          )).all();

        for (const { symbol, ...summary } of rows) out.set(symbol, summary);
        return out;
      },

      async record(symbol: string, closes: NewClose[], currency: string): Promise<number> {
        if (!closes.length) return 0;
        /* ONE TRANSACTION FOR THE WHOLE SERIES, which on SQLite is one fsync
           rather than one per day. A history is hundreds of rows, and without
           this each is its own durable write — and each is a moment at which
           the valuation query could read a half-written series.

           `DO UPDATE` AND NOT `DO NOTHING`: the sync deliberately re-requests
           the last few days on every run because a published close can be
           revised, so ignoring the conflict would freeze the first answer for
           ever. */
        db.transaction((tx) => {
          let changed = 0;
          for (const candle of closes) {
            const set = { close: candle.close, adjClose: candle.adjClose ?? null, currency };
            changed += tx.insert(schema.prices).values({
              symbol, date: candle.date, close: candle.close,
              adjClose: candle.adjClose ?? null, currency,
            }).onConflictDoUpdate({
              target: [schema.prices.symbol, schema.prices.date],
              set,
              setWhere: differs(schema.prices, set),
            }).run().changes;
          }
          if (changed) advanceMarket(tx);
        });
        return closes.length;
      },
    } satisfies Prices,

    priceSplits: {
      /* -- wip/147-portfolio: `performance.ts` restates trade quantities across
         every symbol before it knows which ones it needs; see the port. -- */
      async list(): Promise<StoredSplit[]> {
        return db.select({
          symbol: schema.splits.symbol, date: schema.splits.date, ratio: schema.splits.ratio,
        }).from(schema.splits).orderBy(asc(schema.splits.date)).all();
      },
      /* -- end wip/147-portfolio -- */

      async record(symbol: string, events: SplitEvent[]): Promise<void> {
        if (!events.length) return;
        db.transaction((tx) => {
          let changed = 0;
          for (const event of events) {
            const set = { ratio: event.ratio };
            changed += tx.insert(schema.splits).values({ symbol, date: event.date, ratio: event.ratio })
              .onConflictDoUpdate({
                target: [schema.splits.symbol, schema.splits.date],
                set,
                setWhere: differs(schema.splits, set),
              }).run().changes;
          }
          if (changed) advanceMarket(tx);
        });
      },
    } satisfies PriceSplits,

    securities: {
      async list(): Promise<Security[]> {
        return db.select().from(schema.securities).orderBy(asc(schema.securities.id)).all();
      },

      async find(id: string): Promise<Security | undefined> {
        return db.select().from(schema.securities).where(eq(schema.securities.id, id)).get();
      },

      async upsert(
        security: { id: string; isin: string | null; name: string; assetClass: string | null },
      ): Promise<void> {
        db.transaction((tx) => {
          const written = tx.insert(schema.securities).values(security)
            .onConflictDoUpdate({
              target: schema.securities.id,
              /* NEVER THE SYMBOL: a human may have corrected the listing and an
                 import must not quietly undo that.

                 NEVER THE NAME, AND NEVER A CLASS ALREADY KNOWN: STORED OVER
                 INCOMING. This row is every reader's, and `asset_class` routes a
                 coin to the crypto price provider. It was `coalesce(excluded,
                 stored)`, so any reader's non-null class won, `unknown` included,
                 and one reader's import could reroute another's pricing and flip
                 their tax treatment (ADR-0041). The first class learned stays; a
                 later one fills it only while it is null. What each reader's
                 import says lives in `security_labels`. */
              set: {
                assetClass: sql`coalesce(${schema.securities.assetClass}, excluded.asset_class)`,
              },
              /* ONLY WHEN THE CLASS IS NEW, which the `set` alone already
                 guarantees for the row; the `where` makes a write that changes
                 nothing report no change, so a sync re-filing every held Security
                 does not advance the market counter (#132). */
              setWhere: sql`${schema.securities.assetClass} is null and excluded.asset_class is not null`,
            }).run();
          if (written.changes > 0) advanceMarket(tx);
        });
      },

      async resolve(id: string, resolution: Resolution): Promise<boolean> {
        // `resolveError` is cleared here and nowhere else: a security that has
        // just resolved must not keep the sentence explaining why it could not.
        // Only while `symbol IS NULL`: the port's compare-and-set (F-da5c13f792).
        // `changes` is honest here, unlike after an upsert: a plain UPDATE whose
        // predicate matched nothing reports 0.
        return db.transaction((tx) => {
          const r = tx.update(schema.securities).set({ ...resolution, resolveError: null })
            .where(and(eq(schema.securities.id, id), isNull(schema.securities.symbol))).run();
          if (r.changes > 0) advanceMarket(tx);
          return r.changes > 0;
        });
      },

      async fail(id: string, reason: string): Promise<void> {
        db.update(schema.securities).set({ resolveError: reason })
          .where(eq(schema.securities.id, id)).run();
      },
    } satisfies Securities,
  };
}

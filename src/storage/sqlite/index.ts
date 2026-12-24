/**
 * The SQLite adapter: the port, implemented against the test store.
 *
 * ADR-0004 is explicit about what this adapter is for. "Postgres is production.
 * SQLite is the test store. Both adapters are real." SQLite stays because a
 * file per test run is the cheapest isolation that exists, and the ADR's last
 * line is the standing instruction about it: "If the SQLite adapter is ever the
 * only thing keeping a test fast, delete it."
 *
 * IT REUSES THE CONNECTION `@/db` ALREADY OWNS RATHER THAN OPENING ITS OWN, and
 * that is the one decision in this file worth arguing.
 *
 *   - Two connections to one SQLite file is not free. WAL lets readers and one
 *     writer coexist and gives a SECOND writer SQLITE_BUSY immediately, which is
 *     the exact failure the `busy_timeout = 5000` pragma in `src/db/index.ts`
 *     was added for after `npm run import` lost a run to the dev server.
 *   - `src/db/index.ts` holds the refusal that matters most in this repository:
 *     a test run may not open the real database, ever. That guard has been
 *     rewritten three times because three different spellings of the same path
 *     got past it, and it now canonicalises symlinks to answer. A second place
 *     that opens a SQLite file is a second place that needs all of that, and
 *     the failure it prevents has already put fixture rows in real finances
 *     twice.
 *   - It is also where `syncAllocationsView` is called, which is the last
 *     acceptance criterion of khipu-private#142: the view machinery is reachable from this
 *     adapter and from nothing else. `adapter-boundaries.test.ts` asserts both
 *     halves of that.
 *
 * SO THE OWNERSHIP IS UPSIDE DOWN FOR NOW, AND khipu-private#149 IS THE TICKET THAT INVERTS
 * IT. ADR-0004 wants the pool owned by the port rather than by `src/db/index.ts`
 * — which `src/db/pg.ts` already does for Postgres — and the SQLite half cannot
 * follow until `scope.db` is gone, because 212 functions still read the client
 * off the scope. Moving the connection here first would mean two owners of one
 * file during exactly the window in which both forms coexist. The rejected
 * alternative was worse in a way that is hard to see: one adapter honouring the
 * test-run refusal and the other not.
 *
 * WRITES USE THE QUERY BUILDER; READS ARE RAW SQL FROM `./sql/`. ADR-0004: CRUD
 * "is worth nothing to port and gets the convenience and the typechecking",
 * while the read queries "carry the domain knowledge" and are the artifact a Go
 * rewrite hands to `sqlc`. `./reporting.ts` is the read half.
 *
 * EVERY METHOD IS `async` THOUGH NOTHING HERE AWAITS ANYTHING. `better-sqlite3`
 * is synchronous, so each of these could return a value. ADR-0004 rejected
 * that: "a half-async database layer means every caller has to know which half
 * it is in, and the compiler cannot tell them." It is also what lets
 * `src/storage/index.ts` choose an adapter with a dynamic `import()` at all —
 * an `await` on a load is invisible inside a surface that already returns
 * promises, and would be a signature change on 212 functions inside one that
 * did not.
 */
/* scope-audit: reaches the client directly because this IS the SQLite adapter:
   the module whose entire job is to be the connection this dialect answers
   from. Every other module gets a repository from `Scope` instead, and the
   block comment above says why the connection is not opened a second time
   here. */
import { db } from "./client";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { HealthScorePoint, NewHealthScore } from "@/domain/health-scores";
import {
  MARKET_HOLDER, parsedCounters, type CounterValues, type InputCounter, type PrecomputedKey, type PrecomputedKind,
  type ReaderCounter, type StoredPrecomputed,
} from "@/domain/precomputed";
import type { AuditEntry, NewAuditEntry } from "@/domain/audit";
import type { StoredIdempotency } from "@/domain/idempotency";
import type { NewStagedImport, StoredStagedImport } from "@/domain/staged-imports";
import type { NewToken, StoredToken, TokenCredential } from "@/domain/tokens";
import * as schema from "@/db/schema";
import type { InternalReason } from "@/domain/transactions";
import type {
  Account,
  Category,
  NewAccount,
  NewCategory,
  NewOneOff,
  NewPension,
  NewStateProvision,
  NewPeriod,
  NewPeriodLine,
  StoredPension,
  StoredStateProvision,
  NewSplit,
  NewTransaction,
  MetaPatch,
  NewUser,
  Store,
  StoredMeta,
  StoredPeriod,
  StoredPeriodLine,
  FxRate,
  GlobalStore,
  Identity,
  IdentityProfile,
  SignInIdentity, SubjectOwner,
  StoredLogo,
  Transaction,
  TransactionSplit,
  UserId,
  Upserted,
  User,
  /* -- khipu-private#144 ------------------------------------------------------------ */
  Loan,
  LoanEvent,
  NewLoan,
  NewLoanEvent,
  NewProperty,
  NewPropertyCost,
  NewPropertyInstalment,
  NewPropertyValuation,
  Property,
  PropertyCost,
  PropertyInstalment,
  PropertyValuation,
  /* -------------------------------------------------------------------- */
} from "@/domain/store";
/* --- khipu-private#145 --- */
import type {
  EmployerPatch,
  GrantPatch,
  NewEmployer,
  NewFinancingEvent,
  NewGrant,
  NewLiquidation,
  NewRule,
  NewTranche,
  RulePatch,
  StoredEmployer,
  StoredFinancingEvent,
  StoredGrant,
  StoredLiquidation,
  StoredRule,
  StoredTranche,
} from "@/domain/store";
/* --- end khipu-private#145 --- */
/* --- wip/147-subs --- */
import type { NewSubscription, StoredSubscription, SubscriptionPatch } from "@/domain/store";
import type { StoredTaxClassification } from "@/domain/store";
import type { StoredWorkExpense } from "@/domain/work-expenses";
import type { StoredWrappedSnapshot } from "@/domain/wrapped";
/* --- end wip/147-subs --- */
/* --- wip/147-ai-goals --- */
import type {
  GoalFundingLink,
  GoalPatch,
  NewAdvice,
  NewAiCall,
  NewGoal,
  StoredAdvice,
  StoredGoal,
} from "@/domain/store";
/* --- end wip/147-ai-goals --- */
import { sqliteReporting } from "./reporting";
import { gate } from "./serialise";
/* khipu-private#146 — the import and price repositories, in their own file so that this one
   keeps a spread per store rather than eleven more blocks. See that file. */
import { advanceMarket, marketRepositories, sourceRepositories } from "./sources";
import { aggregatorRepository } from "./aggregator";
import { advanceCounters, differs } from "./counters";
/* --- wip/147-jobs --- */
import { jobRepository } from "./jobs";
/* --- end wip/147-jobs --- */

/* ---------------------------------------------------------------------------
   khipu-private#146, khipu-private#175, khipu-private#179 — THE UNIT OF WORK LIVES IN `./serialise.ts`.

   `Store.transaction` exists because the importer's preview is a rollback
   (`src/domain/store.ts` § transaction). On this adapter it is atomic ONLY
   because that file makes the connection exclusive for the length of the
   callback: a manual `BEGIN` on a shared synchronous connection would
   otherwise sweep any concurrent statement into the transaction. The word
   "atomic" is true of this path because of that lock and for no other reason.
   `createStore` hands its repositories to `gate`, which adds `transaction` and
   applies the lock to every method centrally.
--------------------------------------------------------------------------- */

/**
 * The facts a re-import owns, and therefore the only ones an upsert replaces.
 *
 * AGENTS.md § Traps → Persistence: "An import must refresh the facts it owns.
 * Only updating one field on conflict freezes rows under an earlier, worse
 * mapping forever." So this is not `DO NOTHING`.
 *
 * AND IT IS A LIST RATHER THAN A SPREAD, which is the other half of the same
 * trap. A spread of the incoming row would also overwrite `category_id` — a
 * category a human approved via a rule — and `security_id`, `quantity` and
 * `price_per_share`, which a later price sync enriched. khipu-private#146's criteria name
 * both: "A re-import still refreshes the facts the importer owns" and "Price
 * enrichment is not overwritten by a re-import". A statement built from the
 * incoming keys satisfies the first and quietly breaks the second.
 */
const IMPORTER_OWNS = [
  "date", "amount", "currency", "description", "counterparty", "isInternal", "internalReason", "movement",
  // #47: Tax at source and what a payment was paid on are facts the adapter read off the statement.
  "taxOf", "taxCountry", "paidOn",
  // #150: where the Source states the payment was made, read off the same row.
  "country",
  // #151: what a foreign payment charged, read off the same row.
  "originalAmount", "originalCurrency",
] as const satisfies readonly (keyof NewTransaction)[];

/* --- #152 --- A Wrapped snapshot's JSON columns, parsed and serialised in one place
   per adapter so the port speaks in objects (`../../domain/wrapped.ts`). */
/** A stored snapshot as the port states it: its JSON columns parsed, nothing narrowed. */
function wrappedFromRow(r: typeof schema.wrappedSnapshots.$inferSelect): StoredWrappedSnapshot {
  return {
    year: r.year, cutoff: r.cutoff, generatedAt: r.generatedAt, factsVersion: r.factsVersion,
    designVersion: r.designVersion, benchmarks: JSON.parse(r.benchmarks), inputsHash: r.inputsHash,
    facts: JSON.parse(r.facts), syncFailures: JSON.parse(r.syncFailures),
  };
}

/** The row a snapshot is inserted as: its objects serialised into the JSON columns. */
function wrappedToRow(w: StoredWrappedSnapshot) {
  return {
    year: w.year, cutoff: w.cutoff, generatedAt: w.generatedAt, factsVersion: w.factsVersion,
    designVersion: w.designVersion, benchmarks: JSON.stringify(w.benchmarks), inputsHash: w.inputsHash,
    facts: JSON.stringify(w.facts), syncFailures: JSON.stringify(w.syncFailures),
  };
}
/* --- end #152 --- */

/** A stored row as the port states it: the key columns dropped, the two enums narrowed (the columns are text). */
function storedWorkExpense(r: typeof schema.workExpenses.$inferSelect, date: string): StoredWorkExpense {
  return {
    /* THE YEAR IS THE TRANSACTION'S, READ OFF ITS DATE NOW: `work_expenses.year` is a copy taken when the row was
       written and an import that moves the date does not touch it, so it is never read (a projection that no event
       refreshes is a second source of truth; the Tax pack places by `transactions.date`). */
    transactionId: r.transactionId, year: Number(date.slice(0, 4)), state: r.state as StoredWorkExpense["state"],
    itemKind: r.itemKind, formLine: r.formLine, workShare: r.workShare, usefulLifeYears: r.usefulLifeYears,
    author: r.author as StoredWorkExpense["author"], basis: r.basis, runId: r.runId, setAt: r.setAt,
  };
}

function importerFacts(incoming: NewTransaction): Partial<NewTransaction> {
  const facts: Record<string, unknown> = {};
  for (const key of IMPORTER_OWNS) {
    if (incoming[key] !== undefined) facts[key] = incoming[key];
  }
  return facts as Partial<NewTransaction>;
}

/**
 * THE CONFLICT CLAUSE OF A TRANSACTION UPSERT: the importer's facts, EXCEPT that a
 * row a PERSON flagged internal keeps its flag and its reason. That is a row whose
 * `internal_reason` is `manual`, and also a LEGACY HAND-SET row: internal, no reason,
 * `manual_category` set and no Category.
 *
 * THE SECOND HALF IS THE MARK ADR-0026 READS. Every flag set before migration 000017
 * has a NULL reason, and `updateTransaction` sets `manual_category` on every write
 * while every other writer of that column also sets a Category, so internal +
 * manual_category + no Category is a hand flag (`src/lib/internal-upgrade.ts` step 1
 * calls it `manual` on exactly this test). Guarding only `manual` left those rows to
 * the importer until the one-off upgrade had run, and on a database where it had not,
 * a re-sync quietly cleared every old hand-marked transfer: the rows came back as
 * income and spending, uncategorised, with nothing on screen saying why.
 *
 * A person who marked a row internal made a decision no re-import has the standing
 * to reverse, and `is_internal` is in `IMPORTER_OWNS` because a re-import must
 * refresh what a better adapter now says. Both are true, so the exception lives in
 * the statement: a CASE on the EXISTING row's reason, evaluated by the database. A
 * read-then-write in the repository would be a race against the very edit it
 * protects, and `setWhere` would be wrong because it skips the whole update — a
 * manual row would then stop refreshing its amount and description too.
 *
 * `excluded` IS THE INCOMING ROW, already encoded by the builder for this driver,
 * which is why it is referenced rather than the raw value re-bound: a JavaScript
 * boolean cannot be bound to a better-sqlite3 statement and the column's own encoder
 * is the one place that knows. Only keys the caller supplied are written
 * (`undefined` means "no opinion"), so a caller that never passes a reason cannot
 * clear one. The other adapter carries the same clause; `store-parity.test.ts` runs
 * it against both.
 */
function transactionConflictSet(incoming: NewTransaction): Record<string, unknown> {
  const set: Record<string, unknown> = { ...importerFacts(incoming) };
  const t = schema.transactions;
  const handSet = sql`(${t.internalReason} = 'manual' or (${t.internalReason} is null and ${t.isInternal} and ${t.manualCategory} and ${t.categoryId} is null))`;
  const guarded = (column: { name: string }) =>
    sql`case when ${handSet} then ${column} else excluded.${sql.identifier(column.name)} end`;
  if ("isInternal" in set) set.isInternal = guarded(schema.transactions.isInternal);
  if ("internalReason" in set) set.internalReason = guarded(schema.transactions.internalReason);
  return set;
}

/* ===========================================================================
   khipu-private#145: WHAT EVERY `update` IN THIS FILE NEEDS OF A PATCH.

   `undefined` IS DROPPED AND `null` IS KEPT, AND THE TWO CANNOT BE COLLAPSED.
   `meta.save` below already states the rule: a patch naming three columns must
   not clear the other eight, while a form genuinely clears a field by sending
   null. khipu-private#145's patches are the same shape — `EmployerInput.price` is `undefined`
   to leave a share price alone and `null` to take a stale one off file, which
   has to be possible because every Scenario figure on the screen rests on it.

   A FUNCTION AND NOT SEVEN INLINE COPIES, because one of seven would eventually
   be written as `if (value)` — which drops `null`, `0` and `""`. A strike of
   zero is a nil-cost plan and a hurdle of zero is a real hurdle.

   Duplicated in `../postgres/index.ts` rather than shared, for the reason
   `IMPORTER_OWNS` is: a helper shared between the adapters is a helper one of
   them imports the other's schema through. This one happens to be schema-free,
   and the precedent is worth more than the six lines.
=========================================================================== */
function defined<T extends object>(patch: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

/** Build the repository set for one user, on this adapter. */
export function createStore(userId: UserId): Store {
  const reports = sqliteReporting(userId);

  const ownedAccount = (id: string) =>
    and(eq(schema.accounts.id, id), eq(schema.accounts.userId, userId));

  const ownedCategory = (id: string) =>
    and(eq(schema.categories.id, id), eq(schema.categories.userId, userId));

  /* ---------------------------------------------------------------------
     A TRANSACTION MAY ONLY BE WRITTEN INTO AN ACCOUNT THIS SCOPE OWNS.

     A foreign key is NOT this check. `transactions.account_id` references
     `accounts.id` and says nothing about whose account it is, so a caller
     handing over another user's account id gets a successful insert — and
     the row it writes carries THIS scope's `user_id` against THAT scope's
     account, which is a state no report can render correctly.

     THE UPSERT IS THE WORSE HALF, and it is why this is a guard and not a
     nicety. `tx_account_external` is unique on `(account_id, external_id)`
     and deliberately does NOT include `user_id` — that is the idempotency
     key the importer rests on. So an upsert naming another user's account
     and a matching external id does not fail on the key: it takes the
     `DO UPDATE` branch and rewrites their row.

     `store-parity.test.ts` asserts this on both adapters. It went unnoticed
     because the parity suite only asserted isolation for `accounts`, and
     both adapters were equally wrong — which is precisely the class of
     defect a parity suite cannot see.

     A READ THEN A WRITE, AND THE RACE IS BOUNDED. An account deleted
     between the two leaves the insert to fail on the foreign key, which is
     the honest outcome; the cascade cannot leave an orphan. `scope.ts` §
     requireOwned argues the general shape, and the error is worded the same
     way for the same reason: a silent no-op on somebody else's row looks
     exactly like an edit that did not stick.
  --------------------------------------------------------------------- */
  /**
   * A budget may only be set on a category this scope owns.
   *
   * THE SAME ARGUMENT AS `requireOwnedAccount` BELOW, one table along: a foreign
   * key says the parent row EXISTS and nothing about whose it is. `clear` needs
   * no equivalent — its WHERE clause already carries the user id, so another
   * reader's row is simply not found, which is the right answer for a delete.
   */
  function requireOwnedCategory(categoryId: string): void {
    const owned = db.select({ id: schema.categories.id }).from(schema.categories)
      .where(ownedCategory(categoryId)).get();
    if (!owned) {
      throw new Error(
        `Not found, or not yours. Scope ${userId} attempted to budget `
        + `category ${categoryId}.`,
      );
    }
  }

  function requireOwnedAccount(accountId: string): void {
    const owned = db.select({ id: schema.accounts.id }).from(schema.accounts)
      .where(ownedAccount(accountId)).get();
    if (!owned) {
      throw new Error(
        `Not found, or not yours. Scope ${userId} attempted to write a transaction `
        + `into account ${accountId}.`,
      );
    }
  }

  /* ---------------------------------------------------------------------
     khipu-private#144: the property and loan aggregates. Six tables, one predicate each.

     THE USER ID IS IN EVERY ONE OF THESE AND NOT IN A FOREIGN KEY.
     `property_costs.property_id` references `properties.id` and says nothing
     about whose property it is — the same hole `requireOwnedAccount` above
     exists for, one feature along. The difference is that here the caller
     already has to name the property it is writing against, so the check is
     the same `WHERE` clause that finds the row rather than a second read.
  --------------------------------------------------------------------- */
  const ownedProperty = (id: number) =>
    and(eq(schema.properties.id, id), eq(schema.properties.userId, userId));
  const ownedPropertyCost = (id: number) =>
    and(eq(schema.propertyCosts.id, id), eq(schema.propertyCosts.userId, userId));
  const ownedInstalment = (id: number) =>
    and(eq(schema.propertyInstalments.id, id), eq(schema.propertyInstalments.userId, userId));
  const ownedValuation = (id: number) =>
    and(eq(schema.propertyValuations.id, id), eq(schema.propertyValuations.userId, userId));
  const ownedLoan = (id: number) =>
    and(eq(schema.loans.id, id), eq(schema.loans.userId, userId));
  const ownedLoanEvent = (id: number) =>
    and(eq(schema.loanEvents.id, id), eq(schema.loanEvents.userId, userId));
  /* wip/147-ai-goals */
  const ownedGoal = (id: string) =>
    and(eq(schema.goals.id, id), eq(schema.goals.userId, userId));

  /**
   * Only what the caller supplied. `undefined` is dropped, `null` is kept.
   *
   * THE TWO CANNOT BE COLLAPSED, which `meta.save` below argues at the point it
   * makes the same distinction: a form genuinely clears a field by sending
   * null, and a patch naming three columns must not clear the other eleven.
   */
  const supplied = <T extends object>(patch: T) =>
    Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));

  /**
   * The row an update produced, or a refusal naming what was attempted.
   *
   * A THROW RATHER THAN AN `undefined`, for `src/lib/scope.ts` § requireOwned's
   * reason: a silent no-op on another user's row looks to the reader exactly
   * like an edit that did not stick, and looks to the log like nothing
   * happened. The `find` methods beside these deliberately DO return
   * `undefined` — `src/domain/property.ts` carries that asymmetry, which is
   * that `src/lib/property/index.ts` owns the five sentences a reader sees.
   */
  const updated = <Row>(row: Row | undefined, what: string, id: number | string): Row => {
    if (!row) {
      throw new Error(
        `Not found, or not yours. Scope ${userId} attempted to update ${what} ${id}.`,
      );
    }
    return row;
  };

  const store: Omit<Store, "transaction"> = {
    users: {
      async ensure(user: NewUser = {}): Promise<User> {
        /* THE ID IS SUPPLIED RATHER THAN GENERATED, because this repository was
           built FOR a user id and the row it creates has to be the row that id
           names. A `$defaultFn` UUID here would create a second user and leave
           the scope's own row still missing — and every subsequent insert would
           fail on the foreign key while a `users` row plainly existed. */
        const existing = await this.current();
        if (existing) {
          const changes = Object.fromEntries(
            Object.entries(user).filter(([, value]) => value !== undefined),
          );
          /* NOTHING SUPPLIED MEANS NOTHING WRITTEN. An update with an empty set
             is a syntax error in the builder, and it is also the common case:
             `ensure()` with no argument is "make sure the row is there". */
          if (Object.keys(changes).length === 0) return existing;
          return db.update(schema.users).set(changes)
            .where(eq(schema.users.id, userId)).returning().get();
        }
        return db.insert(schema.users).values({ ...user, id: userId }).returning().get();
      },

      async current(): Promise<User | undefined> {
        return db.select().from(schema.users).where(eq(schema.users.id, userId)).get();
      },

      async touch(at = Math.floor(Date.now() / 1000)): Promise<void> {
        // Seconds, not milliseconds: `last_seen_at` is an integer of seconds
        // everywhere, and `src/lib/jobs.ts` compares columns like it against
        // `Date.now() / 1000`.
        db.update(schema.users).set({ lastSeenAt: at })
          .where(eq(schema.users.id, userId)).run();
      },

      async endSessions(at: number): Promise<void> {
        /* `max`, not a plain set: the port says the cutoff never moves backwards. */
        db.update(schema.users)
          .set({ sessionsValidAfter: sql`max(coalesce(${schema.users.sessionsValidAfter}, 0), ${at})` })
          .where(eq(schema.users.id, userId)).run();
      },
    },

    accounts: {
      async create(account: NewAccount): Promise<Account> {
        return db.transaction(() => {
          const row = db.insert(schema.accounts).values({ ...account, userId }).returning().get();
          advanceCounters(userId, ["accounts"]);
          return row;
        });
      },

      async update(id: string, changes: Partial<NewAccount>): Promise<Account> {
        /* THE USER ID IS IN THE WHERE CLAUSE, NOT CHECKED BEFOREHAND. A read
           then a write is a race and, worse, a second predicate somebody can
           forget; `src/lib/scope.ts` § requireOwned argues the case. Throwing
           on no-row rather than returning undefined is from the same place: a
           silent no-op on another user's row looks exactly like an edit that
           did not stick. */
        const updated = db.transaction(() => {
          const row = db.update(schema.accounts).set(changes)
            .where(ownedAccount(id)).returning().get();
          if (row) advanceCounters(userId, ["accounts"]);
          return row;
        });
        if (!updated) {
          throw new Error(
            `Not found, or not yours. Scope ${userId} attempted to update account ${id}.`,
          );
        }
        return updated;
      },

      async find(id: string): Promise<Account | undefined> {
        return db.select().from(schema.accounts).where(ownedAccount(id)).get();
      },

      async list(): Promise<Account[]> {
        return db.select().from(schema.accounts)
          .where(eq(schema.accounts.userId, userId))
          .orderBy(schema.accounts.name, schema.accounts.id).all();
      },

      async remove(id: string): Promise<void> {
        /* The account's transactions and holdings go with it (cascade), so
           their counters move too. */
        db.transaction(() => {
          db.delete(schema.accounts).where(ownedAccount(id)).run();
          advanceCounters(userId, ["accounts", "transactions", "holdings"]);
        });
      },

      async upsertBySourceKey(sourceKey: string, account: NewAccount): Promise<Account> {
        /* khipu-private#146. KEYED ON `(user_id, source_key)`, NOT ON THE ID. Two users at
           the same bank have the SAME source key and must still be separate
           rows, which is why `accounts_user_source` is unique on the pair — and
           why the id cannot be computed from the source's own identifiers,
           which was the alternative.

           THE `DO UPDATE` SET IS BUILT FROM WHAT ARRIVED, so a caller that
           knows only the name cannot blank the currency. `institution` is the
           field worth naming: the rollup matches it against a period's
           `coversSources`, so a seeded row that kept "TradeRepublic" while the
           importer writes "traderepublic" silently stops matching and the
           reconstructed month double-counts the institution it thought it had
           already accounted for. */
        const changes = Object.fromEntries(
          Object.entries(account).filter(([, value]) => value !== undefined),
        );
        return db.transaction(() => {
          const written = db.insert(schema.accounts).values({ ...account, userId, sourceKey })
            .onConflictDoUpdate({
              target: [schema.accounts.userId, schema.accounts.sourceKey],
              // `set: {}` is a syntax error in the builder; re-setting the source
              // key to the value it already holds keeps the statement legal.
              set: Object.keys(changes).length ? changes : { sourceKey },
              /* ONLY WHEN SOMETHING DIFFERS, so a sync re-filing the same account
                 advances nothing (`./counters.ts` § differs). It also means an
                 unchanged row RETURNS NOTHING, hence the read below. */
              setWhere: differs(schema.accounts, changes),
            }).returning().get();
          if (written) advanceCounters(userId, ["accounts"]);
          return written ?? db.select().from(schema.accounts).where(and(
            eq(schema.accounts.userId, userId), eq(schema.accounts.sourceKey, sourceKey),
          )).get()!;
        });
      },
    },

    transactions: {
      async create(transaction: NewTransaction): Promise<Transaction> {
        requireOwnedAccount(transaction.accountId);
        return db.transaction(() => {
          const row = db.insert(schema.transactions)
            .values({ ...transaction, userId }).returning().get();
          advanceCounters(userId, ["transactions"]);
          return row;
        });
      },

      async upsert(incoming: NewTransaction): Promise<Upserted> {
        /* THE EXISTING KEY IS SNAPSHOTTED FIRST, AND THAT IS THE RECORDED TRAP
           RATHER THAN a preference. AGENTS.md § Traps → Persistence: "Upserts
           report `changes > 0` whether they inserted or updated. Snapshot the
           existing keys first if you want to count new rows honestly."
           `better-sqlite3` reports one change either way, and SQLite has no
           `xmax` — so there is no expression that can be added to the
           statement to make it tell the truth. The Postgres adapter answers the
           same question in one statement because it does have one; the two
           implementations of `inserted` diverging like this is the port doing
           its job rather than the port leaking.

           A READ-THEN-WRITE RACE IS NOT A CONCERN HERE and it is worth saying
           why, because it would be one anywhere else. The importer is the only
           caller, it runs inside the single long-lived process `src/lib/jobs.ts`
           depends on, and `replicas: 1` is a correctness constraint ADR-0004
           states and dates. The `inserted` FLAG can be stale under a second
           writer; the ROW cannot, because the unique index is what enforces
           idempotency and it is doing that in the statement below. */
        requireOwnedAccount(incoming.accountId);

        return db.transaction(() => {
          const before = db.select()
            .from(schema.transactions)
            .where(and(
              eq(schema.transactions.accountId, incoming.accountId),
              eq(schema.transactions.externalId, incoming.externalId),
            )).get();

          const set = transactionConflictSet(incoming);
          const written = db.insert(schema.transactions)
            .values({ ...incoming, userId })
            .onConflictDoUpdate({
              target: [schema.transactions.accountId, schema.transactions.externalId],
              set,
              /* ONLY WHEN SOMETHING DIFFERS: a re-import of a row exactly as
                 stored writes nothing and advances nothing, and the row is the
                 one read above (`./counters.ts` § differs). */
              setWhere: differs(schema.transactions, set),
            })
            .returning().get();
          if (written) advanceCounters(userId, ["transactions"]);

          return { transaction: written ?? before!, inserted: before === undefined };
        });
      },

      async find(id: number): Promise<Transaction | undefined> {
        return db.select().from(schema.transactions).where(and(
          eq(schema.transactions.userId, userId),
          eq(schema.transactions.id, id),
        )).get();
      },

      async list(filter: { accountId?: string; limit?: number } = {}): Promise<Transaction[]> {
        const where = filter.accountId
          ? and(
            eq(schema.transactions.userId, userId),
            eq(schema.transactions.accountId, filter.accountId),
          )
          : eq(schema.transactions.userId, userId);

        const query = db.select().from(schema.transactions).where(where)
          // `id` breaks the tie: `date` is a day, and a day holds many rows.
          .orderBy(desc(schema.transactions.date), desc(schema.transactions.id));

        return filter.limit === undefined ? query.all() : query.limit(filter.limit).all();
      },

      async remove(id: number): Promise<void> {
        /* khipu-private#148. THE SAME SHAPE AS `accounts.remove` ABOVE: resolves whether or
           not a row was there, because a delete's absent-row case is not an
           error — a double click or a stale tab calling it twice must not
           throw on the second try. Which rows may be deleted at all — manual
           only — is `src/app/transactions/actions.ts`'s decision, checked
           against `find`'s own `isManual` before this is ever called; the port
           does not enforce it. */
        db.transaction(() => {
          db.delete(schema.transactions).where(and(
            eq(schema.transactions.userId, userId),
            eq(schema.transactions.id, id),
          )).run();
          advanceCounters(userId, ["transactions"]);
        });
      },

      async enrich(id: number, facts: {
        securityId: string; quantity: number; pricePerShare: number;
      }): Promise<void> {
        /* khipu-private#146. THREE COLUMNS, AND DELIBERATELY NOT THE AMOUNT. The bank is
           authoritative for what left the account and the exchange's export
           only for what it bought; rewriting the amount here would let a
           rounding difference in the export silently restate a real debit.

           THESE ARE EXACTLY THE THREE `IMPORTER_OWNS` REFUSES TO TOUCH, which
           is the same decision from the other side: a re-import of the bank
           statement must not clear them.

           OWNERSHIP IN THE WHERE CLAUSE AND A THROW ON NO-ROW, because the
           reconciler hands over an id it read from a candidate list — a silent
           no-op would look exactly like a trade that reconciled. */
        const updated = db.transaction(() => {
          const row = db.update(schema.transactions).set(facts).where(and(
            eq(schema.transactions.userId, userId),
            eq(schema.transactions.id, id),
          )).returning({ id: schema.transactions.id }).get();
          if (row) advanceCounters(userId, ["transactions"]);
          return row;
        });
        if (!updated) {
          throw new Error(
            `Not found, or not yours. Scope ${userId} attempted to enrich transaction ${id}.`,
          );
        }
      },

      async reclassify(id: number, patch: {
        isInternal?: boolean; internalReason?: InternalReason | null;
        categoryId?: string | null;
        transferPeerAccountId?: string | null; ruleId?: number | null;
        /* wip/147-ai-goals: see the type in `src/domain/transactions.ts`. */
        manualCategory?: boolean;
      }): Promise<void> {
        /* khipu-private#146. THE PEER ACCOUNT IS CHECKED AND NOT MERELY BOUND, which is the
           one thing this method has that `enrich` does not need.
           `transfer_peer_account_id` is a foreign key to `accounts.id`, so it
           says the account EXISTS and nothing about whose it is — exactly the
           gap `requireOwnedAccount` above exists for, and the one that let a
           scope write a transaction into another user's account on BOTH
           adapters until a review found it. A peer id from outside this scope
           would put a pointer to a stranger's account on the reader's row, and
           every report that follows the peer reads across the boundary from
           then on.

           `null` IS ALLOWED AND IS NOT CHECKED, because clearing the peer is
           what un-netting a pair does and there is nothing to own. */
        if (patch.transferPeerAccountId) requireOwnedAccount(patch.transferPeerAccountId);

        const changes = Object.fromEntries(
          Object.entries(patch).filter(([, value]) => value !== undefined),
        );

        /* A ROW THAT STOPS BEING INTERNAL STOPS HAVING AN AUTHOR FOR IT, unless the
           caller names one. `internal_reason = 'manual'` on a row that is not
           internal would go on shielding a flag that is gone. */
        if (patch.isInternal === false && patch.internalReason === undefined) {
          changes.internalReason = null;
        }
        /* NOTHING SUPPLIED MEANS NOTHING WRITTEN, and here that has to be a
           real no-op rather than a no-op-shaped write: `set: {}` is a syntax
           error in the builder, and this is an UPDATE, so there is no row to
           bring into existence. The ownership check above has already run,
           which is the part a caller passing an empty patch still deserves. */
        if (!Object.keys(changes).length) return;

        const updated = db.transaction(() => {
          const row = db.update(schema.transactions).set(changes).where(and(
            eq(schema.transactions.userId, userId),
            eq(schema.transactions.id, id),
          )).returning({ id: schema.transactions.id }).get();
          if (row) advanceCounters(userId, ["transactions"]);
          return row;
        });
        if (!updated) {
          throw new Error(
            `Not found, or not yours. Scope ${userId} attempted to reclassify transaction ${id}.`,
          );
        }
      },

      /* --- khipu-private#145 --- */
      async recategorise(fromIds: string[], intoId: string | null): Promise<void> {
        if (!fromIds.length) return;
        db.transaction(() => {
          db.update(schema.transactions).set({ categoryId: intoId }).where(and(
            eq(schema.transactions.userId, userId),
            inArray(schema.transactions.categoryId, fromIds),
          )).run();
          advanceCounters(userId, ["transactions"]);
        });
      },

      async applyCategories(
        changes: ReadonlyArray<{ id: number; categoryId: string | null; ruleId: number | null }>,
      ): Promise<void> {
        if (!changes.length) return;
        /* ONE STATEMENT PER ROW INSIDE ONE `db.transaction`, WHICH ON THIS
           ADAPTER IS GENUINELY ATOMIC. `better-sqlite3` takes a synchronous
           callback and every statement in it is synchronous, so nothing can
           interleave. The port's `transaction()` has a callback that awaits, so
           it is atomic only because `./serialise.ts` (khipu-private#175) holds the
           connection exclusively and makes every other store's calls wait.
           A half-applied sweep leaves rows filed by a rule that no longer
           covers them, and nothing on any screen distinguishes that from a
           rule that never fired.

           THE USER ID IS IN EVERY WHERE CLAUSE, which the loop this replaced did
           not have: `src/lib/rules.ts` § reapplyRules updated on
           `eq(transactions.id, t.id)` alone. It was safe in practice, because
           the ids came from a user-scoped read a few lines above — and that is
           an argument about the caller rather than a predicate. It is the exact
           shape of the port defect this epic already found once, recorded in
           `requireOwnedAccount` above: "a caller handing over another user's
           account id gets a successful insert… and both adapters were equally
           wrong, which is precisely the class of defect a parity suite cannot
           see." */
        db.transaction((tx) => {
          for (const change of changes) {
            tx.update(schema.transactions)
              .set({ categoryId: change.categoryId, ruleId: change.ruleId })
              .where(and(
                eq(schema.transactions.userId, userId),
                eq(schema.transactions.id, change.id),
              )).run();
          }
          advanceCounters(userId, ["transactions"]);
        });
      },
      /* --- end khipu-private#145 --- */

      /* --- wip/147-subs: the three subscription-attach writes ------------ */
      async attachToSubscription(subscriptionId: number, transactionIds: number[]): Promise<void> {
        if (!transactionIds.length) return;
        db.transaction(() => {
          db.update(schema.transactions)
            .set({ subscriptionId })
            .where(and(
              eq(schema.transactions.userId, userId),
              inArray(schema.transactions.id, transactionIds),
              // A locked row is a decision a human already made, including a
              // decision that it belongs nowhere. A bulk re-attach that ignored
              // the lock would make every manual correction temporary until the
              // next detection run reversed it.
              eq(schema.transactions.subscriptionLocked, false),
            )).run();
          advanceCounters(userId, ["transactions"]);
        });
      },

      async pinToSubscription(transactionId: number, subscriptionId: number | null): Promise<void> {
        // ALWAYS LOCKS, EVEN WHEN DETACHING. `null` is a reader saying "not
        // this one", which the automatic matcher must respect exactly as much
        // as an attachment.
        db.transaction(() => {
          db.update(schema.transactions)
            .set({ subscriptionId, subscriptionLocked: true })
            .where(and(
              eq(schema.transactions.userId, userId),
              eq(schema.transactions.id, transactionId),
            )).run();
          advanceCounters(userId, ["transactions"]);
        });
      },

      async releaseSubscription(subscriptionId: number): Promise<void> {
        // Called before the subscription row is deleted, so the transactions
        // survive as ordinary bank history rather than staying locked against
        // a tracker that no longer exists — `ON DELETE SET NULL` clears the id
        // on its own but cannot clear the lock.
        db.transaction(() => {
          db.update(schema.transactions)
            .set({ subscriptionId: null, subscriptionLocked: false })
            .where(and(
              eq(schema.transactions.userId, userId),
              eq(schema.transactions.subscriptionId, subscriptionId),
            )).run();
          advanceCounters(userId, ["transactions"]);
        });
      },
      /* --- end wip/147-subs ------------------------------------------------ */
    },

    categories: {
      async create(category: NewCategory): Promise<Category> {
        return db.insert(schema.categories).values({ ...category, userId }).returning().get();
      },

      async update(id: string, changes: Partial<NewCategory>): Promise<Category> {
        // Ownership in the WHERE clause and a throw on no-row, for the reason
        // `accounts.update` above gives in full.
        const updated = db.update(schema.categories).set(changes)
          .where(ownedCategory(id)).returning().get();
        if (!updated) {
          throw new Error(
            `Not found, or not yours. Scope ${userId} attempted to update category ${id}.`,
          );
        }
        return updated;
      },

      async find(id: string): Promise<Category | undefined> {
        return db.select().from(schema.categories).where(ownedCategory(id)).get();
      },

      /* --- khipu-private#145 --- The four bulk writes a delete, a merge and a reorder are
         made of. `src/domain/categories.ts` carries the argument for why they
         take an array and why, unlike `update` above, they do not throw on a row
         that has since gone. An empty list is a no-op rather than a statement:
         `inArray` over nothing is not a predicate any dialect will accept, and
         "move no categories" is a reachable call from a preview whose set turned
         out to be empty. --- */
      async setBucket(ids: string[], bucket: string): Promise<void> {
        if (!ids.length) return;
        db.update(schema.categories).set({ bucket }).where(and(
          eq(schema.categories.userId, userId),
          inArray(schema.categories.id, ids),
        )).run();
      },

      async reparent(ids: string[], parentId: string | null, bucket: string): Promise<void> {
        if (!ids.length) return;
        // The parent and the bucket in ONE statement, which is the point: a
        // child's row carries a copy of its parent's bucket and the rollup reads
        // the copy, so a re-parent that landed without it would leave one area
        // of spending split across two buckets with nothing on screen saying so.
        db.update(schema.categories).set({ parentId, bucket }).where(and(
          eq(schema.categories.userId, userId),
          inArray(schema.categories.id, ids),
        )).run();
      },

      async remove(ids: string[]): Promise<void> {
        if (!ids.length) return;
        db.delete(schema.categories).where(and(
          eq(schema.categories.userId, userId),
          inArray(schema.categories.id, ids),
        )).run();
      },

      async reorder(orderedIds: string[]): Promise<void> {
        if (!orderedIds.length) return;
        /* ONE STATEMENT PER ROW, INSIDE ONE TRANSACTION. Here a statement is a
           function call rather than a round trip, so the loop costs almost
           nothing — the transaction is for the fsync and for the property that
           matters: a half-applied drag leaves two categories at one position and
           one at none.

           `db.transaction` AND NOT THE `transaction()` METHOD BELOW, because
           `better-sqlite3` takes a SYNCHRONOUS callback here and every statement
           in it is synchronous. That needs no lock at all, where the
           port's `transaction()` has an async callback and relies on the
           exclusive connection in `./serialise.ts` (khipu-private#175). */
        db.transaction((tx) => {
          orderedIds.forEach((id, index) => {
            tx.update(schema.categories).set({ sortOrder: index + 1 })
              .where(and(eq(schema.categories.userId, userId), eq(schema.categories.id, id)))
              .run();
          });
        });
      },
      /* --- end khipu-private#145 --- */
    },

    periods: {
      async create(period: NewPeriod, lines: NewPeriodLine[] = []): Promise<StoredPeriod> {
        /* ONE TRANSACTION, BECAUSE A HEADER WITHOUT ITS LINES IS INVISIBLE
           RATHER THAN MERELY INCOMPLETE. The rollup skips a period with no
           lines, so a caller that landed the first write and lost the second
           has produced a month that exists in the table and nowhere on screen.
           `./index.ts`'s sibling on Postgres does the same thing with the
           client it already holds. */
        return db.transaction((tx) => {
          const stored = tx.insert(schema.periods)
            .values({ ...period, userId }).returning().get();
          if (lines.length) {
            tx.insert(schema.periodLines)
              .values(lines.map((line) => ({ ...line, userId, periodId: stored.id })))
              .run();
          }
          return stored;
        });
      },

      async upsert(period: NewPeriod, lines: NewPeriodLine[] = []): Promise<StoredPeriod> {
        /* MIRRORS `create` ABOVE, WITH AN `onConflictDoUpdate` REPLACING THE
           PLAIN INSERT ON BOTH TABLES. khipu-private#149. `scripts/seed.ts` wrote exactly
           this pair of statements by hand, over `scope.db`, before this method
           existed — `../../domain/periods.ts` carries the argument for which
           columns are deliberately excluded from each SET list. */
        return db.transaction((tx) => {
          const stored = tx.insert(schema.periods)
            .values({ ...period, userId })
            .onConflictDoUpdate({
              target: [schema.periods.userId, schema.periods.key],
              set: {
                label: period.label,
                shortLabel: period.shortLabel ?? null,
                coverage: period.coverage ?? "full",
                coverageNote: period.coverageNote ?? null,
                note: period.note ?? null,
                netIncome: period.netIncome,
                isDerived: period.isDerived ?? false,
              },
            })
            .returning().get();

          for (const line of lines) {
            tx.insert(schema.periodLines)
              .values({ ...line, userId, periodId: stored.id })
              .onConflictDoUpdate({
                target: [schema.periodLines.periodId, schema.periodLines.category],
                /* `note` IS ABSENT FROM THIS SET, deliberately: the legacy export
                   this feeds carries no per-line note, and restating it on every
                   re-seed would blank one added by hand between two runs. */
                set: { bucket: line.bucket, amount: line.amount },
              }).run();
          }
          return stored;
        });
      },

      async list(): Promise<StoredPeriod[]> {
        return db.select().from(schema.periods)
          .where(eq(schema.periods.userId, userId))
          .orderBy(asc(schema.periods.key), asc(schema.periods.id)).all();
      },

      async lines(): Promise<StoredPeriodLine[]> {
        /* EVERY LINE OF EVERY PERIOD IN ONE READ, which is what the rollup wants
           — it holds all the periods already and folds the lines onto them in
           memory. One query rather than fifty-seven. */
        return db.select().from(schema.periodLines)
          .where(eq(schema.periodLines.userId, userId))
          .orderBy(asc(schema.periodLines.id)).all();
      },
    },

    meta: {
      /* THE ROW, UNPARSED, AND `undefined` WHEN THERE IS NONE. Both halves are
         `src/domain/meta.ts`'s decision rather than this adapter's: the JSON
         columns stay strings so a blob corrupted by hand fails in
         `src/lib/profile.ts`, which falls back to defaults, instead of inside
         storage, where the only available answer is to throw; and an absent row
         is reported absent so that "never opened Settings" stays
         distinguishable from "saved, at every default". */
      async read(): Promise<StoredMeta | undefined> {
        return db.select().from(schema.meta)
          .where(eq(schema.meta.userId, userId)).get();
      },

      async save(patch: MetaPatch): Promise<StoredMeta> {
      /* AN UPSERT WHOSE `DO UPDATE` SETS ONLY WHAT ARRIVED, which is the whole
         of why this is not two statements or a spread of the patch. A patch
         naming three columns must not clear the other eight — the residence a
         reader entered once would vanish on the next save with nothing on
         screen reporting it. `undefined` is dropped and `null` is kept, because
         the settings form genuinely clears a field by sending null and the two
         cannot be collapsed. */
        const changes = Object.fromEntries(
          Object.entries(patch).filter(([, value]) => value !== undefined),
        );

        return db.transaction(() => {
          const row = db.insert(schema.meta).values({ ...changes, userId })
            .onConflictDoUpdate({
              target: schema.meta.userId,
              /* NOTHING SUPPLIED STILL HAS TO WRITE SOMETHING. `set: {}` is a
                 syntax error in the builder, and `save({})` is a reachable call:
                 a form posted with no changes. Re-setting the primary key to the
                 value it already holds is the no-op that keeps the statement
                 legal and the `returning()` honest. */
              set: Object.keys(changes).length ? changes : { userId },
            })
            .returning().get();
          // The reporting currency lives here.
          advanceCounters(userId, ["settings"]);
          return row;
        });
      },
    },

    splits: {
      async replace(transactionId: number, splits: NewSplit[]): Promise<void> {
        /* THE PARENT IS CHECKED FIRST, AND THE CHECK IS THE FETCH. A split
           against somebody else's transaction must be indistinguishable from one
           against a transaction that does not exist — `src/lib/scope.ts` §
           requireOwned. The rules ABOVE this (at least two parts, none zero, all
           the same direction, summing to the parent) live in
           `src/db/allocations.ts`, because they are identical on both adapters
           and writing them twice is how two adapters start disagreeing about
           what a valid split is. */
        const parent = db.select({ id: schema.transactions.id })
          .from(schema.transactions)
          .where(and(
            eq(schema.transactions.userId, userId),
            eq(schema.transactions.id, transactionId),
          )).get();
        if (!parent) {
          throw new Error(
            `Not found, or not yours. Scope ${userId} attempted to split `
            + `transaction ${transactionId}.`,
          );
        }

        db.transaction((tx) => {
          tx.delete(schema.transactionSplits).where(and(
            eq(schema.transactionSplits.userId, userId),
            eq(schema.transactionSplits.transactionId, transactionId),
          )).run();

          for (const split of splits) {
            tx.insert(schema.transactionSplits).values({
              userId,
              transactionId,
              categoryId: split.categoryId,
              amount: split.amount,
              note: split.note ?? null,
            }).run();
          }

          /* THE PARENT'S OWN CATEGORY STOPS MEANING ANYTHING ONCE IT IS SPLIT —
             the allocations carry it. Left in place it would be a second answer
             to the same question, and the transactions list would show a category
             the totals no longer use. Clearing an EMPTY replace is deliberately
             not the inverse: nothing recorded what the category was, so restoring
             a plausible one is how a figure moves without being asked. */
          if (splits.length) {
            tx.update(schema.transactions).set({ categoryId: null })
              .where(and(
                eq(schema.transactions.userId, userId),
                eq(schema.transactions.id, transactionId),
              )).run();
            advanceCounters(userId, ["transactions"]);
          }
        });
      },

      async list(transactionId: number): Promise<TransactionSplit[]> {
        return db.select().from(schema.transactionSplits).where(and(
          eq(schema.transactionSplits.userId, userId),
          eq(schema.transactionSplits.transactionId, transactionId),
        )).orderBy(asc(schema.transactionSplits.id)).all();
      },

      /* --- khipu-private#145 --- */
      async recategorise(fromIds: string[], intoId: string | null): Promise<void> {
        if (!fromIds.length) return;
        db.update(schema.transactionSplits).set({ categoryId: intoId }).where(and(
          eq(schema.transactionSplits.userId, userId),
          inArray(schema.transactionSplits.categoryId, fromIds),
        )).run();
      },
      /* --- end khipu-private#145 --- */

      /* -- khipu-private#144: one part by its own id. `src/domain/splits.ts` says why. -- */
      async find(id: number): Promise<TransactionSplit | undefined> {
        return db.select().from(schema.transactionSplits).where(and(
          eq(schema.transactionSplits.userId, userId),
          eq(schema.transactionSplits.id, id),
        )).get();
      },
    },

    /* -- khipu-private#144: property, and the debt against it ----------------------- */

    properties: {
      async create(property: NewProperty): Promise<Property> {
        return db.insert(schema.properties).values({ ...property, userId })
          .returning().get();
      },

      async find(id: number): Promise<Property | undefined> {
        return db.select().from(schema.properties).where(ownedProperty(id)).get();
      },

      async update(id: number, changes: Partial<NewProperty>): Promise<Property> {
        /* A PATCH NAMING NOTHING IS A READ, AND IT HAS TO BE. `set: {}` is a
           builder error rather than a no-op, and `update(id, {})` is reachable:
           the property form posts every field it knows and sends back what it
           was given. Reading the row keeps the return honest — the caller gets
           what is stored, which is what it would have got had the patch named a
           column and changed nothing. */
        const patch = supplied(changes);
        return updated(
          Object.keys(patch).length
            ? db.update(schema.properties).set(patch)
              .where(ownedProperty(id)).returning().get()
            : db.select().from(schema.properties).where(ownedProperty(id)).get(),
          "property", id,
        );
      },

      async remove(id: number): Promise<void> {
        /* THE CASCADE IS THE SCHEMA'S AND THE ASYMMETRY IS DELIBERATE. Costs,
           instalments, valuations and dismissals reference `properties.id` with
           `ON DELETE CASCADE`; `loans.property_id` is `ON DELETE SET NULL`, so
           a loan is DETACHED and survives. `src/db/schema.ts` argues it:
           borrowed money is a real obligation whether or not the thing it
           bought is still recorded, and the alternative quietly removes debt
           from net worth. */
        db.delete(schema.properties).where(ownedProperty(id)).run();
      },

      async list(): Promise<Property[]> {
        return db.select().from(schema.properties)
          .where(eq(schema.properties.userId, userId))
          .orderBy(asc(schema.properties.id)).all();
      },

      async addCost(cost: NewPropertyCost): Promise<PropertyCost> {
        return db.insert(schema.propertyCosts).values({ ...cost, userId })
          .returning().get();
      },

      async findCost(id: number): Promise<PropertyCost | undefined> {
        return db.select().from(schema.propertyCosts).where(ownedPropertyCost(id)).get();
      },

      async updateCost(
        id: number, changes: Partial<NewPropertyCost>,
      ): Promise<PropertyCost> {
        const patch = supplied(changes);
        return updated(
          Object.keys(patch).length
            ? db.update(schema.propertyCosts).set(patch)
              .where(ownedPropertyCost(id)).returning().get()
            : db.select().from(schema.propertyCosts).where(ownedPropertyCost(id)).get(),
          "cost", id,
        );
      },

      async removeCost(id: number): Promise<void> {
        db.delete(schema.propertyCosts).where(ownedPropertyCost(id)).run();
      },

      async costs(): Promise<PropertyCost[]> {
        return db.select().from(schema.propertyCosts)
          .where(eq(schema.propertyCosts.userId, userId))
          .orderBy(asc(schema.propertyCosts.id)).all();
      },

      async addInstalments(
        instalments: NewPropertyInstalment[],
      ): Promise<PropertyInstalment[]> {
        /* AN EMPTY LIST WRITES NOTHING RATHER THAN FAILING. `values([])` is a
           builder error, and the caller that can reach it is
           `acceptInstalmentSeries` — which is handed a detected run and would
           rather write nothing than throw at a reader who clicked accept on a
           proposal that has since gone. */
        if (!instalments.length) return [];
        return db.insert(schema.propertyInstalments)
          .values(instalments.map((instalment) => ({ ...instalment, userId })))
          .returning().all();
      },

      async findInstalment(id: number): Promise<PropertyInstalment | undefined> {
        return db.select().from(schema.propertyInstalments)
          .where(ownedInstalment(id)).get();
      },

      async updateInstalment(
        id: number, changes: Partial<NewPropertyInstalment>,
      ): Promise<PropertyInstalment> {
        const patch = supplied(changes);
        return updated(
          Object.keys(patch).length
            ? db.update(schema.propertyInstalments).set(patch)
              .where(ownedInstalment(id)).returning().get()
            : db.select().from(schema.propertyInstalments)
              .where(ownedInstalment(id)).get(),
          "instalment", id,
        );
      },

      async removeInstalment(id: number): Promise<void> {
        db.delete(schema.propertyInstalments).where(ownedInstalment(id)).run();
      },

      async instalments(): Promise<PropertyInstalment[]> {
        return db.select().from(schema.propertyInstalments)
          .where(eq(schema.propertyInstalments.userId, userId))
          .orderBy(asc(schema.propertyInstalments.id)).all();
      },

      async addValuation(valuation: NewPropertyValuation): Promise<PropertyValuation> {
        /* `use_for_net_worth` IS NOT SETTABLE HERE AND THE SCHEMA DEFAULT IS
           WHAT LANDS. Recording an estimate and believing it are two actions —
           `carryAt` below is the second — because "at most one per property" is
           an invariant across rows that an insert cannot hold. */
        return db.insert(schema.propertyValuations).values({ ...valuation, userId })
          .returning().get();
      },

      async findValuation(id: number): Promise<PropertyValuation | undefined> {
        return db.select().from(schema.propertyValuations).where(ownedValuation(id)).get();
      },

      async removeValuation(id: number): Promise<void> {
        db.delete(schema.propertyValuations).where(ownedValuation(id)).run();
      },

      async valuations(): Promise<PropertyValuation[]> {
        return db.select().from(schema.propertyValuations)
          .where(eq(schema.propertyValuations.userId, userId))
          .orderBy(asc(schema.propertyValuations.id)).all();
      },

      async carryAt(propertyId: number, valuationId: number | null): Promise<void> {
        /* ONE STATEMENT OVER EVERY VALUATION OF THE PROPERTY, which is the
           whole reason this is not an `update` on a valuation row. "At most one
           marked per property" is an invariant across rows, and the shape this
           replaced held it with a loop: read them all, compare, write the ones
           that differ. Between two of those writes the property is carried at
           two figures, and `listProperties` takes the FIRST marked row it finds
           — so a crash mid-loop leaves net worth reading an estimate nobody
           chose, with nothing on screen saying so.

           THE FLAG IS AN EXPRESSION, NOT A LITERAL. `use_for_net_worth =
           (id = ?)` sets every row in one pass. `eq(...)` renders to exactly
           that; `false` is the `null` case, because `id = NULL` is NULL in both
           dialects and the column is NOT NULL — so the obvious spelling of
           "clear them all" would be a constraint violation rather than a
           clear. */
        db.update(schema.propertyValuations)
          .set({
            useForNetWorth: valuationId === null
              ? false
              : eq(schema.propertyValuations.id, valuationId),
          })
          .where(and(
            eq(schema.propertyValuations.userId, userId),
            eq(schema.propertyValuations.propertyId, propertyId),
          )).run();
      },

      async dismissals(propertyId: number): Promise<string[]> {
        const rows = db
          .select({ key: schema.propertyProposalDismissals.proposalKey })
          .from(schema.propertyProposalDismissals)
          .where(and(
            eq(schema.propertyProposalDismissals.userId, userId),
            eq(schema.propertyProposalDismissals.propertyId, propertyId),
          ))
          /* ORDERED, THOUGH THE CALLER BUILDS A `Set` FROM IT. The other caller
             does not: `dismissedProposals` filters these keys for the `series:`
             prefix and returns them as a list, so the order reaches a screen.
             `proposal_key` is part of the primary key and therefore NOT NULL,
             so the two dialects cannot disagree about where a null sorts. */
          .orderBy(asc(schema.propertyProposalDismissals.proposalKey)).all();
        return rows.map((row) => row.key);
      },

      async dismiss(propertyId: number, key: string): Promise<void> {
        db.insert(schema.propertyProposalDismissals)
          .values({ userId, propertyId, proposalKey: key })
          // Dismissing twice is not an error: two clicks on a slow screen is a
          // thing that happens, and the second one means what the first meant.
          .onConflictDoNothing().run();
      },

      async restore(propertyId: number, key: string): Promise<void> {
        db.delete(schema.propertyProposalDismissals).where(and(
          eq(schema.propertyProposalDismissals.userId, userId),
          eq(schema.propertyProposalDismissals.propertyId, propertyId),
          eq(schema.propertyProposalDismissals.proposalKey, key),
        )).run();
      },
    },

    loans: {
      async create(loan: NewLoan): Promise<Loan> {
        return db.insert(schema.loans).values({ ...loan, userId }).returning().get();
      },

      async find(id: number): Promise<Loan | undefined> {
        return db.select().from(schema.loans).where(ownedLoan(id)).get();
      },

      async update(id: number, changes: Partial<NewLoan>): Promise<Loan> {
        const patch = supplied(changes);
        return updated(
          Object.keys(patch).length
            ? db.update(schema.loans).set(patch).where(ownedLoan(id)).returning().get()
            : db.select().from(schema.loans).where(ownedLoan(id)).get(),
          "loan", id,
        );
      },

      async remove(id: number): Promise<void> {
        // The events go with it: `loan_events.loan_id` is `ON DELETE CASCADE`.
        db.delete(schema.loans).where(ownedLoan(id)).run();
      },

      async list(): Promise<Loan[]> {
        /* CLOSED LOANS INCLUDED, AND THE CALLER FILTERS. A repaid mortgage is
           history — it explains what the property cost to finance — so it is
           kept rather than deleted, and only the debt figure excludes it.
           Filtering here would make the record unreachable. */
        return db.select().from(schema.loans)
          .where(eq(schema.loans.userId, userId))
          .orderBy(asc(schema.loans.id)).all();
      },

      async addEvent(event: NewLoanEvent): Promise<LoanEvent> {
        return db.insert(schema.loanEvents).values({ ...event, userId })
          .returning().get();
      },

      async findEvent(id: number): Promise<LoanEvent | undefined> {
        return db.select().from(schema.loanEvents).where(ownedLoanEvent(id)).get();
      },

      async removeEvent(id: number): Promise<void> {
        db.delete(schema.loanEvents).where(ownedLoanEvent(id)).run();
      },

      async events(): Promise<LoanEvent[]> {
        return db.select().from(schema.loanEvents)
          .where(eq(schema.loanEvents.userId, userId))
          .orderBy(asc(schema.loanEvents.id)).all();
      },
    },

    /* ------------------------------------------------------------------ */

    reports,

    /* ==================== khipu-private#146 — IMPORT AND PRICES ====================== */

    /* ONE SPREAD RATHER THAN SEVEN BLOCKS. `./sources.ts` holds them, so this
       file keeps its shape while three branches land in the same week. */
    ...sourceRepositories(userId),

    /* --- #79 --- the Aggregator's application, Consents and consent states. */
    aggregator: aggregatorRepository(userId),
    /* --- end #79 --- */

    /* --- wip/147-jobs --- */
    jobs: jobRepository(userId),
    /* --- end wip/147-jobs --- */

    /* =======================================================================
       khipu-private#145: EQUITY, RULES AND BUDGETS.

       EVERY `where` CARRIES `userId`, INCLUDING ON A `remove`, AND THAT IS THE
       WHOLE OF WHY THE OWNERSHIP CHECKS IN `src/lib/equity-records.ts` COULD
       MOVE DOWN HERE. Its header states the rule — "OWNERSHIP IS CHECKED BY THE
       QUERY THAT FETCHES, never by a separate lookup" — because an id arriving
       from a form is a handle to any row in the table until something checks it.
       A foreign key says the parent row EXISTS and nothing about whose it is.
       `docs/concepts/multi-tenancy.md` is the long version and `isolation.test.ts` is the gate.
    ======================================================================= */
    employers: {
      async create(employer: NewEmployer): Promise<StoredEmployer> {
        return db.insert(schema.employers).values({ ...employer, userId }).returning().get();
      },

      async update(id: number, changes: EmployerPatch): Promise<StoredEmployer> {
        const set = defined(changes);
        const owned = and(eq(schema.employers.userId, userId), eq(schema.employers.id, id));
        /* AN EMPTY PATCH IS A READ, NOT AN ERROR. `set: {}` is a syntax error in
           the builder and an empty patch is reachable — `updateEmployer` filters
           its own input and the form can post nothing — so the honest answer is
           the row as it stands, still refusing if it is not this scope's. */
        const row = Object.keys(set).length
          ? db.update(schema.employers).set(set).where(owned).returning().get()
          : db.select().from(schema.employers).where(owned).get();
        if (!row) throw new Error("No such employer.");
        return row;
      },

      async find(id: number): Promise<StoredEmployer | undefined> {
        return db.select().from(schema.employers).where(and(
          eq(schema.employers.userId, userId), eq(schema.employers.id, id),
        )).get();
      },

      async findByName(name: string): Promise<StoredEmployer | undefined> {
        /* MATCHED ON THE NAME AS GIVEN, AND THE CALLER HAS ALREADY TRIMMED IT.
           `employers_name` is unique on `(user_id, name)`, so this is an index
           lookup — and trimming here would make the repository match on
           something other than what a later `create` would store, which is the
           same argument `src/domain/categories.ts` makes about the slug. */
        return db.select().from(schema.employers).where(and(
          eq(schema.employers.userId, userId), eq(schema.employers.name, name),
        )).get();
      },

      async remove(id: number): Promise<void> {
        /* THE CASCADE IS DECLARED ON THE FOREIGN KEY and the connection turns
           `foreign_keys` on, so the grants go with it without a second statement
           to forget. What the reader is told about it is `employerRemoval`'s
           job, asked before this is called rather than reported after. */
        db.delete(schema.employers).where(and(
          eq(schema.employers.userId, userId), eq(schema.employers.id, id),
        )).run();
      },
    },

    grants: {
      async create(grant: NewGrant): Promise<StoredGrant> {
        return db.insert(schema.grants).values({ ...grant, userId }).returning().get();
      },

      async update(id: number, changes: GrantPatch): Promise<StoredGrant> {
        const set = defined(changes);
        const owned = and(eq(schema.grants.userId, userId), eq(schema.grants.id, id));
        const row = Object.keys(set).length
          ? db.update(schema.grants).set(set).where(owned).returning().get()
          : db.select().from(schema.grants).where(owned).get();
        if (!row) throw new Error("No such grant.");
        return row;
      },

      async find(id: number): Promise<StoredGrant | undefined> {
        return db.select().from(schema.grants).where(and(
          eq(schema.grants.userId, userId), eq(schema.grants.id, id),
        )).get();
      },

      async remove(id: number): Promise<void> {
        db.delete(schema.grants).where(and(
          eq(schema.grants.userId, userId), eq(schema.grants.id, id),
        )).run();
      },
    },

    liquidations: {
      async create(liquidation: NewLiquidation): Promise<StoredLiquidation> {
        return db.insert(schema.liquidations).values({ ...liquidation, userId }).returning().get();
      },

      async find(id: number): Promise<StoredLiquidation | undefined> {
        return db.select().from(schema.liquidations).where(and(
          eq(schema.liquidations.userId, userId), eq(schema.liquidations.id, id),
        )).get();
      },

      async findByTransaction(transactionId: number): Promise<StoredLiquidation | undefined> {
        /* ONE TRANSACTION, ONE LIQUIDATION, and there is no unique index to lean
           on — the column is nullable and most rows have no transaction at all.
           `liquidations_transaction` is a plain index on
           `(user_id, transaction_id)`, so this is a lookup; a second row would
           be the state the caller is checking for, and either of them makes the
           answer "taken". Two payouts pointing at one deposit would make
           `transaction_allocations` pick whichever grant sorted first and count
           the money once against the wrong one, silently. */
        return db.select().from(schema.liquidations).where(and(
          eq(schema.liquidations.userId, userId),
          eq(schema.liquidations.transactionId, transactionId),
        )).get();
      },

      async list(): Promise<StoredLiquidation[]> {
        /* EVERY PAYOUT IN ONE READ, ordered so the two adapters agree.
           `coalesce` rather than a bare `received_on` because it is null for a
           payout that has not arrived, and AGENTS.md records that NULLs sort
           FIRST on SQLite and LAST on Postgres — so a bare-column ordering
           returns the same rows in a different sequence and `listGrants` attaches
           them to its grants in a different order. The statement this replaces
           ordered on the bare column, which was invisible on one adapter. */
        return db.select().from(schema.liquidations)
          .where(eq(schema.liquidations.userId, userId))
          .orderBy(
            asc(sql`coalesce(${schema.liquidations.receivedOn}, '')`),
            asc(schema.liquidations.id),
          ).all();
      },

      async remove(id: number): Promise<void> {
        /* THE CLAIM RELEASES ITSELF. It is derived in `transaction_allocations`
           from this row, so the deposit goes back into ordinary spending with no
           second write to forget — the property claim's founding argument,
           inherited. */
        db.delete(schema.liquidations).where(and(
          eq(schema.liquidations.userId, userId), eq(schema.liquidations.id, id),
        )).run();
      },
    },

    tranches: {
      async create(tranche: NewTranche): Promise<StoredTranche> {
        return db.insert(schema.tranches).values({ ...tranche, userId }).returning().get();
      },

      async find(id: number): Promise<StoredTranche | undefined> {
        return db.select().from(schema.tranches).where(and(
          eq(schema.tranches.userId, userId), eq(schema.tranches.id, id),
        )).get();
      },

      async list(grantId?: number): Promise<StoredTranche[]> {
        const where = grantId === undefined
          ? eq(schema.tranches.userId, userId)
          : and(eq(schema.tranches.userId, userId), eq(schema.tranches.grantId, grantId));
        // `vests_on` is NOT NULL, so no `coalesce` is needed here — unlike
        // `liquidations.list` above, where the sort key is nullable.
        return db.select().from(schema.tranches).where(where)
          .orderBy(asc(schema.tranches.vestsOn), asc(schema.tranches.id)).all();
      },

      async remove(id: number): Promise<void> {
        db.delete(schema.tranches).where(and(
          eq(schema.tranches.userId, userId), eq(schema.tranches.id, id),
        )).run();
      },
    },

    financingEvents: {
      async list(): Promise<StoredFinancingEvent[]> {
        return db.select().from(schema.financingEvents)
          .where(eq(schema.financingEvents.userId, userId))
          // `on` is NOT NULL. Newest announcement first, `id` breaking the tie.
          .orderBy(desc(schema.financingEvents.on), desc(schema.financingEvents.id)).all();
      },

      async create(event: NewFinancingEvent): Promise<StoredFinancingEvent> {
        return db.insert(schema.financingEvents).values({ ...event, userId }).returning().get();
      },

      async removeFor(employerId: number): Promise<void> {
        db.delete(schema.financingEvents).where(and(
          eq(schema.financingEvents.userId, userId),
          eq(schema.financingEvents.employerId, employerId),
        )).run();
      },
    },

    rules: {
      async list(): Promise<StoredRule[]> {
        /* INSERTION ORDER, NOT PRIORITY ORDER, AND `src/domain/rules.ts` SAYS
           WHY: `applyRules` sorts by priority itself, because the sweep reads
           the list once and applies it to twelve thousand rows. An
           `orderBy(priority)` here would look like the guarantee and get that
           sort deleted. `id` is what insertion order is on both adapters — the
           statement this replaces had no `ORDER BY` at all, which is the same
           answer on SQLite and not a promise either server makes. */
        return db.select().from(schema.rules)
          .where(eq(schema.rules.userId, userId))
          .orderBy(asc(schema.rules.id)).all();
      },

      async find(id: number): Promise<StoredRule | undefined> {
        return db.select().from(schema.rules).where(and(
          eq(schema.rules.userId, userId), eq(schema.rules.id, id),
        )).get();
      },

      async create(rule: NewRule): Promise<StoredRule> {
        return db.insert(schema.rules).values({ ...rule, userId }).returning().get();
      },

      async update(id: number, changes: RulePatch): Promise<StoredRule> {
        const set = defined(changes);
        const owned = and(eq(schema.rules.userId, userId), eq(schema.rules.id, id));
        const row = Object.keys(set).length
          ? db.update(schema.rules).set(set).where(owned).returning().get()
          : db.select().from(schema.rules).where(owned).get();
        if (!row) throw new Error("That rule no longer exists.");
        return row;
      },

      async remove(id: number): Promise<void> {
        db.delete(schema.rules).where(and(
          eq(schema.rules.userId, userId), eq(schema.rules.id, id),
        )).run();
      },

      async recategorise(fromIds: string[], intoId: string | null): Promise<void> {
        if (!fromIds.length) return;
        db.update(schema.rules).set({ categoryId: intoId }).where(and(
          eq(schema.rules.userId, userId),
          inArray(schema.rules.categoryId, fromIds),
        )).run();
      },
    },

    budgets: {
      async set(categoryId: string, monthly: number): Promise<void> {
      /* THE CATEGORY MUST BELONG TO THIS SCOPE, AND THE FOREIGN KEY IS NOT
         THAT CHECK. `budgets.category_id` references `categories.id` and says
         nothing about whose category it is, so without this a scope naming
         another reader's category gets a successful insert — a row carrying
         THIS user's id against THAT user's category. `src/domain/budgets.ts`
         records how it was found and why an orphan nobody reads is still worth
         refusing. Same shape and same wording as `requireOwnedAccount` above. */
        requireOwnedCategory(categoryId);
        db.insert(schema.budgets).values({ userId, categoryId, monthly })
          .onConflictDoUpdate({
            target: [schema.budgets.userId, schema.budgets.categoryId],
            set: { monthly },
          }).run();
      },

      async setIfAbsent(categoryId: string, monthly: number): Promise<void> {
        /* `DO NOTHING` IS THE WHOLE DIFFERENCE FROM `set` ABOVE, and it is the
           merge path: the destination's own budget is a figure the reader typed
           and must not be overwritten by one carried across from a category
           being absorbed. `src/domain/budgets.ts` argues it. */
        requireOwnedCategory(categoryId);
        db.insert(schema.budgets).values({ userId, categoryId, monthly })
          .onConflictDoNothing().run();
      },

      async clear(categoryId: string): Promise<void> {
        db.delete(schema.budgets).where(and(
          eq(schema.budgets.userId, userId),
          eq(schema.budgets.categoryId, categoryId),
        )).run();
      },
    },

    /* --- wip/147-subs: recurring commitments ------------------------------
       `categoryId` AND `accountId` GO THROUGH THE SAME GUARDS `budgets.set`
       USES ABOVE, for the identical reason: both are foreign keys and neither
       says whose row it points at. Checked only when present — both columns
       are nullable, and a subscription added by hand may name neither. */
    subscriptions: {
      async list(): Promise<StoredSubscription[]> {
        // INSERTION ORDER. `src/lib/subscriptions/index.ts` sorts the finished
        // rows by annual cost, a figure this table alone cannot supply where
        // charges outrank it, so an ORDER BY here would be a guarantee nothing
        // reads and the next caller would be the one to lean on by mistake.
        return db.select().from(schema.subscriptions)
          .where(eq(schema.subscriptions.userId, userId))
          .orderBy(asc(schema.subscriptions.id)).all();
      },

      async create(input: NewSubscription): Promise<StoredSubscription> {
        if (input.categoryId) requireOwnedCategory(input.categoryId);
        if (input.accountId) requireOwnedAccount(input.accountId);
        return db.insert(schema.subscriptions).values({ ...input, userId })
          .returning().get();
      },

      async findByMatchKey(matchKey: string): Promise<StoredSubscription | undefined> {
        return db.select().from(schema.subscriptions).where(and(
          eq(schema.subscriptions.userId, userId), eq(schema.subscriptions.matchKey, matchKey),
        )).get();
      },

      async update(id: number, changes: SubscriptionPatch): Promise<StoredSubscription> {
        if (changes.categoryId) requireOwnedCategory(changes.categoryId);
        if (changes.accountId) requireOwnedAccount(changes.accountId);
        const set = defined(changes);
        const owned = and(eq(schema.subscriptions.userId, userId), eq(schema.subscriptions.id, id));
        /* `updated_at` HAS A DEFAULT FOR INSERT AND NONE FOR UPDATE, so it is
           bumped by hand on every write here — exactly what the code this
           replaced did, and the schema default only ever covers the row's
           first write. An empty patch still counts as a touch: the reader
           asked to save and nothing on the form had changed, which is not the
           same as nothing happening. */
        const row = Object.keys(set).length
          ? db.update(schema.subscriptions)
            .set({ ...set, updatedAt: Math.floor(Date.now() / 1000) })
            .where(owned).returning().get()
          : db.select().from(schema.subscriptions).where(owned).get();
        if (!row) throw new Error(`Not found, or not yours. Scope ${userId} attempted to update subscription ${id}.`);
        return row;
      },

      async remove(id: number): Promise<void> {
        db.delete(schema.subscriptions).where(and(
          eq(schema.subscriptions.userId, userId), eq(schema.subscriptions.id, id),
        )).run();
      },
    },
    /* --- end wip/147-subs --------------------------------------------------- */

    /* --- khipu-private#147, written in khipu-private#149. `src/domain/oneoffs.ts` and
       `src/domain/pensions.ts` say why the one write each has is the shape it
       is — a whole-list replace here and an upsert-by-caller's-id there. */
    oneOffs: {
      async list() {
        return db.select().from(schema.oneOffs)
          .where(eq(schema.oneOffs.userId, userId))
          .orderBy(asc(schema.oneOffs.id)).all();
      },

      async replace(rows: NewOneOff[]): Promise<void> {
        /* DELETE-ALL-THEN-INSERT, ONE TRANSACTION. `../../domain/oneoffs.ts`
           argues why: the legacy export this feeds has no id to upsert
           against and names the whole list every run, so a row dropped from
           the file must disappear — which only a full replace expresses —
           and the two statements have to land together or a re-seed that
           fails after the delete leaves this scope with no one-offs at all. */
        db.transaction((tx) => {
          tx.delete(schema.oneOffs).where(eq(schema.oneOffs.userId, userId)).run();
          for (const row of rows) {
            tx.insert(schema.oneOffs).values({ ...row, userId }).run();
          }
        });
      },
    },

    pensions: {
      async list() {
        return db.select().from(schema.pensions)
          .where(eq(schema.pensions.userId, userId))
          .orderBy(asc(schema.pensions.id)).all();
      },

      async upsert(pension: NewPension): Promise<StoredPension> {
        /* EVERY SUPPLIED FIELD OVERWRITES ON CONFLICT, unlike `periods.upsert`
           — `../../domain/pensions.ts` argues why: the caller's own id is the
           only key this table has, and the export it comes from restates a
           plan's whole row rather than a patch over one already on file. */
        return db.insert(schema.pensions).values({ ...pension, userId })
          .onConflictDoUpdate({
            target: schema.pensions.id,
            set: {
              name: pension.name,
              kind: pension.kind ?? null,
              currentValue: pension.currentValue,
              monthlyContribution: pension.monthlyContribution ?? null,
              projectedValue: pension.projectedValue ?? null,
              retirementDate: pension.retirementDate ?? null,
              valueDate: pension.valueDate ?? null,
              note: pension.note ?? null,
            },
          })
          .returning().get();
      },

      async find(id: string): Promise<StoredPension | undefined> {
        return db.select().from(schema.pensions).where(and(
          eq(schema.pensions.userId, userId), eq(schema.pensions.id, id),
        )).get();
      },

      async remove(id: string): Promise<void> {
        db.delete(schema.pensions).where(and(
          eq(schema.pensions.userId, userId), eq(schema.pensions.id, id),
        )).run();
      },
    },

    /* STATE PROVISION (khipu-private#63): `../../domain/state-provisions.ts` says why this is
       its own store. Every field overwrites on conflict; the Service merges an
       edit over the stored row before it reaches here. */
    stateProvisions: {
      async list() {
        return db.select().from(schema.stateProvisions)
          .where(eq(schema.stateProvisions.userId, userId))
          .orderBy(asc(schema.stateProvisions.startsOn), asc(schema.stateProvisions.id)).all();
      },

      async upsert(row: NewStateProvision): Promise<StoredStateProvision> {
        return db.insert(schema.stateProvisions).values({ ...row, userId })
          .onConflictDoUpdate({
            target: schema.stateProvisions.id,
            /* THE OWNER IS PART OF THE MATCH: `id` alone is the key, so without it
               a caller handing over another reader's id would overwrite their row. */
            set: {
              name: row.name, amount: row.amount, period: row.period,
              startsOn: row.startsOn, currency: row.currency, note: row.note ?? null,
            },
            setWhere: eq(schema.stateProvisions.userId, userId),
          })
          .returning().get();
      },

      async find(id: string): Promise<StoredStateProvision | undefined> {
        return db.select().from(schema.stateProvisions).where(and(
          eq(schema.stateProvisions.userId, userId), eq(schema.stateProvisions.id, id),
        )).get();
      },

      async remove(id: string): Promise<void> {
        db.delete(schema.stateProvisions).where(and(
          eq(schema.stateProvisions.userId, userId), eq(schema.stateProvisions.id, id),
        )).run();
      },
    },

    /* --- #46 THE TAX PACK'S READER STATE (`../../domain/tax.ts`). Every write
       is an upsert on the natural key, the owner included in the key, so one
       reader's row can never be matched by another's. --- */
    tax: {
      /* --- #47 --- */
      async classifications(jurisdiction) {
        return db.select({
          securityId: schema.taxClassifications.securityId, jurisdiction: schema.taxClassifications.jurisdiction,
          value: schema.taxClassifications.value, provenance: schema.taxClassifications.provenance,
          confirmed: schema.taxClassifications.confirmed, citation: schema.taxClassifications.citation,
          setAt: schema.taxClassifications.setAt,
        }).from(schema.taxClassifications).where(and(
          eq(schema.taxClassifications.userId, userId), eq(schema.taxClassifications.jurisdiction, jurisdiction),
        )).orderBy(asc(schema.taxClassifications.securityId)).all() as StoredTaxClassification[];
      },

      async setClassification(row) {
        db.insert(schema.taxClassifications).values({ ...row, userId })
          .onConflictDoUpdate({
            target: [schema.taxClassifications.userId, schema.taxClassifications.securityId,
              schema.taxClassifications.jurisdiction],
            set: {
              value: row.value, provenance: row.provenance, confirmed: row.confirmed,
              citation: row.citation, setAt: row.setAt,
            },
          }).run();
      },
      /* --- end #47 --- */

      /* --- #61 THE YEAR'S OCCUPATION --- */
      async occupations() {
        return db.select({ year: schema.taxOccupations.year, occupation: schema.taxOccupations.occupation })
          .from(schema.taxOccupations).where(eq(schema.taxOccupations.userId, userId))
          .orderBy(asc(schema.taxOccupations.year)).all();
      },

      async setOccupation(year, occupation) {
        db.insert(schema.taxOccupations).values({ userId, year, occupation }).onConflictDoUpdate({
          target: [schema.taxOccupations.userId, schema.taxOccupations.year], set: { occupation },
        }).run();
      },

      async clearOccupation(year) {
        db.delete(schema.taxOccupations).where(and(
          eq(schema.taxOccupations.userId, userId), eq(schema.taxOccupations.year, year),
        )).run();
      },
      /* --- end #61 --- */

      async residences() {
        return db.select({
          year: schema.taxResidences.year, country: schema.taxResidences.country,
          changedResidence: schema.taxResidences.changedResidence,
        }).from(schema.taxResidences)
          .where(eq(schema.taxResidences.userId, userId))
          .orderBy(asc(schema.taxResidences.year)).all();
      },

      async setResidence(row) {
        db.insert(schema.taxResidences).values({ ...row, userId })
          .onConflictDoUpdate({
            target: [schema.taxResidences.userId, schema.taxResidences.year],
            set: { country: row.country, changedResidence: row.changedResidence },
          }).run();
      },

      async lineMarks(jurisdiction, year) {
        return db.select({
          jurisdiction: schema.taxLineMarks.jurisdiction, year: schema.taxLineMarks.year,
          lineKey: schema.taxLineMarks.lineKey, entered: schema.taxLineMarks.entered,
          override: schema.taxLineMarks.override,
        }).from(schema.taxLineMarks).where(and(
          eq(schema.taxLineMarks.userId, userId), eq(schema.taxLineMarks.jurisdiction, jurisdiction),
          year === undefined ? undefined : eq(schema.taxLineMarks.year, year),
        )).orderBy(asc(schema.taxLineMarks.year), asc(schema.taxLineMarks.lineKey)).all();
      },

      async markLine(row) {
        db.insert(schema.taxLineMarks).values({ ...row, userId })
          .onConflictDoUpdate({
            target: [schema.taxLineMarks.userId, schema.taxLineMarks.jurisdiction,
              schema.taxLineMarks.year, schema.taxLineMarks.lineKey],
            set: { entered: row.entered, override: row.override },
          }).run();
      },

      async documentMarks(jurisdiction, year) {
        return db.select({
          jurisdiction: schema.taxDocumentMarks.jurisdiction, year: schema.taxDocumentMarks.year,
          documentKey: schema.taxDocumentMarks.documentKey, gathered: schema.taxDocumentMarks.gathered,
          note: schema.taxDocumentMarks.note,
        }).from(schema.taxDocumentMarks).where(and(
          eq(schema.taxDocumentMarks.userId, userId), eq(schema.taxDocumentMarks.jurisdiction, jurisdiction),
          year === undefined ? undefined : eq(schema.taxDocumentMarks.year, year),
        )).orderBy(asc(schema.taxDocumentMarks.year), asc(schema.taxDocumentMarks.documentKey)).all();
      },

      async markDocument(row) {
        db.insert(schema.taxDocumentMarks).values({ ...row, userId })
          .onConflictDoUpdate({
            target: [schema.taxDocumentMarks.userId, schema.taxDocumentMarks.jurisdiction,
              schema.taxDocumentMarks.year, schema.taxDocumentMarks.documentKey],
            set: { gathered: row.gathered, note: row.note },
          }).run();
      },

      /* --- #51 FILED SNAPSHOTS. `inputs` is stored as JSON text and parsed here, so
         the port speaks in objects and the dialects cannot disagree about a JSON type. */
      async filedSnapshot(jurisdiction, year) {
        const row = db.select().from(schema.taxFiledSnapshots).where(and(
          eq(schema.taxFiledSnapshots.userId, userId), eq(schema.taxFiledSnapshots.jurisdiction, jurisdiction),
          eq(schema.taxFiledSnapshots.year, year),
        )).get();
        return row ? { jurisdiction, year, filedOn: row.filedOn, inputs: JSON.parse(row.inputs), occupation: row.occupation } : null;
      },

      async filedSnapshots(jurisdiction) {
        return db.select().from(schema.taxFiledSnapshots).where(and(
          eq(schema.taxFiledSnapshots.userId, userId), eq(schema.taxFiledSnapshots.jurisdiction, jurisdiction),
        )).orderBy(asc(schema.taxFiledSnapshots.year)).all()
          .map((r) => ({ jurisdiction, year: r.year, filedOn: r.filedOn, inputs: JSON.parse(r.inputs), occupation: r.occupation }));
      },

      async saveFiledSnapshot(row) {
        const inputs = JSON.stringify(row.inputs);
        db.insert(schema.taxFiledSnapshots).values({
          userId, jurisdiction: row.jurisdiction, year: row.year, filedOn: row.filedOn, inputs, occupation: row.occupation,
        }).onConflictDoUpdate({
          target: [schema.taxFiledSnapshots.userId, schema.taxFiledSnapshots.jurisdiction, schema.taxFiledSnapshots.year],
          set: { filedOn: row.filedOn, inputs, occupation: row.occupation },
        }).run();
      },

      async discardFiledSnapshot(jurisdiction, year) {
        db.delete(schema.taxFiledSnapshots).where(and(
          eq(schema.taxFiledSnapshots.userId, userId), eq(schema.taxFiledSnapshots.jurisdiction, jurisdiction),
          eq(schema.taxFiledSnapshots.year, year),
        )).run();
      },
      /* --- end #51 --- */
    },
    /* --- end #46 --- */
    /* --- #152 WRAPPED SNAPSHOTS (`../../domain/wrapped.ts`). Insert once, never update:
       the conflict clause does nothing and `changes` says whether a row was written. */
    wrapped: {
      async snapshot(year) {
        const row = db.select().from(schema.wrappedSnapshots).where(and(
          eq(schema.wrappedSnapshots.userId, userId), eq(schema.wrappedSnapshots.year, year),
        )).get();
        return row ? wrappedFromRow(row) : null;
      },

      async years() {
        return db.select({ year: schema.wrappedSnapshots.year }).from(schema.wrappedSnapshots)
          .where(eq(schema.wrappedSnapshots.userId, userId))
          .orderBy(asc(schema.wrappedSnapshots.year)).all().map((r) => r.year);
      },

      async insert(row) {
        const r = db.insert(schema.wrappedSnapshots).values({ ...wrappedToRow(row), userId })
          .onConflictDoNothing({ target: [schema.wrappedSnapshots.userId, schema.wrappedSnapshots.year] }).run();
        return r.changes > 0;
      },
    },
    /* --- end #152 --- */
    /* --- #58 WORK EXPENSES (`../../domain/work-expenses.ts`). One row per Transaction,
       the owner in the key, so a Transaction that is not the reader's can neither
       be written nor matched. --- */
    workExpenses: {
      async find(transactionId) {
        const row = db.select({ we: schema.workExpenses, date: schema.transactions.date }).from(schema.workExpenses)
          .innerJoin(schema.transactions, eq(schema.transactions.id, schema.workExpenses.transactionId))
          .where(and(
            eq(schema.workExpenses.userId, userId), eq(schema.workExpenses.transactionId, transactionId),
          )).get();
        return row ? storedWorkExpense(row.we, row.date) : null;
      },

      async save(row) {
        /* THE TRANSACTION IS CHECKED HERE TOO, not only by the Service: `transaction_id`
           is a foreign key to a table shared by every reader, so without it a crafted id
           would write a row of mine against someone else's payment. */
        const owned = db.select({ id: schema.transactions.id }).from(schema.transactions).where(and(
          eq(schema.transactions.id, row.transactionId), eq(schema.transactions.userId, userId),
        )).get();
        if (!owned) {
          throw new Error(`Not found, or not yours. Scope ${userId} attempted to write a Work expense on transaction ${row.transactionId}.`);
        }
        const { transactionId: _key, ...set } = row;
        db.insert(schema.workExpenses).values({ ...row, userId })
          .onConflictDoUpdate({
            target: [schema.workExpenses.userId, schema.workExpenses.transactionId], set,
          }).run();
      },

      async insertIfAbsent(row) {
        const owned = db.select({ id: schema.transactions.id }).from(schema.transactions).where(and(
          eq(schema.transactions.id, row.transactionId), eq(schema.transactions.userId, userId),
        )).get();
        if (!owned) {
          throw new Error(`Not found, or not yours. Scope ${userId} attempted to write a Work expense on transaction ${row.transactionId}.`);
        }
        /* ONE STATEMENT, so there is no window between "is there a row" and "write it" for a reader's own write to
           fall into; `changes` is 0 when the conflict made it a no-op. */
        const r = db.insert(schema.workExpenses).values({ ...row, userId })
          .onConflictDoNothing({ target: [schema.workExpenses.userId, schema.workExpenses.transactionId] }).run();
        return r.changes > 0;
      },

      async remove(transactionId) {
        db.delete(schema.workExpenses).where(and(
          eq(schema.workExpenses.userId, userId), eq(schema.workExpenses.transactionId, transactionId),
        )).run();
      },

      async page(year, state, { limit, offset, after }) {
        /* THE YEAR IS THE TRANSACTION'S DATE, as a range (a plain YYYY-MM-DD, so the compare is exact), for the count
           and the page alike: never `work_expenses.year`, a copy an import that moves the date leaves behind. */
        const where = and(
          eq(schema.workExpenses.userId, userId), eq(schema.workExpenses.state, state),
          gte(schema.transactions.date, `${year}-01-01`), lte(schema.transactions.date, `${year}-12-31`),
        );
        const total = db.select({ n: sql<number>`count(*)` }).from(schema.workExpenses)
          .innerJoin(schema.transactions, eq(schema.transactions.id, schema.workExpenses.transactionId))
          .where(where).get()?.n ?? 0;
        /* THE KEYSET FORM, strictly after (date, transaction id) in the list's own order. `date` is
           NOT NULL, so no `coalesce`; the count above stays over the whole year, never the remainder. */
        const past = after ? or(
          lt(schema.transactions.date, after.date),
          and(eq(schema.transactions.date, after.date), lt(schema.workExpenses.transactionId, after.transactionId)),
        ) : undefined;
        const rows = db.select({
          we: schema.workExpenses,
          date: schema.transactions.date, description: schema.transactions.description,
          counterparty: schema.transactions.counterparty, amount: schema.transactions.amount,
          currency: schema.transactions.currency,
        }).from(schema.workExpenses)
          .innerJoin(schema.transactions, eq(schema.transactions.id, schema.workExpenses.transactionId))
          .where(and(where, past))
          .orderBy(desc(schema.transactions.date), desc(schema.workExpenses.transactionId))
          .limit(limit).offset(after ? 0 : offset).all();
        return {
          total,
          rows: rows.map(({ we, ...t }) => ({ ...storedWorkExpense(we, t.date), ...t })),
        };
      },

      async confirmedThrough(to) {
        const rows = db.select({
          we: schema.workExpenses,
          date: schema.transactions.date, description: schema.transactions.description,
          counterparty: schema.transactions.counterparty, amount: schema.transactions.amount,
          currency: schema.transactions.currency,
        }).from(schema.workExpenses)
          .innerJoin(schema.transactions, eq(schema.transactions.id, schema.workExpenses.transactionId))
          .where(and(
            eq(schema.workExpenses.userId, userId), eq(schema.workExpenses.state, "confirmed"),
            lte(schema.transactions.date, to),
          ))
          .orderBy(asc(schema.transactions.date), asc(schema.workExpenses.transactionId)).all();
        return rows.map(({ we, ...t }) => ({ ...storedWorkExpense(we, t.date), ...t }));
      },

      async confirmedAmong(transactionIds) {
        if (!transactionIds.length) return [];
        return db.select({ transactionId: schema.workExpenses.transactionId, date: schema.transactions.date })
          .from(schema.workExpenses)
          .innerJoin(schema.transactions, eq(schema.transactions.id, schema.workExpenses.transactionId))
          .where(and(
            eq(schema.workExpenses.userId, userId), eq(schema.workExpenses.state, "confirmed"),
            inArray(schema.workExpenses.transactionId, transactionIds),
          )).all().map((r) => ({ transactionId: r.transactionId, year: Number(r.date.slice(0, 4)) }));
      },
    },
    /* --- end #58 --- */
    /* --- end khipu-private#147 --- */

    /* =======================================================================
       wip/147-ai-goals: GOALS, AND THE AI INFRASTRUCTURE TABLES.
    ======================================================================= */
    goals: {
      async create(goal: NewGoal): Promise<StoredGoal> {
        return db.insert(schema.goals).values({ ...goal, userId }).returning().get();
      },

      async upsert(goal: NewGoal & { id: string }): Promise<StoredGoal> {
        /* KEYED ON THE CALLER'S OWN ID, which is what makes `npm run seed`
           idempotent: the legacy JSON carries stable goal ids, so `create` here
           would add the whole set again on every run.
           `../../domain/goals.ts` § upsert argues why it is not `create`. */
        return db.insert(schema.goals).values({ ...goal, userId })
          .onConflictDoUpdate({ target: schema.goals.id, set: goal })
          .returning().get();
      },

      async find(id: string): Promise<StoredGoal | undefined> {
        return db.select().from(schema.goals).where(ownedGoal(id)).get();
      },

      async update(id: string, patch: GoalPatch): Promise<StoredGoal> {
        // Ownership in the WHERE clause and a throw on no-row, for the reason
        // `accounts.update` above gives in full.
        const changes = supplied(patch);
        const row = Object.keys(changes).length
          ? db.update(schema.goals).set(changes).where(ownedGoal(id)).returning().get()
          : db.select().from(schema.goals).where(ownedGoal(id)).get();
        return updated(row, "goal", id);
      },

      async remove(id: string): Promise<void> {
        // Funding links go by cascade: `goal_funding.goal_id` references
        // `goals.id` with `ON DELETE CASCADE`.
        db.delete(schema.goals).where(ownedGoal(id)).run();
      },

      async list(): Promise<StoredGoal[]> {
        return db.select().from(schema.goals)
          .where(eq(schema.goals.userId, userId))
          .orderBy(asc(schema.goals.id)).all();
      },

      async setFunding(goalId: string, accountIds: string[]): Promise<void> {
        /* ONE TRANSACTION: DELETE EVERY LINK THIS GOAL HAS, THEN INSERT THE SET
           HANDED OVER. `src/lib/goals/records.ts` § relink already validated the
           whole set against `funding()` — an account taken by another Goal, a
           kind that cannot fund one — so this is the write side of a decision
           already made, not a second place to make it. Landing the delete
           without the insert would silently strip a Goal's progress, which is
           the defect this file's test suite exists to catch one layer up. */
        db.transaction((tx) => {
          tx.delete(schema.goalFunding).where(and(
            eq(schema.goalFunding.userId, userId), eq(schema.goalFunding.goalId, goalId),
          )).run();
          if (accountIds.length) {
            tx.insert(schema.goalFunding)
              .values(accountIds.map((accountId) => ({ userId, goalId, accountId }))).run();
          }
        });
      },

      async funding(): Promise<GoalFundingLink[]> {
        return db.select({
          goalId: schema.goalFunding.goalId, accountId: schema.goalFunding.accountId,
        }).from(schema.goalFunding).where(eq(schema.goalFunding.userId, userId))
          .orderBy(asc(schema.goalFunding.goalId), asc(schema.goalFunding.accountId)).all();
      },
    },

    aiCalls: {
      async record(call: NewAiCall): Promise<void> {
        db.insert(schema.aiCalls).values({ ...call, userId }).run();
      },
    },

    advice: {
      async find(scopeName: string): Promise<StoredAdvice | undefined> {
        return db.select().from(schema.advice).where(and(
          eq(schema.advice.userId, userId), eq(schema.advice.scope, scopeName),
        )).get();
      },

      async upsert(row: NewAdvice): Promise<StoredAdvice> {
        return db.insert(schema.advice).values({ ...row, userId })
          .onConflictDoUpdate({
            target: [schema.advice.userId, schema.advice.scope],
            set: row,
          }).returning().get();
      },
    },

    healthScores: {
      async record(row: NewHealthScore): Promise<void> {
        db.insert(schema.healthScores).values({ ...row, userId })
          .onConflictDoUpdate({
            target: [schema.healthScores.userId, schema.healthScores.day],
            set: { ...row, recordedAt: Math.floor(Date.now() / 1000) },
          }).run();
      },
      async history(since: string): Promise<HealthScorePoint[]> {
        return db.select({
          day: schema.healthScores.day, score: schema.healthScores.score,
          measurable: schema.healthScores.measurable,
        }).from(schema.healthScores)
          .where(and(eq(schema.healthScores.userId, userId), gte(schema.healthScores.day, since)))
          .orderBy(asc(schema.healthScores.day)).all();
      },
      async has(day: string): Promise<boolean> {
        return db.select({ id: schema.healthScores.id }).from(schema.healthScores)
          .where(and(eq(schema.healthScores.userId, userId), eq(schema.healthScores.day, day)))
          .get() !== undefined;
      },
    },

    /* ADR-0043. `../../domain/precomputed.ts` carries the contract; this is the
       dialect. A counter with no row is 0, so nothing is seeded. */
    precomputed: (() => {
      const pc = schema.precomputedCounters;
      const pr = schema.precomputedResults;
      /* SYNCHRONOUS, so `saveIfUnchanged` can read and write inside one
         `db.transaction` — better-sqlite3 runs it as a savepoint when the store
         is already inside one. */
      const countersNow = <N extends InputCounter>(names: N[]): Record<N, number> => {
        const own = names.filter((n) => n !== "market");
        const rows = db.select({ holder: pc.holder, name: pc.name, value: pc.value }).from(pc)
          .where(or(
            own.length ? and(eq(pc.holder, userId), inArray(pc.name, own)) : sql`0`,
            names.includes("market" as N) ? and(eq(pc.holder, MARKET_HOLDER), eq(pc.name, "market")) : sql`0`,
          )).all();
        const out = Object.fromEntries(names.map((n) => [n, 0])) as Record<N, number>;
        for (const r of rows) out[r.name as N] = r.value;
        return out;
      };
      return {
        async read(kind: PrecomputedKind, key: PrecomputedKey): Promise<StoredPrecomputed | null> {
          const row = db.select({ counters: pr.counters, result: pr.result }).from(pr)
            .where(and(
              eq(pr.userId, userId), eq(pr.kind, kind), eq(pr.params, key.params),
              eq(pr.valuationDay, key.day), eq(pr.version, key.version),
            )).get();
          if (!row) return null;
          /* A CORRUPT ROW IS A MISS, as the port promises (`../../domain/precomputed.ts`):
             the figure is worked out fresh and the save overwrites it. Throwing here
             failed a page over a cache row. */
          const counters = parsedCounters(row.counters);
          return counters ? { counters, result: row.result } : null;
        },
        async counters<N extends InputCounter>(names: N[]): Promise<Record<N, number>> {
          return countersNow(names);
        },
        async saveIfUnchanged(
          kind: PrecomputedKind, key: PrecomputedKey, counters: CounterValues, result: string,
        ): Promise<boolean> {
          return db.transaction(() => {
            const names = Object.keys(counters) as InputCounter[];
            const now = countersNow(names);
            if (names.some((n) => now[n] !== counters[n])) return false;
            const row = {
              valuationDay: key.day, version: key.version,
              counters: JSON.stringify(counters), result, recordedAt: Math.floor(Date.now() / 1000),
            };
            db.insert(pr).values({ ...row, userId, kind, params: key.params })
              .onConflictDoUpdate({ target: [pr.userId, pr.kind, pr.params], set: row }).run();
            return true;
          });
        },
        async advance(names: ReaderCounter[]): Promise<void> {
          for (const name of new Set(names)) {
            db.insert(pc).values({ holder: userId, name, value: 1 })
              .onConflictDoUpdate({ target: [pc.holder, pc.name], set: { value: sql`${pc.value} + 1` } })
              .run();
          }
        },
      };
    })(),

    audit: {
      async record(entry: NewAuditEntry): Promise<void> {
        db.insert(schema.apiAudit).values({ ...entry, userId }).run();
      },
      async list(limit: number): Promise<AuditEntry[]> {
        return db.select({
          id: schema.apiAudit.id, actor: schema.apiAudit.actor, actorId: schema.apiAudit.actorId,
          operation: schema.apiAudit.operation, target: schema.apiAudit.target,
          recordedAt: schema.apiAudit.recordedAt,
        }).from(schema.apiAudit)
          .where(eq(schema.apiAudit.userId, userId))
          .orderBy(desc(schema.apiAudit.id)).limit(limit).all();
      },
      async listByActor(actorId: string, limit: number): Promise<AuditEntry[]> {
        return db.select({
          id: schema.apiAudit.id, actor: schema.apiAudit.actor, actorId: schema.apiAudit.actorId,
          operation: schema.apiAudit.operation, target: schema.apiAudit.target,
          recordedAt: schema.apiAudit.recordedAt,
        }).from(schema.apiAudit)
          .where(and(eq(schema.apiAudit.userId, userId), eq(schema.apiAudit.actorId, actorId)))
          .orderBy(desc(schema.apiAudit.id)).limit(limit).all();
      },
      async targetsOf(operation: string): Promise<string[]> {
        return db.selectDistinct({ target: schema.apiAudit.target }).from(schema.apiAudit)
          .where(and(
            eq(schema.apiAudit.userId, userId), eq(schema.apiAudit.operation, operation),
            isNotNull(schema.apiAudit.target),
          )).all().map((r) => r.target!);
      },
    },

    /* ADR-0009. Keys and the responses they produced; see `domain/idempotency.ts`. */
    idempotency: {
      async find(operation: string, key: string): Promise<StoredIdempotency | undefined> {
        return db.select({
          operation: schema.idempotencyKeys.operation, key: schema.idempotencyKeys.key,
          fingerprint: schema.idempotencyKeys.fingerprint, response: schema.idempotencyKeys.response,
          createdAt: schema.idempotencyKeys.createdAt,
        }).from(schema.idempotencyKeys)
          .where(and(eq(schema.idempotencyKeys.userId, userId), eq(schema.idempotencyKeys.operation, operation), eq(schema.idempotencyKeys.key, key)))
          .get();
      },
      async record(entry: StoredIdempotency): Promise<boolean> {
        return db.insert(schema.idempotencyKeys).values({ ...entry, userId }).onConflictDoNothing().run().changes > 0;
      },
      async remove(operation: string, key: string): Promise<void> {
        db.delete(schema.idempotencyKeys)
          .where(and(eq(schema.idempotencyKeys.userId, userId), eq(schema.idempotencyKeys.operation, operation), eq(schema.idempotencyKeys.key, key)))
          .run();
      },
      async deleteCreatedBefore(cutoff: number): Promise<void> {
        db.delete(schema.idempotencyKeys)
          .where(and(eq(schema.idempotencyKeys.userId, userId), lte(schema.idempotencyKeys.createdAt, cutoff))).run();
      },
    },

    /* khipu-private#249. A Statement received and previewed, with its bytes; `domain/staged-imports.ts`.
       Every `where` carries `userId`, and the metadata read never selects `bytes`. */
    stagedImports: {
      async create(row: NewStagedImport): Promise<StoredStagedImport> {
        const { bytes, ...meta } = row;
        return db.insert(schema.stagedImports)
          .values({ ...meta, bytes: Buffer.from(bytes), userId }).returning(STAGED_VIEW).get();
      },
      async find(id: string): Promise<StoredStagedImport | undefined> {
        return db.select(STAGED_VIEW).from(schema.stagedImports)
          .where(and(eq(schema.stagedImports.userId, userId), eq(schema.stagedImports.id, id))).get();
      },
      async readBytes(id: string): Promise<Uint8Array | undefined> {
        return db.select({ bytes: schema.stagedImports.bytes }).from(schema.stagedImports)
          .where(and(eq(schema.stagedImports.userId, userId), eq(schema.stagedImports.id, id))).get()?.bytes;
      },
      async remove(id: string): Promise<void> {
        db.delete(schema.stagedImports)
          .where(and(eq(schema.stagedImports.userId, userId), eq(schema.stagedImports.id, id))).run();
      },
      async deleteExpired(now: number): Promise<number> {
        return db.delete(schema.stagedImports)
          .where(and(eq(schema.stagedImports.userId, userId), lte(schema.stagedImports.expiresAt, now))).run().changes;
      },
      async countLive(now: number): Promise<number> {
        return db.select({ n: sql<number>`count(*)` }).from(schema.stagedImports)
          .where(and(eq(schema.stagedImports.userId, userId), gt(schema.stagedImports.expiresAt, now))).get()?.n ?? 0;
      },
    },

    /* ADR-0010. The owner's tokens. The hash goes in and never comes back out:
       every read selects `TOKEN_VIEW`, which has no hash column. */
    tokens: {
      async create(t: NewToken): Promise<StoredToken> {
        const row = db.insert(schema.personalAccessTokens)
          .values({ ...t, permissions: JSON.stringify(t.permissions), userId })
          .returning(TOKEN_VIEW).get();
        return tokenOf(row);
      },
      async list(): Promise<StoredToken[]> {
        return db.select(TOKEN_VIEW).from(schema.personalAccessTokens)
          .where(eq(schema.personalAccessTokens.userId, userId))
          .orderBy(desc(schema.personalAccessTokens.createdAt), desc(schema.personalAccessTokens.id))
          .all().map(tokenOf);
      },
      async find(id: string): Promise<StoredToken | undefined> {
        const row = db.select(TOKEN_VIEW).from(schema.personalAccessTokens)
          .where(and(eq(schema.personalAccessTokens.userId, userId), eq(schema.personalAccessTokens.id, id)))
          .get();
        return row && tokenOf(row);
      },
      async revoke(id: string, at: number): Promise<void> {
        db.update(schema.personalAccessTokens).set({ revokedAt: at })
          .where(and(
            eq(schema.personalAccessTokens.userId, userId),
            eq(schema.personalAccessTokens.id, id),
            isNull(schema.personalAccessTokens.revokedAt),
          )).run();
      },
      async revokeAll(at: number): Promise<number> {
        return db.update(schema.personalAccessTokens).set({ revokedAt: at })
          .where(and(eq(schema.personalAccessTokens.userId, userId), isNull(schema.personalAccessTokens.revokedAt)))
          .run().changes;
      },
    },
  };

  return gate(store);
}
/**
 * The shared tables, on this adapter. No identity, and none to be had.
 *
 * `src/domain/global.ts` argues why this is a second store rather than more
 * fields on the first: a repository hanging off a SCOPED store invites
 * `WHERE user_id = ?` on a table that has no such column, and there is nothing
 * here to write one with.
 */
/**
 * The three columns an `Identity` is, named once. khipu-private#149.
 *
 * A CONSTANT BECAUSE FOUR READS RETURN IT and a fifth will be added by someone
 * who copies one of them. Spelling the projection out per method is how a
 * `wrapped_dek` eventually rides along on the one that got widened — silently,
 * since nothing downstream would fail on an extra field.
 */
const IDENTITY = {
  id: schema.users.id,
  /* ONE OF THE USER'S SUBJECTS, THE LOWEST SO IT IS STABLE (khipu-private#304). `users.auth0_sub` is
     a legacy column nobody writes now; the subjects live in `user_identities`, and the
     legacy value is the FALLBACK so a database migrated by `db:push` (subject still in
     the old column) does not read as unclaimed (khipu-private#303 review). Raw SQL
     with the tables spelled out, because Drizzle drops the table prefix from a column in
     a single-table select, and `user_id = id` inside the subquery would then bind both
     sides to the inner table and match every row. */
  auth0Sub: sql<string | null>`coalesce((select min(ui.auth0_sub) from user_identities ui where ui.user_id = users.id), users.auth0_sub)`,
  email: schema.users.email,
} as const;

export function createGlobalStore(): GlobalStore {
  return {
    fx: {
      async rates(): Promise<FxRate[]> {
        /* THREE COLUMNS AND NOT `select()`, because the port's row IS these
           three — `fx_rates` also carries a `base`, which is always the pivot
           and which `fxRatesFrom` has no field for. Selecting the table would
           hand the domain a column its type does not declare, and the next
           reader would wonder which one the conversion uses.

           UNORDERED, ON PURPOSE. `src/domain/global.ts` says why at length:
           `fxRatesFrom` sorts each series and owns the invariant `rateOn`'s
           backwards walk rests on, so an `orderBy` here would look like the
           guarantee and get the sort deleted. */
        return db.select({
          quote: schema.fxRates.quote,
          date: schema.fxRates.date,
          rate: schema.fxRates.rate,
        }).from(schema.fxRates).all();
      },

      async quotes(): Promise<string[]> {
        /* DISTINCT IN SQL AND NOT A `Set` OVER `rates()`, because this answers
           a yes/no question on the account-edit path — about thirty codes out
           of a table of daily closes. `src/domain/global.ts` § quotes() argues
           it, and also that EUR is absent because it is the pivot and is never
           stored. */
        /* NO `await` ON `.all()`. `better-sqlite3` is synchronous and the
           builder hands back an array, so awaiting it is a no-op that tells the
           next reader this driver is async. `rates()` two methods above does
           not await, and the two disagreeing is how that reader ends up
           believing the wrong one. The METHOD is async because the port is;
           what is inside it is not. */
        const rows = db.selectDistinct({ quote: schema.fxRates.quote })
          .from(schema.fxRates).all();
        return rows.map((row) => row.quote);
      },

      async record(rates: FxRate[]): Promise<void> {
        if (!rates.length) return;
        /* ONE TRANSACTION FOR THE WHOLE SERIES, which on SQLite is one fsync
           rather than one per day. A Frankfurter series is hundreds of rows, and
           without this each is its own durable write — and each is a moment at
           which the conversion query could read a half-written series.

           `DO UPDATE SET rate` AND NOT `DO NOTHING`, which is the production
           semantics rather than the convenient one: `fetchFx` re-requests the
           last few days on every sync precisely because a published rate can be
           revised, and ignoring the conflict would freeze the first answer for
           ever. Same trap AGENTS.md records for the importer, one table along. */
        db.transaction((tx) => {
          let changed = 0;
          for (const rate of rates) {
            const set = { rate: rate.rate };
            changed += tx.insert(schema.fxRates).values(rate)
              .onConflictDoUpdate({
                target: [schema.fxRates.quote, schema.fxRates.date],
                set,
                setWhere: differs(schema.fxRates, set),
              }).run().changes;
          }
          if (changed) advanceMarket(tx);
        });
      },

      async lastDate(quote: string): Promise<string | undefined> {
        /* khipu-private#146. `max` OVER NO ROWS IS NULL AND THE AGGREGATE STILL RETURNS ONE
           ROW, so the `?? undefined` is a type conversion and not a fallback.
           The port says `undefined` for "no series", because a date the caller
           did not ask for would make the first fetch incremental over a history
           that was never there — and `fetchFx` would then request five days of
           a currency whose whole history it needs. */
        const row = db.select({ d: sql<string | null>`max(${schema.fxRates.date})` })
          .from(schema.fxRates).where(eq(schema.fxRates.quote, quote)).get();
        return row?.d ?? undefined;
      },
    },

    /* ==================== khipu-private#149 — WHO IS ASKING ==========================
       The table that belongs to everybody, on the store with no identity.
       `../../domain/identity.ts` argues why it is here and not on `Store`. */
    identities: {
      async all(): Promise<Identity[]> {
        /* THREE COLUMNS, WHICH IS THE PORT'S BARGAIN AND NOT A
           MICRO-OPTIMISATION. `select()` over the table would hand a caller with
           no identity every user's `wrapped_dek` — the key material that makes a
           stored credential readable. `../../domain/identity.ts` names the
           boundary. */
        return db.select(IDENTITY).from(schema.users).all();
      },

      async bySub(auth0Sub: string): Promise<SubjectOwner | undefined> {
        /* THROUGH `user_identities`, so a user's second and third sign-in resolve to
           the same row as the first (khipu-private#304). The subject returned is the one asked
           for, which is what a caller holding a session expects back. */
        const row = db.select({
          id: schema.users.id, email: schema.users.email, auth0Sub: schema.userIdentities.auth0Sub,
          sessionsValidAfter: schema.users.sessionsValidAfter,
        }).from(schema.userIdentities)
          .innerJoin(schema.users, eq(schema.users.id, schema.userIdentities.userId))
          .where(eq(schema.userIdentities.auth0Sub, auth0Sub)).get();
        return row;
      },

      async named(idOrEmail: string): Promise<Identity | undefined> {
        /* EITHER SPELLING, IN ONE STATEMENT. The port says why: `--user` takes
           both, and deciding which it looks like in the script would be a guess
           that selects a different person's portfolio when it answers wrongly. */
        return db.select(IDENTITY).from(schema.users)
          .where(or(eq(schema.users.id, idOrEmail), eq(schema.users.email, idOrEmail)))
          .get();
      },

      async create(
        profile: IdentityProfile & { auth0Sub?: string | null } = {},
      ): Promise<Identity> {
        /* THE ID IS MINTED HERE RATHER THAN AT THE CALL SITE, and the port says
           why: the auth code has no id yet, and a `crypto.randomUUID()` up there
           would be one adapter's column default written out by hand. The user and
           its first Identity are one transaction: a user holding a subject that
           was never recorded would be unreachable. */
        const { auth0Sub, emailVerified, ...user } = profile;
        return db.transaction((tx) => {
          const made = tx.insert(schema.users)
            .values({ id: crypto.randomUUID(), ...user })
            .returning({ id: schema.users.id, email: schema.users.email }).get();
          if (auth0Sub) {
            tx.insert(schema.userIdentities).values({
              auth0Sub, userId: made.id, email: user.email ?? null,
              emailVerified: emailVerified ?? false,
            }).run();
          }
          return { ...made, auth0Sub: auth0Sub ?? null };
        });
      },

      async claim(id: string, auth0Sub: string, profile: IdentityProfile = {}): Promise<boolean> {
        /* ONE UPDATE THAT TESTS "STILL UNCLAIMED" IN ITS OWN WHERE, and returns the row
           it changed: no row back means somebody else claimed it first. Both the new
           table and the legacy column are checked, since either is a claim. The
           transaction is synchronous here, so the check and the insert cannot be
           interleaved by another caller. */
        return db.transaction((tx) => {
          const won = tx.update(schema.users)
            .set({
              email: profile.email ?? null,
              name: profile.name ?? null,
              lastSeenAt: profile.lastSeenAt ?? null,
            })
            .where(sql`${schema.users.id} = ${id} and ${schema.users.auth0Sub} is null
              and not exists (select 1 from user_identities ui where ui.user_id = ${id})`)
            .returning({ id: schema.users.id }).get();
          if (!won) return false;
          tx.insert(schema.userIdentities).values({
            auth0Sub, userId: id, email: profile.email ?? null,
            emailVerified: profile.emailVerified ?? false,
          }).run();
          return true;
        });
      },

      async signInsOf(userId: string): Promise<SignInIdentity[]> {
        return db.select({
          sub: schema.userIdentities.auth0Sub, email: schema.userIdentities.email,
          emailVerified: schema.userIdentities.emailVerified,
        }).from(schema.userIdentities)
          .where(eq(schema.userIdentities.userId, userId))
          .orderBy(asc(schema.userIdentities.auth0Sub)).all();
      },

      async usersVerifiedFor(email: string): Promise<string[]> {
        /* `lower(trim())` ON THE STORED SIDE as well as the argument, so the match is
           the one `identity-decision.ts` makes and the two cannot disagree about
           what "the same email" is. */
        return db.selectDistinct({ id: schema.userIdentities.userId })
          .from(schema.userIdentities)
          .where(and(
            eq(schema.userIdentities.emailVerified, true),
            sql`lower(trim(${schema.userIdentities.email})) = ${email.trim().toLowerCase()}`,
          )).orderBy(asc(schema.userIdentities.userId)).all().map((r) => r.id);
      },

      async adoptLegacySub(
        sub: string, claims: { email: string | null; emailVerified: boolean },
      ): Promise<Identity | undefined> {
        return db.transaction((tx) => {
          const row = tx.select({ id: schema.users.id, email: schema.users.email })
            .from(schema.users).where(eq(schema.users.auth0Sub, sub)).get();
          if (!row) return undefined;
          tx.insert(schema.userIdentities).values({
            auth0Sub: sub, userId: row.id, email: claims.email, emailVerified: claims.emailVerified,
          }).run();
          tx.update(schema.users).set({ auth0Sub: null }).where(eq(schema.users.id, row.id)).run();
          return { id: row.id, email: row.email, auth0Sub: sub };
        });
      },

      async attach(userId: string, identity: SignInIdentity): Promise<void> {
        db.transaction((tx) => {
          tx.insert(schema.userIdentities).values({
            auth0Sub: identity.sub, userId, email: identity.email,
            emailVerified: identity.emailVerified,
          }).run();
          tx.delete(schema.removedIdentities).where(and(
            eq(schema.removedIdentities.userId, userId), eq(schema.removedIdentities.auth0Sub, identity.sub),
          )).run();
        });
      },

      async wasRemoved(userId: string, sub: string): Promise<boolean> {
        return db.select({ sub: schema.removedIdentities.auth0Sub }).from(schema.removedIdentities)
          .where(and(eq(schema.removedIdentities.userId, userId), eq(schema.removedIdentities.auth0Sub, sub)))
          .get() !== undefined;
      },

      async detach(userId: string, sub: string): Promise<"removed" | "missing" | "last"> {
        /* COUNT AND DELETE IN ONE TRANSACTION (synchronous on this driver, so nothing
           interleaves): the port says why a check made before this is not enough. */
        return db.transaction((tx) => {
          const mine = tx.select({ sub: schema.userIdentities.auth0Sub }).from(schema.userIdentities)
            .where(eq(schema.userIdentities.userId, userId)).all();
          if (!mine.some((r) => r.sub === sub)) return "missing" as const;
          if (mine.length <= 1) return "last" as const;
          tx.delete(schema.userIdentities).where(and(
            eq(schema.userIdentities.userId, userId), eq(schema.userIdentities.auth0Sub, sub),
          )).run();
          /* Remembered with the delete, so the subject cannot join back by email (ADR-0040). */
          tx.insert(schema.removedIdentities).values({ userId, auth0Sub: sub })
            .onConflictDoNothing().run();
          return "removed" as const;
        });
      },

      async startLink(userId: string, tokenHash: string, expiresAt: number, now: number): Promise<void> {
        db.transaction((tx) => {
          tx.delete(schema.linkIntents).where(lt(schema.linkIntents.expiresAt, now)).run();
          tx.insert(schema.linkIntents).values({ tokenHash, userId, expiresAt }).run();
        });
      },

      async redeemLink(tokenHash: string, now: number): Promise<string | undefined> {
        /* DELETE ... RETURNING: reading and spending are one statement. */
        const [row] = db.delete(schema.linkIntents).where(and(
          eq(schema.linkIntents.tokenHash, tokenHash), gt(schema.linkIntents.expiresAt, now),
        )).returning({ userId: schema.linkIntents.userId }).all();
        return row?.userId;
      },

      async refresh(sub: string, claims: { email: string | null; emailVerified: boolean }): Promise<void> {
        db.update(schema.userIdentities)
          .set({ email: claims.email, emailVerified: claims.emailVerified })
          .where(eq(schema.userIdentities.auth0Sub, sub)).run();
      },

      async touch(id: string, at: number): Promise<void> {
        db.update(schema.users).set({ lastSeenAt: at })
          .where(eq(schema.users.id, id)).run();
      },

      async ensureSole(): Promise<{ id: string } | { ambiguous: number }> {
        /* THE RE-CHECK IS INSIDE THE TRANSACTION. Two requests arriving together
           on a cold start would otherwise each see an empty table and each
           insert, and two users with no Auth0 is the ambiguous case that refuses
           to guess — so the app would break permanently on a race at the only
           moment it has no data to lose. */
        return db.transaction((tx) => {
          const rows = tx.select({ id: schema.users.id }).from(schema.users).all();
          if (rows.length === 1) return { id: rows[0]!.id };
          if (rows.length > 1) return { ambiguous: rows.length };
          /* CREATED WITHOUT AN EMAIL, which is what `claim` recognises as
             unclaimed and adopts if Auth0 is switched on later. */
          return { id: tx.insert(schema.users).values({})
            .returning({ id: schema.users.id }).get().id };
        });
      },

      async unclaimed(): Promise<number> {
        /* COUNTED IN SQL rather than by reading the ids and taking `.length`:
           the bootstrap check runs on a page render and the answer is a number. */
        const row = db.select({ n: sql<number>`count(*)` }).from(schema.users)
          .where(sql`users.auth0_sub is null and not exists (select 1 from user_identities ui where ui.user_id = users.id)`).get();
        return row?.n ?? 0;
      },

      async remove(id: string): Promise<void> {
        /* EVERYTHING THEY OWN GOES WITH THE ROW, and on SQLite that is true only
           because the connection sets `foreign_keys = ON` — SQLite does not
           enforce a foreign key unless asked, so without that pragma this would
           delete one row and orphan twenty tables. `./client.ts` sets it and
           `scripts/test-db.ts` sets it on the test store for exactly this
           reason. Postgres has no such switch. */
        db.delete(schema.users).where(eq(schema.users.id, id)).run();
      },
    },

    /* ==================== ADR-0010 — WHO HOLDS THIS SECRET ===============
       Found by hash, before any user is known. `../../domain/tokens.ts`. */
    tokenAuth: {
      async byHash(hash: string): Promise<TokenCredential | undefined> {
        const row = db.select({
          id: schema.personalAccessTokens.id, userId: schema.personalAccessTokens.userId,
          permissions: schema.personalAccessTokens.permissions,
          expiresAt: schema.personalAccessTokens.expiresAt,
          revokedAt: schema.personalAccessTokens.revokedAt,
        }).from(schema.personalAccessTokens)
          .where(eq(schema.personalAccessTokens.tokenHash, hash)).get();
        return row && { ...row, permissions: JSON.parse(row.permissions) as string[] };
      },
      async touch(id: string, at: number): Promise<void> {
        db.update(schema.personalAccessTokens).set({ lastUsedAt: at })
          .where(eq(schema.personalAccessTokens.id, id)).run();
      },
    },

    /* ==================== khipu-private#149 — THE LOGO CACHE ==========================
       Keyed on a domain and shared by everybody who pays that merchant.
       `../../domain/logos.ts` argues why that is the privacy-preserving
       choice rather than merely the cheap one. */
    logos: {
      async find(domain: string): Promise<StoredLogo | undefined> {
        return db.select().from(schema.logos)
          .where(eq(schema.logos.domain, domain.toLowerCase())).get();
      },

      async record(logo: StoredLogo): Promise<void> {
        /* REPLACING, NOT IGNORING, in both directions: a host that had no icon
           and now has one must stop being a miss, and a host whose icon has
           gone must stop being a hit. The port says why. */
        db.insert(schema.logos).values(logo)
          .onConflictDoUpdate({ target: schema.logos.domain, set: logo }).run();
      },
    },

    /* ==================== khipu-private#146 — THE MARKET-DATA TABLES =================
       Prices, splits and securities, which `../../domain/store.ts` promised to
       this batch. `./sources.ts` holds them for the reason it states. */
    ...marketRepositories(),
  };
}

/* A staged import without its bytes: the preview and the clock. The Statement
   is read by `readBytes` alone, so a status read never loads it. */
const STAGED_VIEW = {
  id: schema.stagedImports.id, fileName: schema.stagedImports.fileName,
  sourceId: schema.stagedImports.sourceId, preview: schema.stagedImports.preview,
  createdAt: schema.stagedImports.createdAt, expiresAt: schema.stagedImports.expiresAt,
};

/* The columns a token's owner may see: everything but the hash. Named once so a
   new column cannot reach a screen by accident. */
const TOKEN_VIEW = {
  id: schema.personalAccessTokens.id, name: schema.personalAccessTokens.name,
  prefix: schema.personalAccessTokens.prefix,
  permissions: schema.personalAccessTokens.permissions,
  createdAt: schema.personalAccessTokens.createdAt,
  expiresAt: schema.personalAccessTokens.expiresAt,
  lastUsedAt: schema.personalAccessTokens.lastUsedAt,
  revokedAt: schema.personalAccessTokens.revokedAt,
};
const tokenOf = (r: Omit<StoredToken, "permissions"> & { permissions: string }): StoredToken =>
  ({ ...r, permissions: JSON.parse(r.permissions) as string[] });

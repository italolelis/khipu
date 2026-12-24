/**
 * The Postgres adapter: the port, implemented against the production store.
 *
 * NOTHING IN THIS FILE OR BELOW IT CAN REACH SQLITE, and that is not a
 * convention. ADR-0004: "`next.config.ts` lists [`better-sqlite3`] in
 * `serverExternalPackages`, so it must be physically present to be used at all
 * — which means excluding it from the production image is sufficient to
 * guarantee the SQLite adapter is unreachable there. A static import of both
 * adapters would defeat this." So this file imports the Postgres schema, the
 * Postgres pool and nothing else that touches storage, and
 * `adapter-boundaries.test.ts` walks the static graph to prove it — including
 * that it cannot reach `src/db/allocations.ts`, whose detect-stale-and-replace
 * view machinery exists only because SQLite does not validate a view body and
 * therefore has no counterpart here.
 *
 * EVERY QUERY GOES THROUGH `withPostgresClient`, WHICH IS THE GUARD AND NOT
 * MERELY THE POOL. `drizzle(pool, { schema })` at module scope is the shorter
 * spelling and it skips `refuseTestRunWithoutOptIn` — the Postgres half of the
 * refusal `src/db/index.ts` has had for SQLite since fixture rows landed in a
 * real financial history. That guard is the only thing standing between
 * `npx tsx --test <file>` in a shell that has `DATABASE_HOST` exported and a
 * test suite writing into somebody's real Postgres. `src/db/pg.ts` also
 * explains there why it guards the checkout rather than the pool.
 *
 * SO DRIZZLE IS BOUND TO A CHECKED-OUT CLIENT, PER CALL. At one user that is a
 * pool checkout per query, which the pool exists to make cheap — `max: 10`,
 * `idleTimeoutMillis: 30_000`, and a warm connection for the common case. The
 * cost is real and the alternative was a second, unguarded path to the
 * database.
 *
 * AND IT IS ONE CLIENT FOR THE WHOLE CALLBACK, which is what makes a future
 * multi-statement write correct: `BEGIN` and the statements after it have to
 * land on the same backend, and `pool.query` makes no such promise. The
 * `upsert` below already needs it to be true of a single statement's
 * `RETURNING`.
 *
 * WRITES USE THE QUERY BUILDER; READS ARE RAW SQL FROM `./sql/`. Same split as
 * the SQLite adapter, for the reason ADR-0004 gives: CRUD is worth nothing to
 * port, and the read queries are the artifact a Go rewrite hands to `sqlc`.
 * `./reporting.ts` is the read half.
 */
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
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import * as schema from "@/db/schema.pg";
import type { InternalReason } from "@/domain/transactions";
import { withPostgresClient } from "@/db/pg";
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
  NewSplit,
  NewTransaction,
  MetaPatch,
  NewUser,
  Store,
  StoredMeta,
  StoredPension,
  StoredStateProvision,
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
import { postgresReporting } from "./reporting";
/* khipu-private#146 — the import and price repositories, in their own file so that this one
   keeps a spread per store rather than eleven more blocks. See that file. */
import {
  advanceMarket,
  marketRepositories,
  sourceRepositories,
  type Runner,
} from "./sources";
import { aggregatorRepository } from "./aggregator";
import { advanceCounters, differs, writer, type Pending } from "./counters";
/* --- wip/147-jobs --- */
import { jobRepository } from "./jobs";
/* --- end wip/147-jobs --- */

/** Drizzle bound to one checked-out client. Named so a guard can take one. */
type Tx = ReturnType<typeof drizzle<typeof schema, PoolClient>>;

/**
 * Drizzle over one checked-out client, for the length of one callback.
 *
 * RENAMED FROM `onClient` IN khipu-private#146, and the name is now the distinction that
 * matters: this one TAKES a checkout, and `boundTo` below uses one somebody
 * else is holding open. Each `createStore` binds whichever is right for it to
 * the local name `onClient`, so every method body below is unchanged and reads
 * the same either way.
 */
function checkedOut<T>(run: (tx: Tx) => Promise<T>): Promise<T> {
  return withPostgresClient((client) => run(drizzle(client, { schema })));
}

/**
 * What an open transaction hands to the store built inside it. khipu-private#146.
 *
 * TWO HANDLES BECAUSE THE TWO HALVES OF THE PORT REACH THE DATABASE
 * DIFFERENTLY. The write side goes through the Drizzle builder, so it needs
 * Drizzle's own TRANSACTION object — see `held` below for why that is not
 * negotiable. The read side is raw SQL read off disk and issued with
 * `client.query(text, params)`, so it needs the checked-out connection itself.
 * Both are the same backend and the same open transaction; they are two
 * handles on it, not two connections.
 */
type Held = {
  /** The checked-out connection, for the raw-SQL read side. */
  client: PoolClient;
  /**
   * Drizzle's OWN transaction object, and this is the line a whole day went into.
   *
   * THE OBVIOUS IMPLEMENTATION WAS `client.query("BEGIN")` AND A FRESH
   * `drizzle(client)`, AND IT SILENTLY COMMITTED THE DRY RUN. Drizzle tracks
   * transaction nesting ITSELF — a `tx.transaction()` on a session that
   * believes it is at depth zero issues `BEGIN`, and one that knows it is
   * inside a transaction issues `SAVEPOINT`. A `BEGIN` we had opened by hand
   * is invisible to it, so `holdings.replace` — which is one transaction of
   * its own — issued a second `BEGIN` (Postgres warns "there is already a
   * transaction in progress" and ignores it) and then a `COMMIT`, which
   * committed OUR outer transaction. The rollback afterwards had nothing left
   * to roll back, and `planImport` wrote.
   *
   * It went unnoticed on SQLite because Drizzle's better-sqlite3 session
   * delegates to `better-sqlite3`'s own `.transaction()`, which asks the
   * DRIVER whether a transaction is open and savepoints accordingly — so the
   * manual `BEGIN` there is seen. Two adapters, one bug, visible on one:
   * exactly the asymmetry ADR-0004 says `npm run test:pg` exists to catch, and
   * it is what caught it.
   *
   * So the outer transaction is opened BY Drizzle, and what is passed down is
   * the object it hands the callback. Nesting is then its own bookkeeping and
   * correct by construction.
   */
  tx: Tx;
  /**
   * The reader's input counters this unit's writes touched, advanced once, in
   * one order, as the last statement before COMMIT. A savepoint has its own,
   * merged into its parent's only when it succeeds. `./counters.ts` says why a
   * write inside a unit only records them.
   */
  pending: Pending;
};

/**
 * Drizzle over a transaction somebody else opened and is holding. khipu-private#146.
 *
 * THIS IS WHAT MAKES `Store.transaction` MEAN ANYTHING HERE. `checkedOut` above
 * takes its OWN connection, so a write issued through it during an open
 * transaction lands on a different backend — outside the transaction, committed
 * on its own, and invisible to the rollback. `src/domain/store.ts` § transaction
 * states the whole consequence.
 *
 * ONE OBJECT FOR THE WHOLE TRANSACTION, never rebuilt per call, because it is
 * the thing that carries the nesting depth. See `Held.tx`.
 */
function boundTo(tx: Tx): Runner {
  return (run) => run(tx);
}

/**
 * The facts a re-import owns, and therefore the only ones an upsert replaces.
 *
 * The SQLite adapter carries the argument, and it is the same one: AGENTS.md §
 * Traps → Persistence says an import must refresh the facts it owns, and khipu-private#146
 * separately requires that price enrichment survive a re-import — so this is a
 * LIST and not a spread of the incoming row. Duplicated rather than shared
 * because the two adapters hand it to different builders, and a shared constant
 * typed for one dialect is how a helper ends up importing the other's schema.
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
   `meta.save` above already states the rule and the reason: a patch naming
   three columns must not clear the other eight, while a form genuinely clears a
   field by sending null. khipu-private#145's patches are the same shape — `EmployerInput.price`
   is `undefined` to leave a share price alone and `null` to take a stale one off
   file, which has to be possible because every Scenario figure on the screen
   rests on it.

   IT IS A FUNCTION RATHER THAN AN INLINE `Object.fromEntries` AT SEVEN CALL
   SITES, because seven copies of a filter is seven chances for one of them to
   be written as `if (value)` — which drops `null`, `0` and `""`. A strike of
   zero is a nil-cost plan and a hurdle of zero is a real hurdle.
=========================================================================== */
function defined<T extends object>(patch: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}


/* BOTH BATCHES BOUND THE READ AND WRITE SIDES TO ONE CLIENT, and this is khipu-private#146's
   version. khipu-private#145 reached the same place by parking `held`/`heldClient` in mutable
   variables that `transaction()` sets and clears, and its own comment named what
   that costs: `Promise.all([store.transaction(…), accounts.list()])` puts the
   unrelated list inside the transaction and rolls it back with it. Passing the
   held client to a SECOND store, as below, has no such window — the outer store
   is never re-bound — so that caveat does not survive into the merged result.

   THE ARGUMENT khipu-private#145 MADE FOR WHY THE READS NEED THE RAW CLIENT IS THE SAME ONE
   AND IS WHY BOTH ARRIVED HERE: `applyStructure` creates a parent category and
   then re-derives the tree to re-parent children under it, and on a second
   connection the second step reads a tree the first has not joined. Postgres
   only; green on SQLite, which is the divergence class ADR-0004 names. */
/**
 * Build the repository set for one user, on this adapter.
 *
 * `held` IS THE TRANSACTION'S CLIENT, AND IT IS THE ONLY THING khipu-private#146 CHANGED
 * ABOUT THIS FUNCTION'S SIGNATURE. `Store.transaction` checks out one client,
 * issues `BEGIN` on it, and builds a second store over it — this one — so that
 * every read and write the callback makes lands on the same backend as the open
 * transaction. Absent it, nothing below behaves differently from before.
 */
export function createStore(userId: UserId, held?: Held): Store {
  /* THE LOCAL NAME IS WHAT EVERY METHOD BELOW USES, so the whole body is
     written once and works both bound and unbound. `boundTo` reuses the open
     transaction; `checkedOut` takes its own connection, which is correct
     everywhere except inside a transaction and catastrophic inside one. */
  const onClient: Runner = held ? boundTo(held.tx) : checkedOut;
  /* ADR-0043, #131: a write to this reader's own data advances its counters. */
  const writing = writer(onClient, userId, held?.pending);
  /* AND THE READ SIDE TAKES THE SAME CONNECTION. A report issued inside a
     transaction through an independent checkout cannot see the transaction's
     own uncommitted rows under read-committed — `./reporting.ts` § run carries
     the consequence, which is a dry run that answers differently on the two
     adapters with both looking like they work. */
  const reports = postgresReporting(userId, held?.client);

  const ownedAccount = (id: string) =>
    and(eq(schema.accounts.id, id), eq(schema.accounts.userId, userId));

  const ownedCategory = (id: string) =>
    and(eq(schema.categories.id, id), eq(schema.categories.userId, userId));

  /**
   * A transaction may only be written into an account this scope owns.
   *
   * The SQLite adapter carries the argument in full. The short version: a
   * foreign key says the account EXISTS and nothing about whose it is, and
   * `tx_account_external` is unique on `(account_id, external_id)` WITHOUT
   * `user_id` — deliberately, since that is the importer's idempotency key — so
   * an upsert naming another user's account takes the `DO UPDATE` branch and
   * rewrites their row rather than failing.
   *
   * IT RUNS ON THE CALLER'S CLIENT, not on a second checkout, which is the one
   * thing this side has to do differently. Both statements have to land on the
   * same backend or the check is against a different snapshot from the write —
   * and `withPostgresClient` is the only thing that hands out a client, so the
   * guard takes the one already in hand.
   */
  /* `Tx` RATHER THAN `Tx` SINCE khipu-private#145, so the guard runs on a transaction's
     client as readily as on a bare one — which it now has to, because
     `transaction()` parks a `PgTransaction` where the repositories expect a
     client and `create`/`upsert` are exactly the calls a composed write makes. */
  /**
   * A budget may only be set on a category this scope owns.
   *
   * THE SAME ARGUMENT AS `requireOwnedAccount` BELOW, one table along: a foreign
   * key says the parent row EXISTS and nothing about whose it is. It runs on the
   * CALLER'S CLIENT for the same reason that one does — both statements have to
   * land on the same backend, or the check is against a different snapshot from
   * the write. `clear` needs no equivalent: its WHERE clause already carries the
   * user id, so another reader's row is simply not found.
   */
  async function requireOwnedCategory(tx: Tx, categoryId: string): Promise<void> {
    const [owned] = await tx.select({ id: schema.categories.id }).from(schema.categories)
      .where(ownedCategory(categoryId)).limit(1);
    if (!owned) {
      throw new Error(
        `Not found, or not yours. Scope ${userId} attempted to budget `
        + `category ${categoryId}.`,
      );
    }
  }

  async function requireOwnedAccount(tx: Tx, accountId: string): Promise<void> {
    const [owned] = await tx.select({ id: schema.accounts.id }).from(schema.accounts)
      .where(ownedAccount(accountId)).limit(1);
    if (!owned) {
      throw new Error(
        `Not found, or not yours. Scope ${userId} attempted to write a transaction `
        + `into account ${accountId}.`,
      );
    }
  }

  /* ---------------------------------------------------------------------
     khipu-private#144: the property and loan aggregates. Six tables, one predicate each.

     Identical to the SQLite half and for the same reason, which that file
     states: `property_costs.property_id` references `properties.id` and says
     nothing about whose property it is, so the tenancy predicate is in the
     WHERE clause of every statement rather than in a foreign key.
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

  /** Only what the caller supplied. `undefined` dropped, `null` kept. */
  const supplied = <T extends object>(patch: T) =>
    Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));

  /** The row an update produced, or a refusal naming what was attempted. */
  const updated = <Row>(row: Row | undefined, what: string, id: number | string): Row => {
    if (!row) {
      throw new Error(
        `Not found, or not yours. Scope ${userId} attempted to update ${what} ${id}.`,
      );
    }
    return row;
  };

  const store: Store = {
    users: {
      async ensure(user: NewUser = {}): Promise<User> {
        /* THE ID IS SUPPLIED, for the reason the SQLite adapter gives: this
           repository was built FOR a user id, so a generated one would create a
           second user and leave the scope's own row missing — with every
           subsequent insert failing on a foreign key while a `users` row
           plainly existed.

           AND IT IS ONE STATEMENT HERE RATHER THAN THE SQLITE READ-THEN-WRITE.
           `ON CONFLICT (id) DO UPDATE` is atomic, and the update set is built
           from the supplied fields only so that a login knowing less than the
           previous one cannot blank an email — or, worse, a `wrapped_dek`,
           which would make that user's stored credentials undecryptable for
           good. */
        return onClient(async (tx) => {
          const changes = Object.fromEntries(
            Object.entries(user).filter(([, value]) => value !== undefined),
          );
          const insert = tx.insert(schema.users).values({ ...user, id: userId });
          const [row] = Object.keys(changes).length === 0
            /* NOTHING TO UPDATE STILL HAS TO RETURN THE ROW. `DO NOTHING`
               returns no rows at all on a conflict, so `ensure()` with no
               argument would resolve `undefined` on the second call —
               idempotent in the useless direction. Updating the id to itself
               is the no-op that still returns. */
            ? await insert.onConflictDoUpdate({
              target: schema.users.id, set: { id: userId },
            }).returning()
            : await insert.onConflictDoUpdate({
              target: schema.users.id, set: changes,
            }).returning();
          return row!;
        });
      },

      async current(): Promise<User | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.users)
            .where(eq(schema.users.id, userId)).limit(1);
          return row;
        });
      },

      async touch(at = Math.floor(Date.now() / 1000)): Promise<void> {
        // Seconds, not milliseconds, exactly as on SQLite: `last_seen_at` is an
        // integer of seconds in both schemas and ADR-0004 refuses to make these
        // columns `timestamptz` because every reader does integer arithmetic on
        // them.
        await onClient(async (tx) => {
          await tx.update(schema.users).set({ lastSeenAt: at })
            .where(eq(schema.users.id, userId));
        });
      },

      async endSessions(at: number): Promise<void> {
        /* `greatest`, not a plain set: the port says the cutoff never moves backwards. */
        await onClient(async (tx) => {
          await tx.update(schema.users)
            .set({ sessionsValidAfter: sql`greatest(coalesce(${schema.users.sessionsValidAfter}, 0), ${at}::integer)` })
            .where(eq(schema.users.id, userId));
        });
      },
    },

    accounts: {
      async create(account: NewAccount): Promise<Account> {
        return writing(["accounts"], async (tx) => {
          const [row] = await tx.insert(schema.accounts)
            .values({ ...account, userId }).returning();
          return row!;
        });
      },

      async update(id: string, changes: Partial<NewAccount>): Promise<Account> {
        // The user id is in the WHERE clause rather than checked beforehand,
        // and the throw rather than an undefined is deliberate; the SQLite
        // adapter carries the argument, which is `src/lib/scope.ts`'s.
        return writing(["accounts"], async (tx) => {
          const [row] = await tx.update(schema.accounts).set(changes)
            .where(ownedAccount(id)).returning();
          if (!row) {
            throw new Error(
              `Not found, or not yours. Scope ${userId} attempted to update account ${id}.`,
            );
          }
          return row;
        });
      },

      async find(id: string): Promise<Account | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.accounts)
            .where(ownedAccount(id)).limit(1);
          return row;
        });
      },

      async list(): Promise<Account[]> {
        return onClient((tx) => tx.select().from(schema.accounts)
          .where(eq(schema.accounts.userId, userId))
          .orderBy(schema.accounts.name, schema.accounts.id));
      },

      async remove(id: string): Promise<void> {
        await writing(["accounts", "transactions", "holdings"], async (tx) => {
          await tx.delete(schema.accounts).where(ownedAccount(id));
        });
      },

      async upsertBySourceKey(sourceKey: string, account: NewAccount): Promise<Account> {
        /* khipu-private#146. Keyed on `(user_id, source_key)` and not on the id, and the
           `DO UPDATE` set built from what arrived — the SQLite adapter carries
           both arguments, and the one worth repeating is `institution`: the
           rollup matches it against a period's `coversSources`, so a row that
           kept "TradeRepublic" while the importer writes "traderepublic"
           silently stops matching and the reconstructed month double-counts. */
        const changes = Object.fromEntries(
          Object.entries(account).filter(([, value]) => value !== undefined),
        );
        /* ONLY WHEN SOMETHING DIFFERS (`./counters.ts` § differs), so a sync
           re-filing the same account advances nothing. An unchanged row returns
           nothing from the upsert — `DO NOTHING` would not either — and the
           caller still needs it to write transactions against, so it is read. */
        const { row } = await writing(["accounts"], async (tx) => {
          const [written] = await tx.insert(schema.accounts).values({ ...account, userId, sourceKey })
            .onConflictDoUpdate({
              target: [schema.accounts.userId, schema.accounts.sourceKey],
              set: Object.keys(changes).length ? changes : { sourceKey },
              setWhere: differs(schema.accounts, changes),
            }).returning();
          if (written) return { row: written, changed: true };
          const [stored] = await tx.select().from(schema.accounts).where(and(
            eq(schema.accounts.userId, userId), eq(schema.accounts.sourceKey, sourceKey),
          )).limit(1);
          return { row: stored!, changed: false };
        }, (r) => r.changed);
        return row;
      },
    },

    transactions: {
      async create(transaction: NewTransaction): Promise<Transaction> {
        return writing(["transactions"], async (tx) => {
          await requireOwnedAccount(tx, transaction.accountId);
          const [row] = await tx.insert(schema.transactions)
            .values({ ...transaction, userId }).returning();
          return row!;
        });
      },

      async upsert(incoming: NewTransaction): Promise<Upserted> {
        /* `xmax = 0` IS HOW POSTGRES TELLS THE TRUTH ABOUT AN UPSERT, and it is
           why this is one statement where SQLite needs two.

           AGENTS.md § Traps → Persistence records the SQLite side: "Upserts
           report `changes > 0` whether they inserted or updated. Snapshot the
           existing keys first if you want to count new rows honestly." That
           workaround is a read followed by a write, and ADR-0004 warns that
           exactly this kind of workaround must not be transliterated, because
           "Postgres agrees with neither" of the two recorded divergences.

           It agrees with this one differently rather than not at all. Every
           row carries `xmax`, the id of the transaction that deleted or locked
           it; for a freshly inserted row it is 0, and for a row that
           `ON CONFLICT DO UPDATE` just updated it is the current transaction's
           id. So `xmax = 0` in the RETURNING clause is the answer, computed by
           the same statement that did the work — no race, no second round
           trip, and the flag cannot disagree with the row the way a snapshot
           can.

           IT IS A SYSTEM COLUMN AND THEREFORE NOT IN THE SCHEMA, which is why
           this is a `sql` fragment rather than a column reference. It is
           documented, stable across every Postgres this will ever run on, and
           the standard answer to this exact question. khipu-private#146 re-proves the
           idempotency claim on Postgres rather than assuming it carries over,
           and this is the line it will be re-proving. */
        /* ONLY WHEN SOMETHING DIFFERS (`./counters.ts` § differs): a re-import
           of a row exactly as stored updates nothing, RETURNS nothing, and is
           read back instead, with `inserted` false and no counter moved. */
        const set = transactionConflictSet(incoming);
        const upserted = await writing(["transactions"], async (tx) => {
          await requireOwnedAccount(tx, incoming.accountId);
          const [row] = await tx.insert(schema.transactions)
            .values({ ...incoming, userId })
            .onConflictDoUpdate({
              target: [schema.transactions.accountId, schema.transactions.externalId],
              set,
              setWhere: differs(schema.transactions, set),
            })
            .returning({
              id: schema.transactions.id,
              userId: schema.transactions.userId,
              accountId: schema.transactions.accountId,
              date: schema.transactions.date,
              amount: schema.transactions.amount,
              currency: schema.transactions.currency,
              description: schema.transactions.description,
              counterparty: schema.transactions.counterparty,
              externalId: schema.transactions.externalId,
              categoryId: schema.transactions.categoryId,
              isInternal: schema.transactions.isInternal,
              internalReason: schema.transactions.internalReason,
              transferPeerAccountId: schema.transactions.transferPeerAccountId,
              securityId: schema.transactions.securityId,
              quantity: schema.transactions.quantity,
              pricePerShare: schema.transactions.pricePerShare,
              movement: schema.transactions.movement,
              ruleId: schema.transactions.ruleId,
              manualCategory: schema.transactions.manualCategory,
              isManual: schema.transactions.isManual,
              subscriptionId: schema.transactions.subscriptionId,
              subscriptionLocked: schema.transactions.subscriptionLocked,
              note: schema.transactions.note,
              importedAt: schema.transactions.importedAt,
              taxOf: schema.transactions.taxOf,
              taxCountry: schema.transactions.taxCountry,
              paidOn: schema.transactions.paidOn,
              country: schema.transactions.country,
              originalAmount: schema.transactions.originalAmount,
              originalCurrency: schema.transactions.originalCurrency,
              route: schema.transactions.route,
              inserted: sql<boolean>`xmax = 0`,
            });

          if (row) {
            const { inserted, ...transaction } = row;
            return { transaction, inserted, changed: true };
          }
          const [stored] = await tx.select().from(schema.transactions).where(and(
            eq(schema.transactions.userId, userId),
            eq(schema.transactions.accountId, incoming.accountId),
            eq(schema.transactions.externalId, incoming.externalId),
          )).limit(1);
          return { transaction: stored!, inserted: false, changed: false };
        }, (r) => r.changed);
        return { transaction: upserted.transaction, inserted: upserted.inserted };
      },

      async find(id: number): Promise<Transaction | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.transactions).where(and(
            eq(schema.transactions.userId, userId),
            eq(schema.transactions.id, id),
          )).limit(1);
          return row;
        });
      },

      async list(filter: { accountId?: string; limit?: number } = {}): Promise<Transaction[]> {
        const where = filter.accountId
          ? and(
            eq(schema.transactions.userId, userId),
            eq(schema.transactions.accountId, filter.accountId),
          )
          : eq(schema.transactions.userId, userId);

        return onClient((tx) => {
          const query = tx.select().from(schema.transactions).where(where)
            // `id` breaks the tie: `date` is a day, and a day holds many rows.
            .orderBy(desc(schema.transactions.date), desc(schema.transactions.id));
          return filter.limit === undefined ? query : query.limit(filter.limit);
        });
      },

      async remove(id: number): Promise<void> {
        /* khipu-private#148. The same shape as `accounts.remove` above — the SQLite copy
           carries the argument for why an absent row resolves rather than
           throwing, and for why what may be deleted at all is the caller's
           decision and not this method's. */
        await writing(["transactions"], (tx) => tx.delete(schema.transactions).where(and(
          eq(schema.transactions.userId, userId),
          eq(schema.transactions.id, id),
        )));
      },

      async enrich(id: number, facts: {
        securityId: string; quantity: number; pricePerShare: number;
      }): Promise<void> {
        /* khipu-private#146. Three columns and deliberately not the amount; ownership in the
           WHERE clause and a throw on no-row. The SQLite adapter carries both
           arguments, and `../../domain/transactions.ts` § enrich carries the
           one that matters: these are exactly the three `IMPORTER_OWNS`
           refuses to touch, so widening that list destroys this enrichment on
           the next bank sync. */
        await writing(["transactions"], async (tx) => {
          const [row] = await tx.update(schema.transactions).set(facts).where(and(
            eq(schema.transactions.userId, userId),
            eq(schema.transactions.id, id),
          )).returning({ id: schema.transactions.id });
          if (!row) {
            throw new Error(
              `Not found, or not yours. Scope ${userId} attempted to enrich transaction ${id}.`,
            );
          }
        });
      },

      async reclassify(id: number, patch: {
        isInternal?: boolean; internalReason?: InternalReason | null;
        categoryId?: string | null;
        transferPeerAccountId?: string | null; ruleId?: number | null;
        /* wip/147-ai-goals: see the type in `src/domain/transactions.ts`. */
        manualCategory?: boolean;
      }): Promise<void> {
        const changes = Object.fromEntries(
          Object.entries(patch).filter(([, value]) => value !== undefined),
        );

        /* A ROW THAT STOPS BEING INTERNAL STOPS HAVING AN AUTHOR FOR IT, unless the
           caller names one. `internal_reason = 'manual'` on a row that is not
           internal would go on shielding a flag that is gone. */
        if (patch.isInternal === false && patch.internalReason === undefined) {
          changes.internalReason = null;
        }

        await writing(["transactions"], async (tx) => {
          /* khipu-private#146. THE PEER ACCOUNT IS CHECKED, AND ON THE CALLER'S CLIENT.
             `transfer_peer_account_id` is a foreign key to `accounts.id`, so it
             says the account EXISTS and nothing about whose it is — the same gap
             `requireOwnedAccount` exists for, and the one that let a scope write
             a transaction into another user's account on BOTH adapters until a
             review found it. Both statements have to land on the same backend or
             the check is against a different snapshot from the write, which is
             why the guard takes the client already in hand rather than taking a
             second checkout.

             `null` IS ALLOWED AND UNCHECKED: clearing the peer is what
             un-netting a pair does, and there is nothing to own. */
          if (patch.transferPeerAccountId) {
            await requireOwnedAccount(tx, patch.transferPeerAccountId);
          }
          /* NOTHING SUPPLIED MEANS NOTHING WRITTEN — `set: {}` is a syntax
             error in the builder and this is an UPDATE, so there is no row to
             create. The ownership check has already run, which is the part an
             empty patch still deserves. */
          if (!Object.keys(changes).length) return;

          const [row] = await tx.update(schema.transactions).set(changes).where(and(
            eq(schema.transactions.userId, userId),
            eq(schema.transactions.id, id),
          )).returning({ id: schema.transactions.id });
          if (!row) {
            throw new Error(
              `Not found, or not yours. Scope ${userId} attempted to reclassify transaction ${id}.`,
            );
          }
        });
      },

      /* --- khipu-private#145 --- */
      async recategorise(fromIds: string[], intoId: string | null): Promise<void> {
        if (!fromIds.length) return;
        await writing(["transactions"], async (tx) => {
          await tx.update(schema.transactions).set({ categoryId: intoId }).where(and(
            eq(schema.transactions.userId, userId),
            inArray(schema.transactions.categoryId, fromIds),
          ));
        });
      },

      async applyCategories(
        changes: ReadonlyArray<{ id: number; categoryId: string | null; ruleId: number | null }>,
      ): Promise<void> {
        if (!changes.length) return;
        /* ONE STATEMENT PER ROW, INSIDE ONE TRANSACTION, AND THE COST IS REAL
           HERE IN A WAY IT IS NOT ON SQLITE. A sweep over a real history
           re-files a few hundred rows at most — the caller hands over only what
           MOVED, which `src/domain/transactions.ts` states is its
           responsibility — so this is a few hundred round trips inside a held
           transaction rather than twelve thousand. A single
           `UPDATE … FROM (VALUES …)` would be one, and it would be the one
           place in this adapter that assembled a values list by hand; the
           honest trade is to leave it until a measurement asks for it, which is
           what `src/db/allocations.ts` says in capitals about assuming a
           rewrite helps.

           THE TRANSACTION IS THE POINT, NOT THE BATCHING. A half-applied sweep
           leaves rows filed by a rule that no longer covers them, and nothing
           on any screen distinguishes that from a rule that never fired. */
        await writing(["transactions"], (tx) => tx.transaction(async (inner) => {
          for (const change of changes) {
            await inner.update(schema.transactions)
              .set({ categoryId: change.categoryId, ruleId: change.ruleId })
              .where(and(
                eq(schema.transactions.userId, userId),
                eq(schema.transactions.id, change.id),
              ));
          }
        }));
      },
      /* --- end khipu-private#145 --- */

      /* --- wip/147-subs: the three subscription-attach writes ------------ */
      async attachToSubscription(subscriptionId: number, transactionIds: number[]): Promise<void> {
        if (!transactionIds.length) return;
        await writing(["transactions"], async (tx) => {
          await tx.update(schema.transactions)
            .set({ subscriptionId })
            .where(and(
              eq(schema.transactions.userId, userId),
              inArray(schema.transactions.id, transactionIds),
              // A locked row is a decision a human already made, including a
              // decision that it belongs nowhere. Ignoring the lock here would
              // make every manual correction temporary until the next
              // detection run reversed it.
              eq(schema.transactions.subscriptionLocked, false),
            ));
        });
      },

      async pinToSubscription(transactionId: number, subscriptionId: number | null): Promise<void> {
        // ALWAYS LOCKS, EVEN WHEN DETACHING. `null` is a reader saying "not
        // this one", which the automatic matcher must respect exactly as much
        // as an attachment.
        await writing(["transactions"], async (tx) => {
          await tx.update(schema.transactions)
            .set({ subscriptionId, subscriptionLocked: true })
            .where(and(
              eq(schema.transactions.userId, userId),
              eq(schema.transactions.id, transactionId),
            ));
        });
      },

      async releaseSubscription(subscriptionId: number): Promise<void> {
        // Called before the subscription row is deleted, so the transactions
        // survive as ordinary bank history rather than staying locked against a
        // tracker that no longer exists — `ON DELETE SET NULL` clears the id on
        // its own but cannot clear the lock.
        await writing(["transactions"], async (tx) => {
          await tx.update(schema.transactions)
            .set({ subscriptionId: null, subscriptionLocked: false })
            .where(and(
              eq(schema.transactions.userId, userId),
              eq(schema.transactions.subscriptionId, subscriptionId),
            ));
        });
      },
      /* --- end wip/147-subs ------------------------------------------------ */
    },

    categories: {
      async create(category: NewCategory): Promise<Category> {
        return onClient(async (tx) => {
          const [row] = await tx.insert(schema.categories)
            .values({ ...category, userId }).returning();
          return row!;
        });
      },

      async update(id: string, changes: Partial<NewCategory>): Promise<Category> {
        return onClient(async (tx) => {
          const [row] = await tx.update(schema.categories).set(changes)
            .where(ownedCategory(id)).returning();
          if (!row) {
            throw new Error(
              `Not found, or not yours. Scope ${userId} attempted to update category ${id}.`,
            );
          }
          return row;
        });
      },

      async find(id: string): Promise<Category | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.categories)
            .where(ownedCategory(id)).limit(1);
          return row;
        });
      },

      /* --- khipu-private#145 --- The four bulk writes a delete, a merge and a reorder are
         made of. `src/domain/categories.ts` carries the argument for why they
         take an array and why, unlike `update` above, they do not throw on a
         row that has since gone. An empty list is a no-op rather than a
         statement: `inArray` over nothing is not a predicate any dialect will
         accept, and "move no categories" is a reachable call from a preview
         whose set turned out to be empty. --- */
      async setBucket(ids: string[], bucket: string): Promise<void> {
        if (!ids.length) return;
        await onClient(async (tx) => {
          await tx.update(schema.categories).set({ bucket }).where(and(
            eq(schema.categories.userId, userId),
            inArray(schema.categories.id, ids),
          ));
        });
      },

      async reparent(ids: string[], parentId: string | null, bucket: string): Promise<void> {
        if (!ids.length) return;
        // The parent and the bucket in ONE statement, which is the point: a
        // child's row carries a copy of its parent's bucket and the rollup reads
        // the copy, so a re-parent that landed without it would leave one area
        // of spending split across two buckets with nothing on screen saying so.
        await onClient(async (tx) => {
          await tx.update(schema.categories).set({ parentId, bucket }).where(and(
            eq(schema.categories.userId, userId),
            inArray(schema.categories.id, ids),
          ));
        });
      },

      async remove(ids: string[]): Promise<void> {
        if (!ids.length) return;
        await onClient(async (tx) => {
          await tx.delete(schema.categories).where(and(
            eq(schema.categories.userId, userId),
            inArray(schema.categories.id, ids),
          ));
        });
      },

      async reorder(orderedIds: string[]): Promise<void> {
        if (!orderedIds.length) return;
        /* ONE STATEMENT PER ROW, INSIDE ONE TRANSACTION, and the round trips are
           bounded by what a reader can drag: `PARENTS_PER_PAGE` is ten and the
           longest real list is about forty. A single `UPDATE … FROM (VALUES …)`
           would be one round trip and would be the one place in this file that
           built a values list by hand — and a reorder is not on a hot path.
           The transaction is what stops a half-applied drag leaving two
           categories at the same position and one at none. */
        await onClient((tx) => tx.transaction(async (inner) => {
          for (const [index, id] of orderedIds.entries()) {
            await inner.update(schema.categories).set({ sortOrder: index + 1 })
              .where(and(eq(schema.categories.userId, userId), eq(schema.categories.id, id)));
          }
        }));
      },
      /* --- end khipu-private#145 --- */
    },

    periods: {
      async create(period: NewPeriod, lines: NewPeriodLine[] = []): Promise<StoredPeriod> {
        /* ONE TRANSACTION, FOR THE REASON THE SQLITE ADAPTER GIVES: a header
           without its lines is invisible to the rollup rather than merely
           incomplete, so landing one write and losing the other produces a month
           that exists in the table and nowhere on screen.

           AND IT IS `tx.transaction` ON THE CLIENT ALREADY IN HAND, not a second
           checkout. `BEGIN` and the statements after it have to reach the same
           backend or the transaction is not one — which is the whole reason
           `onClient` binds Drizzle to one checked-out client rather than to the
           pool. */
        return onClient((tx) => tx.transaction(async (inner) => {
          const [stored] = await inner.insert(schema.periods)
            .values({ ...period, userId }).returning();
          if (lines.length) {
            await inner.insert(schema.periodLines)
              .values(lines.map((line) => ({ ...line, userId, periodId: stored!.id })));
          }
          return stored!;
        }));
      },

      async upsert(period: NewPeriod, lines: NewPeriodLine[] = []): Promise<StoredPeriod> {
        /* ONE TRANSACTION, for the reason `create` above gives, with an
           `onConflictDoUpdate` on each insert instead of a plain one. khipu-private#149.
           `../../domain/periods.ts` carries the argument for which columns are
           deliberately excluded from each SET list — `key` and `category`
           because they are the identity a re-run matches on, `source` and
           `coversSources` because they are not this caller's to restate. */
        return onClient((tx) => tx.transaction(async (inner) => {
          const [stored] = await inner.insert(schema.periods)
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
            .returning();

          for (const line of lines) {
            await inner.insert(schema.periodLines)
              .values({ ...line, userId, periodId: stored!.id })
              .onConflictDoUpdate({
                target: [schema.periodLines.periodId, schema.periodLines.category],
                // `note` absent, for the reason the SQLite adapter's copy gives.
                set: { bucket: line.bucket, amount: line.amount },
              });
          }
          return stored!;
        }));
      },

      async list(): Promise<StoredPeriod[]> {
        return onClient((tx) => tx.select().from(schema.periods)
          .where(eq(schema.periods.userId, userId))
          .orderBy(asc(schema.periods.key), asc(schema.periods.id)));
      },

      async lines(): Promise<StoredPeriodLine[]> {
        return onClient((tx) => tx.select().from(schema.periodLines)
          .where(eq(schema.periodLines.userId, userId))
          .orderBy(asc(schema.periodLines.id)));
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
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.meta)
            .where(eq(schema.meta.userId, userId)).limit(1);
          return row;
        });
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

        return writing(["settings"], async (tx) => {
          const [row] = await tx.insert(schema.meta).values({ ...changes, userId })
            .onConflictDoUpdate({
              target: schema.meta.userId,
              // `set: {}` is a syntax error in the builder and `save({})` is a
              // reachable call — the SQLite half says why the no-op is this.
              set: Object.keys(changes).length ? changes : { userId },
            })
            .returning();
          /* ALWAYS EXACTLY ONE ROW: an upsert on a primary key either inserts
             or updates, and `returning()` yields the row either way. The
             assertion is that guarantee written down rather than a hope — an
             empty result would mean the conflict target had stopped matching
             the key, and failing here beats handing the settings page an
             undefined profile. */
          return row!;
        });
      },
    },

    splits: {
      async replace(transactionId: number, splits: NewSplit[]): Promise<void> {
        /* THE OWNERSHIP CHECK AND THE THREE WRITES ARE ALL ON ONE CLIENT, INSIDE
           ONE TRANSACTION, which is stronger than the SQLite side manages and is
           free here. There the check is a read before the transaction opens,
           because `better-sqlite3`'s `.transaction()` takes a synchronous
           callback and the connection is single-writer anyway; here the client is
           already checked out, so the check runs against the same snapshot as the
           writes. The domain rules above this live in `src/db/allocations.ts` on
           both adapters. */
        /* AN EMPTY REPLACE ADVANCES NOTHING, as on SQLite: it clears no category
           (above) and so moves no figure performance reads. */
        await writing(splits.length ? ["transactions"] : [], (tx) => tx.transaction(async (inner) => {
          const [parent] = await inner.select({ id: schema.transactions.id })
            .from(schema.transactions)
            .where(and(
              eq(schema.transactions.userId, userId),
              eq(schema.transactions.id, transactionId),
            )).limit(1);
          if (!parent) {
            throw new Error(
              `Not found, or not yours. Scope ${userId} attempted to split `
              + `transaction ${transactionId}.`,
            );
          }

          await inner.delete(schema.transactionSplits).where(and(
            eq(schema.transactionSplits.userId, userId),
            eq(schema.transactionSplits.transactionId, transactionId),
          ));

          if (splits.length) {
            /* ONE MULTI-ROW INSERT RATHER THAN A LOOP, which is where the two
               adapters diverge for a reason that is not style: on SQLite a
               statement per part is a function call, and here it is a round trip
               per part inside a held transaction. */
            await inner.insert(schema.transactionSplits).values(splits.map((split) => ({
              userId,
              transactionId,
              categoryId: split.categoryId,
              amount: split.amount,
              note: split.note ?? null,
            })));

            // The parent's own category stops meaning anything once it is split;
            // the SQLite adapter carries the argument, including why clearing is
            // not undone by an empty replace.
            await inner.update(schema.transactions).set({ categoryId: null })
              .where(and(
                eq(schema.transactions.userId, userId),
                eq(schema.transactions.id, transactionId),
              ));
          }
        }));
      },

      async list(transactionId: number): Promise<TransactionSplit[]> {
        return onClient((tx) => tx.select().from(schema.transactionSplits).where(and(
          eq(schema.transactionSplits.userId, userId),
          eq(schema.transactionSplits.transactionId, transactionId),
        )).orderBy(asc(schema.transactionSplits.id)));
      },

      /* --- khipu-private#145 --- */
      async recategorise(fromIds: string[], intoId: string | null): Promise<void> {
        if (!fromIds.length) return;
        await onClient(async (tx) => {
          await tx.update(schema.transactionSplits).set({ categoryId: intoId }).where(and(
            eq(schema.transactionSplits.userId, userId),
            inArray(schema.transactionSplits.categoryId, fromIds),
          ));
        });
      },
      /* --- end khipu-private#145 --- */

      /* -- khipu-private#144: one part by its own id. `src/domain/splits.ts` says why. -- */
      async find(id: number): Promise<TransactionSplit | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.transactionSplits).where(and(
            eq(schema.transactionSplits.userId, userId),
            eq(schema.transactionSplits.id, id),
          )).limit(1);
          return row;
        });
      },
    },

    /* -- khipu-private#144: property, and the debt against it ----------------------- */

    properties: {
      async create(property: NewProperty): Promise<Property> {
        return onClient(async (tx) => {
          const [row] = await tx.insert(schema.properties)
            .values({ ...property, userId }).returning();
          return row!;
        });
      },

      async find(id: number): Promise<Property | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.properties)
            .where(ownedProperty(id)).limit(1);
          return row;
        });
      },

      async update(id: number, changes: Partial<NewProperty>): Promise<Property> {
        // A patch naming nothing is a read: `set: {}` is a builder error rather
        // than a no-op, and the property form can post one. The SQLite half
        // carries the argument.
        const patch = supplied(changes);
        return onClient(async (tx) => {
          const [row] = Object.keys(patch).length
            ? await tx.update(schema.properties).set(patch)
              .where(ownedProperty(id)).returning()
            : await tx.select().from(schema.properties).where(ownedProperty(id)).limit(1);
          return updated(row, "property", id);
        });
      },

      async remove(id: number): Promise<void> {
        // Costs, instalments, valuations and dismissals cascade; a loan is
        // DETACHED by `ON DELETE SET NULL` and survives. `src/db/schema.ts`
        // argues the asymmetry and the SQLite half restates it.
        await onClient(async (tx) => {
          await tx.delete(schema.properties).where(ownedProperty(id));
        });
      },

      async list(): Promise<Property[]> {
        return onClient((tx) => tx.select().from(schema.properties)
          .where(eq(schema.properties.userId, userId))
          .orderBy(asc(schema.properties.id)));
      },

      async addCost(cost: NewPropertyCost): Promise<PropertyCost> {
        return onClient(async (tx) => {
          const [row] = await tx.insert(schema.propertyCosts)
            .values({ ...cost, userId }).returning();
          return row!;
        });
      },

      async findCost(id: number): Promise<PropertyCost | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.propertyCosts)
            .where(ownedPropertyCost(id)).limit(1);
          return row;
        });
      },

      async updateCost(
        id: number, changes: Partial<NewPropertyCost>,
      ): Promise<PropertyCost> {
        const patch = supplied(changes);
        return onClient(async (tx) => {
          const [row] = Object.keys(patch).length
            ? await tx.update(schema.propertyCosts).set(patch)
              .where(ownedPropertyCost(id)).returning()
            : await tx.select().from(schema.propertyCosts)
              .where(ownedPropertyCost(id)).limit(1);
          return updated(row, "cost", id);
        });
      },

      async removeCost(id: number): Promise<void> {
        await onClient(async (tx) => {
          await tx.delete(schema.propertyCosts).where(ownedPropertyCost(id));
        });
      },

      async costs(): Promise<PropertyCost[]> {
        return onClient((tx) => tx.select().from(schema.propertyCosts)
          .where(eq(schema.propertyCosts.userId, userId))
          .orderBy(asc(schema.propertyCosts.id)));
      },

      async addInstalments(
        instalments: NewPropertyInstalment[],
      ): Promise<PropertyInstalment[]> {
        /* ONE MULTI-ROW INSERT, WHICH HERE IS WHAT MAKES THE PLAN ATOMIC AT ALL
           AND NOT MERELY CHEAP. A loop would be a round trip per instalment
           inside no transaction, so a lost connection halfway through a
           thirty-six-payment plan leaves an outstanding total that looks like a
           real figure. `values([])` is a builder error, so an empty list writes
           nothing — the SQLite half says which caller can reach that. */
        if (!instalments.length) return [];
        return onClient((tx) => tx.insert(schema.propertyInstalments)
          .values(instalments.map((instalment) => ({ ...instalment, userId })))
          .returning());
      },

      async findInstalment(id: number): Promise<PropertyInstalment | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.propertyInstalments)
            .where(ownedInstalment(id)).limit(1);
          return row;
        });
      },

      async updateInstalment(
        id: number, changes: Partial<NewPropertyInstalment>,
      ): Promise<PropertyInstalment> {
        const patch = supplied(changes);
        return onClient(async (tx) => {
          const [row] = Object.keys(patch).length
            ? await tx.update(schema.propertyInstalments).set(patch)
              .where(ownedInstalment(id)).returning()
            : await tx.select().from(schema.propertyInstalments)
              .where(ownedInstalment(id)).limit(1);
          return updated(row, "instalment", id);
        });
      },

      async removeInstalment(id: number): Promise<void> {
        await onClient(async (tx) => {
          await tx.delete(schema.propertyInstalments).where(ownedInstalment(id));
        });
      },

      async instalments(): Promise<PropertyInstalment[]> {
        return onClient((tx) => tx.select().from(schema.propertyInstalments)
          .where(eq(schema.propertyInstalments.userId, userId))
          .orderBy(asc(schema.propertyInstalments.id)));
      },

      async addValuation(valuation: NewPropertyValuation): Promise<PropertyValuation> {
        // `use_for_net_worth` is not settable here; `carryAt` below is how a
        // property comes to be carried at an estimate. The SQLite half says why.
        return onClient(async (tx) => {
          const [row] = await tx.insert(schema.propertyValuations)
            .values({ ...valuation, userId }).returning();
          return row!;
        });
      },

      async findValuation(id: number): Promise<PropertyValuation | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.propertyValuations)
            .where(ownedValuation(id)).limit(1);
          return row;
        });
      },

      async removeValuation(id: number): Promise<void> {
        await onClient(async (tx) => {
          await tx.delete(schema.propertyValuations).where(ownedValuation(id));
        });
      },

      async valuations(): Promise<PropertyValuation[]> {
        return onClient((tx) => tx.select().from(schema.propertyValuations)
          .where(eq(schema.propertyValuations.userId, userId))
          .orderBy(asc(schema.propertyValuations.id)));
      },

      async carryAt(propertyId: number, valuationId: number | null): Promise<void> {
        /* ONE STATEMENT OVER EVERY VALUATION OF THE PROPERTY, and the SQLite
           half carries the argument in full: "at most one marked per property"
           is an invariant across rows, the loop this replaced could leave two
           marked, and `listProperties` takes the first it finds.

           `use_for_net_worth = (id = $n)` IS A BOOLEAN HERE AND AN INTEGER
           THERE, which is the one place the identical builder call produces
           genuinely different SQL semantics — and both are right for their
           column. `false` rather than a comparison against null in the clear
           case, because `id = NULL` is NULL in both dialects and the column is
           NOT NULL in both. */
        await onClient(async (tx) => {
          await tx.update(schema.propertyValuations)
            .set({
              useForNetWorth: valuationId === null
                ? false
                : eq(schema.propertyValuations.id, valuationId),
            })
            .where(and(
              eq(schema.propertyValuations.userId, userId),
              eq(schema.propertyValuations.propertyId, propertyId),
            ));
        });
      },

      async dismissals(propertyId: number): Promise<string[]> {
        return onClient(async (tx) => {
          const rows = await tx
            .select({ key: schema.propertyProposalDismissals.proposalKey })
            .from(schema.propertyProposalDismissals)
            .where(and(
              eq(schema.propertyProposalDismissals.userId, userId),
              eq(schema.propertyProposalDismissals.propertyId, propertyId),
            ))
            // Ordered because one caller returns these keys to a screen rather
            // than folding them into a Set. The SQLite half says which.
            .orderBy(asc(schema.propertyProposalDismissals.proposalKey));
          return rows.map((row) => row.key);
        });
      },

      async dismiss(propertyId: number, key: string): Promise<void> {
        await onClient(async (tx) => {
          await tx.insert(schema.propertyProposalDismissals)
            .values({ userId, propertyId, proposalKey: key })
            // Dismissing twice is not an error. The SQLite half says why.
            .onConflictDoNothing();
        });
      },

      async restore(propertyId: number, key: string): Promise<void> {
        await onClient(async (tx) => {
          await tx.delete(schema.propertyProposalDismissals).where(and(
            eq(schema.propertyProposalDismissals.userId, userId),
            eq(schema.propertyProposalDismissals.propertyId, propertyId),
            eq(schema.propertyProposalDismissals.proposalKey, key),
          ));
        });
      },
    },

    loans: {
      async create(loan: NewLoan): Promise<Loan> {
        return onClient(async (tx) => {
          const [row] = await tx.insert(schema.loans)
            .values({ ...loan, userId }).returning();
          return row!;
        });
      },

      async find(id: number): Promise<Loan | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.loans)
            .where(ownedLoan(id)).limit(1);
          return row;
        });
      },

      async update(id: number, changes: Partial<NewLoan>): Promise<Loan> {
        const patch = supplied(changes);
        return onClient(async (tx) => {
          const [row] = Object.keys(patch).length
            ? await tx.update(schema.loans).set(patch).where(ownedLoan(id)).returning()
            : await tx.select().from(schema.loans).where(ownedLoan(id)).limit(1);
          return updated(row, "loan", id);
        });
      },

      async remove(id: number): Promise<void> {
        // The events go with it: `loan_events.loan_id` is `ON DELETE CASCADE`.
        await onClient(async (tx) => {
          await tx.delete(schema.loans).where(ownedLoan(id));
        });
      },

      async list(): Promise<Loan[]> {
        // Closed loans included and the caller filters; the SQLite half says why.
        return onClient((tx) => tx.select().from(schema.loans)
          .where(eq(schema.loans.userId, userId))
          .orderBy(asc(schema.loans.id)));
      },

      async addEvent(event: NewLoanEvent): Promise<LoanEvent> {
        return onClient(async (tx) => {
          const [row] = await tx.insert(schema.loanEvents)
            .values({ ...event, userId }).returning();
          return row!;
        });
      },

      async findEvent(id: number): Promise<LoanEvent | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.loanEvents)
            .where(ownedLoanEvent(id)).limit(1);
          return row;
        });
      },

      async removeEvent(id: number): Promise<void> {
        await onClient(async (tx) => {
          await tx.delete(schema.loanEvents).where(ownedLoanEvent(id));
        });
      },

      async events(): Promise<LoanEvent[]> {
        return onClient((tx) => tx.select().from(schema.loanEvents)
          .where(eq(schema.loanEvents.userId, userId))
          .orderBy(asc(schema.loanEvents.id)));
      },
    },

    /* ------------------------------------------------------------------ */

    reports,

    /* ==================== khipu-private#146 — IMPORT AND PRICES ======================
       ONE SPREAD RATHER THAN SEVEN BLOCKS, and the runner is passed so that a
       transaction's client reaches all of them. `./sources.ts` argues both. */
    ...sourceRepositories(userId, onClient, held?.pending),

    /* --- #79 --- the Aggregator's application, Consents and consent states. */
    aggregator: aggregatorRepository(userId, onClient),
    /* --- end #79 --- */

    /* --- wip/147-jobs --- */
    jobs: jobRepository(userId, onClient),
    /* --- end wip/147-jobs --- */

    async transaction<T>(run: (tx: Store) => Promise<T>): Promise<T> {
      /* ALREADY INSIDE ONE: A SAVEPOINT. khipu-private#179. Drizzle's own nested
         `.transaction()` on the held transaction issues `SAVEPOINT`, and
         `ROLLBACK TO` + `RELEASE` on a throw, so an inner unit whose error a
         caller catches has its writes undone while the enclosing unit's
         survive. The earlier inline nesting argued that a savepoint "would let
         an inner failure be swallowed" — but swallowing is the caller's act and
         happens identically either way; what differs is whether the inner
         writes stay, and keeping them was the unsafe direction. An outer
         rollback still unwinds everything, released savepoints included.

         THE STORE HANDED DOWN IS REBUILT OVER THE SAVEPOINT'S OWN Drizzle
         object, because that object is what carries the next level's depth. The
         raw-SQL read side keeps the same `client`: a savepoint is the same
         backend. */
      if (held) {
        /* ITS OWN PENDING SET, handed up only once the savepoint is released:
           a rolled-back savepoint's writes are gone, so its counters must not
           advance with the enclosing unit. */
        const pending: Pending = new Set();
        const result = await held.tx.transaction((savepoint) =>
          run(createStore(userId, { client: held.client, tx: savepoint as unknown as Tx, pending })));
        for (const name of pending) held.pending.add(name);
        return result;
      }

      /* THE TRANSACTION IS OPENED BY DRIZZLE AND NOT BY A RAW `BEGIN`, which is
         the whole of what `Held.tx` is about: Drizzle keeps its own nesting
         depth, and a `BEGIN` it did not issue is a `BEGIN` it does not know
         about — so the next `tx.transaction()` inside, in `holdings.replace` or
         `splits.replace`, issues its own `BEGIN`/`COMMIT` pair and commits this
         one out from under the rollback. That is not hypothetical; it is what
         the first version of this method did, and what `npm run test:pg` caught
         while SQLite stayed green.

         DRIZZLE ALSO OWNS THE ROLLBACK, and does the right thing with it: on a
         throw it issues `ROLLBACK` and RE-THROWS the original error, which is
         what `planImport` needs — its unwinding `ROLLBACK` symbol has to reach
         the `catch` that recognises it, not be replaced by a driver message. */
      return withPostgresClient((client) =>
        drizzle(client, { schema }).transaction((tx) =>
          /* THE CAST IS BECAUSE A TRANSACTION IS NOT A DATABASE, and the one
             difference is `$client` — `drizzle()` returns the query surface
             plus that field, and `PgTransaction` is the same surface without
             it. Nothing in this adapter reads `$client`; the repositories use
             select/insert/update/delete/transaction, all of which a
             `PgTransaction` has. Narrowing `Tx` to omit `$client` was the
             alternative and it would loosen the UNBOUND path, which does have
             one, for the sake of the bound one. */
          (async () => {
            const pending: Pending = new Set();
            const result = await run(createStore(userId, { client, tx: tx as unknown as Tx, pending }));
            /* THE LAST STATEMENT BEFORE COMMIT, in the one lock order
               (`./counters.ts`): the unit's counters, once each. A throw above
               skips it, and the rollback takes the writes with it. */
            await advanceCounters(tx as unknown as Tx, userId, pending);
            return result;
          })()));
    },

    /* =======================================================================
       khipu-private#145: EQUITY, RULES AND BUDGETS.

       EVERY METHOD GOES THROUGH `onClient` AND THEREFORE THROUGH THE HELD
       CLIENT WHEN ONE EXISTS, which is what makes the seven repositories below
       composable inside `transaction()` without any of them knowing about it.

       AND EVERY `where` CARRIES `userId`, INCLUDING ON A `remove`. A foreign key
       says a parent row EXISTS and nothing about whose it is, so an id arriving
       from a form is a handle to any row in the table until something checks it.
       `src/lib/scope.ts` § requireOwned and `docs/concepts/multi-tenancy.md` are the long
       version; `isolation.test.ts` is the gate.
    ======================================================================= */
    employers: {
      async create(employer: NewEmployer): Promise<StoredEmployer> {
        return onClient(async (tx) => {
          const [row] = await tx.insert(schema.employers)
            .values({ ...employer, userId }).returning();
          return row!;
        });
      },

      async update(id: number, changes: EmployerPatch): Promise<StoredEmployer> {
        const set = defined(changes);
        return onClient(async (tx) => {
          /* AN EMPTY PATCH IS A READ, NOT AN ERROR. `set: {}` is a syntax error
             in the builder and an empty patch is reachable — `updateEmployer`
             filters its own input and the settings form can post nothing — so
             the honest answer is the row as it stands, still refusing if it is
             not this scope's. The SQLite half does exactly the same. */
          if (!Object.keys(set).length) {
            const [row] = await tx.select().from(schema.employers).where(and(
              eq(schema.employers.userId, userId), eq(schema.employers.id, id),
            )).limit(1);
            if (!row) throw new Error("No such employer.");
            return row;
          }
          const [row] = await tx.update(schema.employers).set(set).where(and(
            eq(schema.employers.userId, userId), eq(schema.employers.id, id),
          )).returning();
          if (!row) throw new Error("No such employer.");
          return row;
        });
      },

      async find(id: number): Promise<StoredEmployer | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.employers).where(and(
            eq(schema.employers.userId, userId), eq(schema.employers.id, id),
          )).limit(1);
          return row;
        });
      },

      async findByName(name: string): Promise<StoredEmployer | undefined> {
        /* MATCHED ON THE NAME AS GIVEN, AND THE CALLER HAS ALREADY TRIMMED IT.
           `employers_name` is unique on `(user_id, name)`, so this is an index
           lookup — and trimming here would make the repository match on
           something other than what a later `create` would store. */
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.employers).where(and(
            eq(schema.employers.userId, userId), eq(schema.employers.name, name),
          )).limit(1);
          return row;
        });
      },

      async remove(id: number): Promise<void> {
        // The grants go with it, by the foreign key's cascade. What the reader
        // is told about that is `employerRemoval`'s job, asked before this.
        await onClient(async (tx) => {
          await tx.delete(schema.employers).where(and(
            eq(schema.employers.userId, userId), eq(schema.employers.id, id),
          ));
        });
      },
    },

    grants: {
      async create(grant: NewGrant): Promise<StoredGrant> {
        return onClient(async (tx) => {
          const [row] = await tx.insert(schema.grants)
            .values({ ...grant, userId }).returning();
          return row!;
        });
      },

      async update(id: number, changes: GrantPatch): Promise<StoredGrant> {
        const set = defined(changes);
        return onClient(async (tx) => {
          if (!Object.keys(set).length) {
            const [row] = await tx.select().from(schema.grants).where(and(
              eq(schema.grants.userId, userId), eq(schema.grants.id, id),
            )).limit(1);
            if (!row) throw new Error("No such grant.");
            return row;
          }
          const [row] = await tx.update(schema.grants).set(set).where(and(
            eq(schema.grants.userId, userId), eq(schema.grants.id, id),
          )).returning();
          if (!row) throw new Error("No such grant.");
          return row;
        });
      },

      async find(id: number): Promise<StoredGrant | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.grants).where(and(
            eq(schema.grants.userId, userId), eq(schema.grants.id, id),
          )).limit(1);
          return row;
        });
      },

      async remove(id: number): Promise<void> {
        await onClient(async (tx) => {
          await tx.delete(schema.grants).where(and(
            eq(schema.grants.userId, userId), eq(schema.grants.id, id),
          ));
        });
      },
    },

    liquidations: {
      async create(liquidation: NewLiquidation): Promise<StoredLiquidation> {
        return onClient(async (tx) => {
          const [row] = await tx.insert(schema.liquidations)
            .values({ ...liquidation, userId }).returning();
          return row!;
        });
      },

      async find(id: number): Promise<StoredLiquidation | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.liquidations).where(and(
            eq(schema.liquidations.userId, userId), eq(schema.liquidations.id, id),
          )).limit(1);
          return row;
        });
      },

      async findByTransaction(transactionId: number): Promise<StoredLiquidation | undefined> {
        /* ONE TRANSACTION, ONE LIQUIDATION, and there is no unique index to
           lean on — the column is nullable and most rows have no transaction at
           all. `liquidations_transaction` is a plain index on
           `(user_id, transaction_id)`, so this is a lookup rather than a scan,
           and `limit 1` is honest: a second row would be the state the caller
           is checking for, and either of them makes the answer "taken". */
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.liquidations).where(and(
            eq(schema.liquidations.userId, userId),
            eq(schema.liquidations.transactionId, transactionId),
          )).limit(1);
          return row;
        });
      },

      async list(): Promise<StoredLiquidation[]> {
        /* EVERY PAYOUT IN ONE READ, ordered so the two adapters agree. `id`
           breaks the tie and `coalesce` handles the null: `received_on` is null
           for a payout that has not arrived, and AGENTS.md records that NULLs
           sort FIRST on SQLite and LAST here — so an unordered or a
           bare-column ordering would return the same rows in a different
           sequence and `listGrants` would attach them to its grants in a
           different order. */
        return onClient((tx) => tx.select().from(schema.liquidations)
          .where(eq(schema.liquidations.userId, userId))
          .orderBy(
            asc(sql`coalesce(${schema.liquidations.receivedOn}, '')`),
            asc(schema.liquidations.id),
          ));
      },

      async remove(id: number): Promise<void> {
        /* THE CLAIM RELEASES ITSELF. It is derived in
           `transaction_allocations` from this row, so the deposit goes back into
           ordinary spending with no second write to forget. */
        await onClient(async (tx) => {
          await tx.delete(schema.liquidations).where(and(
            eq(schema.liquidations.userId, userId), eq(schema.liquidations.id, id),
          ));
        });
      },
    },

    tranches: {
      async create(tranche: NewTranche): Promise<StoredTranche> {
        return onClient(async (tx) => {
          const [row] = await tx.insert(schema.tranches)
            .values({ ...tranche, userId }).returning();
          return row!;
        });
      },

      async find(id: number): Promise<StoredTranche | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.tranches).where(and(
            eq(schema.tranches.userId, userId), eq(schema.tranches.id, id),
          )).limit(1);
          return row;
        });
      },

      async list(grantId?: number): Promise<StoredTranche[]> {
        const where = grantId === undefined
          ? eq(schema.tranches.userId, userId)
          : and(eq(schema.tranches.userId, userId), eq(schema.tranches.grantId, grantId));
        // `vests_on` is NOT NULL, so no `coalesce` is needed here — unlike
        // `liquidations.list` above, where the sort key is nullable.
        return onClient((tx) => tx.select().from(schema.tranches).where(where)
          .orderBy(asc(schema.tranches.vestsOn), asc(schema.tranches.id)));
      },

      async remove(id: number): Promise<void> {
        await onClient(async (tx) => {
          await tx.delete(schema.tranches).where(and(
            eq(schema.tranches.userId, userId), eq(schema.tranches.id, id),
          ));
        });
      },
    },

    financingEvents: {
      async list(): Promise<StoredFinancingEvent[]> {
        return onClient((tx) => tx.select().from(schema.financingEvents)
          .where(eq(schema.financingEvents.userId, userId))
          // `on` is NOT NULL. Newest announcement first, `id` breaking the tie.
          .orderBy(desc(schema.financingEvents.on), desc(schema.financingEvents.id)));
      },

      async create(event: NewFinancingEvent): Promise<StoredFinancingEvent> {
        return onClient(async (tx) => {
          const [row] = await tx.insert(schema.financingEvents)
            .values({ ...event, userId }).returning();
          return row!;
        });
      },

      async removeFor(employerId: number): Promise<void> {
        await onClient(async (tx) => {
          await tx.delete(schema.financingEvents).where(and(
            eq(schema.financingEvents.userId, userId),
            eq(schema.financingEvents.employerId, employerId),
          ));
        });
      },
    },

    rules: {
      async list(): Promise<StoredRule[]> {
        /* INSERTION ORDER, NOT PRIORITY ORDER, AND `src/domain/rules.ts` SAYS
           WHY: `applyRules` sorts by priority itself, because the sweep reads
           the list once and applies it to twelve thousand rows. An
           `orderBy(priority)` here would look like the guarantee and get that
           sort deleted. `id` is what insertion order is on both adapters. */
        return onClient((tx) => tx.select().from(schema.rules)
          .where(eq(schema.rules.userId, userId))
          .orderBy(asc(schema.rules.id)));
      },

      async find(id: number): Promise<StoredRule | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.rules).where(and(
            eq(schema.rules.userId, userId), eq(schema.rules.id, id),
          )).limit(1);
          return row;
        });
      },

      async create(rule: NewRule): Promise<StoredRule> {
        return onClient(async (tx) => {
          const [row] = await tx.insert(schema.rules).values({ ...rule, userId }).returning();
          return row!;
        });
      },

      async update(id: number, changes: RulePatch): Promise<StoredRule> {
        const set = defined(changes);
        return onClient(async (tx) => {
          if (!Object.keys(set).length) {
            const [row] = await tx.select().from(schema.rules).where(and(
              eq(schema.rules.userId, userId), eq(schema.rules.id, id),
            )).limit(1);
            if (!row) throw new Error("That rule no longer exists.");
            return row;
          }
          const [row] = await tx.update(schema.rules).set(set).where(and(
            eq(schema.rules.userId, userId), eq(schema.rules.id, id),
          )).returning();
          if (!row) throw new Error("That rule no longer exists.");
          return row;
        });
      },

      async remove(id: number): Promise<void> {
        await onClient(async (tx) => {
          await tx.delete(schema.rules).where(and(
            eq(schema.rules.userId, userId), eq(schema.rules.id, id),
          ));
        });
      },

      async recategorise(fromIds: string[], intoId: string | null): Promise<void> {
        if (!fromIds.length) return;
        await onClient(async (tx) => {
          await tx.update(schema.rules).set({ categoryId: intoId }).where(and(
            eq(schema.rules.userId, userId),
            inArray(schema.rules.categoryId, fromIds),
          ));
        });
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
        await onClient(async (tx) => {
          await requireOwnedCategory(tx, categoryId);
          await tx.insert(schema.budgets).values({ userId, categoryId, monthly })
            .onConflictDoUpdate({
              target: [schema.budgets.userId, schema.budgets.categoryId],
              set: { monthly },
            });
        });
      },

      async setIfAbsent(categoryId: string, monthly: number): Promise<void> {
        /* `DO NOTHING` IS THE WHOLE DIFFERENCE FROM `set` ABOVE, and it is the
           merge path: the destination's own budget is a figure the reader typed
           and must not be overwritten by a figure carried across from a
           category being absorbed. `src/domain/budgets.ts` argues it. */
        await onClient(async (tx) => {
          await requireOwnedCategory(tx, categoryId);
          await tx.insert(schema.budgets).values({ userId, categoryId, monthly })
            .onConflictDoNothing();
        });
      },

      async clear(categoryId: string): Promise<void> {
        await onClient(async (tx) => {
          await tx.delete(schema.budgets).where(and(
            eq(schema.budgets.userId, userId),
            eq(schema.budgets.categoryId, categoryId),
          ));
        });
      },
    },

    /* --- wip/147-subs: recurring commitments ------------------------------
       `categoryId` AND `accountId` GO THROUGH THE SAME GUARDS `budgets.set`
       USES ABOVE, checked only when present since both columns are nullable. */
    subscriptions: {
      async list(): Promise<StoredSubscription[]> {
        // INSERTION ORDER. `src/lib/subscriptions/index.ts` sorts the finished
        // rows by annual cost, which this table alone cannot supply where
        // charges outrank it, so an ORDER BY here would be a guarantee nothing
        // reads and the next caller would be the one to lean on by mistake.
        return onClient((tx) => tx.select().from(schema.subscriptions)
          .where(eq(schema.subscriptions.userId, userId))
          .orderBy(asc(schema.subscriptions.id)));
      },

      async create(input: NewSubscription): Promise<StoredSubscription> {
        return onClient(async (tx) => {
          if (input.categoryId) await requireOwnedCategory(tx, input.categoryId);
          if (input.accountId) await requireOwnedAccount(tx, input.accountId);
          const [row] = await tx.insert(schema.subscriptions).values({ ...input, userId })
            .returning();
          return row!;
        });
      },

      async findByMatchKey(matchKey: string): Promise<StoredSubscription | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.subscriptions).where(and(
            eq(schema.subscriptions.userId, userId), eq(schema.subscriptions.matchKey, matchKey),
          )).limit(1);
          return row;
        });
      },

      async update(id: number, changes: SubscriptionPatch): Promise<StoredSubscription> {
        const set = defined(changes);
        return onClient(async (tx) => {
          if (changes.categoryId) await requireOwnedCategory(tx, changes.categoryId);
          if (changes.accountId) await requireOwnedAccount(tx, changes.accountId);
          const owned = and(
            eq(schema.subscriptions.userId, userId), eq(schema.subscriptions.id, id),
          );
          /* `updated_at` HAS A DEFAULT FOR INSERT AND NONE FOR UPDATE, so it is
             bumped by hand on every write — exactly what the code this replaced
             did. An empty patch still counts as a touch: the reader asked to
             save and nothing on the form had changed, which is not the same as
             nothing happening. */
          if (!Object.keys(set).length) {
            const [row] = await tx.select().from(schema.subscriptions).where(owned).limit(1);
            if (!row) {
              throw new Error(`Not found, or not yours. Scope ${userId} attempted to update subscription ${id}.`);
            }
            return row;
          }
          const [row] = await tx.update(schema.subscriptions)
            .set({ ...set, updatedAt: Math.floor(Date.now() / 1000) })
            .where(owned).returning();
          if (!row) {
            throw new Error(`Not found, or not yours. Scope ${userId} attempted to update subscription ${id}.`);
          }
          return row;
        });
      },

      async remove(id: number): Promise<void> {
        await onClient(async (tx) => {
          await tx.delete(schema.subscriptions).where(and(
            eq(schema.subscriptions.userId, userId), eq(schema.subscriptions.id, id),
          ));
        });
      },
    },
    /* --- end wip/147-subs --------------------------------------------------- */

    /* --- khipu-private#147, written in khipu-private#149. `src/domain/oneoffs.ts` and
       `src/domain/pensions.ts` say why the one write each has is the shape it
       is — a whole-list replace here and an upsert-by-caller's-id there. */
    oneOffs: {
      async list() {
        return onClient((tx) => tx.select().from(schema.oneOffs)
          .where(eq(schema.oneOffs.userId, userId))
          .orderBy(asc(schema.oneOffs.id)));
      },

      async replace(rows: NewOneOff[]): Promise<void> {
        /* ONE TRANSACTION ON THE CLIENT ALREADY IN HAND, for the reason
           `periods.create` above gives: the delete and the inserts have to
           land on the same backend or the pair is not atomic at all.
           `../../domain/oneoffs.ts` argues why this is delete-all-then-insert
           rather than an upsert — the legacy export has no id to key one on. */
        await onClient((tx) => tx.transaction(async (inner) => {
          await inner.delete(schema.oneOffs).where(eq(schema.oneOffs.userId, userId));
          if (rows.length) {
            await inner.insert(schema.oneOffs)
              .values(rows.map((row) => ({ ...row, userId })));
          }
        }));
      },
    },

    pensions: {
      async list() {
        return onClient((tx) => tx.select().from(schema.pensions)
          .where(eq(schema.pensions.userId, userId))
          .orderBy(asc(schema.pensions.id)));
      },

      async upsert(pension: NewPension): Promise<StoredPension> {
        // Every supplied field overwrites on conflict — the SQLite adapter's
        // copy of this method carries the argument for why.
        return onClient(async (tx) => {
          const [row] = await tx.insert(schema.pensions).values({ ...pension, userId })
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
            .returning();
          return row!;
        });
      },

      async find(id: string): Promise<StoredPension | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.pensions).where(and(
            eq(schema.pensions.userId, userId), eq(schema.pensions.id, id),
          ));
          return row;
        });
      },

      async remove(id: string): Promise<void> {
        await onClient((tx) => tx.delete(schema.pensions).where(and(
          eq(schema.pensions.userId, userId), eq(schema.pensions.id, id),
        )));
      },
    },

    // STATE PROVISION (khipu-private#63): the SQLite adapter's copy carries the argument.
    stateProvisions: {
      async list() {
        return onClient((tx) => tx.select().from(schema.stateProvisions)
          .where(eq(schema.stateProvisions.userId, userId))
          .orderBy(asc(schema.stateProvisions.startsOn), asc(schema.stateProvisions.id)));
      },

      async upsert(row: NewStateProvision): Promise<StoredStateProvision> {
        return onClient(async (tx) => {
          const [saved] = await tx.insert(schema.stateProvisions).values({ ...row, userId })
            .onConflictDoUpdate({
              target: schema.stateProvisions.id,
              set: {
                name: row.name, amount: row.amount, period: row.period,
                startsOn: row.startsOn, currency: row.currency, note: row.note ?? null,
              },
              setWhere: eq(schema.stateProvisions.userId, userId),
            })
            .returning();
          return saved!;
        });
      },

      async find(id: string): Promise<StoredStateProvision | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.stateProvisions).where(and(
            eq(schema.stateProvisions.userId, userId), eq(schema.stateProvisions.id, id),
          ));
          return row;
        });
      },

      async remove(id: string): Promise<void> {
        await onClient((tx) => tx.delete(schema.stateProvisions).where(and(
          eq(schema.stateProvisions.userId, userId), eq(schema.stateProvisions.id, id),
        )));
      },
    },

    /* --- #46 THE TAX PACK'S READER STATE: the SQLite adapter's copy carries the argument. --- */
    tax: {
      /* --- #47 --- */
      async classifications(jurisdiction) {
        const rows = await onClient((tx) => tx.select({
          securityId: schema.taxClassifications.securityId, jurisdiction: schema.taxClassifications.jurisdiction,
          value: schema.taxClassifications.value, provenance: schema.taxClassifications.provenance,
          confirmed: schema.taxClassifications.confirmed, citation: schema.taxClassifications.citation,
          setAt: schema.taxClassifications.setAt,
        }).from(schema.taxClassifications).where(and(
          eq(schema.taxClassifications.userId, userId), eq(schema.taxClassifications.jurisdiction, jurisdiction),
        )).orderBy(asc(schema.taxClassifications.securityId)));
        return rows as StoredTaxClassification[];
      },

      async setClassification(row) {
        await onClient((tx) => tx.insert(schema.taxClassifications).values({ ...row, userId })
          .onConflictDoUpdate({
            target: [schema.taxClassifications.userId, schema.taxClassifications.securityId,
              schema.taxClassifications.jurisdiction],
            set: {
              value: row.value, provenance: row.provenance, confirmed: row.confirmed,
              citation: row.citation, setAt: row.setAt,
            },
          }));
      },
      /* --- end #47 --- */

      /* --- #61 THE YEAR'S OCCUPATION: the SQLite adapter's copy carries the argument. --- */
      async occupations() {
        return onClient((tx) => tx.select({ year: schema.taxOccupations.year, occupation: schema.taxOccupations.occupation })
          .from(schema.taxOccupations).where(eq(schema.taxOccupations.userId, userId))
          .orderBy(asc(schema.taxOccupations.year)));
      },

      async setOccupation(year, occupation) {
        await onClient((tx) => tx.insert(schema.taxOccupations).values({ userId, year, occupation }).onConflictDoUpdate({
          target: [schema.taxOccupations.userId, schema.taxOccupations.year], set: { occupation },
        }));
      },

      async clearOccupation(year) {
        await onClient((tx) => tx.delete(schema.taxOccupations).where(and(
          eq(schema.taxOccupations.userId, userId), eq(schema.taxOccupations.year, year),
        )));
      },
      /* --- end #61 --- */

      async residences() {
        return onClient((tx) => tx.select({
          year: schema.taxResidences.year, country: schema.taxResidences.country,
          changedResidence: schema.taxResidences.changedResidence,
        }).from(schema.taxResidences)
          .where(eq(schema.taxResidences.userId, userId))
          .orderBy(asc(schema.taxResidences.year)));
      },

      async setResidence(row) {
        await onClient((tx) => tx.insert(schema.taxResidences).values({ ...row, userId })
          .onConflictDoUpdate({
            target: [schema.taxResidences.userId, schema.taxResidences.year],
            set: { country: row.country, changedResidence: row.changedResidence },
          }));
      },

      async lineMarks(jurisdiction, year) {
        return onClient((tx) => tx.select({
          jurisdiction: schema.taxLineMarks.jurisdiction, year: schema.taxLineMarks.year,
          lineKey: schema.taxLineMarks.lineKey, entered: schema.taxLineMarks.entered,
          override: schema.taxLineMarks.override,
        }).from(schema.taxLineMarks).where(and(
          eq(schema.taxLineMarks.userId, userId), eq(schema.taxLineMarks.jurisdiction, jurisdiction),
          year === undefined ? undefined : eq(schema.taxLineMarks.year, year),
        )).orderBy(asc(schema.taxLineMarks.year), asc(schema.taxLineMarks.lineKey)));
      },

      async markLine(row) {
        await onClient((tx) => tx.insert(schema.taxLineMarks).values({ ...row, userId })
          .onConflictDoUpdate({
            target: [schema.taxLineMarks.userId, schema.taxLineMarks.jurisdiction,
              schema.taxLineMarks.year, schema.taxLineMarks.lineKey],
            set: { entered: row.entered, override: row.override },
          }));
      },

      async documentMarks(jurisdiction, year) {
        return onClient((tx) => tx.select({
          jurisdiction: schema.taxDocumentMarks.jurisdiction, year: schema.taxDocumentMarks.year,
          documentKey: schema.taxDocumentMarks.documentKey, gathered: schema.taxDocumentMarks.gathered,
          note: schema.taxDocumentMarks.note,
        }).from(schema.taxDocumentMarks).where(and(
          eq(schema.taxDocumentMarks.userId, userId), eq(schema.taxDocumentMarks.jurisdiction, jurisdiction),
          year === undefined ? undefined : eq(schema.taxDocumentMarks.year, year),
        )).orderBy(asc(schema.taxDocumentMarks.year), asc(schema.taxDocumentMarks.documentKey)));
      },

      async markDocument(row) {
        await onClient((tx) => tx.insert(schema.taxDocumentMarks).values({ ...row, userId })
          .onConflictDoUpdate({
            target: [schema.taxDocumentMarks.userId, schema.taxDocumentMarks.jurisdiction,
              schema.taxDocumentMarks.year, schema.taxDocumentMarks.documentKey],
            set: { gathered: row.gathered, note: row.note },
          }));
      },

      /* --- #51 FILED SNAPSHOTS: the SQLite adapter's copy carries the argument. --- */
      async filedSnapshot(jurisdiction, year) {
        const rows = await onClient((tx) => tx.select().from(schema.taxFiledSnapshots).where(and(
          eq(schema.taxFiledSnapshots.userId, userId), eq(schema.taxFiledSnapshots.jurisdiction, jurisdiction),
          eq(schema.taxFiledSnapshots.year, year),
        )));
        const row = rows[0];
        return row ? { jurisdiction, year, filedOn: row.filedOn, inputs: JSON.parse(row.inputs), occupation: row.occupation } : null;
      },

      async filedSnapshots(jurisdiction) {
        const rows = await onClient((tx) => tx.select().from(schema.taxFiledSnapshots).where(and(
          eq(schema.taxFiledSnapshots.userId, userId), eq(schema.taxFiledSnapshots.jurisdiction, jurisdiction),
        )).orderBy(asc(schema.taxFiledSnapshots.year)));
        return rows.map((r) => ({ jurisdiction, year: r.year, filedOn: r.filedOn, inputs: JSON.parse(r.inputs), occupation: r.occupation }));
      },

      async saveFiledSnapshot(row) {
        const inputs = JSON.stringify(row.inputs);
        await onClient((tx) => tx.insert(schema.taxFiledSnapshots).values({
          userId, jurisdiction: row.jurisdiction, year: row.year, filedOn: row.filedOn, inputs, occupation: row.occupation,
        }).onConflictDoUpdate({
          target: [schema.taxFiledSnapshots.userId, schema.taxFiledSnapshots.jurisdiction, schema.taxFiledSnapshots.year],
          set: { filedOn: row.filedOn, inputs, occupation: row.occupation },
        }));
      },

      async discardFiledSnapshot(jurisdiction, year) {
        await onClient((tx) => tx.delete(schema.taxFiledSnapshots).where(and(
          eq(schema.taxFiledSnapshots.userId, userId), eq(schema.taxFiledSnapshots.jurisdiction, jurisdiction),
          eq(schema.taxFiledSnapshots.year, year),
        )));
      },
      /* --- end #51 --- */
    },
    /* --- end #46 --- */
    /* --- #152 WRAPPED SNAPSHOTS: the SQLite adapter's copy carries the argument. `returning`
       is empty when the conflict made the insert a no-op, which is the answer. --- */
    wrapped: {
      async snapshot(year) {
        const rows = await onClient((tx) => tx.select().from(schema.wrappedSnapshots).where(and(
          eq(schema.wrappedSnapshots.userId, userId), eq(schema.wrappedSnapshots.year, year),
        )));
        return rows[0] ? wrappedFromRow(rows[0]) : null;
      },

      async years() {
        const rows = await onClient((tx) => tx.select({ year: schema.wrappedSnapshots.year }).from(schema.wrappedSnapshots)
          .where(eq(schema.wrappedSnapshots.userId, userId))
          .orderBy(asc(schema.wrappedSnapshots.year)));
        return rows.map((r) => r.year);
      },

      async insert(row) {
        const inserted = await onClient((tx) => tx.insert(schema.wrappedSnapshots).values({ ...wrappedToRow(row), userId })
          .onConflictDoNothing({ target: [schema.wrappedSnapshots.userId, schema.wrappedSnapshots.year] })
          .returning({ id: schema.wrappedSnapshots.id }));
        return inserted.length > 0;
      },
    },
    /* --- end #152 --- */
    /* --- #58 WORK EXPENSES: the SQLite adapter's copy carries the argument. --- */
    workExpenses: {
      async find(transactionId) {
        const [row] = await onClient((tx) => tx.select({ we: schema.workExpenses, date: schema.transactions.date })
          .from(schema.workExpenses)
          .innerJoin(schema.transactions, eq(schema.transactions.id, schema.workExpenses.transactionId))
          .where(and(
            eq(schema.workExpenses.userId, userId), eq(schema.workExpenses.transactionId, transactionId),
          )).limit(1));
        return row ? storedWorkExpense(row.we, row.date) : null;
      },

      async save(row) {
        await onClient(async (tx) => {
          const [owned] = await tx.select({ id: schema.transactions.id }).from(schema.transactions).where(and(
            eq(schema.transactions.id, row.transactionId), eq(schema.transactions.userId, userId),
          )).limit(1);
          if (!owned) {
            throw new Error(`Not found, or not yours. Scope ${userId} attempted to write a Work expense on transaction ${row.transactionId}.`);
          }
          const { transactionId: _key, ...set } = row;
          await tx.insert(schema.workExpenses).values({ ...row, userId })
            .onConflictDoUpdate({
              target: [schema.workExpenses.userId, schema.workExpenses.transactionId], set,
            });
        });
      },

      async insertIfAbsent(row) {
        return onClient(async (tx) => {
          const [owned] = await tx.select({ id: schema.transactions.id }).from(schema.transactions).where(and(
            eq(schema.transactions.id, row.transactionId), eq(schema.transactions.userId, userId),
          )).limit(1);
          if (!owned) {
            throw new Error(`Not found, or not yours. Scope ${userId} attempted to write a Work expense on transaction ${row.transactionId}.`);
          }
          /* ONE STATEMENT, so a reader's confirm cannot land between a look and the write. `returning` is empty when
             the conflict made it a no-op, which is the answer. */
          const inserted = await tx.insert(schema.workExpenses).values({ ...row, userId })
            .onConflictDoNothing({ target: [schema.workExpenses.userId, schema.workExpenses.transactionId] })
            .returning({ id: schema.workExpenses.transactionId });
          return inserted.length > 0;
        });
      },

      async remove(transactionId) {
        await onClient((tx) => tx.delete(schema.workExpenses).where(and(
          eq(schema.workExpenses.userId, userId), eq(schema.workExpenses.transactionId, transactionId),
        )));
      },

      async page(year, state, { limit, offset, after }) {
        /* THE YEAR IS THE TRANSACTION'S DATE, as a range, for the count and the page alike: never
           `work_expenses.year`, a copy an import that moves the date leaves behind. */
        const where = and(
          eq(schema.workExpenses.userId, userId), eq(schema.workExpenses.state, state),
          gte(schema.transactions.date, `${year}-01-01`), lte(schema.transactions.date, `${year}-12-31`),
        );
        /* `count(*)` IS A bigint ON POSTGRES AND `pg` RETURNS IT AS A STRING; cast in the query. */
        const [counted] = await onClient((tx) => tx.select({ n: sql<number>`count(*)::int` })
          .from(schema.workExpenses)
          .innerJoin(schema.transactions, eq(schema.transactions.id, schema.workExpenses.transactionId))
          .where(where));
        const past = after ? or(
          lt(schema.transactions.date, after.date),
          and(eq(schema.transactions.date, after.date), lt(schema.workExpenses.transactionId, after.transactionId)),
        ) : undefined;
        const rows = await onClient((tx) => tx.select({
          we: schema.workExpenses,
          date: schema.transactions.date, description: schema.transactions.description,
          counterparty: schema.transactions.counterparty, amount: schema.transactions.amount,
          currency: schema.transactions.currency,
        }).from(schema.workExpenses)
          .innerJoin(schema.transactions, eq(schema.transactions.id, schema.workExpenses.transactionId))
          .where(and(where, past))
          .orderBy(desc(schema.transactions.date), desc(schema.workExpenses.transactionId))
          .limit(limit).offset(after ? 0 : offset));
        return {
          total: counted?.n ?? 0,
          rows: rows.map(({ we, ...t }) => ({ ...storedWorkExpense(we, t.date), ...t })),
        };
      },

      async confirmedThrough(to) {
        const rows = await onClient((tx) => tx.select({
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
          .orderBy(asc(schema.transactions.date), asc(schema.workExpenses.transactionId)));
        return rows.map(({ we, ...t }) => ({ ...storedWorkExpense(we, t.date), ...t }));
      },

      async confirmedAmong(transactionIds) {
        if (!transactionIds.length) return [];
        const rows = await onClient((tx) => tx.select({ transactionId: schema.workExpenses.transactionId, date: schema.transactions.date })
          .from(schema.workExpenses)
          .innerJoin(schema.transactions, eq(schema.transactions.id, schema.workExpenses.transactionId))
          .where(and(
            eq(schema.workExpenses.userId, userId), eq(schema.workExpenses.state, "confirmed"),
            inArray(schema.workExpenses.transactionId, transactionIds),
          )));
        return rows.map((r) => ({ transactionId: r.transactionId, year: Number(r.date.slice(0, 4)) }));
      },
    },
    /* --- end #58 --- */
    /* --- end khipu-private#147 --- */

    /* =======================================================================
       wip/147-ai-goals: GOALS, AND THE AI INFRASTRUCTURE TABLES.
    ======================================================================= */
    goals: {
      async create(goal: NewGoal): Promise<StoredGoal> {
        return onClient(async (tx) => {
          const [row] = await tx.insert(schema.goals).values({ ...goal, userId }).returning();
          return row!;
        });
      },

      async upsert(goal: NewGoal & { id: string }): Promise<StoredGoal> {
        // Keyed on the caller's own id, which is what makes `npm run seed`
        // idempotent. The SQLite half and the port carry the argument.
        return onClient(async (tx) => {
          const [row] = await tx.insert(schema.goals).values({ ...goal, userId })
            .onConflictDoUpdate({ target: schema.goals.id, set: goal }).returning();
          return row!;
        });
      },

      async find(id: string): Promise<StoredGoal | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.goals).where(ownedGoal(id)).limit(1);
          return row;
        });
      },

      async update(id: string, patch: GoalPatch): Promise<StoredGoal> {
        const changes = supplied(patch);
        return onClient(async (tx) => {
          const [row] = Object.keys(changes).length
            ? await tx.update(schema.goals).set(changes).where(ownedGoal(id)).returning()
            : await tx.select().from(schema.goals).where(ownedGoal(id)).limit(1);
          return updated(row, "goal", id);
        });
      },

      async remove(id: string): Promise<void> {
        // Funding links go by cascade: `goal_funding.goal_id` references
        // `goals.id` with `ON DELETE CASCADE`.
        await onClient(async (tx) => {
          await tx.delete(schema.goals).where(ownedGoal(id));
        });
      },

      async list(): Promise<StoredGoal[]> {
        return onClient((tx) => tx.select().from(schema.goals)
          .where(eq(schema.goals.userId, userId))
          .orderBy(asc(schema.goals.id)));
      },

      async setFunding(goalId: string, accountIds: string[]): Promise<void> {
        /* ONE TRANSACTION ON THE SAME CLIENT: DELETE EVERY LINK, THEN INSERT THE
           SET HANDED OVER. The SQLite half carries the argument for why this is
           the write side of an already-validated decision rather than a second
           place to make one. */
        await onClient((tx) => tx.transaction(async (inner) => {
          await inner.delete(schema.goalFunding).where(and(
            eq(schema.goalFunding.userId, userId), eq(schema.goalFunding.goalId, goalId),
          ));
          if (accountIds.length) {
            await inner.insert(schema.goalFunding)
              .values(accountIds.map((accountId) => ({ userId, goalId, accountId })));
          }
        }));
      },

      async funding(): Promise<GoalFundingLink[]> {
        return onClient((tx) => tx.select({
          goalId: schema.goalFunding.goalId, accountId: schema.goalFunding.accountId,
        }).from(schema.goalFunding).where(eq(schema.goalFunding.userId, userId))
          .orderBy(asc(schema.goalFunding.goalId), asc(schema.goalFunding.accountId)));
      },
    },

    aiCalls: {
      async record(call: NewAiCall): Promise<void> {
        await onClient(async (tx) => {
          await tx.insert(schema.aiCalls).values({ ...call, userId });
        });
      },
    },

    advice: {
      async find(scopeName: string): Promise<StoredAdvice | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.advice).where(and(
            eq(schema.advice.userId, userId), eq(schema.advice.scope, scopeName),
          )).limit(1);
          return row;
        });
      },

      async upsert(row: NewAdvice): Promise<StoredAdvice> {
        return onClient(async (tx) => {
          const [stored] = await tx.insert(schema.advice).values({ ...row, userId })
            .onConflictDoUpdate({
              target: [schema.advice.userId, schema.advice.scope],
              set: row,
            }).returning();
          return stored!;
        });
      },
    },

    healthScores: {
      async record(row: NewHealthScore): Promise<void> {
        await onClient(async (tx) => {
          await tx.insert(schema.healthScores).values({ ...row, userId })
            .onConflictDoUpdate({
              target: [schema.healthScores.userId, schema.healthScores.day],
              set: { ...row, recordedAt: Math.floor(Date.now() / 1000) },
            });
        });
      },
      async history(since: string): Promise<HealthScorePoint[]> {
        return onClient(async (tx) => tx.select({
          day: schema.healthScores.day, score: schema.healthScores.score,
          measurable: schema.healthScores.measurable,
        }).from(schema.healthScores)
          .where(and(eq(schema.healthScores.userId, userId), gte(schema.healthScores.day, since)))
          .orderBy(asc(schema.healthScores.day)));
      },
      async has(day: string): Promise<boolean> {
        return onClient(async (tx) => {
          const [row] = await tx.select({ id: schema.healthScores.id }).from(schema.healthScores)
            .where(and(eq(schema.healthScores.userId, userId), eq(schema.healthScores.day, day)))
            .limit(1);
          return row !== undefined;
        });
      },
    },

    /* ADR-0043. The SQLite adapter's sibling; `../../domain/precomputed.ts`
       carries the contract. A counter with no row is 0, so nothing is seeded. */
    precomputed: (() => {
      const pc = schema.precomputedCounters;
      const pr = schema.precomputedResults;
      /* ON THE CLIENT IN HAND, so `saveIfUnchanged` compares and writes on the
         same backend inside one transaction. `value` is `integer`, which `pg`
         returns as a number; a `bigint` here would come back as a string and
         every comparison below would be false. */
      async function countersOn<N extends InputCounter>(tx: Tx, names: N[]): Promise<Record<N, number>> {
        const own = names.filter((n) => n !== "market");
        const rows = await tx.select({ holder: pc.holder, name: pc.name, value: pc.value }).from(pc)
          .where(or(
            own.length ? and(eq(pc.holder, userId), inArray(pc.name, own)) : sql`false`,
            names.includes("market" as N) ? and(eq(pc.holder, MARKET_HOLDER), eq(pc.name, "market")) : sql`false`,
          ));
        const out = Object.fromEntries(names.map((n) => [n, 0])) as Record<N, number>;
        for (const r of rows) out[r.name as N] = r.value;
        return out;
      }
      return {
        async read(kind: PrecomputedKind, key: PrecomputedKey): Promise<StoredPrecomputed | null> {
          return onClient(async (tx) => {
            const [row] = await tx.select({ counters: pr.counters, result: pr.result }).from(pr)
              .where(and(
                eq(pr.userId, userId), eq(pr.kind, kind), eq(pr.params, key.params),
                eq(pr.valuationDay, key.day), eq(pr.version, key.version),
              )).limit(1);
            if (!row) return null;
            /* A CORRUPT ROW IS A MISS, as the port promises (`../../domain/precomputed.ts`):
               the figure is worked out fresh and the save overwrites it. Throwing here
               failed a page over a cache row. */
            const counters = parsedCounters(row.counters);
            return counters ? { counters, result: row.result } : null;
          });
        },
        async counters<N extends InputCounter>(names: N[]): Promise<Record<N, number>> {
          return onClient((tx) => countersOn(tx, names));
        },
        async saveIfUnchanged(
          kind: PrecomputedKind, key: PrecomputedKey, counters: CounterValues, result: string,
        ): Promise<boolean> {
          /* NO ROW LOCK, AND NONE IS NEEDED. Under read-committed a write that
             advances a counter and has not committed yet is invisible here, so
             this save can land beside it. What it stores is the counters it was
             BUILT from, which that write has already moved past — so the row is
             a miss on its first read. The check here keeps superseded rows out;
             the check on read is what keeps them off a page (ADR-0043). */
          return onClient((tx) => tx.transaction(async (inner) => {
            const names = Object.keys(counters) as InputCounter[];
            const now = await countersOn(inner as unknown as Tx, names);
            if (names.some((n) => now[n] !== counters[n])) return false;
            const row = {
              valuationDay: key.day, version: key.version,
              counters: JSON.stringify(counters), result, recordedAt: Math.floor(Date.now() / 1000),
            };
            await inner.insert(pr).values({ ...row, userId, kind, params: key.params })
              .onConflictDoUpdate({ target: [pr.userId, pr.kind, pr.params], set: row });
            return true;
          }));
        },
        async advance(names: ReaderCounter[]): Promise<void> {
          /* Inside a unit, recorded for COMMIT like any write's; outside one, at
             once and in the one order. `./counters.ts`. */
          if (held) { for (const name of names) held.pending.add(name); return; }
          await onClient((tx) => advanceCounters(tx, userId, names));
        },
      };
    })(),

    audit: {
      async record(entry: NewAuditEntry): Promise<void> {
        await onClient(async (tx) => {
          await tx.insert(schema.apiAudit).values({ ...entry, userId });
        });
      },
      async list(limit: number): Promise<AuditEntry[]> {
        return onClient(async (tx) => tx.select({
          id: schema.apiAudit.id, actor: schema.apiAudit.actor, actorId: schema.apiAudit.actorId,
          operation: schema.apiAudit.operation, target: schema.apiAudit.target,
          recordedAt: schema.apiAudit.recordedAt,
        }).from(schema.apiAudit)
          .where(eq(schema.apiAudit.userId, userId))
          .orderBy(desc(schema.apiAudit.id)).limit(limit));
      },
      async listByActor(actorId: string, limit: number): Promise<AuditEntry[]> {
        return onClient(async (tx) => tx.select({
          id: schema.apiAudit.id, actor: schema.apiAudit.actor, actorId: schema.apiAudit.actorId,
          operation: schema.apiAudit.operation, target: schema.apiAudit.target,
          recordedAt: schema.apiAudit.recordedAt,
        }).from(schema.apiAudit)
          .where(and(eq(schema.apiAudit.userId, userId), eq(schema.apiAudit.actorId, actorId)))
          .orderBy(desc(schema.apiAudit.id)).limit(limit));
      },
      async targetsOf(operation: string): Promise<string[]> {
        const rows = await onClient(async (tx) => tx.selectDistinct({ target: schema.apiAudit.target })
          .from(schema.apiAudit)
          .where(and(
            eq(schema.apiAudit.userId, userId), eq(schema.apiAudit.operation, operation),
            isNotNull(schema.apiAudit.target),
          )));
        return rows.map((r) => r.target!);
      },
    },

    /* ADR-0009. See the SQLite half; `RETURNING` is how Postgres says "inserted". */
    idempotency: {
      async find(operation: string, key: string): Promise<StoredIdempotency | undefined> {
        const [row] = await onClient((tx) => tx.select({
          operation: schema.idempotencyKeys.operation, key: schema.idempotencyKeys.key,
          fingerprint: schema.idempotencyKeys.fingerprint, response: schema.idempotencyKeys.response,
          createdAt: schema.idempotencyKeys.createdAt,
        }).from(schema.idempotencyKeys)
          .where(and(eq(schema.idempotencyKeys.userId, userId), eq(schema.idempotencyKeys.operation, operation), eq(schema.idempotencyKeys.key, key)))
          .limit(1));
        return row;
      },
      async record(entry: StoredIdempotency): Promise<boolean> {
        const rows = await onClient((tx) => tx.insert(schema.idempotencyKeys)
          .values({ ...entry, userId }).onConflictDoNothing().returning({ id: schema.idempotencyKeys.id }));
        return rows.length > 0;
      },
      async remove(operation: string, key: string): Promise<void> {
        await onClient((tx) => tx.delete(schema.idempotencyKeys)
          .where(and(eq(schema.idempotencyKeys.userId, userId), eq(schema.idempotencyKeys.operation, operation), eq(schema.idempotencyKeys.key, key))));
      },
      async deleteCreatedBefore(cutoff: number): Promise<void> {
        await onClient((tx) => tx.delete(schema.idempotencyKeys)
          .where(and(eq(schema.idempotencyKeys.userId, userId), lte(schema.idempotencyKeys.createdAt, cutoff))));
      },
    },

    /* khipu-private#249. See the SQLite half. `pg` hands a `bytea` back as a Buffer. */
    stagedImports: {
      async create(row: NewStagedImport): Promise<StoredStagedImport> {
        const { bytes, ...meta } = row;
        const [made] = await onClient((tx) => tx.insert(schema.stagedImports)
          .values({ ...meta, bytes: Buffer.from(bytes), userId }).returning(STAGED_VIEW));
        return made!;
      },
      async find(id: string): Promise<StoredStagedImport | undefined> {
        const [row] = await onClient((tx) => tx.select(STAGED_VIEW).from(schema.stagedImports)
          .where(and(eq(schema.stagedImports.userId, userId), eq(schema.stagedImports.id, id))).limit(1));
        return row;
      },
      async readBytes(id: string): Promise<Uint8Array | undefined> {
        const [row] = await onClient((tx) => tx.select({ bytes: schema.stagedImports.bytes }).from(schema.stagedImports)
          .where(and(eq(schema.stagedImports.userId, userId), eq(schema.stagedImports.id, id))).limit(1));
        return row?.bytes;
      },
      async remove(id: string): Promise<void> {
        await onClient((tx) => tx.delete(schema.stagedImports)
          .where(and(eq(schema.stagedImports.userId, userId), eq(schema.stagedImports.id, id))));
      },
      async deleteExpired(now: number): Promise<number> {
        const gone = await onClient((tx) => tx.delete(schema.stagedImports)
          .where(and(eq(schema.stagedImports.userId, userId), lte(schema.stagedImports.expiresAt, now)))
          .returning({ id: schema.stagedImports.id }));
        return gone.length;
      },
      async countLive(now: number): Promise<number> {
        const [row] = await onClient((tx) => tx.select({ n: sql<number>`count(*)::int` }).from(schema.stagedImports)
          .where(and(eq(schema.stagedImports.userId, userId), gt(schema.stagedImports.expiresAt, now))));
        return row?.n ?? 0;
      },
    },

    /* ADR-0010. The owner's tokens; the SQLite half says why every read selects
       `TOKEN_VIEW`. */
    tokens: {
      async create(t: NewToken): Promise<StoredToken> {
        return onClient(async (tx) => {
          const [row] = await tx.insert(schema.personalAccessTokens)
            .values({ ...t, permissions: JSON.stringify(t.permissions), userId })
            .returning(TOKEN_VIEW);
          return tokenOf(row!);
        });
      },
      async list(): Promise<StoredToken[]> {
        const rows = await onClient((tx) => tx.select(TOKEN_VIEW).from(schema.personalAccessTokens)
          .where(eq(schema.personalAccessTokens.userId, userId))
          .orderBy(desc(schema.personalAccessTokens.createdAt), desc(schema.personalAccessTokens.id)));
        return rows.map(tokenOf);
      },
      async find(id: string): Promise<StoredToken | undefined> {
        const [row] = await onClient((tx) => tx.select(TOKEN_VIEW).from(schema.personalAccessTokens)
          .where(and(eq(schema.personalAccessTokens.userId, userId), eq(schema.personalAccessTokens.id, id)))
          .limit(1));
        return row && tokenOf(row);
      },
      async revoke(id: string, at: number): Promise<void> {
        await onClient((tx) => tx.update(schema.personalAccessTokens).set({ revokedAt: at })
          .where(and(
            eq(schema.personalAccessTokens.userId, userId),
            eq(schema.personalAccessTokens.id, id),
            isNull(schema.personalAccessTokens.revokedAt),
          )));
      },
      async revokeAll(at: number): Promise<number> {
        const rows = await onClient((tx) => tx.update(schema.personalAccessTokens).set({ revokedAt: at })
          .where(and(eq(schema.personalAccessTokens.userId, userId), isNull(schema.personalAccessTokens.revokedAt)))
          .returning({ id: schema.personalAccessTokens.id }));
        return rows.length;
      },
    },
  };

  return store;
}

/**
 * The shared tables, on this adapter. No identity, and none to be had.
 *
 * `src/domain/global.ts` carries the argument for why this is a separate store.
 */
/**
 * The three columns an `Identity` is, named once. khipu-private#149.
 *
 * The SQLite half carries the argument: four reads return this projection and a
 * fifth will be added by someone who copies one of them, so spelling it out per
 * method is how a `wrapped_dek` eventually rides along on the one that got
 * widened.
 */
const IDENTITY = {
  id: schema.users.id,
  /* ONE OF THE USER'S SUBJECTS, THE LOWEST SO IT IS STABLE (khipu-private#304). `users.auth0_sub` is
     a legacy column nobody writes now; the subjects live in `user_identities`, and the
     legacy value is the FALLBACK so a database migrated the old way does not read as
     unclaimed (khipu-private#303 review). Raw SQL
     with the tables spelled out, because Drizzle drops the table prefix from a column in
     a single-table select, and `user_id = id` inside the subquery would then bind both
     sides to the inner table and match every row. */
  auth0Sub: sql<string | null>`coalesce((select min(ui.auth0_sub) from user_identities ui where ui.user_id = users.id), users.auth0_sub)`,
  email: schema.users.email,
} as const;

export function createGlobalStore(): GlobalStore {
  /* THE LOCAL NAME, SO EVERY METHOD BELOW READS AS IT DID BEFORE khipu-private#146. The
     shared tables are never written inside a scoped transaction — the importer
     touches none of them — so this store always takes its own checkout, and
     there is deliberately no parameter here to pass a held client through. A
     shared-table write that needed to be part of a scoped unit of work would be
     a design question, not a plumbing one. */
  const onClient: Runner = checkedOut;

  return {
    fx: {
      async rates(): Promise<FxRate[]> {
        /* THE THREE COLUMNS THE PORT DECLARES, and unordered. The SQLite half
           carries both arguments — `fx_rates` has a fourth column the domain
           row has no field for, and `fxRatesFrom` owns the ordering invariant.

           `double precision` ARRIVES AS A NUMBER, which is the one thing to
           check on this side. ADR-0004 rejected `numeric` money columns
           precisely because `pg` hands those back as strings, and the rate is a
           float8 for the same reason every other figure is;
           `store-parity.test.ts` asserts the runtime type on whichever adapter
           is configured. */
        return onClient((tx) => tx.select({
          quote: schema.fxRates.quote,
          date: schema.fxRates.date,
          rate: schema.fxRates.rate,
        }).from(schema.fxRates));
      },

      async quotes(): Promise<string[]> {
        // DISTINCT in SQL rather than a fold over `rates()`, for the reason the
        // SQLite half and `src/domain/global.ts` § quotes() both give.
        return onClient(async (tx) => {
          const rows = await tx.selectDistinct({ quote: schema.fxRates.quote })
            .from(schema.fxRates);
          return rows.map((row) => row.quote);
        });
      },

      async record(rates: FxRate[]): Promise<void> {
        if (!rates.length) return;
        /* ONE MULTI-ROW UPSERT RATHER THAN A LOOP, and here that is not a style
           preference: a series is hundreds of days, so a statement each is
           hundreds of round trips. The SQLite adapter loops because there a
           statement is a function call, and it wraps the loop in a transaction
           for the fsync rather than for the round trips.
           `DO UPDATE SET rate` for the reason that adapter states: a published
           rate can be revised, and `DO NOTHING` would freeze the first answer. */
        await onClient((tx) => tx.transaction(async (inner) => {
          const set = { rate: sql`excluded.rate` };
          const written = await inner.insert(schema.fxRates).values(rates).onConflictDoUpdate({
            target: [schema.fxRates.quote, schema.fxRates.date],
            set,
            setWhere: differs(schema.fxRates, set),
          });
          if (written.rowCount) await advanceMarket(inner);
        }));
      },

      async lastDate(quote: string): Promise<string | undefined> {
        /* khipu-private#146. `max` OVER `text` IS `text`, NOT A `bigint`, so no cast — the
           trap `./sql/counts.sql` records reaches `count` and sums over
           integers. Dates are text on both adapters, so this is a string
           comparison and `YYYY-MM-DD` sorts correctly as one.

           `?? undefined` IS A TYPE CONVERSION, NOT A FALLBACK: `max` over no
           rows is null and the aggregate still returns one row, and the port
           says `undefined` for "no series" because a date the caller did not
           ask for would make the first fetch incremental over a history that
           was never there. */
        return onClient(async (tx) => {
          const [row] = await tx
            .select({ d: sql<string | null>`max(${schema.fxRates.date})` })
            .from(schema.fxRates).where(eq(schema.fxRates.quote, quote));
          return row?.d ?? undefined;
        });
      },
    },

    /* ==================== khipu-private#149 — WHO IS ASKING ==========================
       The table that belongs to everybody, on the store with no identity.
       `../../domain/identity.ts` argues why it is here and not on `Store`. */
    identities: {
      async all(): Promise<Identity[]> {
        /* THREE COLUMNS, for the reason the SQLite half states: `select()` over
           the table would hand a caller with no identity every user's
           `wrapped_dek`, which is the key material that makes a stored
           credential readable. */
        return onClient((tx) => tx.select(IDENTITY).from(schema.users));
      },

      async bySub(auth0Sub: string): Promise<SubjectOwner | undefined> {
        /* THROUGH `user_identities`, so a user's second and third sign-in resolve to
           the same row as the first (khipu-private#304). */
        return onClient(async (tx) => {
          const [row] = await tx.select({
            id: schema.users.id, email: schema.users.email, auth0Sub: schema.userIdentities.auth0Sub,
            sessionsValidAfter: schema.users.sessionsValidAfter,
          }).from(schema.userIdentities)
            .innerJoin(schema.users, eq(schema.users.id, schema.userIdentities.userId))
            .where(eq(schema.userIdentities.auth0Sub, auth0Sub)).limit(1);
          return row;
        });
      },

      async named(idOrEmail: string): Promise<Identity | undefined> {
        return onClient(async (tx) => {
          /* THE ID COMPARISON IS AGAINST `text` ON BOTH ADAPTERS, which is worth
             saying because it would not be on a Postgres `uuid` column: a
             non-UUID string compared to a `uuid` is an invalid-input ERROR
             there, not a miss, so `--user ada@example.com` would abort rather
             than fall through to the email. ADR-0004 keeps ids as `text`; this
             read is one of the things that buys. */
          const [row] = await tx.select(IDENTITY).from(schema.users)
            .where(or(eq(schema.users.id, idOrEmail), eq(schema.users.email, idOrEmail)))
            .limit(1);
          return row;
        });
      },

      async create(
        profile: IdentityProfile & { auth0Sub?: string | null } = {},
      ): Promise<Identity> {
        /* The user and its first Identity are one transaction, as on SQLite: a user
           holding a subject that was never recorded would be unreachable. */
        const { auth0Sub, emailVerified, ...user } = profile;
        return withPostgresClient((client) =>
          drizzle(client, { schema }).transaction(async (tx) => {
            const [made] = await tx.insert(schema.users)
              .values({ id: crypto.randomUUID(), ...user })
              .returning({ id: schema.users.id, email: schema.users.email });
            if (auth0Sub) {
              await tx.insert(schema.userIdentities).values({
                auth0Sub, userId: made!.id, email: user.email ?? null,
                emailVerified: emailVerified ?? false,
              });
            }
            return { ...made!, auth0Sub: auth0Sub ?? null };
          }));
      },

      async claim(id: string, auth0Sub: string, profile: IdentityProfile = {}): Promise<boolean> {
        return withPostgresClient((client) =>
          drizzle(client, { schema }).transaction(async (tx) => {
            /* LOCK THE ROW, THEN LOOK. A conditional UPDATE is not enough here: under
               READ COMMITTED the loser re-checks only the row's own columns after the
               winner commits, and its `not exists` over `user_identities` still runs
               against the old snapshot. `FOR UPDATE` makes the second caller wait, and
               the check that follows is a new statement with a new snapshot, so it
               sees the winner's Identity. */
            const locked = await tx.execute(sql`select id from users where id = ${id} for update`);
            if (locked.rows.length === 0) return false;
            const held = await tx.execute(sql`select 1 from users u where u.id = ${id}
              and (u.auth0_sub is not null or exists (select 1 from user_identities ui where ui.user_id = u.id))`);
            if (held.rows.length > 0) return false;
            await tx.update(schema.users)
              .set({
                email: profile.email ?? null,
                name: profile.name ?? null,
                lastSeenAt: profile.lastSeenAt ?? null,
              })
              .where(eq(schema.users.id, id));
            await tx.insert(schema.userIdentities).values({
              auth0Sub, userId: id, email: profile.email ?? null,
              emailVerified: profile.emailVerified ?? false,
            });
            return true;
          }));
      },

      async signInsOf(userId: string): Promise<SignInIdentity[]> {
        return onClient((tx) => tx.select({
          sub: schema.userIdentities.auth0Sub, email: schema.userIdentities.email,
          emailVerified: schema.userIdentities.emailVerified,
        }).from(schema.userIdentities)
          .where(eq(schema.userIdentities.userId, userId))
          .orderBy(asc(schema.userIdentities.auth0Sub)));
      },

      async usersVerifiedFor(email: string): Promise<string[]> {
        /* `lower(trim())` on the stored side too, so this is the match
           `identity-decision.ts` makes. */
        const rows = await onClient((tx) => tx.selectDistinct({ id: schema.userIdentities.userId })
          .from(schema.userIdentities)
          .where(and(
            eq(schema.userIdentities.emailVerified, true),
            sql`lower(trim(${schema.userIdentities.email})) = ${email.trim().toLowerCase()}`,
          )).orderBy(asc(schema.userIdentities.userId)));
        return rows.map((r) => r.id);
      },

      async adoptLegacySub(
        sub: string, claims: { email: string | null; emailVerified: boolean },
      ): Promise<Identity | undefined> {
        return withPostgresClient((client) =>
          drizzle(client, { schema }).transaction(async (tx) => {
            const [row] = await tx.select({ id: schema.users.id, email: schema.users.email })
              .from(schema.users).where(eq(schema.users.auth0Sub, sub)).limit(1);
            if (!row) return undefined;
            await tx.insert(schema.userIdentities).values({
              auth0Sub: sub, userId: row.id, email: claims.email, emailVerified: claims.emailVerified,
            });
            await tx.update(schema.users).set({ auth0Sub: null }).where(eq(schema.users.id, row.id));
            return { id: row.id, email: row.email, auth0Sub: sub };
          }));
      },

      async attach(userId: string, identity: SignInIdentity): Promise<void> {
        await withPostgresClient((client) =>
          drizzle(client, { schema }).transaction(async (tx) => {
            await tx.insert(schema.userIdentities).values({
              auth0Sub: identity.sub, userId, email: identity.email,
              emailVerified: identity.emailVerified,
            });
            await tx.delete(schema.removedIdentities).where(and(
              eq(schema.removedIdentities.userId, userId), eq(schema.removedIdentities.auth0Sub, identity.sub),
            ));
          }));
      },

      async wasRemoved(userId: string, sub: string): Promise<boolean> {
        return onClient(async (tx) => {
          const [row] = await tx.select({ sub: schema.removedIdentities.auth0Sub }).from(schema.removedIdentities)
            .where(and(eq(schema.removedIdentities.userId, userId), eq(schema.removedIdentities.auth0Sub, sub)))
            .limit(1);
          return row !== undefined;
        });
      },

      async detach(userId: string, sub: string): Promise<"removed" | "missing" | "last"> {
        return withPostgresClient((client) =>
          drizzle(client, { schema }).transaction(async (tx) => {
            /* LOCK THE USER'S ROW FIRST so two removals for one user queue here, and the
               count below is taken after the first has committed: the port says why. */
            await tx.execute(sql`select id from users where id = ${userId} for update`);
            const mine = await tx.select({ sub: schema.userIdentities.auth0Sub })
              .from(schema.userIdentities).where(eq(schema.userIdentities.userId, userId));
            if (!mine.some((r) => r.sub === sub)) return "missing" as const;
            if (mine.length <= 1) return "last" as const;
            await tx.delete(schema.userIdentities).where(and(
              eq(schema.userIdentities.userId, userId), eq(schema.userIdentities.auth0Sub, sub),
            ));
            /* Remembered with the delete, so the subject cannot join back by email (ADR-0040). */
            await tx.insert(schema.removedIdentities).values({ userId, auth0Sub: sub }).onConflictDoNothing();
            return "removed" as const;
          }));
      },

      async startLink(userId: string, tokenHash: string, expiresAt: number, now: number): Promise<void> {
        await onClient(async (tx) => {
          await tx.delete(schema.linkIntents).where(lt(schema.linkIntents.expiresAt, now));
          await tx.insert(schema.linkIntents).values({ tokenHash, userId, expiresAt });
        });
      },

      async redeemLink(tokenHash: string, now: number): Promise<string | undefined> {
        /* DELETE ... RETURNING: reading and spending are one statement. */
        const [row] = await onClient((tx) => tx.delete(schema.linkIntents).where(and(
          eq(schema.linkIntents.tokenHash, tokenHash), gt(schema.linkIntents.expiresAt, now),
        )).returning({ userId: schema.linkIntents.userId }));
        return row?.userId;
      },

      async refresh(sub: string, claims: { email: string | null; emailVerified: boolean }): Promise<void> {
        await onClient((tx) => tx.update(schema.userIdentities)
          .set({ email: claims.email, emailVerified: claims.emailVerified })
          .where(eq(schema.userIdentities.auth0Sub, sub)));
      },

      async touch(id: string, at: number): Promise<void> {
        await onClient((tx) => tx.update(schema.users).set({ lastSeenAt: at })
          .where(eq(schema.users.id, id)));
      },

      async ensureSole(): Promise<{ id: string } | { ambiguous: number }> {
        /* OPENED BY DRIZZLE, never by a raw `BEGIN` — `transaction()` above
           carries the whole argument, and the short version is that a `BEGIN`
           Drizzle did not issue is one it does not know about.

           THE RE-CHECK IS INSIDE IT for the reason the port states: two requests
           arriving together on a cold start would otherwise each insert, and two
           users with no Auth0 is the ambiguous case that refuses to guess. */
        return withPostgresClient((client) =>
          drizzle(client, { schema }).transaction(async (tx) => {
            const rows = await tx.select({ id: schema.users.id }).from(schema.users);
            if (rows.length === 1) return { id: rows[0]!.id };
            if (rows.length > 1) return { ambiguous: rows.length };
            const [created] = await tx.insert(schema.users).values({})
              .returning({ id: schema.users.id });
            return { id: created!.id };
          }));
      },

      async unclaimed(): Promise<number> {
        /* `::int` ON THE COUNT, and it is not decoration: `count(*)` is a
           `bigint` on Postgres and `pg` returns a `bigint` as a STRING, so the
           same read would be `41` from one adapter and `"41"` from this one.
           AGENTS.md § Traps → Persistence records it; the cast belongs in the
           query rather than in a mapper, because a mapper fixes the query it was
           written for and not the next one. */
        return onClient(async (tx) => {
          const [row] = await tx.select({ n: sql<number>`count(*)::int` })
            .from(schema.users)
            .where(sql`users.auth0_sub is null and not exists (select 1 from user_identities ui where ui.user_id = users.id)`);
          return row?.n ?? 0;
        });
      },

      async remove(id: string): Promise<void> {
        // Everything they own goes with the row, by cascade. Postgres enforces
        // a foreign key unconditionally; the SQLite half has to name a pragma.
        await onClient((tx) => tx.delete(schema.users).where(eq(schema.users.id, id)));
      },
    },

    /* ==================== ADR-0010 — WHO HOLDS THIS SECRET ===============
       Found by hash, before any user is known. `../../domain/tokens.ts`. */
    tokenAuth: {
      async byHash(hash: string): Promise<TokenCredential | undefined> {
        const [row] = await onClient((tx) => tx.select({
          id: schema.personalAccessTokens.id, userId: schema.personalAccessTokens.userId,
          permissions: schema.personalAccessTokens.permissions,
          expiresAt: schema.personalAccessTokens.expiresAt,
          revokedAt: schema.personalAccessTokens.revokedAt,
        }).from(schema.personalAccessTokens)
          .where(eq(schema.personalAccessTokens.tokenHash, hash)).limit(1));
        return row && { ...row, permissions: JSON.parse(row.permissions) as string[] };
      },
      async touch(id: string, at: number): Promise<void> {
        await onClient((tx) => tx.update(schema.personalAccessTokens).set({ lastUsedAt: at })
          .where(eq(schema.personalAccessTokens.id, id)));
      },
    },

    /* ==================== khipu-private#149 — THE LOGO CACHE ==========================
       Keyed on a domain and shared by everybody who pays that merchant. */
    logos: {
      async find(domain: string): Promise<StoredLogo | undefined> {
        return onClient(async (tx) => {
          const [row] = await tx.select().from(schema.logos)
            .where(eq(schema.logos.domain, domain.toLowerCase())).limit(1);
          return row;
        });
      },

      async record(logo: StoredLogo): Promise<void> {
        await onClient((tx) => tx.insert(schema.logos).values(logo)
          .onConflictDoUpdate({ target: schema.logos.domain, set: logo }));
      },
    },

    /* ==================== khipu-private#146 — THE MARKET-DATA TABLES =================
       Prices, splits and securities, which `../../domain/store.ts` promised to
       this batch. `./sources.ts` holds them for the reason it states. */
    ...marketRepositories(onClient),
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

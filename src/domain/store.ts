/**
 * The repository set, which is the thing `Scope` carries.
 *
 * ONE OBJECT RATHER THAN A REPOSITORY PER PARAMETER, because `Scope` is
 * already the seam and the whole argument for it is that it be the ONLY seam.
 * `src/lib/scope.ts` makes the case for the user id: an explicit parameter
 * rather than an ambient context, because forgetting an ambient one fails
 * silently and the failure is "user A sees user B's bank transactions". The
 * connection rides on the same object for the same reason, and ADR-0004 adds
 * the second: a module holding its own client does not get the adapter the
 * operator configured, it gets whichever one was compiled in — silently, in a
 * way no test pinned to one adapter can catch.
 *
 * BUILT FOR A SCOPE, SO NO METHOD TAKES A USER ID. khipu-private#135, user story 24: "I want
 * every repository reached through `Scope`, so that a query cannot be issued
 * without a user and an adapter." A `list(userId)` signature would let a caller
 * pass the wrong one and would put the multi-tenancy boundary back into every
 * call site, which is the opposite of what `Scope` was built for. The user id
 * is captured once, by `storeFor` in `src/storage/index.ts`, at the only point
 * in the system where a scope comes into existence.
 *
 * THE SHARED TABLES ARE NOT HERE, AND THAT IS NOT AN OVERSIGHT. Prices, splits,
 * FX rates, securities and the logo cache carry no `user_id` and must stay
 * shared, or every user pays to fetch the same history. They belong to a
 * `GlobalScope`, which takes a connection and deliberately no identity — and a
 * shared-table repository hanging off a SCOPED store would be an invitation to
 * add `WHERE user_id = ?` to a table that has no such column. Their port is
 * `./global.ts`, which khipu-private#143 opened with FX writes because the rollup's currency
 * test cannot plant a rate without one; prices, splits, securities and the logo
 * cache join it with the batches that migrate them.
 */
import type { AccountWrites } from "./accounts";
/* --- wip/147-ai-goals --- */
import type { AdviceStore, AiCallStore } from "./ai";
import type { GoalWrites } from "./goals";
/* --- end wip/147-ai-goals --- */
import type { CategoryWrites } from "./categories";
import type { MetaStore } from "./meta";
import type { PeriodWrites } from "./periods";
import type { LoanWrites, PropertyWrites } from "./property";
import type { Reporting } from "./reporting";
import type { SplitWrites } from "./splits";
import type { TransactionWrites } from "./transactions";
import type { UserWrites } from "./users";
/* khipu-private#146 — the import and price aggregates. See the block on `Store` below. */
import type { AggregatorStore } from "./aggregator";
import type { ConnectionStore } from "./connections";
import type { HoldingStore } from "./holdings";
import type { GlobalStore } from "./global";
import type { BalanceWrites, ImportWrites } from "./imports";
/* --- wip/147-jobs --- */
import type { JobWrites } from "./jobs";
/* --- end wip/147-jobs --- */
import type { SecurityLabels, SecurityOverrides } from "./market";
import type { RuleWrites } from "./rules";
import type { SettingsStore } from "./settings";
/* --- khipu-private#145 --- */
import type { BudgetWrites } from "./budgets";
import type {
  EmployerWrites,
  FinancingEventWrites,
  GrantWrites,
  LiquidationWrites,
  TrancheWrites,
} from "./equity";
/* --- end khipu-private#145 --- */
/* --- wip/147-subs --- */
import type { SubscriptionWrites } from "./subscriptions";
/* --- end wip/147-subs --- */

/* --- khipu-private#147 --- */
import type { OneOffStore } from "./oneoffs";
import type { PensionStore } from "./pensions";
import type { StateProvisionStore } from "./state-provisions";
import type { HealthScoreStore } from "./health-scores";
import type { AuditWrites } from "./audit";
import type { TokenWrites } from "./tokens";
import type { IdempotencyWrites } from "./idempotency";
import type { StagedImportWrites } from "./staged-imports";
/* --- end khipu-private#147 --- */
/* --- #46 --- */
import type { TaxStore } from "./tax";
/* --- end #46 --- */
/* --- #58 --- */
import type { WorkExpenseStore } from "./work-expenses";
/* --- end #58 --- */
/* --- #152 --- */
import type { WrappedStore } from "./wrapped";
/* --- end #152 --- */

/**
 * The identity everything is keyed on, restated here so this layer imports
 * nothing.
 *
 * `src/lib/scope.ts` is where this type is ARGUED — why it is our surrogate id
 * and emphatically not the Auth0 `sub`, which Auth0 guarantees is unique and
 * explicitly does not guarantee is stable. That file is the one to read and
 * the one to change. It is repeated rather than imported because
 * `domain-has-no-storage.test.ts` holds this layer to importing nothing
 * OUTSIDE ITSELF — the four interface files below are siblings and are imported
 * type-only — and `scope.ts` reaches the client: a type-only import would be
 * erased at runtime and would still make the domain layer's definition depend
 * on a module that exists to build connections.
 */
export type UserId = string;

/**
 * Everything a scope can reach, on whichever adapter is configured.
 *
 * WRITES ARE PER AGGREGATE; READS ARE ONE PORT. ADR-0004: entity repositories
 * per aggregate for writes, a reporting port for reads. The asymmetry is the
 * point — a report is not an aggregate's business, and the six-table joins in
 * `src/db/rollup.ts` belong to nothing narrower than "reporting".
 *
 * SIX AGGREGATES AND ONE READ PORT, WHICH IS THE SHAPE FIVE MORE BATCHES COPY.
 * khipu-private#142 opened with three aggregates and two reads, deliberately proving the seam
 * rather than covering the schema. khipu-private#143 is the spike that poured the rollup onto
 * it, and it added what the rollup and its tests actually need: categories and
 * periods because a reconstructed month is made of both, and splits because the
 * rollup reads the allocations view and a split is what makes that view more
 * than a synonym for the transactions table. khipu-private#144 through khipu-private#148 add methods and
 * aggregates as they migrate their callers; nothing here is a list of tables.
 *
 * WHAT THE SPIKE DID NOT ADD IS AS MUCH THE POINT. There is no `meta` or
 * `profile` repository, though the rollup needs the reader's base currency, and
 * no `fx` read, though every figure it returns is converted. Both are on the
 * reporting port or still on `scope.db` instead, because migrating either means
 * an async sweep across fifty synchronous call sites in modules this batch does
 * not own — `./reporting.ts` § baseCurrency and `./global.ts` each carry the
 * argument. A batch that drags its neighbours in is a batch that cannot land
 * green on its own, which is the property khipu-private#142 bought with the additive `db`
 * field and the one thing every batch after it has to keep.
 */
export interface Store {
  /** The scope's own user row. The one repository that IS the identity. */
  users: UserWrites;
  accounts: AccountWrites;
  transactions: TransactionWrites;
  categories: CategoryWrites;
  /** A reconstructed month and its lines — one aggregate over two tables. */
  periods: PeriodWrites;
  /**
   * The profile row, read and written. One row, keyed on this scope's own id.
   *
   * IT REPLACED `reports.baseCurrency()` IN khipu-private#174, which is why a settings
   * repository appears in a batch that is otherwise about FX. `./meta.ts`
   * carries the argument: two reads of `meta.currency` with two spellings of
   * the `EUR` default is a disagreement waiting to be found, and one read
   * cannot disagree with itself.
   */
  meta: MetaStore;
  /** Where a transaction's money went, when it went to more than one place. */
  splits: SplitWrites;
  /* -- khipu-private#144 ------------------------------------------------------------- */
  /**
   * A property, its costs, its instalments, its valuations and its dismissals.
   *
   * FIVE TABLES ON ONE REPOSITORY BECAUSE FOUR OF THEM CASCADE FROM THE FIFTH.
   * `./property.ts` carries the argument, and `./periods.ts` is the precedent:
   * an aggregate root whose methods reach a child table, rather than a
   * repository per table. The one property read that is NOT here is the claim
   * count, which is derived in the allocations view and therefore belongs to
   * `reports`.
   */
  properties: PropertyWrites;
  /**
   * Borrowed money and the events that move its balance.
   *
   * SEPARATE FROM `properties` BECAUSE `loans.property_id` IS NULLABLE. A car
   * loan has no property, and deleting a property DETACHES its loans rather
   * than deleting them — so a loan reached through the property aggregate would
   * become unreachable at exactly the moment it still had to be repaid.
   */
  loans: LoanWrites;
  /* --------------------------------------------------------------------- */
  /** The read side. Raw dialect-paired SQL underneath; see `./reporting.ts`. */
  reports: Reporting;

  /* ======================================================================
     khipu-private#146 — THE IMPORT AND PRICE AGGREGATES, AND THE UNIT OF WORK.

     FIVE MORE AGGREGATES, ONE PER TABLE THE IMPORT AND PRICE PATHS WRITE.
     Nothing here is a list of tables for its own sake: each arrived because a
     call site in `src/lib/sources/` or `src/lib/prices/` needed it, which is
     the rule the block above states and the one `./global.ts` records having
     broken once.
  ====================================================================== */

  /**
   * A source's stored credential, as CIPHERTEXT. Never a credential.
   *
   * The envelope is opened and sealed in `src/lib/crypto.ts`, above this port
   * — `./connections.ts` argues why at length, and `store-parity.test.ts`
   * asserts the stored column is unreadable on both adapters, which is only a
   * checkable claim because the boundary sits there rather than in an adapter.
   */
  connections: ConnectionStore;
  /** The Aggregator's application, each bank's Consent and the state of a consent in flight (#79). See `./aggregator.ts`. */
  aggregator: AggregatorStore;

  /**
   * Positions. A SNAPSHOT, replaced per source, and there is no way to append.
   *
   * AGENTS.md § Non-negotiables: "Appending them triplicates the portfolio,
   * which happened." `./holdings.ts` has one write method for that reason.
   */
  holdings: HoldingStore;

  /** A balance a source reported, on the day the SOURCE observed it. */
  balances: BalanceWrites;

  /** The import audit trail, warnings included. `./imports.ts` says why. */
  imports: ImportWrites;

  /**
   * The categorisation rules, read-only for now.
   *
   * ONE METHOD, BECAUSE THE IMPORTER CLASSIFIES AND DOES NOT EDIT. The
   * rule-editing writes belong to `src/lib/rules.ts`, which this batch does
   * not own; `./rules.ts` argues why declaring them early would be four
   * declarations nothing verifies.
   */
  rules: RuleWrites;

  /** Which listing of an instrument THIS reader holds. `./market.ts` § split. */
  securityOverrides: SecurityOverrides;

  /** What THIS reader's imports say each security is called and is. `./market.ts` § labels. */
  securityLabels: SecurityLabels;

  /** The open key/value store for state that is data rather than code. */
  settings: SettingsStore;

  /**
   * Run a unit of work in which every write lands or none does.
   *
   * IT IS ON THE PORT BECAUSE THE IMPORTER'S PREVIEW IS A ROLLBACK. `planImport`
   * answers "what would this import do?" by performing the REAL import inside a
   * transaction and unwinding it — deliberately, because a second "simulate"
   * code path drifts until the preview says one thing, the commit does another,
   * and the difference surfaces exactly once, after the data is already wrong.
   * There is no way to express that as a single repository method without
   * putting the importer's rules, warnings and depot rebuild inside an adapter.
   *
   * THE CALLBACK IS HANDED A STORE AND MUST USE IT. On Postgres the `tx` store
   * is bound to the one checked-out client the transaction is open on; the
   * OUTER store is not, so a call on it during the callback runs on a different
   * backend, outside the transaction, and under read-committed cannot even see
   * the writes made inside it. That divergence would be invisible on SQLite,
   * where one connection is shared and sees everything — which is precisely the
   * class of difference ADR-0004 says the parity suite cannot catch unless
   * something asserts it. `store-parity.test.ts` does.
   *
   * WHICH INCLUDES `tx.reports`. The read side goes through the same client, so
   * a report inside a transaction sees the transaction's own uncommitted rows
   * on both adapters. `planImport` depends on exactly that: it writes, then
   * reads the depot back to compute what changed.
   *
   * NESTING IS A SAVEPOINT (khipu-private#179). A `tx` store's own `transaction()` opens a
   * savepoint on the same client and the same open transaction: an inner unit
   * that throws has ITS writes undone, whether or not the caller catches the
   * error, and the enclosing unit's writes survive; an outer failure still
   * unwinds everything inside it, released savepoints included. Inline nesting
   * was the first design, on the argument that a savepoint would let an inner
   * failure be swallowed while the outer committed. But swallowing is the
   * caller's act and happens identically either way — what differs is whether
   * the failed unit's writes stay, and keeping them was the unsafe direction.
   *
   * THE IMPORTER IS NOT THE ONLY CALLER, and khipu-private#145's category merge is the case
   * that says why this is a port method rather than an importer detail: five
   * writes — transactions repointed, split parts repointed, rules repointed,
   * children re-parented with the destination's bucket, then the rows removed —
   * where landing four leaves a category deleted with its rules pointing
   * nowhere. AGENTS.md records the earlier version of that loss: deleting a
   * category used to cascade into `rules` and take twelve patterns the reader
   * had approved one at a time.
   *
   * BOTH BATCHES DECLARED THIS METHOD, to the same signature by agreement, and
   * khipu-private#146's implementation is the one that survived — it is the one `npm run
   * test:pg` corrected, after a hand-issued `BEGIN` turned out to be invisible
   * to Drizzle's own nesting counter and silently committed the dry run.
   *
   * ON SQLITE THE CONNECTION IS EXCLUSIVE FOR THE LENGTH OF THE CALLBACK (khipu-private#175).
   * One synchronous connection is shared by every store, so a manual `BEGIN`
   * would sweep any concurrent statement into the unit — and a dry run's
   * rollback would silently lose it. The adapter therefore queues every call
   * through any OTHER store (reads too, which would otherwise see uncommitted
   * rows) until the unit ends, and throws, rather than hangs, when the callback
   * reaches for the outer store. Hence the one rule that holds on both
   * adapters: inside the callback, use the `tx` you were handed.
   * `src/storage/sqlite/serialise.ts` carries the argument.
   */
  transaction<T>(run: (tx: Store) => Promise<T>): Promise<T>;

  /**
   * The shared tables as THIS store sees them: on a `tx` handed out by `transaction`, bound to
   * the same open transaction, so a write to `securities` commits or rolls back with the rest.
   *
   * `scope.shared` IS NOT THAT. On Postgres it takes its own pooled connection, so a write through
   * it during a transaction commits at once and survives the rollback (the audit row failing,
   * say). SQLite has the one connection, so the two are the same there and only Postgres can tell
   * them apart. Reach for this only for a write that must land with a scoped one; everything else
   * keeps reading `scope.shared`.
   */
  sharedTables(): GlobalStore;

  /* =========================================================================
     khipu-private#145: EQUITY, CATEGORIES, RULES AND THE TRANSACTION LIST.

     SEVEN AGGREGATES, AND FIVE OF THEM ARE ONE FEATURE. The equity five —
     employers, grants, liquidations, tranches, financing events — are reached
     from exactly one module and are one thing to a reader, which is why
     `./equity.ts` is a single file and why they arrive together. `rules` and
     `budgets` are their own, because two other features write them: a category
     merge repoints rules and carries a budget across, and neither is the
     categories aggregate's business.

     THERE IS NO `equity` SUB-OBJECT, THOUGH THE PORT FILE IS SHARED. `Store` is
     flat because the forwarding proxy in `src/storage/index.ts` is one level
     deep — `store.employers.create(...)` resolves a repository and then a
     method, and a third level would need a third proxy and would make
     `store.equity` an object that exists only to be indexed. The grouping
     argument belongs to the file, which is where a reader looks for it.
  ========================================================================= */
  employers: EmployerWrites;
  grants: GrantWrites;
  liquidations: LiquidationWrites;
  tranches: TrancheWrites;
  /** What a financing-news check found, and the fact that it ran. */
  financingEvents: FinancingEventWrites;
  /** A monthly cap on a category. Three writes and no read; see `./budgets.ts`. */
  budgets: BudgetWrites;

  /* --- wip/147-jobs ---
     Work that outlives the request that started it. One table, no joins —
     `./jobs.ts` argues why this is a repository and not the reporting port. */
  jobs: JobWrites;
  /* --- end wip/147-jobs --- */

  /* --- wip/147-subs ---------------------------------------------------
     Recurring commitments. `./subscriptions.ts` argues why this is a
     `list()`-and-writes repository rather than a reporting read, and why the
     charge-attach writes are on `transactions` instead of here. */
  subscriptions: SubscriptionWrites;
  /* --- end wip/147-subs -------------------------------------------------- */

  /* --- khipu-private#147, written in khipu-private#149 --- */
  /** One-off amounts, read for the read model and wholesale-replaced by `scripts/seed.ts`. */
  oneOffs: OneOffStore;
  /** Reported pensions, read for the read model and upserted by `scripts/seed.ts`. */
  pensions: PensionStore;
  /** State provision: income arriving, with no value field. Read only by the Retirement reading (khipu-private#63). */
  stateProvisions: StateProvisionStore;
  /* --- end khipu-private#147 --- */

  /* --- #46 --- */
  /** The Tax pack's reader state: residence by year, line and document marks. See `./tax.ts`. */
  tax: TaxStore;
  /* --- end #46 --- */
  /* --- #58 --- */
  /** Work expenses and the model's proposals about them, one row per Transaction. See `./work-expenses.ts`. */
  workExpenses: WorkExpenseStore;
  /* --- end #58 --- */
  /* --- #152 --- */
  /** Each Wrapped year, frozen when the reader wrapped it and never updated. See `./wrapped.ts`. */
  wrapped: WrappedStore;
  /* --- end #152 --- */

  /* --- wip/147-ai-goals ---------------------------------------------------
     GOALS, AND THE AI INFRASTRUCTURE TABLES.

     `goals` IS ITS OWN AGGREGATE FOR THE REASON `./periods.ts` ALREADY SETS:
     a Goal and its funding links are one root and a child table with no
     existence of its own. `aiCalls` and `advice` are unrelated to it and to
     each other beyond living in `./ai.ts` together — spend metering has no
     read here at all, and the cache is one row per `(user, scope)`. Neither
     reaches `settings`, which already carries the model-preference blob;
     `./ai.ts`'s header says why a second key/value store here would be the
     duplication that file exists to avoid.
  --------------------------------------------------------------------- */
  goals: GoalWrites;
  aiCalls: AiCallStore;
  advice: AdviceStore;
  /* --- end wip/147-ai-goals --- */

  /** The health score's daily snapshots. `./health-scores.ts`; ADR-0008. */
  healthScores: HealthScoreStore;

  /** The audit log, appended to by the Operation wrapper only. `./audit.ts`; ADR-0010. */
  audit: AuditWrites;

  /** The owner's Personal Access Tokens. `./tokens.ts`; ADR-0010. */
  tokens: TokenWrites;
  /** Idempotency keys and stored responses, used by the Operation wrapper only. `./idempotency.ts`; ADR-0009. */
  idempotency: IdempotencyWrites;
  /** Statements received and previewed, with their bytes, until committed or expired. `./staged-imports.ts`; khipu-private#249. */
  stagedImports: StagedImportWrites;

}

/**
 * How `src/storage/` hands one over, once it knows which adapter to build.
 *
 * The signature is the dynamic-import boundary's whole contract: a module that
 * exports this can be `await import()`ed by name and nothing above it needs to
 * know which one it got.
 */
export type StoreFactory = (userId: UserId) => Store;

export type { Account, AccountWrites, NewAccount } from "./accounts";
export type { Category, CategoryWrites, NewCategory } from "./categories";
export type { Fx, FxRate, GlobalStore, GlobalStoreFactory } from "./global";
export type { Identities, Identity, IdentityProfile, SignInIdentity, SubjectOwner } from "./identity";
export type { Logos, StoredLogo } from "./logos";
export type { MetaPatch, MetaStore, StoredMeta } from "./meta";
export type {
  NewPeriod,
  NewPeriodLine,
  PeriodWrites,
  StoredPeriod,
  StoredPeriodLine,
} from "./periods";
/* -- khipu-private#144 ------------------------------------------------------------------ */
export type {
  Loan,
  LoanEvent,
  LoanWrites,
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
  PropertyWrites,
} from "./property";
/* -------------------------------------------------------------------------- */
export type {
  AccountTotal,
  BudgetLine,
  CategoryNode,
  ChargeAllocation,
  ClaimCount,
  /* --- wip/147-jobs --- */
  ImportSummary,
  /* --- end wip/147-jobs --- */
  MonthlyIncome,
  MonthlyIncomeStream,
  MonthlyPayer,
  OwnTransfer,
  SourceMonth,
  MonthlySpend,
  Reporting,
  SpareCharge,
  StoreCounts,
} from "./reporting";
export type { NewSplit, SplitWrites, TransactionSplit } from "./splits";
export type {
  NewTransaction,
  Transaction,
  TransactionWrites,
  Upserted,
} from "./transactions";
export type { NewUser, User, UserWrites } from "./users";
export type { AuditEntry, AuditWrites, NewAuditEntry } from "./audit";
export type { IdempotencyWrites, StoredIdempotency } from "./idempotency";
export type { NewStagedImport, StagedImportWrites, StoredStagedImport } from "./staged-imports";
export type { NewToken, StoredToken, TokenAuth, TokenCredential, TokenWrites } from "./tokens";
/* khipu-private#146 — the import and price ports. */
export type {
  ConnectionPatch,
  ConnectionState,
  ConnectionStore,
  ConnectionSummary,
  Route,
  StoredConnection,
} from "./connections";
export type {
  AggregatorStore,
  ApplicationSummary,
  ApplicationWrites,
  ConsentStatus,
  NewConsent,
  RouteComparison,
  SpentConsentState,
  StoredApplication,
  StoredConsent,
} from "./aggregator";
export type { Holding, HoldingStore, NewHolding, Valuation } from "./holdings";
export type {
  BalanceWrites,
  ImportWrites,
  NewBalance,
  NewImport,
  StoredImport,
} from "./imports";
export type {
  Close,
  NewClose,
  /* -- wip/147-portfolio: performance.ts reads the whole price and split
     history rather than one row or a count. -- */
  PriceHistoryPoint,
  PriceSplits,
  Prices,
  /* khipu-private#188: the newest close and the day count, for many symbols in one read. */
  PriceSummary,
  Resolution,
  Securities,
  SecurityLabel,
  SecurityLabels,
  SecurityOverride,
  SecurityOverrides,
  Security,
  SplitEvent,
  StoredSplit,
  /* -- end wip/147-portfolio -- */
} from "./market";
export type {
  CoinPosition,
  MatchCandidate,
  RecordingSinceRow, RouteDayRow, RouteSpanRow, SecurityMove,
  SourceHolding,
  TradedSecurity,
} from "./reporting";
export type { NewRule, Rule, RulePatch, RuleWrites, StoredRule } from "./rules";
export type { SettingsStore } from "./settings";
/* --- wip/147-jobs --- */
export type { JobBeat, JobResult, JobStatus, JobWrites, NewJob, StoredJob } from "./jobs";
/* --- end wip/147-jobs --- */

/* --- wip/147-subs --- */
export type {
  NewSubscription,
  StoredSubscription,
  SubscriptionPatch,
  SubscriptionWrites,
} from "./subscriptions";
/* --- end wip/147-subs --- */
/* --- khipu-private#145 --- */
export type { BudgetWrites } from "./budgets";
export type {
  EmployerPatch,
  EmployerWrites,
  FinancingEventWrites,
  GrantPatch,
  GrantWrites,
  LiquidationWrites,
  NewEmployer,
  NewFinancingEvent,
  NewGrant,
  NewLiquidation,
  NewTranche,
  StoredEmployer,
  StoredFinancingEvent,
  StoredGrant,
  StoredLiquidation,
  StoredTranche,
  TrancheWrites,
} from "./equity";
export type {
  CategoryMonth,
  CategoryRecord,
  CurrencyMatch,
  EmployerRecord,
  GrantRecord,
  IncomeMonth,
  TransactionQuery,
  TransactionAfter,
  TransactionRecord,
  TransactionSpan,
  TransactionSplitCount,
  ReviewGroup,
  ModelRuleFiling,
  UnclaimedInflow,
  ViewCounts,
} from "./reporting";
/* --- end khipu-private#145 --- */
/* --- wip/147-subs --- */
export type { SubscriptionCharge, UnattachedCharge, WorkExpenseCandidate } from "./reporting";
/* --- end wip/147-subs --- */

/* --- khipu-private#147 --- */
export type { NewOneOff, OneOffStore, StoredOneOff } from "./oneoffs";
export type { NewPension, PensionStore, StoredPension } from "./pensions";
export type {
  NewStateProvision, StatePeriod, StateProvisionStore, StoredStateProvision,
} from "./state-provisions";
/* --- #46 --- */
export type { StoredDocumentMark, StoredLineMark, StoredTaxOccupation, StoredTaxResidence, TaxStore } from "./tax";
export type { StoredTaxClassification } from "./tax";
/* --- end #46 --- */
export type {
  AccountCounts,
  AccountActivityRow,
  AccountOverviewRow,
  DailyNet,
  FundingCredit,
  LatestBalance,
} from "./reporting";
/* --- end khipu-private#147 --- */

/* --- wip/147-ai-goals --- */
export type { AdviceStore, AiCallStore, NewAdvice, NewAiCall, StoredAdvice } from "./ai";
export type {
  GoalFundingLink, GoalPatch, GoalWrites, NewGoal, StoredGoal,
} from "./goals";
export type { AiSpend, TransactionText, UncategorisedTransaction } from "./reporting";
/* --- end wip/147-ai-goals --- */

/* --- wip/147-portfolio --- */
export type {
  DividendPaymentRow,
  TaxIncomeRow,
  PerformanceIncome,
  SecurityTrade,
  UncategorisedSpend,
} from "./reporting";
/* --- end wip/147-portfolio --- */

/* --- #155 --- */
export type { WindowSpendLine } from "./reporting";
/* --- end #155 --- */

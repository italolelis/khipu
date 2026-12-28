/**
 * Property, the debt against it, and everything that hangs off both.
 *
 * TWO REPOSITORIES FOR SEVEN TABLES, AND THE LINE BETWEEN THEM IS THE CASCADE.
 * `property_costs`, `property_instalments`, `property_valuations` and
 * `property_proposal_dismissals` all reference `properties.id` with
 * `ON DELETE CASCADE`: none of them has an existence of its own, none is
 * reachable except through the property it belongs to, and deleting the
 * property takes all of them. That is what an aggregate is, so it gets one
 * repository — `./periods.ts` already sets the precedent for a root whose
 * methods reach a child table, and ADR-0004 asks for "entity repositories per
 * aggregate" rather than one per table.
 *
 * `loans` IS THE SECOND AGGREGATE BECAUSE `property_id` IS NULLABLE AND STAYS
 * SO. A car loan is borrowing with nothing behind it, `listOtherLoans` is the
 * screen for exactly those, and `deleteProperty` DETACHES a loan rather than
 * deleting it — `ON DELETE SET NULL`, argued in `src/db/schema.ts`, because
 * borrowed money is a real obligation whether or not the thing it bought is
 * still recorded. A loan repository hanging off the property aggregate would
 * make that row unreachable the moment the property went.
 *
 * THE READS HERE ARE WHOLE-TABLE AND THAT IS DELIBERATE, WHICH IS THE ONE
 * DECISION A REVIEWER SHOULD PUSH ON. `listProperties` reads every property,
 * every loan, every event, every cost, every instalment and every valuation
 * this scope owns and folds them together in memory — six queries for any
 * number of properties rather than six per property. AGENTS.md § "A paginated
 * table is paginated by the DATABASE" is the rule that would argue against it,
 * and it does not apply: it turns on GROWTH, and every one of these tables is
 * bounded by human effort. A row is a flat somebody bought, an invoice they
 * were sent, a payment in a contract they signed. None of them accrues with
 * time the way transactions and months do. The one table in this feature that
 * grows with the history — `transaction_allocations`, which is where the claim
 * and the proposals come from — is on the reporting port instead, bounded in
 * SQL, and `./reporting.ts` carries that argument.
 *
 * NO `purpose`, NO `state`, NO `status`. Every one of those is derived on read
 * by `src/lib/property/index.ts` from the columns below, and `src/db/schema.ts`
 * argues each refusal where the column would have been. A port that returned
 * them would be a second source of truth for a fact two dates already state —
 * and the drift is not cosmetic: a row claiming a lender's charge was an
 * acquisition cost overstates what the property cost, and therefore net worth.
 *
 * Row shapes are declared by hand rather than inferred from a Drizzle schema,
 * and `src/storage/__tests__/row-shapes.test.ts` is what holds all six of them
 * to both dialects at compile time, in both directions. `./accounts.ts` carries
 * that argument in full; what is worth adding here is that the REVERSE
 * direction — the port not being narrower than the row — earned its keep on the
 * first run: `PropertyValuation` was missing `createdAt`, a column both schemas
 * have had since the table existed, and nothing else in the build could see it.
 */

/* -------------------------------------------------------------------------- */
/*  The property record                                                        */
/* -------------------------------------------------------------------------- */

/** A property, as stored. Every figure a screen shows about it is derived. */
export type Property = {
  id: number;
  userId: string;
  name: string;
  /** Free text. Geocoding, if it ever happens, is cached elsewhere. */
  address: string | null;
  /** ISO 3166-1 alpha-2. Selects the jurisdiction pack; null means silence. */
  countryCode: string | null;
  /** Bundesland, estado, county. Transfer-duty rates are usually regional. */
  region: string | null;
  /** investment | home | mixed. */
  use: string;
  areaSqm: number | null;
  currency: string;
  /**
   * The binding contract — NOT completion and NOT handover.
   *
   * Every holding-period clock the packs care about starts here, and on an
   * off-plan purchase handover can be years later.
   */
  contractDate: string | null;
  completionDate: string | null;
  handoverDate: string | null;
  soldDate: string | null;
  soldPrice: number | null;
  /** Nullable in both schemas, though the create path requires one. */
  purchasePrice: number | null;
  /**
   * Share of the price attributable to land, and where that share came from.
   *
   * Written on the property's own form since the Tax pack (#48), and read by
   * Anlage V's depreciation lines: only the building depreciates, so a missing
   * share withholds them and says to enter it.
   */
  landSharePct: number | null;
  landShareSource: string | null;
  /* --- #48 --- */
  /** The reader's part of the property, a fraction 0..1. 1 is all of it. */
  ownershipShare: number;
  /* --- end #48 --- */
  note: string | null;
  /** Seconds, not milliseconds. `src/db/schema.ts` § now. */
  createdAt: number;
};

/**
 * What a caller supplies to record a purchase.
 *
 * NO `id` AND NO `userId`, for the reason `./store.ts` gives: the repository is
 * built FOR a user id, so passing the wrong one is unwritable rather than
 * merely discouraged.
 */
export type NewProperty = {
  name: string;
  countryCode?: string | null;
  currency?: string;
  purchasePrice?: number | null;
  contractDate?: string | null;
  use?: string;
  address?: string | null;
  region?: string | null;
  areaSqm?: number | null;
  completionDate?: string | null;
  handoverDate?: string | null;
  soldDate?: string | null;
  soldPrice?: number | null;
  /* --- #48 --- */
  landSharePct?: number | null;
  landShareSource?: string | null;
  ownershipShare?: number;
  /* --- end #48 --- */
  note?: string | null;
};

/* -------------------------------------------------------------------------- */
/*  Costs                                                                      */
/* -------------------------------------------------------------------------- */

/** One one-off cost of buying, financing or holding. */
export type PropertyCost = {
  id: number;
  userId: string;
  propertyId: number;
  /**
   * A key from `COST_KINDS` in `src/lib/property/kinds.ts`.
   *
   * THE KIND DECIDES THE PURPOSE — capitalised into the asset, or expensed
   * against income — so there is no `purpose` column and this port does not
   * invent one. `purposeOf` is the only reader.
   */
  kind: string;
  amount: number;
  currency: string;
  /**
   * Incurred is `paidOn`; committed is `dueOn` with no `paidOn`; neither is
   * `undated` and counts toward nothing.
   *
   * BOTH ARE NULLABLE AND THE BOTH-NULL ROW IS REACHABLE. The create path
   * refuses it and no backfill ever ran, so a legacy row can be in that state —
   * which is why `src/lib/property/index.ts` counts it somewhere and names it
   * on screen rather than letting it fall out of every total.
   */
  dueOn: string | null;
  paidOn: string | null;
  /** The transaction that paid it. Provenance, and what the view claims on. */
  transactionId: number | null;
  /**
   * The specific allocation that paid it, where the payment was split.
   *
   * AUTHORITATIVE OVER `transactionId` WHERE BOTH ARE SET. One German notary
   * invoice bills the purchase deed and the lender's charge — one payment, two
   * opposite purposes — so a cost may claim one part of it and leave the rest in
   * ordinary spending. `src/db/allocations.ts` derives the claim per allocation.
   */
  splitId: number | null;
  note: string | null;
  createdAt: number;
};

/** What a caller supplies to record one. */
export type NewPropertyCost = {
  propertyId: number;
  kind: string;
  amount: number;
  currency?: string;
  dueOn?: string | null;
  paidOn?: string | null;
  transactionId?: number | null;
  splitId?: number | null;
  note?: string | null;
};

/* -------------------------------------------------------------------------- */
/*  Instalments                                                                */
/* -------------------------------------------------------------------------- */

/** One payment owed directly to a seller, with no lender involved. */
export type PropertyInstalment = {
  id: number;
  userId: string;
  propertyId: number;
  /** deposit | instalment | top-up | handover. */
  kind: string;
  dueOn: string;
  /**
   * THE CONTRACT FIGURE, NEVER THE CURRENT ONE.
   *
   * On an index-linked plan what is actually owed is this times a published
   * series, balloon included. Storing today's estimate instead guarantees it is
   * stale next month and makes the balloon unforecastable, which is the one
   * figure the reader most needs.
   */
  baseAmount: number;
  currency: string;
  /** The series this plan moves with. Null means the figure is fixed. */
  indexCode: string | null;
  indexLagMonths: number;
  paidOn: string | null;
  /** What actually left the account, which on an indexed row differs. */
  paidAmount: number | null;
  transactionId: number | null;
  note: string | null;
};

/**
 * What a caller supplies for one.
 *
 * THE PAID COLUMNS ARE WRITABLE HERE AND THAT IS NOT AN OVERSIGHT.
 * `acceptInstalmentSeries` writes history — each detected charge becomes one
 * instalment, already paid, pointing at the transaction it came from — in one
 * statement, so the paid fields have to be settable on insert. Recording a
 * payment against an instalment that already exists is the same three columns
 * through `updateInstalment`.
 */
export type NewPropertyInstalment = {
  propertyId: number;
  kind: string;
  dueOn: string;
  baseAmount: number;
  currency?: string;
  indexCode?: string | null;
  indexLagMonths?: number;
  paidOn?: string | null;
  paidAmount?: number | null;
  transactionId?: number | null;
  note?: string | null;
};

/* -------------------------------------------------------------------------- */
/*  Valuations                                                                 */
/* -------------------------------------------------------------------------- */

/** What somebody thinks a property is worth, and who that somebody was. */
export type PropertyValuation = {
  id: number;
  userId: string;
  propertyId: number;
  /** The central estimate. */
  value: number;
  /** The spread, where the source gave one. Null means it gave a point. */
  low: number | null;
  high: number | null;
  currency: string;
  /** The date the estimate DESCRIBES, not the date it was written down. */
  asOf: string;
  /**
   * appraisal | sale-comparable | agent | index | owner | model.
   *
   * LOAD-BEARING RATHER THAN DESCRIPTIVE: it decides whether the figure may be
   * an asset value at all. `isAdmissible` in `src/lib/property/index.ts` is the
   * only reader, and it is consulted on the write path AND again on read,
   * because a row can be edited by a script or a restored backup.
   */
  method: string;
  source: string | null;
  url: string | null;
  confidence: string | null;
  basis: string | null;
  /** Whether this figure is the property's value in net worth. */
  useForNetWorth: boolean;
  /**
   * Seconds, not milliseconds — and it is here because a check caught it.
   *
   * THE COLUMN EXISTS IN BOTH SCHEMAS AND THIS TYPE DID NOT DECLARE IT, which
   * typechecks perfectly in the direction that matters for reading and is
   * exactly the drift `row-shapes.test.ts` asserts the REVERSE direction for: a
   * port narrower than the row it claims to describe leaves a column invisible
   * to every caller while looking present in the database. `asOf` is the date
   * the estimate DESCRIBES; this is when it was written down, and the two are
   * routinely years apart.
   */
  createdAt: number;
};

/**
 * What a caller supplies to record an estimate.
 *
 * NO `useForNetWorth`. Choosing which estimate a property is carried at is
 * `carryAt` below, because it is a fact about the PROPERTY — at most one row may
 * hold the flag — and an insert that could set it would make "record an
 * estimate" and "believe it" the same action. `recordValuation` writing `false`
 * explicitly is what this omission replaces.
 */
export type NewPropertyValuation = {
  propertyId: number;
  value: number;
  low?: number | null;
  high?: number | null;
  currency?: string;
  asOf: string;
  method: string;
  source?: string | null;
  url?: string | null;
  confidence?: string | null;
  basis?: string | null;
};

/* -------------------------------------------------------------------------- */
/*  Loans                                                                      */
/* -------------------------------------------------------------------------- */

/** Borrowed money, with or without a property behind it. */
export type Loan = {
  id: number;
  userId: string;
  /** Null for debt that is not secured on a property. */
  propertyId: number | null;
  name: string;
  lender: string | null;
  reference: string | null;
  /** The facility. What has actually been drawn comes from the events. */
  principal: number;
  currency: string;
  /** Nominal annual rate as a percentage, not a fraction. */
  annualRate: number;
  /** annuity | constant-principal | bullet. */
  method: string;
  /** thirty-360 | actual-360 | actual-365. Null where the reader declared none. */
  dayCount: string | null;
  termMonths: number | null;
  firstPaymentOn: string | null;
  interestOnlyMonths: number;
  /** When the agreed rate stops being agreed. The most consequential date. */
  fixedUntil: string | null;
  commitmentRate: number | null;
  commitmentFreeUntil: string | null;
  monthlyFees: number | null;
  overpayAllowancePct: number | null;
  indexCode: string | null;
  indexLagMonths: number;
  /** active | closed. A repaid mortgage is kept, not deleted. */
  status: string;
  note: string | null;
  createdAt: number;
};

/**
 * What a caller supplies to record one.
 *
 * `status` IS WRITABLE AND IT IS THE WHOLE OF `closeLoan`. Marking a loan
 * repaid is one column, so a `close()` method would be a second spelling of
 * `update(id, { status: "closed" })` — and a repository with two ways to write
 * one column is a repository where the two eventually disagree about what else
 * they touch.
 */
export type NewLoan = {
  name: string;
  propertyId?: number | null;
  lender?: string | null;
  reference?: string | null;
  principal: number;
  currency?: string;
  annualRate?: number;
  method?: string;
  dayCount?: string | null;
  termMonths?: number | null;
  firstPaymentOn?: string | null;
  interestOnlyMonths?: number;
  fixedUntil?: string | null;
  commitmentRate?: number | null;
  commitmentFreeUntil?: string | null;
  monthlyFees?: number | null;
  overpayAllowancePct?: number | null;
  indexCode?: string | null;
  indexLagMonths?: number;
  status?: string;
  note?: string | null;
};

/** Anything that moves a loan's balance outside its schedule. */
export type LoanEvent = {
  id: number;
  userId: string;
  loanId: number;
  /** disbursement — money arriving. overpayment — money leaving early. */
  kind: string;
  date: string;
  amount: number;
  transactionId: number | null;
  note: string | null;
};

export type NewLoanEvent = {
  loanId: number;
  kind: string;
  date: string;
  amount: number;
  transactionId?: number | null;
  note?: string | null;
};

/* -------------------------------------------------------------------------- */

/**
 * The property aggregate: the record, its costs, instalments, valuations and
 * the proposals it has said no to.
 *
 * `undefined` FROM EVERY `find`, AND THE REFUSAL IS THE CALLER'S TO WORD. The
 * accounts repository throws on a row that is absent or somebody else's, and
 * this one does not — because `src/lib/property/index.ts` has five distinct
 * sentences for it ("No such property.", "No such cost.", …) and the tests
 * assert each. A repository that threw would either take those strings into
 * storage or have them thrown twice. The user id is still in the WHERE clause
 * of every one, so a row belonging to somebody else is reported absent, which
 * is `src/lib/scope.ts` § requireOwned's rule and the point.
 *
 * THE UPDATES THROW, HOWEVER, and the asymmetry is deliberate. A `find`
 * answering "no" is information; an `update` that matched no row is a write
 * that did not happen, and a silent no-op on somebody else's row looks to the
 * reader exactly like an edit that did not stick. `./accounts.ts` carries the
 * argument.
 *
 * A PATCH DROPS `undefined` AND KEEPS `null`, on every method that takes one.
 * The settings form and the property form both clear a field by sending null,
 * so the two cannot be collapsed — the same convention `./meta.ts` states for
 * the profile row, and the adapters implement it the same way.
 */
export interface PropertyWrites {
  /** Record a property, and return it as stored — including its new id. */
  create(property: NewProperty): Promise<Property>;

  /** One property this scope owns, or `undefined`. */
  find(id: number): Promise<Property | undefined>;

  /** Change what was given and nothing else. Rejects an absent row. */
  update(id: number, changes: Partial<NewProperty>): Promise<Property>;

  /**
   * Remove a property, and everything that cascades from it.
   *
   * The cascade is the schema's: costs, instalments, valuations and dismissals
   * all reference `properties.id` with `ON DELETE CASCADE`, and `loans` with
   * `ON DELETE SET NULL` — so a loan is detached and survives. Resolves whether
   * or not a row was there.
   */
  remove(id: number): Promise<void>;

  /** Every property this scope owns, oldest first. */
  list(): Promise<Property[]>;

  /* -- costs ------------------------------------------------------------- */

  addCost(cost: NewPropertyCost): Promise<PropertyCost>;
  findCost(id: number): Promise<PropertyCost | undefined>;
  updateCost(id: number, changes: Partial<NewPropertyCost>): Promise<PropertyCost>;
  removeCost(id: number): Promise<void>;
  /** Every cost of every property this scope owns, oldest first. */
  costs(): Promise<PropertyCost[]>;

  /* -- instalments ------------------------------------------------------- */

  /**
   * Record instalments. One statement, whatever the length.
   *
   * PLURAL AND ONLY PLURAL, BECAUSE A HALF-WRITTEN PLAN IS WORSE THAN NONE. A
   * run of "thirty-six monthly payments of X from Y" is one line of a contract,
   * and a loop of inserts that stopped in the middle leaves an outstanding
   * total that looks like a real figure. A multi-row insert is atomic on both
   * adapters without any transaction ceremony, so the guarantee costs nothing —
   * and a singular method beside it would be a second path that does not have
   * it.
   */
  addInstalments(instalments: NewPropertyInstalment[]): Promise<PropertyInstalment[]>;
  findInstalment(id: number): Promise<PropertyInstalment | undefined>;
  updateInstalment(
    id: number, changes: Partial<NewPropertyInstalment>,
  ): Promise<PropertyInstalment>;
  removeInstalment(id: number): Promise<void>;
  /** Every instalment of every property this scope owns, oldest first. */
  instalments(): Promise<PropertyInstalment[]>;

  /* -- valuations -------------------------------------------------------- */

  addValuation(valuation: NewPropertyValuation): Promise<PropertyValuation>;
  findValuation(id: number): Promise<PropertyValuation | undefined>;
  removeValuation(id: number): Promise<void>;
  /** Every valuation of every property this scope owns, oldest first. */
  valuations(): Promise<PropertyValuation[]>;

  /**
   * Carry a property at one of its valuations, or go back to cost.
   *
   * ONE STATEMENT OVER THE WHOLE PROPERTY, WHICH IS WHY IT IS NOT AN `update`
   * ON A VALUATION. "At most one per property" is an invariant across rows, and
   * the previous shape enforced it with a loop of updates — read every
   * valuation, compare, write the ones that differ. Between two of those writes
   * the property is carried at two figures, and `listProperties` takes the first
   * marked row it finds: a crash mid-loop leaves net worth reading an estimate
   * nobody chose. Setting the flag from a comparison against `valuationId`
   * makes the invariant the statement's rather than the loop's.
   *
   * `null` CLEARS EVERY FLAG AND IS THE WAY BACK TO COST. Admissibility is NOT
   * checked here — `src/lib/property/index.ts` refuses a `model` or `index`
   * estimate before calling, and refuses it AGAIN on read, because this write
   * is not the only way a row can acquire the flag.
   */
  carryAt(propertyId: number, valuationId: number | null): Promise<void>;

  /* -- proposal dismissals ---------------------------------------------- */

  /**
   * Every proposal key this property has said no to, sorted.
   *
   * THE KEYS AND NOT THE ROWS, because the table is three columns of which two
   * are the question the caller already asked. `tx:<id>`, `split:<id>` or
   * `series:<key>` — `src/db/schema.ts` argues why one table carries all three.
   */
  dismissals(propertyId: number): Promise<string[]>;

  /**
   * Record that a proposal was refused. Dismissing twice is not an error.
   *
   * Two clicks on a slow screen is a thing that happens, and the second one
   * means what the first one meant.
   */
  dismiss(propertyId: number, key: string): Promise<void>;

  /** Take a dismissal back. The proposal returns on the next read. */
  restore(propertyId: number, key: string): Promise<void>;
}

/**
 * Loans and the events that move their balances.
 *
 * NOTHING HERE STORES A BALANCE, and that is the defect this whole feature
 * replaced: the tables it grew out of held each loan's ORIGINAL principal and
 * net worth summed it, so five years of repayments were invisible and a
 * reader's debt was overstated by every euro they had already paid back. Every
 * figure a screen shows about a loan is a pure function of these columns plus
 * the events, recomputed on read — `src/lib/property/schedule.ts` is the engine
 * and it takes no connection.
 */
export interface LoanWrites {
  create(loan: NewLoan): Promise<Loan>;
  find(id: number): Promise<Loan | undefined>;
  update(id: number, changes: Partial<NewLoan>): Promise<Loan>;
  /** Remove a loan and its events. For a row entered by mistake. */
  remove(id: number): Promise<void>;
  /** Every loan this scope owns, closed ones included, oldest first. */
  list(): Promise<Loan[]>;

  addEvent(event: NewLoanEvent): Promise<LoanEvent>;
  findEvent(id: number): Promise<LoanEvent | undefined>;
  removeEvent(id: number): Promise<void>;

  /**
   * Every event of every loan this scope owns, oldest first.
   *
   * ALL OF THEM IN ONE READ, for `./periods.ts` § lines()'s reason: the callers
   * hold the loans already and fold the events onto them in memory. One query
   * rather than one per loan, and the alternative re-reads the table once per
   * property to answer the same question.
   */
  events(): Promise<LoanEvent[]>;
}

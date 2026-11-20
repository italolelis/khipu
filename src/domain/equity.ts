/**
 * Employer equity, as the domain sees it: five tables and the writes on them.
 *
 * FIVE AGGREGATES IN ONE FILE, WHICH IS THE EXCEPTION THIS LAYER MAKES ONCE.
 * `./accounts.ts`, `./categories.ts` and `./splits.ts` are a file each because
 * each is reached from somewhere else in the app. These five are reached from
 * exactly one module, `src/lib/equity-records.ts`, and they are one thing to a
 * reader: a company, the awards under it, the payouts and the hand-typed
 * tranches under those, and what a news check found. Splitting them into five
 * files would put five headers on one argument and leave the reader of any one
 * of them unable to see why an Employer's price columns live on the employer
 * rather than on each grant. `src/db/schema.ts` keeps them together for the same
 * reason.
 *
 * THE PREFIX IS `Stored` BECAUSE `src/lib/equity.ts` ALREADY OWNS THE GOOD
 * NAMES, and that is not a naming accident to be tidied away. `Grant` there is
 * the READ MODEL — a grant with its employer's name, its vesting terms folded
 * into one object, its tranches and its liquidations attached, and its `kind`
 * narrowed to the `INSTRUMENTS` union. `StoredGrant` here is the row: four
 * nullable vesting columns, `kind` as the text the column actually holds, and no
 * children. They are different types on purpose, and the widening happens in
 * `equity-records.ts` where a row that predates a check can be read as `live`
 * rather than crashing a page. `./periods.ts` and `./meta.ts` set the precedent.
 *
 * `kind` AND `state` ARE `string` HERE AND NOT THEIR UNIONS. Neither database
 * has an enum — `src/db/schema.ts` says so where it declares them text — so a
 * port promising `"vsop" | "esop" | "rsu"` would be promising something the
 * storage cannot enforce and the adapters cannot check without reaching for a
 * list that lives in `lib/`. The domain layer imports nothing outside itself
 * (`domain-has-no-storage.test.ts`), so it has no list to reach for, and
 * inventing a second copy of `INSTRUMENTS` here is how two copies drift.
 * `checkGrant` is the gate, and it is above the port where the sentence the
 * reader sees is written.
 *
 * Row shapes declared by hand and checked by `row-shapes.test.ts`; see
 * `./accounts.ts` for why this layer describes the domain rather than Drizzle.
 */

/* -------------------------------- employers ------------------------------- */

/**
 * A company somebody worked for, and the reader's dated guess at a share price.
 *
 * THE PRICE IS FIVE COLUMNS AND THEY MOVE TOGETHER. `src/db/schema.ts` argues
 * why they are on the employer rather than on each grant: a share price is a
 * fact about a company, and storing it once per grant is four chances for four
 * answers with no rule for which wins. The consequence for this port is that
 * `EmployerPatch` is the only sanctioned way to change them, and
 * `updateEmployer` writes all five or none — a share price from one date beside
 * a source from another is what the screen uses to say how far to trust the
 * figure.
 */
export type StoredEmployer = {
  id: number;
  userId: string;
  name: string;
  /** Free text — "Berlin", "Delaware". Nothing computes from it. */
  where: string | null;
  /** Per share, in `priceCurrency`. Null when a valuation was given instead. */
  sharePrice: number | null;
  valuation: number | null;
  fullyDilutedShares: number | null;
  priceCurrency: string | null;
  /** `YYYY-MM-DD`. When the reader put the figure on file. */
  priceOn: string | null;
  /** A `PRICE_SOURCES` key — `round | secondary | estimate`. */
  priceSource: string | null;
  /** `YYYY-MM-DD`, or null while still there. Vesting stops on this date. */
  leftOn: string | null;
  website: string | null;
  /** Financing-news checks, off unless asked for. The default is in the column. */
  watchNews: boolean;
  /** `YYYY-MM-DD` of the last check, or null for "nobody looked". */
  newsCheckedAt: string | null;
  note: string | null;
  /** Seconds since the epoch, as an integer. Not milliseconds. */
  createdAt: number;
};

/**
 * What a caller supplies to record one.
 *
 * `watchNews` IS OPTIONAL AND `createEmployer` DELIBERATELY DOES NOT PASS IT.
 * A company is recorded before anybody has read what a search would cost, so
 * the only honest starting state is off — and leaving the column to its own
 * default is what makes that true by construction rather than by a line here
 * agreeing with the schema.
 */
export type NewEmployer = {
  name: string;
  where?: string | null;
  sharePrice?: number | null;
  valuation?: number | null;
  fullyDilutedShares?: number | null;
  priceCurrency?: string | null;
  priceOn?: string | null;
  priceSource?: string | null;
  leftOn?: string | null;
  website?: string | null;
  watchNews?: boolean;
  newsCheckedAt?: string | null;
  note?: string | null;
};

export type EmployerPatch = Partial<NewEmployer>;

/** The write side for employers. Async everywhere; see `./accounts.ts`. */
export interface EmployerWrites {
  create(employer: NewEmployer): Promise<StoredEmployer>;

  /**
   * Change one this scope owns, and return it as stored.
   *
   * Rejects rather than resolving `undefined` on an absent or foreign row, for
   * the reason `requireOwned` in `src/lib/scope.ts` gives.
   */
  update(id: number, changes: EmployerPatch): Promise<StoredEmployer>;

  find(id: number): Promise<StoredEmployer | undefined>;

  /**
   * The employer with this exact name, or `undefined`.
   *
   * THE UNIQUE INDEX IS THE GUARANTEE AND THIS IS WHAT LETS A SENTENCE BE
   * WRITTEN INSTEAD. `employers_name` is unique on `(user_id, name)`, so a
   * second "Acme GmbH" gets a constraint violation — accurate and unreadable.
   * What the reader needs to know is that the company is already on file and
   * their grant should go under it, which is `createEmployer`'s message and
   * needs this read to reach it. Matched on the name the caller has already
   * trimmed: trimming here would make the repository rename its caller's input.
   */
  findByName(name: string): Promise<StoredEmployer | undefined>;

  /**
   * Remove one, and every grant under it.
   *
   * The cascade is the foreign key's. What the reader is told about it is
   * `employerRemoval`'s job, asked before this is called rather than reported
   * after.
   */
  remove(id: number): Promise<void>;
}

/* ---------------------------------- grants -------------------------------- */

/** One award, on one date, under one plan. */
export type StoredGrant = {
  id: number;
  userId: string;
  employerId: number;
  /** An `INSTRUMENTS` key. Text, because neither database has an enum. */
  kind: string;
  /** Units. NOT shares, and the column name is the point. */
  units: number;
  grantedOn: string;
  currency: string;
  /** Null is not zero: zero is a nil-cost plan, null is a plan stating no strike. */
  strike: number | null;
  /** Per unit, in the grant's currency. */
  hurdle: number | null;
  /** All four or none; a partial set reads as "no terms recorded". */
  vestingStart: string | null;
  cliffMonths: number | null;
  vestingMonths: number | null;
  vestingIntervalMonths: number | null;
  /** A `GRANT_STATES` key. Text, for the reason `kind` is. */
  state: string;
  stateReason: string | null;
  note: string | null;
  createdAt: number;
};

export type NewGrant = {
  employerId: number;
  kind: string;
  units: number;
  grantedOn: string;
  currency?: string;
  strike?: number | null;
  hurdle?: number | null;
  vestingStart?: string | null;
  cliffMonths?: number | null;
  vestingMonths?: number | null;
  vestingIntervalMonths?: number | null;
  state?: string;
  stateReason?: string | null;
  note?: string | null;
};

export type GrantPatch = Partial<NewGrant>;

export interface GrantWrites {
  create(grant: NewGrant): Promise<StoredGrant>;
  update(id: number, changes: GrantPatch): Promise<StoredGrant>;
  find(id: number): Promise<StoredGrant | undefined>;
  remove(id: number): Promise<void>;
}

/* ------------------------------ liquidations ------------------------------ */

/** A payout against a grant, and the deposit it is traced to. */
export type StoredLiquidation = {
  id: number;
  userId: string;
  grantId: number;
  units: number;
  /** The NET that landed, or null when it has not yet. */
  amount: number | null;
  currency: string;
  /** What the settlement states, before tax. */
  gross: number | null;
  /** When the money ARRIVED. Exactly one of this and `dueOn` is set. */
  receivedOn: string | null;
  /** When it is DUE, on a payout agreed and not yet paid. */
  dueOn: string | null;
  /** The imported transaction this settled, or null. */
  transactionId: number | null;
  note: string | null;
  createdAt: number;
};

export type NewLiquidation = {
  grantId: number;
  units: number;
  amount?: number | null;
  currency?: string;
  gross?: number | null;
  receivedOn?: string | null;
  dueOn?: string | null;
  transactionId?: number | null;
  note?: string | null;
};

export interface LiquidationWrites {
  create(liquidation: NewLiquidation): Promise<StoredLiquidation>;
  find(id: number): Promise<StoredLiquidation | undefined>;

  /**
   * The payout already claiming this transaction, or `undefined`.
   *
   * ONE TRANSACTION, ONE LIQUIDATION, AND THIS IS THE HALF THAT ENFORCES IT.
   * Two payouts pointing at one deposit would make `transaction_allocations`
   * pick whichever grant sorted first and count the money once against the
   * wrong one, silently. There is no unique index to lean on — the column is
   * nullable and most rows have no transaction at all — so the check is a read,
   * and it is scoped like every other one here.
   */
  findByTransaction(transactionId: number): Promise<StoredLiquidation | undefined>;

  /**
   * Every payout this scope has recorded, oldest receipt first.
   *
   * ALL OF THEM IN ONE READ, which is what `listGrants` wants: it holds every
   * grant already and folds the payouts onto them in memory. A query per grant
   * is the N+1 that turns one table into a dozen round trips, and a reader with
   * a decade of awards is exactly the reader who has most of them.
   */
  list(): Promise<StoredLiquidation[]>;

  remove(id: number): Promise<void>;
}

/* -------------------------------- tranches -------------------------------- */

/** A portion that vests together, typed by hand rather than derived. */
export type StoredTranche = {
  id: number;
  userId: string;
  grantId: number;
  vestsOn: string;
  units: number;
  note: string | null;
  createdAt: number;
};

export type NewTranche = {
  grantId: number;
  vestsOn: string;
  units: number;
  note?: string | null;
};

export interface TrancheWrites {
  create(tranche: NewTranche): Promise<StoredTranche>;
  find(id: number): Promise<StoredTranche | undefined>;

  /**
   * Tranches this scope owns, oldest vesting date first.
   *
   * `grantId` NARROWS IT AND OMITTING IT IS NOT A BUG. Two callers want two
   * things: the grant detail screen wants one grant's tranches, and `listGrants`
   * wants every tranche in one read so it can group them in memory rather than
   * issuing a query per grant. Same shape as `./transactions.ts` § list.
   */
  list(grantId?: number): Promise<StoredTranche[]>;

  remove(id: number): Promise<void>;
}

/* ----------------------------- financing news ----------------------------- */

/** One article a financing-news check reported. */
export type StoredFinancingEvent = {
  id: number;
  userId: string;
  employerId: number;
  /** What happened, briefly: "Series C". Reported words, not a template. */
  event: string;
  /** `YYYY-MM-DD` — when it was announced, not when this app heard about it. */
  on: string;
  /** The article. An event nobody can open is a rumour with a date. */
  url: string;
  /** The sentence stating it, verbatim. */
  source: string;
  valuation: number | null;
  valuationCurrency: string | null;
  /** When this app found it. The gap between this and `on` is worth seeing. */
  foundAt: string;
  createdAt: number;
};

export type NewFinancingEvent = {
  employerId: number;
  event: string;
  on: string;
  url: string;
  source: string;
  valuation?: number | null;
  valuationCurrency?: string | null;
  foundAt: string;
};

/**
 * The write side for financing news.
 *
 * THREE METHODS AND NOT ONE `recordCheck`, WHICH IS THE OPPOSITE CALL FROM
 * `./splits.ts` § replace. That one is a single method precisely because its
 * three statements are meaningless apart: land the delete and lose the insert
 * and a transaction drops out of every category total. Here the three statements
 * — clear this employer's events, insert what the check found, stamp the
 * employer — span two aggregates, and the stamp belongs to `EmployerWrites`
 * because that is the table it writes. `Store.transaction()` is what makes them
 * one unit, and composing them there keeps the dedupe in
 * `src/lib/equity-records.ts` where the sentence about a model returning the
 * same article twice is written.
 */
export interface FinancingEventWrites {
  /**
   * Every event this scope holds, most recent announcement first.
   *
   * ONE READ FOR EVERY EMPLOYER, grouped by the caller. `listEmployers` draws a
   * screen whose whole job is to list companies, so a query per company is the
   * N+1 that grows with a reader's career.
   */
  list(): Promise<StoredFinancingEvent[]>;

  create(event: NewFinancingEvent): Promise<StoredFinancingEvent>;

  /**
   * Forget everything found for one employer.
   *
   * Resolves whether or not there was anything, for the reason `remove` does
   * everywhere here: a delete is the one operation whose absent-row case is
   * genuinely not an error.
   */
  removeFor(employerId: number): Promise<void>;
}

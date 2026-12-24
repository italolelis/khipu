import type { Scope } from "@/lib/scope";
import type { EmployerPatch, GrantPatch, StoredEmployer, StoredGrant } from "@/domain/store";
import { isIsoDate } from "@/lib/holding-period";
import { MAX_VESTING_MONTHS } from "@/lib/input-bounds";
import type { FinancingEvent, NewsState } from "@/lib/equity-news";
import {
  GRANT_STATES, INSTRUMENTS, assumptionFrom, isGrantState, isInstrumentKind, isPriceSource,
  type Assumption, type AssumptionInput, type Grant, type GrantState, type InstrumentKind,
  type Liquidation, type PriceSource, type Tranche, type VestingTerms,
} from "@/lib/equity";

/* ---------------------------------------------------------------------------
   Where a Grant is written down, and read back as the screens see it.

   SEPARATE FROM `lib/equity.ts` ON PURPOSE, and the split is by what the two can
   reach rather than by topic. `lib/equity.ts` is pure — no clock, no database —
   because every decision it makes is arithmetic that has to be testable against
   literal inputs at a boundary. This file is the half that touches rows, so it
   holds none of that arithmetic: it validates, writes, and hands back the read
   model. A derivation that appeared here would be one nobody could test without
   a database, which is how a vesting boundary ends up unasserted.

   EVERY REFUSAL IS A SENTENCE THE READER WILL SEE. These throw with prose —
   "A grant needs a positive number of units." — and the server actions hand that
   string straight back to the form. A dialog that says "something went wrong"
   about a field it could name makes the reader guess, which is the same failure
   `lib/property` records at the top of its own actions file.

   OWNERSHIP IS CHECKED BY THE QUERY THAT FETCHES, never by a separate lookup.
   Touching somebody else's grant has to be indistinguishable from touching one
   that does not exist — an id from a form is a handle to any row in the table
   until something checks it. `docs/concepts/multi-tenancy.md`, and `isolation.test.ts` is the
   gate that keeps it true.
--------------------------------------------------------------------------- */

export type EmployerInput = {
  name: string;
  where?: string | null;
  note?: string | null;
  /**
   * The reader's dated guess at what one share is worth, or `null` to clear it.
   *
   * `undefined` LEAVES IT ALONE, like every other field on an edit. `null` is how
   * a reader takes a stale price off file, which has to be possible: a guess
   * nobody stands behind any more is worse than no guess, because every Scenario
   * figure on the screen rests on it.
   */
  price?: AssumptionInput | null;
  /**
   * The day employment ended, or `null` to say the reader is still there.
   *
   * `undefined` LEAVES IT ALONE, like every other field on an edit.
   */
  leftOn?: string | null;
  /** The company's own site, for its logo. Nothing else is fetched from it. */
  website?: string | null;
  /**
   * Opt in to financing-news checks for this company. `undefined` leaves it.
   *
   * OFF UNLESS ASKED FOR, and the default lives in the column rather than here —
   * see the note on `employers.watch_news`. Naming a company to a model provider
   * and its search backend is two hops off this machine, and the reader decides
   * it per company because the answer differs per company.
   */
  watchNews?: boolean;
};

export type GrantInput = {
  employerId: number;
  kind: InstrumentKind;
  units: number;
  grantedOn: string;
  currency: string;
  strike?: number | null;
  /** Per unit, in the grant's currency. See the column comment. */
  hurdle?: number | null;
  /** What became of it. Set by hand; nothing infers this. */
  state?: GrantState;
  /** Why it ended, in the reader's words. The outcome is `state`. */
  stateReason?: string | null;
  note?: string | null;
  /**
   * The vesting terms, all four or none.
   *
   * `null` CLEARS THEM, which is what makes switching a grant to hand-typed
   * Tranches possible: the two cannot coexist, so removing one is how you get
   * the other. `undefined` leaves whatever is there, like every other field on
   * an edit.
   */
  vesting?: VestingTerms | null;
};

export type LiquidationInput = {
  grantId: number;
  units: number;
  /**
   * The NET that landed, or null when it has not yet — or when a linked deposit
   * is going to supply it. See `addLiquidation`.
   */
  amount?: number | null;
  /** What the settlement states, before tax. Derived by the form, not typed. */
  gross?: number | null;
  currency: string;
  /**
   * When the money ARRIVED, or null when it has not yet.
   *
   * ONE OF THESE TWO IS REQUIRED AND `checkLiquidation` enforces it. A payout
   * with neither date is a number floating free of time — unconvertible, unsortable
   * and impossible to describe as either had or expected.
   */
  receivedOn?: string | null;
  /** When it is DUE, on a payout that has been agreed and not yet paid. */
  dueOn?: string | null;
  /** The imported Transaction this settled, or null when it predates the import. */
  transactionId?: number | null;
  note?: string | null;
};

export type TrancheInput = {
  grantId: number;
  vestsOn: string;
  units: number;
  note?: string | null;
};

/** An employer, with what is recorded under it. */
export type EmployerRow = {
  id: number;
  name: string;
  where: string | null;
  note: string | null;
  /** How many Grants sit under it. What the deletion sentence is written from. */
  grants: number;
  /** The day employment ended, or null while still there. Vesting stops here. */
  leftOn: string | null;
  /** The company's own site, for its logo. Fetched from there and nowhere else. */
  website: string | null;
  /** Exactly what the reader typed, so the form can show it back unchanged. */
  price: {
    sharePrice: number | null;
    valuation: number | null;
    fullyDilutedShares: number | null;
    currency: string | null;
    on: string | null;
    source: PriceSource | null;
  };
  /**
   * The price the two forms above resolve to, or null when they resolve to none.
   *
   * DERIVED HERE SO EVERY SCREEN GETS THE SAME ONE. A valuation over a share count
   * is a division, and a division done twice is a division done differently once.
   */
  assumption: Assumption | null;
  /** Financing-news state: whether it is on, when it last ran, what it found. */
  news: NewsState;
};

/**
 * "VSOP, ESOP or RSU" — the refusal, listing what WOULD have been accepted.
 *
 * Built from `INSTRUMENTS` rather than typed, so adding a fourth instrument
 * cannot leave the error message naming three. The replace turns the last comma
 * into "or", which is the difference between a sentence and a list.
 */
const KINDS = INSTRUMENTS.map((i) => i.label).join(", ").replace(/, ([^,]*)$/, " or $1");
const STATES = GRANT_STATES.map((s) => s.label).join(", ").replace(/, ([^,]*)$/, " or $1");

/* --------------------------------- reading -------------------------------- */

/**
 * Every employer, with a count of what is under each.
 *
 * COUNTED IN SQL RATHER THAN BY LENGTH OF A FILTERED LIST, because the two
 * callers want different things: the picker wants the names and the removal
 * sentence wants the count, and reading every grant to produce a number is work
 * that grows with a reader's career for no reason.
 */
export async function listEmployers(scope: Scope): Promise<EmployerRow[]> {
  /* THE GRANT COUNT COMES BACK ON THE ROW NOW, not from a second grouped query
     this function joined in memory. `employer-records.sql` counts it with a
     correlated subquery per dialect, so there is no `Map` to build and no
     `?? 0` to get wrong for a company recorded and not yet granted from.

     TWO READS IN PARALLEL, because neither needs the other's answer — one query
     per company on a screen whose whole job is to list companies is the N+1 the
     pagination rule in AGENTS.md is a special case of, and two sequential reads
     on Postgres is two round trips for one screen. */
  const [employers, allEvents] = await Promise.all([
    scope.store.reports.employerRecords(),
    scope.store.financingEvents.list(),
  ]);

  /* GROUPED HERE FROM ONE READ, which is the shape `listGrants` uses for
     tranches and liquidations and for the same reason. The repository orders by
     announcement date descending, so the group order is the read's order. */
  const events = new Map<number, FinancingEvent[]>();
  for (const r of allEvents) {
    events.set(r.employerId, [...(events.get(r.employerId) ?? []), {
      id: r.id, employerId: r.employerId, event: r.event, on: r.on, url: r.url,
      source: r.source, valuation: r.valuation,
      valuationCurrency: r.valuationCurrency, foundAt: r.foundAt,
    }]);
  }

  return employers
    .map((e) => {
      const price = {
        sharePrice: e.sharePrice,
        valuation: e.valuation,
        fullyDilutedShares: e.fullyDilutedShares,
        currency: e.priceCurrency,
        on: e.priceOn,
        source: (isPriceSource(e.priceSource) ? e.priceSource : null) as PriceSource | null,
      };
      return {
        id: e.id, name: e.name, where: e.where, note: e.note,
        grants: e.grants,
        price,
        assumption: assumptionFrom({ ...price, source: price.source }),
        leftOn: e.leftOn,
        website: e.website,
        news: {
          watching: e.watchNews,
          checkedAt: e.newsCheckedAt,
          events: events.get(e.id) ?? [],
        },
      };
    });
}

/**
 * The vesting terms a row states, or null when it does not state all of them.
 *
 * ALL FOUR OR NONE. A start date with no period describes nothing, and filling
 * the rest in with defaults would invent a vesting schedule out of one date —
 * which is the kind of plausible fabrication this whole section is shaped to
 * avoid. A partial set reads as "no terms recorded", and the screen then says so.
 */
function termsOf(row: {
  vestingStart: string | null; cliffMonths: number | null;
  vestingMonths: number | null; vestingIntervalMonths: number | null;
}): VestingTerms | null {
  if (!row.vestingStart || row.vestingMonths == null) return null;
  if (row.cliffMonths == null || row.vestingIntervalMonths == null) return null;
  return {
    start: row.vestingStart,
    cliffMonths: row.cliffMonths,
    totalMonths: row.vestingMonths,
    intervalMonths: row.vestingIntervalMonths,
  };
}

/**
 * Every Grant, newest award first.
 *
 * NEWEST FIRST BECAUSE THE RECENT ONE IS THE LIVE QUESTION. A reader arriving
 * here is usually asking about the grant they were just given, not the one from
 * the job before last — and the older ones are the history, which reads
 * downwards.
 *
 * The employer's name is joined in rather than left to the caller: every surface
 * that shows a grant shows whose it is, and a read model that made the caller
 * join would have two shapes.
 */
export async function listGrants(scope: Scope): Promise<Grant[]> {
  /* THREE READS IN PARALLEL, NOT A QUERY PER GRANT. The alternative is the N+1
     the pagination rule in AGENTS.md is a special case of — a reader with a
     decade of grants would issue a dozen round trips to draw one table. Tranches
     and payouts are rare and few, so the whole set is cheaper than deciding
     which grants need one. And on Postgres three sequential reads is three round
     trips for a screen that needs one; none of them wants another's answer. */
  const [grants, tranches, liquidations] = await Promise.all([
    scope.store.reports.grantRecords(),
    scope.store.tranches.list(),
    scope.store.liquidations.list(),
  ]);

  /* GROUPED HERE FROM ONE READ, and the ORDER WITHIN EACH GROUP IS THE READ'S.
     `tranches.list()` orders by `vests_on` then `id`; `liquidations.list()`
     orders by `coalesce(received_on, '')` then `id`, because `received_on` is
     null for a payout that has not arrived and AGENTS.md records that NULLs sort
     FIRST on SQLite and LAST on Postgres — the statement this replaced ordered
     on the bare column, which was a different sequence on the two adapters and
     invisible on either one alone. */
  const stated = new Map<number, Tranche[]>();
  for (const t of tranches) {
    const list = stated.get(t.grantId) ?? [];
    list.push({ vestsOn: t.vestsOn, units: t.units });
    stated.set(t.grantId, list);
  }

  const paid = new Map<number, Liquidation[]>();
  for (const l of liquidations) {
    const list = paid.get(l.grantId) ?? [];
    list.push({
      id: l.id, units: l.units, amount: l.amount, currency: l.currency,
      gross: l.gross, receivedOn: l.receivedOn, dueOn: l.dueOn,
      transactionId: l.transactionId, note: l.note,
    });
    paid.set(l.grantId, list);
  }

  return grants
    .map((g) => ({
      id: g.id, employerId: g.employerId, employer: g.employer,
      /* THE STORED KIND IS WIDENED TO THE UNION HERE, and the cast is the one
         place it happens. SQLite has no enum, so the column is text; every write
         goes through `checkGrant`, which refuses anything that is not one of the
         three. A row predating that check would be data this app did not write. */
      kind: g.kind as InstrumentKind,
      units: g.units, grantedOn: g.grantedOn, currency: g.currency,
      strike: g.strike, hurdle: g.hurdle, note: g.note, leftOn: g.leftOn,
      /* WIDENED HERE, like `kind`, and for the same reason: SQLite has no enum, so
         the column is text and every write goes through `checkGrant`. A row with
         anything else in it would be data this app did not write — read as `live`
         rather than crashing a page, because a grant that exists is a grant the
         reader should still be able to see and correct. */
      state: isGrantState(g.state) ? g.state : "live",
      stateReason: g.stateReason,
      liquidations: paid.get(g.id) ?? [],
      vesting: termsOf(g),
      stated: stated.get(g.id) ?? [],
    }));
}

/** Every Tranche typed against a Grant, oldest first. */
export async function listTranches(
  scope: Scope, grantId: number,
): Promise<Array<Tranche & { id: number; note: string | null }>> {
  /* THE GRANT IS CHECKED FIRST AND THE CHECK IS NOT REDUNDANT, though
     `tranches.list(grantId)` is itself user-scoped. Without it, asking for
     another reader's grant returns an EMPTY list — indistinguishable from a
     grant of your own with no tranches typed against it, so the screen would say
     "no tranches recorded" about a grant that is not yours. `ownedGrant` throws
     "No such grant." instead, which is the answer `src/lib/scope.ts` §
     requireOwned asks for: indistinguishable from a row that does not exist, and
     NOT indistinguishable from an empty one. */
  await ownedGrant(scope, grantId);
  return (await scope.store.tranches.list(grantId))
    .map((t) => ({ id: t.id, vestsOn: t.vestsOn, units: t.units, note: t.note }));
}

/** What deleting an employer would take with it, so a dialog can say it first. */
export async function employerRemoval(
  scope: Scope, id: number,
): Promise<{ name: string; grants: number }> {
  /* ONE READ FOR BOTH FIGURES, SINCE khipu-private#145, and it is the same read the picker
     uses. This was an ownership fetch plus a `COUNT(*)`; `employerRecords()`
     carries the count on the row, so the two cannot disagree about how many
     grants a delete would take — and a sentence that under-counts what a
     destructive operation removes is the one direction this screen must not err
     in. It was also two round trips on Postgres for one dialog. */
  const row = (await scope.store.reports.employerRecords()).find((e) => e.id === id);
  if (!row) throw new Error("No such employer.");
  return { name: row.name, grants: row.grants };
}

/* -------------------------------- ownership ------------------------------- */

/* THE OWNERSHIP IS THE REPOSITORY'S `find`, WHICH CARRIES `user_id` IN ITS WHERE
   CLAUSE. These are not a second check on top of that — they are the SENTENCE. A
   `find` that resolves `undefined` leaves the caller to decide what to say, and
   "No such employer." is the answer this file's header asks for: touching
   somebody else's row has to be indistinguishable from touching one that does
   not exist. */

async function ownedEmployer(scope: Scope, id: number): Promise<StoredEmployer> {
  const row = await scope.store.employers.find(id);
  if (!row) throw new Error("No such employer.");
  return row;
}

async function ownedGrant(scope: Scope, id: number): Promise<StoredGrant> {
  const row = await scope.store.grants.find(id);
  if (!row) throw new Error("No such grant.");
  return row;
}

/* ------------------------------- validation ------------------------------- */

function checkEmployer(input: Partial<EmployerInput>, partial: boolean) {
  if (input.name !== undefined || !partial) {
    if (!input.name?.trim()) throw new Error("An employer needs a name.");
  }
  // `null` clears the price and is always allowed; a partial one is not.
  if (input.price) checkPrice(input.price);
  /* A LEAVING DATE THAT IS NOT A DATE WOULD SILENTLY STOP VESTING AT NOTHING.
     `"2025"` sorts before every tranche date, so an unchecked value does not fail
     — it reports every grant as fully forfeited, which is the most alarming
     possible way to be wrong. */
  if (input.leftOn) {
    if (!isIsoDate(input.leftOn.trim())) {
      throw new Error("The leaving date is not a real date (use YYYY-MM-DD).");
    }
  }
}

/**
 * A bare host from whatever the reader pasted.
 *
 * THEY WILL PASTE A URL, because that is what is in the address bar. The logo
 * route takes a host, so "https://www.example.com/en/careers" has to become
 * "example.com" here rather than 404ing quietly and leaving the reader to work
 * out that the field wanted something else. `www.` goes for the same reason.
 */
function cleanHost(raw: string | null | undefined): string | null {
  const v = raw?.trim();
  if (!v) return null;
  const host = (v.includes("://") ? v : `https://${v}`);
  try {
    return new URL(host).hostname.replace(/^www\./, "") || null;
  } catch {
    return v.replace(/^www\./, "").split("/")[0] || null;
  }
}

/** The six columns a price occupies, or six nulls. Written as one unit. */
function priceColumns(p: AssumptionInput | null | undefined): EmployerPatch {
  return {
    sharePrice: p?.sharePrice ?? null,
    valuation: p?.valuation ?? null,
    fullyDilutedShares: p?.fullyDilutedShares ?? null,
    priceCurrency: p?.currency?.toUpperCase() ?? null,
    priceOn: p?.on ?? null,
    priceSource: p?.source ?? null,
  };
}

/**
 * Validate what both writes share. `partial` skips what an edit did not send.
 *
 * The edit path runs the same checks as the create path, because a form that can
 * edit its way past a rule the create path enforces is a rule that does not
 * exist.
 */
/**
 * A price on file, or nothing on file. Never half of one.
 *
 * EVERY REFUSAL NAMES THE FIELD, because these arrive several at a time. And the
 * DATE IS NOT OPTIONAL: an undated guess is the one thing this section refuses to
 * hold, since the whole defence against a reader mistaking a Scenario value for
 * money is that the assumption and its age are printed beside it.
 */
function checkPrice(p: AssumptionInput) {
  const given = p.sharePrice != null || p.valuation != null;
  if (!given) throw new Error("Record a price per share, or a valuation and a share count.");

  if (p.sharePrice != null && (!Number.isFinite(p.sharePrice) || p.sharePrice < 0)) {
    throw new Error("The share price has to be a number, and not a negative one.");
  }
  if (p.valuation != null) {
    if (!Number.isFinite(p.valuation) || p.valuation <= 0) {
      throw new Error("The valuation has to be a positive amount.");
    }
    if (p.fullyDilutedShares == null) {
      /* NAMED, BECAUSE THE READER HAS DONE THE HARDER HALF. A valuation with no
         denominator cannot become a price, and silently ignoring it would leave
         them looking at a withheld hero having just entered a figure. */
      throw new Error(
        "A valuation needs a fully-diluted share count to become a price per share.",
      );
    }
    if (!Number.isFinite(p.fullyDilutedShares) || p.fullyDilutedShares <= 0) {
      throw new Error("The fully-diluted share count has to be a positive number.");
    }
  }
  /* CURRENCY TRAVELS WITH EVERY PRICE, which `checkGrant` enforces two functions
     up and this did not. A blank one stored null and `assumptionFrom` defaulted
     it to EUR — the app deciding what money somebody's company is priced in, on
     the one field the non-negotiable is named after. */
  if (!/^[A-Za-z]{3}$/.test(p.currency ?? "")) {
    throw new Error("The price's currency is a three-letter code, like EUR or USD.");
  }
  if (!p.on || !isIsoDate(p.on)) {
    throw new Error("A price needs the date you put it on file (use YYYY-MM-DD).");
  }
  if (!isPriceSource(p.source)) {
    throw new Error("Say where the price came from: a round, a secondary offer, or your estimate.");
  }
}

function checkGrant(input: Partial<GrantInput>, partial: boolean) {
  if (input.kind !== undefined || !partial) {
    if (!isInstrumentKind(input.kind)) {
      throw new Error(`A grant is a ${KINDS}.`);
    }
  }
  if (input.units !== undefined || !partial) {
    const u = input.units;
    if (typeof u !== "number" || !Number.isFinite(u) || u <= 0) {
      throw new Error("A grant needs a positive number of units.");
    }
  }
  if (input.grantedOn !== undefined || !partial) {
    if (!input.grantedOn || !isIsoDate(input.grantedOn)) {
      throw new Error("The grant date is not a real date (use YYYY-MM-DD).");
    }
  }
  if (input.currency !== undefined || !partial) {
    if (!/^[A-Za-z]{3}$/.test(input.currency ?? "")) {
      throw new Error("The currency is a three-letter code, like EUR or USD.");
    }
  }
  /* NULL PASSES AND ZERO PASSES, and they mean different things — see the column
     comment. Two other things are refused, and they get different sentences
     because they are different mistakes:

     A NEGATIVE is a sign error rather than a plan — a unit that must be paid
     minus a euro for — and it would make every Scenario in khipu-private#50 wrong in the
     optimistic direction.

     SOMETHING UNREADABLE reaches here as NaN because the form declined to guess.
     It must not be filed as "no strike stated", which is the more generous claim
     and the one nobody could check afterwards. */
  if (input.strike != null) {
    if (!Number.isFinite(input.strike)) {
      throw new Error("The strike is not a number. Leave it blank if the plan states none.");
    }
    if (input.strike < 0) throw new Error("A strike cannot be negative.");
  }
  if (input.state !== undefined) {
    if (!isGrantState(input.state)) throw new Error(`A grant is ${STATES}.`);
  }
  if (input.hurdle != null) {
    if (!Number.isFinite(input.hurdle)) {
      throw new Error("The hurdle is not a number. Leave it blank if the plan states none.");
    }
    if (input.hurdle < 0) throw new Error("A hurdle cannot be negative.");
  }
  if (input.vesting) checkTerms(input.vesting);
}

/**
 * Vesting terms that describe an actual schedule.
 *
 * EVERY REFUSAL NAMES THE FIELD, because these arrive four at a time and "the
 * vesting terms are invalid" leaves a reader re-reading their own form. The
 * bounds are not arbitrary: a cliff past the end of the plan and a period of
 * nought both derive to an EMPTY schedule, which the reading would then report
 * as "no schedule on file" — a grant silently losing its vesting because two
 * numbers disagreed is worse than a sentence saying which two.
 */
function checkTerms(v: VestingTerms) {
  if (!v.start || !isIsoDate(v.start)) {
    throw new Error("The vesting start is not a real date (use YYYY-MM-DD).");
  }
  const whole = (n: number) => Number.isInteger(n) && Number.isFinite(n);
  if (!whole(v.totalMonths) || v.totalMonths <= 0) {
    throw new Error("The vesting period is a whole number of months, and at least one.");
  }
  /* A BOUND, BECAUSE THE SCHEDULE IS WALKED ON EVERY READ: one tranche per interval,
     so a period of two billion months built an array of that size each time a
     grant was listed. `deriveTranches` stops at the same number for a row stored
     before this check existed. */
  if (v.totalMonths > MAX_VESTING_MONTHS) {
    throw new Error(`The vesting period is at most ${MAX_VESTING_MONTHS} months (${MAX_VESTING_MONTHS / 12} years).`);
  }
  if (!whole(v.cliffMonths) || v.cliffMonths < 0) {
    throw new Error("The cliff is a whole number of months, or zero for no cliff.");
  }
  if (v.cliffMonths > v.totalMonths) {
    throw new Error("The cliff cannot fall after the grant is fully vested.");
  }
  if (!whole(v.intervalMonths) || v.intervalMonths < 1) {
    throw new Error("Units vest at least every month — the interval is one or more.");
  }
}

function checkTranche(input: Partial<TrancheInput>, partial: boolean) {
  if (input.vestsOn !== undefined || !partial) {
    if (!input.vestsOn || !isIsoDate(input.vestsOn)) {
      throw new Error("The vesting date is not a real date (use YYYY-MM-DD).");
    }
  }
  if (input.units !== undefined || !partial) {
    const u = input.units;
    if (typeof u !== "number" || !Number.isFinite(u) || u <= 0) {
      throw new Error("A tranche needs a positive number of units.");
    }
  }
}

/** Whether a Grant has hand-typed Tranches. The other half of "never both". */
async function hasStated(scope: Scope, grantId: number): Promise<boolean> {
  /* THE LIST RATHER THAN A COUNT, and the difference is not worth a query pair.
     A grant has a handful of tranches or none — the unique index is one per
     grant per DAY — and the only caller asks a yes/no question. A `count(*)`
     read would be a tenth `.sql` file pair carrying a `::int` to answer what
     `.length > 0` answers off a read the repository already has. */
  return (await scope.store.tranches.list(grantId)).length > 0;
}

/* --------------------------------- writing -------------------------------- */

export async function createEmployer(scope: Scope, input: EmployerInput): Promise<number> {
  checkEmployer(input, false);
  const name = input.name.trim();
  /* THE UNIQUE INDEX IS THE GUARANTEE AND THIS IS THE SENTENCE. A reader adding
     "Acme GmbH" twice gets a constraint violation from the database, which is
     accurate and unreadable; what they need to know is that the company is
     already there and their grants should go under it. Checked first rather than
     caught, because a caught constraint error cannot tell this apart from any
     other — and because the two adapters word it differently, which is exactly
     the kind of message a port must not let through to a form. */
  if (await scope.store.employers.findByName(name)) {
    throw new Error(`${name} is already on file. Record the grant under it.`);
  }

  const created = await scope.store.employers.create({
    name,
    where: input.where?.trim() || null,
    note: input.note?.trim() || null,
    leftOn: input.leftOn?.trim() || null,
    website: cleanHost(input.website),
    /* NOT PASSED THROUGH ON CREATE, DELIBERATELY. A company is recorded before
       anyone has read what a search would cost, so the only honest starting state
       is off — and leaving the column to its own default is what makes that true
       by construction rather than by this line agreeing with the schema. Turning
       it on is its own act, on a screen that says where the name goes. */
    ...priceColumns(input.price),
  });
  return created.id;
}

export async function updateEmployer(
  scope: Scope, id: number, patch: Partial<EmployerInput>,
): Promise<void> {
  await ownedEmployer(scope, id);
  checkEmployer(patch, true);

  if (patch.name !== undefined) {
    // Renaming onto an existing name is the same collision as creating one.
    const clash = await scope.store.employers.findByName(patch.name.trim());
    if (clash && clash.id !== id) {
      throw new Error(`${patch.name.trim()} is already on file.`);
    }
  }

  /* THE PATCH IS BUILT AS `EmployerPatch` AND NOT AS A BAG OF UNKNOWNS, which is
     the one thing this rewrite adds. It was `Record<string, unknown>`, so a
     misspelled column name typechecked and wrote nowhere — the reader would have
     saved a form and watched one field not stick. `priceColumns` returning the
     same type is what makes its five keys checked too. */
  const set: EmployerPatch = {};
  if (patch.name !== undefined) set.name = patch.name.trim();
  if (patch.where !== undefined) set.where = patch.where?.trim() || null;
  if (patch.note !== undefined) set.note = patch.note?.trim() || null;
  /* ALL FIVE MOVE TOGETHER. Updating a price by parts is how a database ends up
     with a share price from one date and a source from another — and the source
     is what the screen uses to say how far to trust the figure. */
  if (patch.price !== undefined) Object.assign(set, priceColumns(patch.price));
  if (patch.leftOn !== undefined) set.leftOn = patch.leftOn?.trim() || null;
  if (patch.website !== undefined) set.website = cleanHost(patch.website);
  if (patch.watchNews !== undefined) set.watchNews = patch.watchNews;
  if (!Object.keys(set).length) return;

  await scope.store.employers.update(id, set);
}

/** Removes the employer and every Grant under it. See `employerRemoval`. */
export async function deleteEmployer(scope: Scope, id: number): Promise<void> {
  await ownedEmployer(scope, id);
  /* THE CASCADE IS DECLARED ON THE FOREIGN KEY — and on SQLite the connection
     turns `foreign_keys` on, while on Postgres it is always enforced — so the
     grants go with it without a second statement to forget. What the reader is
     told about it is `employerRemoval`'s job, asked before this is called rather
     than reported after. */
  await scope.store.employers.remove(id);
}

export async function createGrant(scope: Scope, input: GrantInput): Promise<number> {
  /* THE EMPLOYER IS CHECKED FIRST, AND IT IS AN OWNERSHIP CHECK RATHER THAN AN
     EXISTENCE ONE. `grants.employer_id` references `employers.id` and says
     nothing about whose employer it is, so without this a grant against somebody
     else's company would INSERT successfully — carrying this scope's `user_id`
     against that scope's employer, which is a state no screen can render
     correctly. It is the same shape as `requireOwnedAccount` in the storage
     adapters, and it fails with a sentence rather than an opaque constraint
     error. */
  await ownedEmployer(scope, input.employerId);
  checkGrant(input, false);

  const created = await scope.store.grants.create({
    employerId: input.employerId,
    kind: input.kind,
    units: input.units,
    grantedOn: input.grantedOn,
    currency: input.currency.toUpperCase(),
    strike: input.strike ?? null,
    hurdle: input.hurdle ?? null,
    state: input.state ?? "live",
    stateReason: input.stateReason?.trim() || null,
    note: input.note?.trim() || null,
    vestingStart: input.vesting?.start ?? null,
    cliffMonths: input.vesting?.cliffMonths ?? null,
    vestingMonths: input.vesting?.totalMonths ?? null,
    vestingIntervalMonths: input.vesting?.intervalMonths ?? null,
  });
  return created.id;
}

export async function updateGrant(
  scope: Scope, id: number, patch: Partial<GrantInput>,
): Promise<void> {
  await ownedGrant(scope, id);
  if (patch.employerId !== undefined) await ownedEmployer(scope, patch.employerId);
  checkGrant(patch, true);

  /* A GRANT HAS TERMS OR IT HAS TYPED TRANCHES, NEVER BOTH. Two schedules on one
     grant is two answers to "what have I vested", and the failure is the quiet
     one: the reading picks whichever it prefers and nothing on screen says the
     other exists. Refused rather than reconciled, with the way out named —
     removing one is how you get the other. */
  if (patch.vesting && await hasStated(scope, id)) {
    throw new Error(
      "This grant has tranches typed by hand, which are its schedule. "
      + "Remove them before setting vesting terms.",
    );
  }

  /* `GrantPatch` AND NOT `Record<string, unknown>`, so a misspelled column is a
     type error rather than a field that silently writes nowhere — the same
     change `updateEmployer` above got and for the same reason. */
  const set: GrantPatch = {};
  if (patch.employerId !== undefined) set.employerId = patch.employerId;
  if (patch.kind !== undefined) set.kind = patch.kind;
  if (patch.units !== undefined) set.units = patch.units;
  if (patch.grantedOn !== undefined) set.grantedOn = patch.grantedOn;
  if (patch.currency !== undefined) set.currency = patch.currency.toUpperCase();
  if (patch.strike !== undefined) set.strike = patch.strike;
  if (patch.hurdle !== undefined) set.hurdle = patch.hurdle;
  if (patch.state !== undefined) set.state = patch.state;
  if (patch.stateReason !== undefined) set.stateReason = patch.stateReason?.trim() || null;
  if (patch.note !== undefined) set.note = patch.note?.trim() || null;
  if (patch.vesting !== undefined) {
    // `null` clears all four, which is what makes switching to typed tranches
    // possible. A partial set would read back as no terms at all.
    set.vestingStart = patch.vesting?.start ?? null;
    set.cliffMonths = patch.vesting?.cliffMonths ?? null;
    set.vestingMonths = patch.vesting?.totalMonths ?? null;
    set.vestingIntervalMonths = patch.vesting?.intervalMonths ?? null;
  }
  if (!Object.keys(set).length) return;

  await scope.store.grants.update(id, set);
}

export async function deleteGrant(scope: Scope, id: number): Promise<void> {
  await ownedGrant(scope, id);
  await scope.store.grants.remove(id);
}

/* ------------------------------- liquidations ------------------------------ */

/**
 * A payout, and the deposit it is traced to.
 *
 * THE TRANSACTION IS CHECKED FOR OWNERSHIP AND NOTHING ELSE. It is not required
 * to be an inflow, and not required to match the amount: a tender paid net of
 * withholding arrives smaller than the gross the reader was told, and refusing
 * the link would make the honest record unrecordable. What the link buys is the
 * claim — the deposit leaves ordinary spending exactly once — and that is true
 * whatever the figures say.
 *
 * ONE TRANSACTION, ONE LIQUIDATION. Two payouts pointing at one deposit would
 * make `transaction_allocations` pick whichever grant sorted first and count the
 * money once against the wrong one, silently.
 */
export async function addLiquidation(scope: Scope, input: LiquidationInput): Promise<number> {
  await ownedGrant(scope, input.grantId);
  checkLiquidation(input, false);
  if (input.transactionId != null) await checkTransaction(scope, input.transactionId, null);

  /* ---------------------------------------------------------------------------
     THE DEPOSIT SUPPLIES THE NET, so the reader never types it.

     THE BANK ALREADY KNOWS WHAT ARRIVED. Asking somebody to retype a figure that
     is sitting in a transaction they have just selected is asking for a number
     that can disagree with the row it is supposed to match — and the whole point
     of the link is that the payout and the deposit are the same money. The
     owner's words: "I don't want to tell you how much I received, you need to
     tell me."

     A TYPED FIGURE STILL WINS, because an employer may settle one payout across
     two transfers and the reader is then the only one who knows. What is refused
     is making them type what is already known.
  --------------------------------------------------------------------------- */
  /* ONLY FOR A PAYOUT THAT HAS ARRIVED, and the first version missed this. A
     deposit cannot settle money that has not been paid — the link is dropped
     below for exactly that reason — but the NET was still being read off it, so
     an owed instalment came out carrying a figure from a transaction it was not
     linked to. Money invented from a row the reader had already been told did
     not apply. */
  const arrived = Boolean(input.receivedOn?.trim());
  /* READ THROUGH `transactions.find`, WHICH IS USER-SCOPED IN ITS OWN WHERE
     CLAUSE. The statement this replaced spelled the `user_id` predicate out by
     hand, correctly; the repository is where that predicate now cannot be
     forgotten — `src/domain/transactions.ts` § find says the ownership is the
     point and not a side effect. `checkTransaction` has already refused a
     foreign id above, so this read is the FETCH rather than the check. */
  const linked = arrived && input.transactionId != null
    ? await scope.store.transactions.find(input.transactionId)
    : undefined;

  const net = input.amount ?? (linked ? Math.abs(linked.amount) : null);

  const created = await scope.store.liquidations.create({
    grantId: input.grantId,
    units: input.units,
    amount: net,
    gross: input.gross ?? null,
    /* AND ITS CURRENCY TOO, for the same reason: a euro figure filed under a
       dollar code converts twice and looks fine. The deposit's own currency is
       the one the money arrived in. */
    currency: (linked?.currency ?? input.currency).toUpperCase(),
    receivedOn: input.receivedOn?.trim() || null,
    dueOn: input.dueOn?.trim() || null,
    /* A DEPOSIT CANNOT SETTLE MONEY THAT HAS NOT ARRIVED. Linking one to an owed
       payout would take a transaction out of ordinary spending to pay for
       something that has not happened — and the claim would sit there silently
       until somebody wondered where the money went. */
    transactionId: arrived ? input.transactionId ?? null : null,
    note: input.note?.trim() || null,
  });
  return created.id;
}

async function ownedLiquidation(scope: Scope, id: number) {
  const row = await scope.store.liquidations.find(id);
  if (!row) throw new Error("No such liquidation.");
  return row;
}

/** The Transaction is the reader's, and no other payout has taken it. */
async function checkTransaction(
  scope: Scope, transactionId: number, exceptLiquidation: number | null,
): Promise<void> {
  /* TWO READS IN PARALLEL: whether the deposit is the reader's, and whether any
     payout has already taken it. Neither needs the other's answer, and both are
     user-scoped inside the repository — the ownership predicate is no longer
     this file's to remember. */
  const [tx, taken] = await Promise.all([
    scope.store.transactions.find(transactionId),
    scope.store.liquidations.findByTransaction(transactionId),
  ]);

  // Indistinguishable from one that does not exist, as everywhere else here.
  if (!tx) throw new Error("No such transaction.");

  if (taken && taken.id !== exceptLiquidation) {
    throw new Error("That payment is already linked to another liquidation.");
  }
}

/* NO `updateLiquidation`, for the reason khipu-private#49 removed `updateTranche`: a payout is
   four fields and the dialog adds and removes. An unused export is a claim that
   something uses it. `checkTransaction` keeps its `except` parameter, which is
   what an edit would need. */

export async function deleteLiquidation(scope: Scope, id: number): Promise<void> {
  await ownedLiquidation(scope, id);
  /* THE CLAIM RELEASES ITSELF. It is derived in `transaction_allocations` from
     this row, so the deposit goes back into ordinary spending with no second
     write to forget — the property claim's founding argument, inherited. */
  await scope.store.liquidations.remove(id);
}

function checkLiquidation(input: Partial<LiquidationInput>, partial: boolean) {
  if (input.units !== undefined || !partial) {
    const u = input.units;
    if (typeof u !== "number" || !Number.isFinite(u) || u <= 0) {
      throw new Error("A liquidation needs a positive number of units.");
    }
  }
  if (input.amount !== undefined && input.amount !== null) {
    const a = input.amount;
    /* ZERO IS ALLOWED AND NEGATIVE IS NOT. A payout of nothing is real — a tender
       that cleared the strike by nothing, or units bought back at cost — and
       recording it is how the reader's history keeps its noughts. Money going the
       other way is not a liquidation. */
    if (typeof a !== "number" || !Number.isFinite(a) || a < 0) {
      throw new Error("A liquidation's amount is a number, and not a negative one.");
    }
  }
  if (input.gross !== undefined && input.gross !== null) {
    const g = input.gross;
    if (typeof g !== "number" || !Number.isFinite(g) || g < 0) {
      throw new Error("A payout's gross is a number, and not a negative one.");
    }
  }
  /* ONE OF THE TWO DATES, AND EACH ONE REAL. `received_on` set is money in the
     bank; `due_on` alone is money agreed and not yet paid. Neither is a payout
     nobody can place in time, and both at once is two answers to when it
     happened — the second is refused rather than silently preferring one, which
     is how a screen ends up showing a received date for money that has not
     arrived. */
  if (input.receivedOn !== undefined || input.dueOn !== undefined || !partial) {
    const received = input.receivedOn?.trim() || null;
    const due = input.dueOn?.trim() || null;
    if (received && !isIsoDate(received)) {
      throw new Error("The date received is not a real date (use YYYY-MM-DD).");
    }
    if (due && !isIsoDate(due)) {
      throw new Error("The date due is not a real date (use YYYY-MM-DD).");
    }
    if (!received && !due) {
      throw new Error("A payout needs a date — when it arrived, or when it is due.");
    }
    if (received && due) {
      throw new Error("A payout has arrived or it is due, not both. Clear one of the dates.");
    }
  }
  if (input.currency !== undefined || !partial) {
    if (!/^[A-Za-z]{3}$/.test(input.currency ?? "")) {
      throw new Error("The currency is a three-letter code, like EUR or USD.");
    }
  }
}

/* -------------------------------- tranches -------------------------------- */

/**
 * Type a Tranche against a Grant.
 *
 * THE FIRST ONE TAKES OVER THE SCHEDULE, which is why the terms are refused here
 * rather than silently overridden. A reader who has derived terms on file and
 * then types a tranche is describing a plan the terms cannot express — but they
 * may equally have forgotten the terms are there, and finding out by seeing their
 * vested count change is the wrong way round.
 */
export async function addTranche(scope: Scope, input: TrancheInput): Promise<number> {
  const grant = await ownedGrant(scope, input.grantId);
  checkTranche(input, false);

  if (grant.vestingStart || grant.vestingMonths != null) {
    throw new Error(
      "This grant already derives its schedule from vesting terms. "
      + "Clear them before typing tranches by hand.",
    );
  }

  /* ONE PER DAY, CHECKED BEFORE THE UNIQUE INDEX SPEAKS. A Tranche is the portion
     that vests TOGETHER, so a second one on the same date is one tranche of the
     sum — and the reader is told that rather than shown a constraint violation.
     The index behind it is what keeps the date usable as an identity; see the
     schema. */
  /* FILTERED OFF THE GRANT'S OWN LIST RATHER THAN QUERIED FOR. A grant has a
     handful of tranches — one per day at most, which is the unique index — so
     this is the same read `hasStated` uses and there is nothing to buy by asking
     for one row of it. */
  const clash = (await scope.store.tranches.list(input.grantId))
    .some((t) => t.vestsOn === input.vestsOn);
  if (clash) {
    throw new Error(
      "A tranche already vests on that date. Units vesting together are one "
      + "tranche — remove that one and add their total.",
    );
  }

  const created = await scope.store.tranches.create({
    grantId: input.grantId,
    vestsOn: input.vestsOn,
    units: input.units,
    note: input.note?.trim() || null,
  });
  return created.id;
}

async function ownedTranche(scope: Scope, id: number) {
  const row = await scope.store.tranches.find(id);
  if (!row) throw new Error("No such tranche.");
  return row;
}

/* NO `updateTranche`, THOUGH ONE WAS WRITTEN. It was exported and tested and
   reached by nothing — the dialog adds and removes, which is the whole of what
   khipu-private#49 asks for on a record of two fields. An unused export is a claim that
   something uses it. It comes back the day an edit control does. */

export async function deleteTranche(scope: Scope, id: number): Promise<void> {
  await ownedTranche(scope, id);
  await scope.store.tranches.remove(id);
}

/* ---------------------------------------------------------------------------
   FINANCING NEWS: what a check found, and the fact that it ran.

   THE CHECK IS RECORDED WHETHER OR NOT IT FOUND ANYTHING. "No news" and "nobody
   looked" are different answers to the same screen, and a feature that only wrote
   a row on a hit would leave them identical — which is the failure the coverage
   stamp exists to prevent, in a place where the quiet answer reads as reassurance.

   REPLACING, NOT APPENDING. Re-checking a company refreshes what is known rather
   than stacking a second copy of the same round underneath the first; the unique
   index on the URL is the guarantee and this is the intent. A round that stops
   being reported stops being shown, which is right — this table holds what a
   search says today, not an archive of what it once said.
--------------------------------------------------------------------------- */

/** What one check produced. `events` may be empty, and that is a result. */
export type NewsFinding = Omit<FinancingEvent, "id" | "employerId" | "foundAt">;

export async function recordNewsCheck(
  scope: Scope, employerId: number, findings: readonly NewsFinding[], foundAt: string,
): Promise<void> {
  await ownedEmployer(scope, employerId);
  if (!isIsoDate(foundAt)) throw new Error("A check has to be dated.");

  /* DEDUPED BEFORE THE TRANSACTION OPENS, which is where it has to be now that
     the writes are awaited: `src/domain/store.ts` § transaction states that the
     SQLite callback is async and therefore joinable, so the callback below awaits
     only its own writes.

     DEDUPED AT ALL, AND NOT ONLY IN THE VALIDATOR. The unique index on
     `(user, employer, url)` is the guarantee, and handing it a batch that
     violates it turns a model returning the same article twice into an
     unreadable constraint error on the reader's screen — worded differently by
     each adapter, which is the second reason to refuse it here. `newsFrom`
     already dedupes; this is the writer refusing to depend on its only current
     caller having done so. First wins: the list arrives newest-first, so the
     survivor is the freshest telling. */
  const seen = new Set<string>();
  const fresh = findings.filter((f) => !seen.has(f.url) && seen.add(f.url));

  /* THE CHECK IS RECORDED WHETHER OR NOT IT FOUND ANYTHING, so "no news" and
     "nobody looked" stay different answers — and the three writes are one unit
     of work, because landing the delete and losing the stamp would show a reader
     a check dated from the round before with none of its articles under it. */
  await scope.store.transaction(async (tx) => {
    await tx.financingEvents.removeFor(employerId);
    for (const f of fresh) {
      await tx.financingEvents.create({
        employerId,
        event: f.event, on: f.on, url: f.url, source: f.source,
        valuation: f.valuation, valuationCurrency: f.valuationCurrency,
        foundAt,
      });
    }
    await tx.employers.update(employerId, { newsCheckedAt: foundAt });
  });
}

/**
 * Forget what a check found, and that it ran.
 *
 * TURNING THE FEATURE OFF HAS TO TAKE THE FINDINGS WITH IT. A reader who
 * withdraws consent and still sees articles about their employer has been told
 * the switch does something it does not; the rows are the residue of the thing
 * they opted out of.
 */
export async function clearNews(scope: Scope, employerId: number): Promise<void> {
  await ownedEmployer(scope, employerId);
  /* BOTH WRITES OR NEITHER. Landing the delete and losing the stamp would leave
     a date saying a check ran with nothing under it; landing the stamp and losing
     the delete would leave articles about a company the reader has just withdrawn
     consent for — which is the residue of the thing they opted out of, and the
     whole point of this function. */
  await scope.store.transaction(async (tx) => {
    await tx.financingEvents.removeFor(employerId);
    await tx.employers.update(employerId, { newsCheckedAt: null });
  });
}

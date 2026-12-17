import { matchInstalmentPayment, type PaymentCharge, type PaymentMatch } from "./payments";
import { daysUntil, periodPassesOn } from "@/lib/holding-period";
import { MAX_LOAN_TERM_MONTHS } from "@/lib/input-bounds";
import { PROPERTY_CLAIM } from "@/db/allocations";
import type {
  Loan,
  LoanEvent,
  NewLoan,
  NewProperty,
  NewPropertyCost,
  NewPropertyInstalment,
  Property,
  PropertyCost,
  PropertyInstalment,
} from "@/domain/store";
import type { Scope } from "@/lib/scope";
import { memo } from "@/lib/cache";
import { daysBetween } from "@/lib/subscriptions/cadence";
import { getJurisdiction } from "@/lib/tax/registry";
import { isKnownCurrency } from "@/lib/money/currency";
import { countryNameOf, treatyNoticeFor } from "@/lib/tax/geography";
import { balanceAt, drawdowns, schedule, type LoanTerms, type Method } from "./schedule";
import { addMonths } from "@/lib/holding-period";
import { COST_KINDS, costKind, purposeOf, type CostPurpose } from "./kinds";
import { detectCosts, type CostProposal } from "./detect";
import { detectInstalmentSeries, type InstalmentProposal } from "./series";
import type { ChargeRow } from "@/lib/subscriptions/detect";

/* ---------------------------------------------------------------------------
   Property and the debt against it, as the rest of the app sees it.

   EVERY FIGURE HERE IS DERIVED. Nothing in this file reads a stored balance, a
   stored cashflow or a stored return, because the tables do not hold any — that
   was the defect in what this replaces. `netWorth` used to sum a loan's
   ORIGINAL principal, so five years of repayments were invisible and a reader's
   debt was overstated by every euro they had already paid back.

   THE VALUE OF A PROPERTY IS THE HONEST PROBLEM. Cost is a fact: it is what was
   paid, plus what it cost to buy, and it is checkable against transactions. A
   current market value is not a fact — nobody knows what a specific flat is
   worth until it sells. So `atCost` is always computed and always available,
   `valuation` is only present when somebody supplied one, and the two are kept
   apart all the way to the screen. The portfolio view already does this with
   unpriced positions and says so out loud; this follows it.

   NOTHING HERE IS COUNTRY-SPECIFIC. Depreciation, transfer duty, holding
   periods and reliefs are jurisdiction packs. This is the shape they attach to.

   AND SINCE khipu-private#144 NOTHING HERE TOUCHES A DATABASE DIRECTLY. Every read and every
   write goes through `scope.store` — `properties` and `loans` for the rows,
   `reports` for the four questions that have to be asked of
   `transaction_allocations` in SQL. `src/domain/property.ts` argues where the
   line between those two falls; the short version is growth. The property
   tables are bounded by human effort, so they are read whole and folded here;
   the allocations view grows with every import, so it is bounded in the query.

   WHICH IS WHY EVERY EXPORTED FUNCTION BELOW RETURNS A PROMISE. ADR-0004
   refuses a half-async data layer — "every caller has to know which half it is
   in, and the compiler cannot tell them" — and the sweep reaches
   `present.ts`, the planning source, `db/queries.ts` and the pages above them.
   The arithmetic is untouched: `schedule.ts`, `detect.ts`, `series.ts`,
   `payments.ts` and `kinds.ts` take no scope and stayed synchronous, which is
   the property that makes the figures testable without a store at all.
--------------------------------------------------------------------------- */

export type LoanView = {
  id: number;
  propertyId: number | null;
  name: string;
  lender: string | null;
  currency: string;
  /** The agreed facility, which is not the same as what is owed. */
  facility: number;
  /** Actually handed over so far. Below `facility` during a staged build. */
  drawn: number;
  /**
   * Where nothing is recorded, the date the engine treats the WHOLE facility as
   * handed over — and null where it assumes nothing at all.
   *
   * The difference a screen cannot work out for itself: a facility with no
   * drawdown recorded is either an ordinary loan paid out at completion or one
   * signed and not yet called, and only `drawdowns` decides which. A zero
   * balance looks identical in both.
   */
  assumedDrawnOn: string | null;
  /** What is owed today. Derived from the schedule, never stored. */
  outstanding: number;
  annualRate: number;
  method: Method;
  fixedUntil: string | null;
  /**
   * THE TERMS THE FORM EDITS, and they are here because leaving them out caused
   * data loss. The dialog seeds itself from this view; with these absent it
   * seeded them empty even when editing, sent nulls, and `updateLoan` wrote them
   * — so renaming a loan erased its term and start date, the schedule vanished,
   * and `outstanding` jumped back to the full facility. A read model that a form
   * round-trips has to carry everything that form can write.
   */
  termMonths: number | null;
  firstPaymentOn: string | null;
  interestOnlyMonths: number;
  monthlyFees: number | null;
  commitmentRate: number | null;
  commitmentFreeUntil: string | null;
  overpayAllowancePct: number | null;
  reference: string | null;
  note: string | null;
  /**
   * What has to be refinanced when the agreed rate ends.
   *
   * The number that decides whether the purchase survives, and it is knowable
   * years ahead. Undefined when the rate is not fixed to a date.
   */
  balanceAtFixedEnd?: number;
  /** The next contractual payment, whatever it is made of. */
  nextPayment?: { date: string; amount: number };
  /**
   * Disbursements and overpayments, newest first.
   *
   * CARRIED SO THEY CAN BE REMOVED. They were recordable and invisible, which
   * makes a mistyped overpayment permanent — and an overpayment moves every
   * figure the loan reports, so a wrong one is not a cosmetic problem.
   */
  events: Array<{ id: number; kind: string; date: string; amount: number; note: string | null }>;
};

/**
 * How a valuation was arrived at, and whether it may be believed as an asset.
 *
 * `ADMISSIBLE` IS THE WHOLE DISTINCTION. A surveyor's report and a language
 * model's guess are both "a valuation" and they are not the same kind of thing.
 * Only evidence someone would stand behind may become a figure in net worth;
 * everything else is shown, attributed, and kept out of the total.
 *
 * `index` is inadmissible on purpose despite being arithmetic: applying a
 * regional index to one flat produces a number about the region, not about the
 * flat, and it is the most convincing wrong answer available.
 */
export const VALUATION_METHODS = {
  appraisal: { label: "Appraisal", admissible: true },
  "sale-comparable": { label: "Comparable sale", admissible: true },
  agent: { label: "Agent estimate", admissible: true },
  owner: { label: "Your own estimate", admissible: true },
  index: { label: "Index-adjusted", admissible: false },
  model: { label: "Model estimate", admissible: false },
} as const;

export type ValuationMethod = keyof typeof VALUATION_METHODS;

export function isAdmissible(method: string): boolean {
  return VALUATION_METHODS[method as ValuationMethod]?.admissible ?? false;
}

export type ValuationView = {
  id: number;
  value: number;
  low: number | null;
  high: number | null;
  currency: string;
  asOf: string;
  method: string;
  methodLabel: string;
  /** Whether this figure is allowed to be the property's value. */
  admissible: boolean;
  source: string | null;
  url: string | null;
  confidence: string | null;
  basis: string | null;
  usedForNetWorth: boolean;
};

/** One recorded cost, as a screen shows it. */
export type CostView = {
  id: number;
  kind: string;
  /** The pack's local name where there is one, else the neutral name. */
  label: string;
  /** acquisition | financing | running — decided by the kind, never by a pack. */
  purpose: CostPurpose;
  amount: number;
  currency: string;
  dueOn: string | null;
  paidOn: string | null;
  /**
   * incurred — paid, and the only kind that counts toward `atCost`.
   * committed — invoiced or due but unpaid; belongs in the expectations.
   * undated — neither date. Counts toward NOTHING, so it is named on screen.
   *
   * `undated` cannot be created any more, but the column still permits it and
   * ticket 02 shipped no backfill. A row that contributes to no total is exactly
   * the "gap in the data" that has to be told apart from a gap in the finances,
   * and the way to do that is to say it is there.
   */
  state: "incurred" | "committed" | "undated";
  transactionId: number | null;
  splitId: number | null;
  note: string | null;
};

export type InstalmentKind = "deposit" | "instalment" | "top-up" | "handover";
export type InstalmentState = "paid" | "due" | "overdue";

/** One instalment owed to a seller, as a screen shows it. */
export type InstalmentView = {
  id: number;
  kind: InstalmentKind;
  dueOn: string;
  /**
   * THE CONTRACT FIGURE, and never today's estimate.
   *
   * On an indexed series this is not what will leave the account. Storing the
   * current figure instead guarantees it is stale next month and makes the
   * balloon unforecastable, which is the number the reader most needs.
   */
  baseAmount: number;
  currency: string;
  /** The series it moves with, where it moves. Null means the figure is fixed. */
  indexCode: string | null;
  /** True when `baseAmount` is a contract figure that will move. */
  indexed: boolean;
  paidOn: string | null;
  /** What actually left the account, which on an indexed row differs. */
  paidAmount: number | null;
  state: InstalmentState;
  transactionId: number | null;
  note: string | null;
};

export type PropertyView = {
  id: number;
  name: string;
  address: string | null;
  countryCode: string | null;
  region: string | null;
  use: string;
  /**
   * building | held | sold — DERIVED, never stored.
   *
   * Everything it says is already implied by the dates and rows around it, and
   * a stored copy drifts the first time somebody records a handover and forgets
   * the dropdown.
   */
  status: PropertyStatus;
  currency: string;
  areaSqm: number | null;
  contractDate: string | null;
  /** Exposed because `holdingMilestone` may count from it, and the form edits it. */
  completionDate: string | null;
  handoverDate: string | null;
  soldDate: string | null;
  soldPrice: number | null;
  /* --- #48 --- */
  landSharePct: number | null;
  landShareSource: string | null;
  /** The reader's part, a fraction 0..1. */
  ownershipShare: number;
  /* --- end #48 --- */
  note: string | null;

  /** Price plus every capitalised cost. A fact, checkable against transactions. */
  atCost: number;
  purchasePrice: number;
  /** PAID capitalised acquisition costs — duty, notary, agent. Part of what it cost. */
  acquisitionCosts: number;
  /** Paid financing costs, which bought no asset and are not part of `atCost`. */
  financingCosts: number;
  /** Paid running costs — repairs, improvements. The cost of owning, not buying. */
  runningCosts: number;
  /**
   * Invoiced or due but unpaid, IN THE PROPERTY'S OWN CURRENCY.
   *
   * Never part of `atCost`. Rows in another currency are excluded and named in
   * `committedExcluded`, on the same terms as loans and instalments.
   */
  committedCosts: number;
  /**
   * Unpaid costs left out of `committedCosts` because of their currency.
   *
   * LEFT OUT OF THIS TOTAL ONLY. `committedCosts` is a same-currency sum, like
   * `debt` and `instalmentsOutstanding`; the cashflow forecast converts and does
   * include these where a rate exists. Saying "excluded" without saying from what
   * put two answers on one row — the property called a convertible dollar invoice
   * excluded while the forecast counted it.
   */
  committedExcluded: Array<{ id: number; dueOn: string | null; currency: string; amount: number }>;
  /**
   * Unpaid costs whose due date has passed.
   *
   * THE PORT WILL NOT TAKE THEM: an Expectation is strictly in the future, and
   * shifting one to today would fabricate a date. So they are named here instead,
   * with an age, because a bill already missed must not be quieter than one that
   * is not yet due.
   */
  overdueCosts: Array<{
    id: number; kind: string; dueOn: string; amount: number; currency: string;
    daysOverdue: number;
  }>;
  /** Every recorded cost, most recently dated first. */
  costs: CostView[];
  /**
   * How many Transactions this property has taken as its own.
   *
   * ON THE SCREEN, because the exclusion is otherwise an invisible subtraction: a
   * reader whose spending run rate just dropped by five figures is owed the
   * explanation on the thing that caused it.
   */
  claimedTransactions: number;

  /**
   * The figure this property contributes to net worth.
   *
   * `atCost` unless an ADMISSIBLE valuation has been explicitly marked. It is
   * never a model estimate — see `isAdmissible`. Read `valueBasis` before
   * showing it, because "what it cost" and "what it might fetch" are different
   * claims and a screen that presents them identically is lying by omission.
   */
  value: number;
  /** cost | valuation — which of the two `value` is. */
  valueBasis: "cost" | "valuation";

  /** Every estimate ever recorded, newest first. The disagreement is the point. */
  valuations: ValuationView[];
  /** The most recent estimate of any kind, admissible or not. */
  latestValuation?: ValuationView;
  /**
   * The estimate the property is actually carried at, if any.
   *
   * NOT THE SAME AS `latestValuation`, and conflating them put a false statement
   * on the screen: the hero showed the chosen appraisal's figure while describing
   * it as "an index-adjusted valuation" because an index row happened to be newer
   * — naming a method this app refuses to believe as the basis of a number it was
   * displaying.
   */
  chosenValuation?: ValuationView;

  loans: LoanView[];
  /**
   * Sum of the derived outstanding balances, IN THE PROPERTY'S OWN CURRENCY.
   *
   * A loan denominated in anything else is excluded and named in `debtExcluded`
   * rather than added at par — see the comment where this is built.
   */
  debt: number;
  /** Loans left out of `debt` because they are in another currency. */
  debtExcluded: Array<{ id: number; name: string; currency: string; outstanding: number }>;
  /** `atCost` less debt. Not "profit" — no valuation is asserted. */
  equityAtCost: number;

  /** Every instalment in the plan, soonest first. */
  instalments: InstalmentView[];
  /** An off-plan purchase with no instalment plan on file. Not evidence of what was paid. */
  paymentScheduleUnknown: boolean;
  /**
   * Still owed to a seller under an instalment plan, at contract values, IN THE
   * PROPERTY'S OWN CURRENCY.
   *
   * Rows in anything else are excluded and named, exactly as loans are. Summing
   * them was the same 1:1 assumption for the third time in this feature — and
   * here it was rendered with the property's currency symbol on it, which is the
   * version that looks completely fine.
   */
  instalmentsOutstanding: number;
  /** Instalments left out of the total because they are in another currency. */
  instalmentsExcluded: Array<{ id: number; dueOn: string; currency: string; baseAmount: number }>;
  /** The largest single future instalment — usually the one at handover. */
  largestInstalmentAhead?: { dueOn: string; amount: number };
};

export type PropertyStatus = "building" | "held" | "sold";

/**
 * Where a property is in its life, read off the facts rather than a field.
 *
 * `held` is the fallback for a property with no dates at all, because someone
 * recording a flat they bought years ago should not have to prove it exists.
 */
function statusOf(
  p: { soldDate: string | null; handoverDate: string | null },
  instalmentsUnpaid: boolean,
): PropertyStatus {
  if (p.soldDate) return "sold";
  /* ANY UNPAID INSTALMENT, not only one still ahead. "Whatever the dates say" is
     the rule, and an off-plan flat whose instalments are all overdue was flipping
     to `held` — which reads as finished when in fact the seller is still owed and
     the reader is behind. Being late does not complete a purchase. */
  if (instalmentsUnpaid) return "building";
  if (p.handoverDate && p.handoverDate > today()) return "building";
  return "held";
}

/**
 * One cost row, with the pack's local name and its purpose resolved.
 *
 * The label comes from the pack where there is one — Grunderwerbsteuer, ITBI —
 * and from the neutral list where there is not. The purpose comes from the kind
 * and nothing else: whether registering a lender's charge bought an asset does
 * not vary by legal system.
 */
function viewCost(c: PropertyCost, countryCode: string | null): CostView {
  const pack = getJurisdiction(countryCode).property;
  const local = pack?.costs.find((t) => t.kind === c.kind)?.localName;
  return {
    id: c.id,
    kind: c.kind,
    label: local ?? costKind(c.kind)?.label ?? c.kind,
    purpose: purposeOf(c.kind),
    amount: c.amount,
    currency: c.currency,
    dueOn: c.dueOn,
    paidOn: c.paidOn,
    state: c.paidOn ? "incurred" : c.dueOn ? "committed" : "undated",
    transactionId: c.transactionId,
    splitId: c.splitId,
    note: c.note,
  };
}

const round = (n: number) => Math.round(n * 100) / 100;
const today = () => new Date().toISOString().slice(0, 10);

/** The stored row plus its events, as the pure engine wants it. */
function toTerms(loan: Loan, events: LoanEvent[]): LoanTerms {
  const disbursements = events
    .filter((e) => e.kind === "disbursement")
    .map((e) => ({ date: e.date, amount: e.amount }));
  return {
    principal: loan.principal,
    annualRate: loan.annualRate,
    termMonths: loan.termMonths ?? 0,
    /* Unused when there is no start date, because `schedulable` refuses to
       build a schedule without one — a guessed first payment would put an
       invented repayment plan in somebody's forecast. */
    firstPaymentOn: loan.firstPaymentOn ?? today(),
    method: (loan.method as Method) ?? "annuity",
    interestOnlyMonths: loan.interestOnlyMonths,
    disbursements: disbursements.length ? disbursements : undefined,
    commitmentRate: loan.commitmentRate ?? undefined,
    commitmentFreeUntil: loan.commitmentFreeUntil ?? undefined,
    monthlyFees: loan.monthlyFees ?? undefined,
    extraPayments: events
      .filter((e) => e.kind === "overpayment")
      .map((e) => ({ date: e.date, amount: e.amount })),
  };
}

/**
 * Whether this loan's repayment plan can be derived at all.
 *
 * ONE DEFINITION, BECAUSE IT IS LOAD-BEARING. `toTerms` defaults a missing first
 * payment date to today so the pure engine always has something to count from —
 * which means a loan that is missing one does not fail, it silently produces a
 * full repayment plan starting this month. Every caller that builds a schedule
 * has to ask this first, and a second hand-written copy of the condition is how
 * one of them would eventually stop asking.
 */
function schedulable(loan: Loan): boolean {
  /* A TERM STORED BEFORE THE BOUND EXISTED IS NOT WALKED (`checkLoan`, `schedule`). */
  return (loan.termMonths ?? 0) > 0 && (loan.termMonths ?? 0) <= MAX_LOAN_TERM_MONTHS
    && Boolean(loan.firstPaymentOn);
}

function viewLoan(loan: Loan, events: LoanEvent[]): LoanView {
  const terms = toTerms(loan, events);
  const now = today();
  /* THROUGH `drawdowns`, not through the events again. This used to fall back to
     the principal on its own, so the view and the engine each decided what an
     unrecorded drawdown meant — and a screen reporting the facility as drawn
     beside a balance of zero is the disagreement that shape guarantees. */
  const draws = drawdowns(terms);
  const drawn = round(draws.filter((d) => d.date <= now).reduce((n, d) => n + d.amount, 0));
  /* AND THE ASSUMPTION TRAVELS WITH IT. Where nothing is recorded the engine may
     still treat the facility as handed over on the first payment date, and a
     screen that has to explain a zero balance needs to know which of the two it
     is looking at. Carried rather than re-derived: the alternative is the same
     rule living in a component as well as in `drawdowns`, which is how the two
     drift apart and how this bug got in. */
  const assumedDrawnOn = terms.disbursements?.length ? null : draws[0]?.date ?? null;

  const outstanding = schedulable(loan) ? balanceAt(terms, now) : drawn;
  const rows = schedulable(loan) ? schedule(terms) : [];
  /* THE NEXT ROW THAT COSTS SOMETHING, not simply the next row. An undrawn
     facility inside its commitment-free period has months of rows where nothing
     is due at all, and reporting "next €0 on <date>" against one of them is a
     figure that says a payment is coming when none is. Every row of an ordinary
     loan is a payment, so this changes nothing for one. */
  const next = rows.find((r) => r.date > now && r.payment > 0);

  return {
    id: loan.id,
    propertyId: loan.propertyId,
    name: loan.name,
    lender: loan.lender,
    currency: loan.currency,
    facility: loan.principal,
    drawn,
    assumedDrawnOn,
    outstanding: round(outstanding),
    annualRate: loan.annualRate,
    method: (loan.method as Method) ?? "annuity",
    fixedUntil: loan.fixedUntil,
    termMonths: loan.termMonths,
    firstPaymentOn: loan.firstPaymentOn,
    interestOnlyMonths: loan.interestOnlyMonths,
    monthlyFees: loan.monthlyFees,
    commitmentRate: loan.commitmentRate,
    commitmentFreeUntil: loan.commitmentFreeUntil,
    overpayAllowancePct: loan.overpayAllowancePct,
    reference: loan.reference,
    note: loan.note,
    balanceAtFixedEnd: loan.fixedUntil && schedulable(loan)
      ? round(balanceAt(terms, loan.fixedUntil)) : undefined,
    nextPayment: next ? { date: next.date, amount: next.payment } : undefined,
    events: events
      .slice()
      .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)
      .map((e) => ({ id: e.id, kind: e.kind, date: e.date, amount: e.amount, note: e.note })),
  };
}

/**
 * Every property, with its debt and costs resolved.
 *
 * Memoised per request: several screens ask for this and each one would
 * otherwise rebuild every amortisation schedule from scratch.
 *
 * THE PROMISE IS WHAT IS CACHED, NOT THE ARRAY, which is the way round
 * `allPeriods` in `src/db/rollup.ts` already does it and for the reason recorded
 * there: two callers on one page join the first read instead of starting their
 * own, and caching the resolved value would need an await inside `memo` and
 * would let both race past its `has` check.
 */
export function listProperties(scope: Scope): Promise<PropertyView[]> {
  return memo(`properties:${scope.userId}`, () => build(scope));
}

async function build(scope: Scope): Promise<PropertyView[]> {
  const rows = await scope.store.properties.list();
  if (!rows.length) return [];

  /* SIX READS IN PARALLEL, WHICH IS WHAT THE ASYNC PORT BOUGHT. On SQLite they
     run one after another whatever this says — `better-sqlite3` is synchronous
     under the promise — and on Postgres each is a pool checkout, so issuing them
     together is six round trips overlapped rather than six in series on a path
     that renders a page. `max: 10` on the pool is what makes that safe at one
     user; a seventh read here would need that number re-read rather than this
     line copied.

     AND EVERY ONE OF THEM IS THE WHOLE TABLE FOR THIS SCOPE, which
     `src/domain/property.ts` argues at length: a row is a flat somebody bought
     or an invoice they were sent, so none of these grows with time the way
     transactions and months do. Six queries for any number of properties beats
     six per property. */
  const [allLoans, allEvents, allCosts, allInstalments, allValuations, claims] =
    await Promise.all([
      scope.store.loans.list(),
      scope.store.loans.events(),
      scope.store.properties.costs(),
      scope.store.properties.instalments(),
      scope.store.properties.valuations(),
      /* COUNTED OFF THE VIEW, not off the cost and instalment rows. Those would
         give a plausible number derived from a different rule, and the whole
         point of this figure is to explain an exclusion the VIEW performed — so
         it has to be the same source. `claim-counts.sql` carries the rest,
         including why one transaction claimed twice counts once and why this is
         the one reader that names the kind rather than testing it for null. */
      scope.store.reports.claimCounts(PROPERTY_CLAIM),
    ]);

  const eventsByLoan = new Map<number, LoanEvent[]>();
  for (const e of allEvents) {
    const list = eventsByLoan.get(e.loanId) ?? [];
    list.push(e);
    eventsByLoan.set(e.loanId, list);
  }

  const now = today();

  const claimedByProperty = new Map<number, number>(
    claims.map((claim) => [claim.claimantId, claim.transactions]),
  );

  return rows.map((p) => {
    const loans = allLoans
      .filter((l) => l.propertyId === p.id && l.status !== "closed")
      .map((l) => viewLoan(l, eventsByLoan.get(l.id) ?? []));

    const costRows = allCosts.filter((c) => c.propertyId === p.id);
    const costs: CostView[] = costRows
      .slice()
      .sort((a, b) => (b.paidOn ?? b.dueOn ?? "").localeCompare(a.paidOn ?? a.dueOn ?? "") || b.id - a.id)
      .map((c) => viewCost(c, p.countryCode));

    /* INCURRED ONLY, and this is the correction the glossary always implied:
       "a cost that has been paid — THE ONLY KIND that counts toward what a
       property cost". It used to count every row, so an invoiced-but-unpaid
       transfer duty was capitalised into an asset no transaction could support,
       and the test that should have caught it seeded rows with no `paid_on` at
       all — asserting the wrong rule with confidence.

       Capitalised versus expensed is the second cut. A purchase notary bill
       becomes part of what the asset cost; a bill for registering the lender's
       charge bought nothing and belongs against income. They arrive on the same
       invoice, which is why `purpose` exists at all. */
    const paid = costRows.filter((c) => c.paidOn);
    const sum = (rows: typeof costRows, purpose: CostPurpose) =>
      round(rows.filter((c) => purposeOf(c.kind) === purpose).reduce((n, c) => n + c.amount, 0));

    const acquisitionCosts = sum(paid, "acquisition");
    const financingCosts = sum(paid, "financing");
    const runningCosts = sum(paid, "running");
    /* Invoiced or contractually due but unpaid. Carried so it can be named and
       planned for, never added to what the property cost.

       NO `&& c.dueOn` HERE. Requiring a due date looked equivalent — nothing can
       be created without one now — but the column still permits both-null and no
       backfill ever ran. Such a row would then be in `atCost`: no, in
       `committedCosts`: no, and in nothing at all: a figure quietly missing from
       every total on the screen. It is counted here and flagged as `undated` on
       the row, so it is visible rather than merely absent. */
    const unpaid = costRows.filter((c) => !c.paidOn);
    const committedCosts = round(unpaid
      .filter((c) => c.currency === p.currency)
      .reduce((n, c) => n + c.amount, 0));
    /* THE SAME 1:1 ASSUMPTION, FOR THE FOURTH TIME IN THIS FEATURE. This summed
       every unpaid row whatever currency it was in and the screen rendered the
       result with the property's own symbol on it — the version that looks
       completely fine. Loans and instalments already exclude and name. */
    const committedExcluded = unpaid
      .filter((c) => c.currency !== p.currency)
      .map((c) => ({ id: c.id, dueOn: c.dueOn, currency: c.currency, amount: c.amount }));

    /* PAST ITS DATE AND STILL UNPAID. Not an Expectation — the port refuses
       anything that is not strictly ahead — so it has to surface here or it
       becomes quieter than a bill that is not yet due, which is backwards. */
    /* `<= now`, NOT `< now`. The port refuses anything not strictly AFTER today,
       so a cost due today is not an Expectation — and with `< now` here it was not
       flagged either, which is the exact vanishing this list exists to prevent. It
       is the same off-by-one I fixed for instalments in the previous ticket and
       then wrote again. Zero days reads as "today", not "0 days ago". */
    const overdueCosts = unpaid
      .filter((c) => c.dueOn && c.dueOn <= now)
      .map((c) => ({
        id: c.id, kind: c.kind, dueOn: c.dueOn!, amount: c.amount, currency: c.currency,
        daysOverdue: daysBetween(c.dueOn!, now),
      }));

    const instalmentRows = allInstalments.filter((i) => i.propertyId === p.id);
    const instalments: InstalmentView[] = instalmentRows
      .slice()
      .sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.id - b.id)
      .map((i) => ({
        id: i.id, kind: i.kind as InstalmentKind, dueOn: i.dueOn, baseAmount: i.baseAmount,
        currency: i.currency, indexCode: i.indexCode, indexed: Boolean(i.indexCode),
        paidOn: i.paidOn, paidAmount: i.paidAmount,
        /* Overdue is its own state: an unpaid instalment whose date has passed is
           a different problem from one still to come, and lumping them together
           hides the one that needs acting on. */
        state: i.paidOn ? "paid" : i.dueOn < now ? "overdue" : "due",
        transactionId: i.transactionId, note: i.note,
      }));
    /* `>= now`, NOT `> now`. An instalment due today has not been missed, so it
       belongs in what is still to come — and the row's own `state` already said
       "due" for exactly that date. The two disagreed by that amount on the one day
       it mattered, which is the two-numbers-for-one-word failure a comment two
       files away claimed to have fixed. It was re-created one comparison over. */
    const ahead = instalmentRows.filter((i) => !i.paidOn && i.dueOn >= now);
    const largest = ahead.reduce<typeof ahead[number] | undefined>(
      (best, i) => (!best || i.baseAmount > best.baseAmount ? i : best), undefined);

    const purchasePrice = p.purchasePrice ?? 0;
    /* ONLY THE LOANS IN THE PROPERTY'S OWN CURRENCY, and the rest are named.
       Summing a Swiss franc balance into a euro figure looks perfectly fine and
       is the 1:1 assumption lib/money/currency.ts says IN CAPITALS it exists to
       kill. It was fixed for accounts, reintroduced for property, fixed again at
       the property level — and was still here BETWEEN a property and its own
       loans, which is the one place nobody had looked.

       Converting here instead would pull FX into a module that is deliberately
       free of it; `present.ts` owns that. Excluding and naming is what `netWorth`
       already does, and it cannot be wrong by a factor of anything. */
    const own = loans.filter((l) => l.currency === p.currency);
    const debt = round(own.reduce((n, l) => n + l.outstanding, 0));
    const debtExcluded = loans
      .filter((l) => l.currency !== p.currency && l.outstanding > 0)
      .map((l) => ({ id: l.id, name: l.name, currency: l.currency, outstanding: l.outstanding }));
    const atCost = round(purchasePrice + acquisitionCosts);

    const valuations: ValuationView[] = allValuations
      .filter((v) => v.propertyId === p.id)
      .sort((a, b) => b.asOf.localeCompare(a.asOf) || b.id - a.id)
      .map((v) => ({
        id: v.id, value: v.value, low: v.low, high: v.high, currency: v.currency,
        asOf: v.asOf, method: v.method,
        methodLabel: VALUATION_METHODS[v.method as ValuationMethod]?.label ?? v.method,
        admissible: isAdmissible(v.method),
        source: v.source, url: v.url, confidence: v.confidence, basis: v.basis,
        usedForNetWorth: v.useForNetWorth,
      }));

    /* THE SECOND GATE, and it is here rather than only on the write path
       because a row can be edited by other means — a script, a restored backup,
       a hand-run UPDATE. Marking is necessary; being admissible is also
       necessary. A model estimate that somehow carries the flag is ignored, not
       honoured, and the property falls back to what it cost. */
    const marked = valuations.find((v) => v.usedForNetWorth && v.admissible);
    const status = statusOf(p, instalmentRows.some((i) => !i.paidOn));

    return {
      id: p.id, name: p.name, address: p.address, countryCode: p.countryCode,
      region: p.region, use: p.use, currency: p.currency,
      status,
      areaSqm: p.areaSqm, contractDate: p.contractDate,
      completionDate: p.completionDate, handoverDate: p.handoverDate,
      soldDate: p.soldDate, soldPrice: p.soldPrice, note: p.note,
      landSharePct: p.landSharePct, landShareSource: p.landShareSource,
      ownershipShare: p.ownershipShare,
      atCost, purchasePrice, acquisitionCosts, financingCosts, runningCosts,
      committedCosts, committedExcluded, overdueCosts, costs, claimedTransactions: claimedByProperty.get(p.id) ?? 0,
      value: marked ? marked.value : atCost,
      valueBasis: marked ? "valuation" : "cost",
      valuations, latestValuation: valuations[0], chosenValuation: marked,
      loans, debt, debtExcluded, equityAtCost: round(atCost - debt),
      instalments,
      paymentScheduleUnknown: status === "building" && instalments.length === 0,
      instalmentsOutstanding: round(ahead
        .filter((i) => i.currency === p.currency)
        .reduce((n, i) => n + i.baseAmount, 0)),
      instalmentsExcluded: ahead
        .filter((i) => i.currency !== p.currency)
        .map((i) => ({ id: i.id, dueOn: i.dueOn, currency: i.currency, baseAmount: i.baseAmount })),
      largestInstalmentAhead: largest
        ? { dueOn: largest.dueOn, amount: largest.baseAmount } : undefined,
    };
  });
}

/**
 * Every loan the reader has, repaid ones included, each with its events.
 *
 * `listProperties` shows only OPEN loans against a property and `listOtherLoans`
 * only open loans with none, because both exist to sum a debt. The public read of
 * a loan is a record, and a closed one is history that is still there to read
 * back, so this one carries the status and filters nothing.
 */
export async function listLoans(scope: Scope): Promise<Array<LoanView & { status: "open" | "closed" }>> {
  const [loans, events] = await Promise.all([scope.store.loans.list(), scope.store.loans.events()]);
  return loans
    .slice()
    .sort((a, b) => a.id - b.id)
    .map((l) => ({
      ...viewLoan(l, events.filter((e) => e.loanId === l.id)),
      status: l.status === "closed" ? "closed" as const : "open" as const,
    }));
}

/** Debt with no property behind it — a car loan, a personal loan. */
export function listOtherLoans(scope: Scope): Promise<LoanView[]> {
  return memo(`otherLoans:${scope.userId}`, async () => {
    const loans = (await scope.store.loans.list())
      .filter((l) => l.propertyId === null && l.status !== "closed");
    if (!loans.length) return [];
    const events = await scope.store.loans.events();
    return loans.map((l) => viewLoan(l, events.filter((e) => e.loanId === l.id)));
  });
}

/* ---------------------------------------------------------------------------
   Recording a purchase.

   FOUR FIELDS, AND THE REST IS OPTIONAL. The subscriptions work already paid
   for this lesson: the first terms form had eighteen fields, which is a form
   nobody finishes, so the feature would have shipped with nothing in it. A
   property has thirty-odd things worth knowing and four that have to be true
   before any of the others can attach to anything — what it is called, where it
   is, what was paid, and when it was contracted.

   Everything refused below is refused because a wrong value is worse than an
   absent one. A price that is not a number propagates into net worth as NaN,
   which a test elsewhere asserts never reaches a screen. A date that is not a
   date silently breaks the holding-period clock, and in Germany that clock is
   the difference between a tax-free sale and a taxable one.

   THERE IS NO STATUS TO SET. building/held/sold is read off the dates and the
   unpaid instalments every time it is asked for. That column existed once and
   was dropped: stored beside the dates it drifts the first time somebody
   records the handover and forgets the dropdown, and the flat goes on claiming
   to be under construction while it collects rent.
--------------------------------------------------------------------------- */

export type PropertyInput = {
  name: string;
  countryCode: string;
  purchasePrice: number;
  contractDate: string;
  /** Everything below is optional and stays absent rather than being invented. */
  address?: string | null;
  region?: string | null;
  use?: string;
  areaSqm?: number | null;
  /** Defaults to the jurisdiction's own currency; a purchase settled in a third one overrides. */
  currency?: string;
  completionDate?: string | null;
  handoverDate?: string | null;
  soldDate?: string | null;
  soldPrice?: number | null;
  /* --- #48 --- */
  /** Share of the price that is land, a percentage. Only the building depreciates. */
  landSharePct?: number | null;
  /** contract | authority | valuation | estimate. */
  landShareSource?: string | null;
  /** The reader's part of the property, a fraction 0..1. Defaults to all of it. */
  ownershipShare?: number;
  /* --- end #48 --- */
  note?: string | null;
};

/**
 * A real calendar date in `YYYY-MM-DD`.
 *
 * The round-trip is the point. `new Date("2025-02-31")` does not throw — it
 * rolls forward to the 3rd of March — so parsing alone accepts a day that does
 * not exist and stores it as one that does, a month later than intended.
 */
function isIsoDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/**
 * A currency the reader gave, checked against ISO 4217, or a refusal.
 *
 * THE THREE WRITES THAT FEED THE FX SYNC TOOK ANY STRING (X-6bbd3356c1). An
 * account's currency was checked (`services/accounts.ts`) and a property's,
 * a loan's and an instalment's were not, so each stored code became a rate
 * request on the price sync. A failed code stores no date, so it was retried on
 * every run, and a typo left the figure unconvertible for ever with a warning
 * nothing could clear. Checked against the runtime's own ISO list rather than a
 * copy kept here, so a real currency is never refused by a stale list.
 */
function checkCurrency(currency: string | undefined) {
  if (currency !== undefined && !isKnownCurrency(currency)) {
    throw new Error(`"${currency}" is not a currency code. Use the three-letter ISO code, such as EUR.`);
  }
}

/** Validate the fields both writes share. `partial` skips what was not given. */
function checkProperty(input: Partial<PropertyInput>, partial: boolean) {
  if (input.name !== undefined || !partial) {
    if (!input.name?.trim()) throw new Error("A property needs a name.");
  }
  if (input.countryCode !== undefined || !partial) {
    /* ONE OF THE FOUR, and it was the one going unchecked — the form's own
       "Select a country…" placeholder submits an empty string, which fell
       through to `|| null` and produced a property in no jurisdiction at all:
       no local names, no regions, no suggested costs, and a currency silently
       defaulted to the neutral pack's. A property is somewhere. */
    if (!input.countryCode?.trim()) throw new Error("A property needs a country.");
  }
  checkCurrency(input.currency);
  if (input.purchasePrice !== undefined || !partial) {
    const p = input.purchasePrice;
    if (typeof p !== "number" || !Number.isFinite(p) || p <= 0) {
      throw new Error("The purchase price has to be a positive amount.");
    }
  }
  const dates: Array<[keyof PropertyInput, string]> = [
    ["contractDate", "contract date"],
    ["completionDate", "completion date"],
    ["handoverDate", "handover date"],
    ["soldDate", "sale date"],
  ];
  for (const [key, label] of dates) {
    const v = input[key] as string | null | undefined;
    if (v === undefined || v === null) {
      // Only the contract date is required, and only when creating.
      if (key === "contractDate" && !partial) throw new Error("The contract date is required.");
      continue;
    }
    if (!isIsoDate(v)) throw new Error(`The ${label} is not a real date (use YYYY-MM-DD).`);
  }
  if (input.areaSqm != null) {
    if (!Number.isFinite(input.areaSqm) || input.areaSqm <= 0) {
      throw new Error("The area has to be a positive number of square metres.");
    }
  }
  if (input.soldPrice != null) {
    if (!Number.isFinite(input.soldPrice) || input.soldPrice <= 0) {
      throw new Error("The sale price has to be a positive amount.");
    }
  }
  /* --- #48 --- */
  if (input.landSharePct != null) {
    if (!Number.isFinite(input.landSharePct) || input.landSharePct < 0 || input.landSharePct >= 100) {
      throw new Error("The land share is a percentage from 0 up to, but not including, 100.");
    }
  }
  if (input.landShareSource != null && !LAND_SHARE_SOURCES.includes(input.landShareSource)) {
    throw new Error(`"${input.landShareSource}" is not a land share source. Pick contract, authority, valuation or estimate.`);
  }
  if (input.ownershipShare !== undefined) {
    /* Above zero and up to one: a share of nothing owns nothing and would zero
       every figure of the property silently, and above one is more than all of it. */
    if (!Number.isFinite(input.ownershipShare) || input.ownershipShare <= 0 || input.ownershipShare > 1) {
      throw new Error("The ownership share is a fraction above 0 and up to 1 (0.5 is half).");
    }
  }
  /* --- end #48 --- */
}

/** Where a land share came from, strongest first: the contract's allocation outranks an estimate. */
export const LAND_SHARE_SOURCES = ["contract", "authority", "valuation", "estimate"];

/** Create a property from the four fields that matter, and return its id. */
export async function createProperty(scope: Scope, input: PropertyInput): Promise<number> {
  checkProperty(input, false);
  const created = await scope.store.properties.create({
    name: input.name.trim(),
    countryCode: input.countryCode || null,
    /* The pack's own currency, because a Brazilian flat is priced in reais and
       making the reader pick that every time is a question the app can answer.
       An override still wins — purchases really are settled in third
       currencies. */
    currency: input.currency ?? getJurisdiction(input.countryCode).currency,
    purchasePrice: input.purchasePrice,
    contractDate: input.contractDate,
    use: input.use ?? "investment",
    address: input.address ?? null,
    region: input.region ?? null,
    areaSqm: input.areaSqm ?? null,
    completionDate: input.completionDate ?? null,
    handoverDate: input.handoverDate ?? null,
    soldDate: input.soldDate ?? null,
    soldPrice: input.soldPrice ?? null,
    landSharePct: input.landSharePct ?? null,
    landShareSource: input.landShareSource ?? null,
    ownershipShare: input.ownershipShare ?? 1,
    note: input.note ?? null,
  });
  return created.id;
}

/** The row, or a refusal indistinguishable from it not existing. */
async function owned(scope: Scope, id: number): Promise<Property> {
  // Ownership is checked by the same query that fetches it: touching someone
  // else's property must look exactly like touching one that is not there. The
  // predicate is inside the adapter now rather than in this WHERE clause, which
  // is why `src/storage/__tests__/store-parity.test.ts` asserts it per adapter —
  // a caller can no longer see whether the query remembered.
  const row = await scope.store.properties.find(id);
  if (!row) throw new Error("No such property.");
  return row;
}

/**
 * Change what was given and nothing else.
 *
 * Validated on the same terms as creating. A form that can edit its way past a
 * check the create path enforces is a check that does not exist.
 */
export async function updateProperty(
  scope: Scope, id: number, patch: Partial<PropertyInput>,
): Promise<void> {
  await owned(scope, id);
  checkProperty(patch, true);

  /* TYPED AS THE PORT'S PATCH RATHER THAN AS A BAG OF COLUMNS, which is what
     `Record<string, unknown>` was. The port takes `Partial<NewProperty>`, so a
     field name that is not a column is now a compile error here instead of a
     write that silently lands nowhere. */
  const set: Partial<NewProperty> = {};
  const assign = <K extends keyof NewProperty>(k: K, v: NewProperty[K] | undefined) => {
    if (patch[k] !== undefined) set[k] = v;
  };
  assign("name", patch.name?.trim());
  assign("countryCode", patch.countryCode || null);
  assign("currency", patch.currency);
  assign("purchasePrice", patch.purchasePrice);
  assign("contractDate", patch.contractDate);
  assign("use", patch.use);
  assign("address", patch.address ?? null);
  assign("region", patch.region ?? null);
  assign("areaSqm", patch.areaSqm ?? null);
  assign("completionDate", patch.completionDate ?? null);
  assign("handoverDate", patch.handoverDate ?? null);
  assign("soldDate", patch.soldDate ?? null);
  assign("soldPrice", patch.soldPrice ?? null);
  assign("landSharePct", patch.landSharePct ?? null);
  assign("landShareSource", patch.landShareSource ?? null);
  assign("ownershipShare", patch.ownershipShare);
  assign("note", patch.note ?? null);

  if (!Object.keys(set).length) return;
  await scope.store.properties.update(id, set);
}

/**
 * Remove a property, its costs, its instalments and its valuations.
 *
 * A LOAN IS DETACHED RATHER THAN DELETED, and that asymmetry is deliberate:
 * `loans.property_id` is nullable and set null here, because borrowed money is
 * a real obligation whether or not the thing it bought is still recorded. The
 * alternative quietly removes debt from net worth, which is the direction this
 * app must never get wrong.
 */
export async function deleteProperty(scope: Scope, id: number): Promise<void> {
  await owned(scope, id);
  await scope.store.properties.remove(id);
}

/* ---------------------------------------------------------------------------
   Recording what buying involved.

   THE KIND IS A KEY, NOT A LABEL, and an unknown one is refused. Letting a
   reader type it is how `kind` drifts into "stamp-duty", "stamp duty", "SDLT"
   and "transfer tax" until nothing can group or total across properties again.
   Packs rename the lines; they do not invent them.

   AND A COST NEEDS A DATE OF ONE SORT OR THE OTHER. Paid means Incurred and
   counts toward `atCost`; a due date with no payment means Committed and belongs
   in the forecast. A row with neither is in no total and no forecast at all —
   invisible work the reader will never be told is being ignored.
--------------------------------------------------------------------------- */

export type CostInput = {
  propertyId: number;
  /** A key from `COST_KINDS`. */
  kind: string;
  /** Null means the field was left empty, which is refused with a sentence. */
  amount: number | null;
  currency?: string;
  dueOn?: string | null;
  paidOn?: string | null;
  transactionId?: number | null;
  splitId?: number | null;
  note?: string | null;
};

/**
 * The amount rule, stated once and returning the value it validated.
 *
 * Returning it rather than only throwing is what lets the insert use a definite
 * number without a cast: the check and the narrowing are the same step, so there
 * is no way to satisfy the type by asserting past the rule.
 */
function requireAmount(v: number | null | undefined): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
    throw new Error("A cost needs a positive amount.");
  }
  return v;
}

/** Shared by both write paths, because an edit must not walk past a create rule. */
function checkCost(input: Partial<CostInput>, existing?: PropertyCost) {
  if (input.kind !== undefined || !existing) {
    if (!input.kind || !costKind(input.kind)) {
      throw new Error(
        `"${input.kind ?? ""}" is not a cost kind this app knows. Pick one from the list — a `
        + "typed-in kind cannot be grouped or totalled with anything else.",
      );
    }
  }
  if (input.amount !== undefined || !existing) requireAmount(input.amount);
  for (const [key, label] of [["dueOn", "due date"], ["paidOn", "paid date"]] as const) {
    const v = input[key];
    if (v == null) continue;
    if (!isIsoDate(v)) throw new Error(`The ${label} is not a real date (use YYYY-MM-DD).`);
  }

  /* One of the two, after the patch is applied. Checked on the merged result so
     that clearing `paidOn` on a row with no `dueOn` is refused the same way
     creating one would be. */
  const dueOn = input.dueOn !== undefined ? input.dueOn : existing?.dueOn ?? null;
  const paidOn = input.paidOn !== undefined ? input.paidOn : existing?.paidOn ?? null;
  if (!paidOn && !dueOn) {
    throw new Error(
      "An unpaid cost needs a due date, so it can be forecast. Give it a paid date instead if "
      + "the money has already moved.",
    );
  }
}

/**
 * A confirmed Work expense cannot be claimed by a Property (#58, ADR-0037).
 *
 * THE OTHER HALF OF A REFUSAL `markWorkExpense` MAKES. A Property's claim takes a
 * Transaction out of spending because something else accounts for it; a Work expense
 * stays in spending and is declared on its own form, so one purchase on both is a
 * double count. Called at every write that links a Transaction (a cost, an instalment's
 * payment, a loan event, and an accepted series), because the claim is derived from
 * those links and a path that skipped the check would be the one that double counts.
 *
 * ONLY `confirmed` COUNTS. A model's waiting proposal or a rejected one is no Work
 * expense, and refusing the reader's Property over a guess would be a model's word
 * reaching a figure without the reader's hand (ADR-0031).
 */
async function refuseWorkExpense(scope: Scope, transactionId: number): Promise<void> {
  if ((await scope.store.workExpenses.find(transactionId))?.state === "confirmed") {
    throw new Error(
      "That Transaction is a Work expense, so a Property cannot also claim it. "
      + "Undo the Work expense first if it belongs to the Property.",
    );
  }
}

/**
 * A linked transaction and split must be the reader's own.
 *
 * WITHOUT THIS, `transactionId` AND `splitId` ARE A CROSS-TENANT HANDLE. They
 * arrive from the client through a server action, so a crafted call attached
 * somebody else's payment to your cost — and once linked it would leave THEIR
 * spending run rate through the allocations view. Every other write in this file
 * gates on ownership; these two fields were passed through untouched.
 *
 * The split is checked against the transaction too, because `split_id` is
 * authoritative for the claim: a split belonging to a different payment would
 * claim an allocation this cost has nothing to do with.
 */
async function checkLinks(scope: Scope, input: Partial<CostInput>): Promise<void> {
  if (input.transactionId != null) {
    const tx = await scope.store.transactions.find(input.transactionId);
    if (!tx) throw new Error("No such transaction.");
    await refuseWorkExpense(scope, tx.id);
  }
  if (input.splitId != null) {
    /* `splits.find` IS WHY khipu-private#144 ADDED A METHOD TO A PORT IT DOES NOT OWN. The
       question is "is this allocation the reader's", keyed on the allocation's
       OWN id — and `splits.list(transactionId)` cannot answer it, because a
       caller is allowed to name a split without naming its parent. Answering it
       from the parent's list would have made this check depend on the client
       having supplied the right `transactionId`, which is the one thing it is
       here to stop trusting. */
    const split = await scope.store.splits.find(input.splitId);
    if (!split) throw new Error("No such split.");
    if (input.transactionId != null && split.transactionId !== input.transactionId) {
      throw new Error("That split belongs to a different transaction.");
    }
    /* A SPLIT CLAIMS ITS PARENT'S ALLOCATION, so the Work expense that matters is the parent's. */
    await refuseWorkExpense(scope, split.transactionId);
  }
}

/** Record a cost against a property. Returns its id. */
export async function addCost(scope: Scope, input: CostInput): Promise<number> {
  const property = await owned(scope, input.propertyId);
  checkCost(input);
  await checkLinks(scope, input);
  const created = await scope.store.properties.addCost({
    propertyId: input.propertyId,
    kind: input.kind,
    amount: requireAmount(input.amount),
    // The property's own currency by default: an invoice for a German flat is
    // almost never in anything else, and asking every time is a question the
    // app can answer.
    currency: input.currency ?? property.currency,
    dueOn: input.dueOn ?? null,
    paidOn: input.paidOn ?? null,
    transactionId: input.transactionId ?? null,
    splitId: input.splitId ?? null,
    note: input.note ?? null,
  });
  return created.id;
}

/** The cost row, or a refusal indistinguishable from it not existing. */
async function ownedCost(scope: Scope, id: number): Promise<PropertyCost> {
  const row = await scope.store.properties.findCost(id);
  if (!row) throw new Error("No such cost.");
  return row;
}

export async function updateCost(
  scope: Scope, id: number, patch: Partial<CostInput>,
): Promise<void> {
  const existing = await ownedCost(scope, id);
  checkCost(patch, existing);
  await checkLinks(scope, patch);

  const set: Partial<NewPropertyCost> = {};
  const assign = <K extends keyof NewPropertyCost>(
    k: K, v: NewPropertyCost[K] | undefined,
  ) => {
    if (patch[k] !== undefined) set[k] = v;
  };
  assign("kind", patch.kind);
  /* `requireAmount` RATHER THAN AN ASSERTION, AND IT IS THE CHECK `checkCost`
     ALREADY RAN. The form sends `amount: null` for an empty field and the column
     is NOT NULL, so something has to narrow it — and narrowing by re-running the
     rule cannot drift from the rule, where narrowing by a cast can. It was a
     cast until the port gave the patch a type. */
  if (patch.amount !== undefined) set.amount = requireAmount(patch.amount);
  assign("currency", patch.currency);
  assign("dueOn", patch.dueOn ?? null);
  assign("paidOn", patch.paidOn ?? null);
  assign("transactionId", patch.transactionId ?? null);
  assign("splitId", patch.splitId ?? null);
  assign("note", patch.note ?? null);

  if (!Object.keys(set).length) return;
  await scope.store.properties.updateCost(id, set);
}

export async function deleteCost(scope: Scope, id: number): Promise<void> {
  await ownedCost(scope, id);
  await scope.store.properties.removeCost(id);
}

/* ---------------------------------------------------------------------------
   Paying a seller directly, before the thing exists.

   AN INSTALMENT PLAN IS NOT A LOAN, and the distinction is not pedantic: no
   interest, no security, usually no title yet. Modelling it as debt would put it
   on the wrong side of net worth and invent an interest cost nobody is charging.

   THE STORED FIGURE IS THE CONTRACT ONE. In Brazil the instalments and the
   handover balloon are index-linked to a construction-cost series, so the number
   in the contract is not the number that will leave the account. Storing today's
   estimate instead guarantees it is stale next month and makes the balloon
   unforecastable, which is the one figure the reader most needs — so the contract
   figure is kept, the index is named, and what actually got paid is recorded
   beside it rather than replacing it.
--------------------------------------------------------------------------- */

const INSTALMENT_KINDS = ["deposit", "instalment", "top-up", "handover"] as const satisfies ReadonlyArray<InstalmentKind>;

export type InstalmentInput = {
  propertyId: number;
  kind: (typeof INSTALMENT_KINDS)[number];
  dueOn: string;
  /** The contract figure. Not an estimate of what it will have grown to. */
  baseAmount: number;
  currency?: string;
  indexCode?: string | null;
  note?: string | null;
};

function checkInstalment(input: Partial<InstalmentInput>, partial: boolean) {
  checkCurrency(input.currency);
  if (input.kind !== undefined || !partial) {
    if (!input.kind || !INSTALMENT_KINDS.includes(input.kind)) {
      throw new Error(
        `"${input.kind ?? ""}" is not an instalment kind. Pick deposit, instalment, top-up or handover.`,
      );
    }
  }
  if (input.dueOn !== undefined || !partial) {
    if (!input.dueOn || !isIsoDate(input.dueOn)) {
      throw new Error("The due date is not a real date (use YYYY-MM-DD).");
    }
  }
  if (input.baseAmount !== undefined || !partial) {
    const v = input.baseAmount;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
      throw new Error("An instalment needs a positive amount.");
    }
  }
}

/** Record one instalment. Returns its id. */
export async function addInstalment(scope: Scope, input: InstalmentInput): Promise<number> {
  const property = await owned(scope, input.propertyId);
  checkInstalment(input, false);
  /* THE PORT HAS ONLY A PLURAL INSERT AND THIS IS THE ONE-ROW CALLER OF IT.
     `src/domain/property.ts` argues why there is no singular method: a run of
     instalments has to land in one statement or not at all, and a second path
     without that guarantee is the path somebody eventually writes a series
     through. One row is the degenerate case of the same call. */
  const [created] = await scope.store.properties.addInstalments([{
    propertyId: input.propertyId,
    kind: input.kind,
    dueOn: input.dueOn,
    baseAmount: input.baseAmount,
    currency: input.currency ?? property.currency,
    indexCode: input.indexCode ?? null,
    note: input.note ?? null,
  }]);
  return created!.id;
}

/**
 * A run of equal instalments, which is how contracts actually read.
 *
 * "Thirty-six monthly payments of X from Y" is one line of a contract and would
 * otherwise be thirty-six trips through a form — a plan nobody would finish
 * entering, which is the same failure the four-field property form exists to
 * avoid. The rows are ordinary instalments once created; nothing links them.
 *
 * Capped, because a typo in `count` should not write ten thousand rows.
 */
export async function addInstalmentSeries(
  scope: Scope,
  input: Omit<InstalmentInput, "dueOn"> & {
    count: number;
    everyMonths: number;
    firstDueOn: string;
  },
): Promise<number[]> {
  const property = await owned(scope, input.propertyId);
  if (!Number.isInteger(input.count) || input.count < 1 || input.count > 480) {
    throw new Error("How many instalments? Give a whole number between 1 and 480.");
  }
  if (!Number.isInteger(input.everyMonths) || input.everyMonths < 1) {
    throw new Error("How often? Give a whole number of months, at least one.");
  }
  checkInstalment({ ...input, dueOn: input.firstDueOn }, false);

  /* ONE INSERT, not a loop of them. A multi-row insert is atomic without any
     transaction ceremony, so a series cannot land half-written — and a half-
     written plan is worse than none, because the outstanding total would look
     like a real figure. */
  const rows = Array.from({ length: input.count }, (_, n) => ({
    propertyId: input.propertyId,
    kind: input.kind,
    // `addMonths` clamps into a shorter month rather than overflowing, which is
    // why the 31st plus one month is the 28th and not the 3rd of the next.
    dueOn: addMonths(input.firstDueOn, n * input.everyMonths),
    baseAmount: input.baseAmount,
    currency: input.currency ?? property.currency,
    indexCode: input.indexCode ?? null,
    note: input.note ?? null,
  }));
  return (await scope.store.properties.addInstalments(rows)).map((r) => r.id);
}

async function ownedInstalment(scope: Scope, id: number) {
  const row = await scope.store.properties.findInstalment(id);
  if (!row) throw new Error("No such instalment.");
  return row;
}

export async function updateInstalment(
  scope: Scope, id: number, patch: Partial<InstalmentInput>,
): Promise<void> {
  await ownedInstalment(scope, id);
  checkInstalment(patch, true);
  /* WRITTEN OUT RATHER THAN LOOPED OVER A LIST OF KEYS, because the port's
     patch type distinguishes the three NOT NULL columns from the two nullable
     ones and the loop did not: it wrote `patch[k] ?? null` for all six, so a
     caller passing `currency: null` would have tried to null a NOT NULL column
     and failed in the database rather than in the type. `InstalmentInput` never
     allowed that, which is exactly why it went unnoticed. */
  const set: Partial<NewPropertyInstalment> = {};
  if (patch.kind !== undefined) set.kind = patch.kind;
  if (patch.dueOn !== undefined) set.dueOn = patch.dueOn;
  if (patch.baseAmount !== undefined) set.baseAmount = patch.baseAmount;
  if (patch.currency !== undefined) set.currency = patch.currency;
  if (patch.indexCode !== undefined) set.indexCode = patch.indexCode ?? null;
  if (patch.note !== undefined) set.note = patch.note ?? null;
  if (!Object.keys(set).length) return;
  await scope.store.properties.updateInstalment(id, set);
}

/**
 * Record that one was paid, and for how much.
 *
 * THE CONTRACT FIGURE IS NOT OVERWRITTEN. On an indexed series the two differ by
 * construction, and the difference is the information: it is what the index
 * actually did, which no stored estimate could have told you.
 */
export async function markInstalmentPaid(
  scope: Scope, id: number,
  { paidOn, paidAmount, transactionId }: {
    paidOn: string | null;
    /** Required whenever `paidOn` is set. Null only when un-paying. */
    paidAmount: number | null;
    transactionId?: number | null;
  },
): Promise<void> {
  await ownedInstalment(scope, id);
  if (paidOn !== null) {
    if (!isIsoDate(paidOn)) throw new Error("The paid date is not a real date (use YYYY-MM-DD).");
    /* REQUIRED, not optional. Without it a row read "paid" with an empty amount
       column, which satisfies neither half of "records the amount actually paid
       alongside the contract figure" and leaves nothing saying it is unknown. */
    if (paidAmount == null || !Number.isFinite(paidAmount) || paidAmount <= 0) {
      throw new Error("How much was actually paid? It has to be a positive amount.");
    }
  }
  if (transactionId != null) {
    const tx = await scope.store.transactions.find(transactionId);
    if (!tx) throw new Error("No such transaction.");
    await refuseWorkExpense(scope, tx.id);
  }
  // Passing null for `paidOn` un-pays it, which is the undo for a mistake.
  /* THE LINK IS ONLY TOUCHED WHEN IT IS GIVEN. Writing `transactionId ?? null`
     unconditionally meant correcting an amount silently dropped the link to the
     transaction that settled it — and that link is what `transaction_allocations`
     reads to claim the payment, so the charge would quietly reappear in the
     spending run rate. Un-paying clears it, because there is no longer a
     payment for it to point at.

     THE SPREAD IS THE SAME SHAPE IT ALWAYS WAS, AND IT NOW RESTS ON A STATED
     RULE RATHER THAN ON DRIZZLE'S BEHAVIOUR: `src/domain/property.ts` says a
     patch drops `undefined` and keeps `null`, and both adapters implement that
     in one place. An absent key and a null one were already different things
     here; they are different things the port promises now. */
  await scope.store.properties.updateInstalment(id, {
    paidOn,
    paidAmount: paidOn === null ? null : paidAmount,
    ...(paidOn === null
      ? { transactionId: null }
      : transactionId !== undefined ? { transactionId } : {}),
  });
}

/**
 * Attach an instalment to the bank payment that settled it.
 *
 * SEPARATE FROM `markInstalmentPaid`, which only writes `transactionId` when it
 * is GIVEN — deliberately, because writing it unconditionally meant correcting
 * an amount silently dropped the link, and the link is what claims the charge.
 * So a caller wanting only to attach a payment must hand the paid figures back
 * unchanged, and this is the one place that knows to do so.
 *
 * READ ONCE. `ownedInstalment` already returns the whole row while checking that
 * it is the reader's, so a helper that called it and then queried the same row
 * again for two of its columns was two reads and an unreachable branch.
 */
export async function linkInstalmentToPayment(
  scope: Scope, id: number, transactionId: number,
): Promise<void> {
  const row = await ownedInstalment(scope, id);
  if (!row.paidOn) {
    throw new Error("Record it as paid first — a link needs a payment date.");
  }
  await markInstalmentPaid(scope, id, {
    paidOn: row.paidOn, paidAmount: row.paidAmount, transactionId,
  });
}

export async function deleteInstalment(scope: Scope, id: number): Promise<void> {
  await ownedInstalment(scope, id);
  await scope.store.properties.removeInstalment(id);
}

/* ---------------------------------------------------------------------------
   Borrowing, and the events that move the balance.

   NOTHING STORES A BALANCE. Every figure a screen shows about a loan is a pure
   function of the terms below plus its events, recomputed on read. The table
   this replaced stored the original principal and net worth summed it, so five
   years of repayments were invisible.

   THE SCHEDULE IS SUMMARISED BY YEAR AND THE MONTHS ARE FETCHED PER YEAR. A
   thirty-year annuity is 360 rows of nine numbers; shipping all of them to draw
   thirty is the mistake Cashflow already made once — 81.2 kB of a 90.3 kB read
   model to render 1.8 kB of figures. `loanSchedule` returns years always and
   months only for a year that was asked for.
--------------------------------------------------------------------------- */

const METHODS: readonly Method[] = ["annuity", "constant-principal", "bullet"];
const EVENT_KINDS = ["disbursement", "overpayment"] as const;

export type LoanInput = {
  /** Null for borrowing with no property behind it — a car loan wants this too. */
  propertyId: number | null;
  name: string;
  lender?: string | null;
  reference?: string | null;
  /** The agreed facility. What is DRAWN comes from the disbursement events. */
  principal: number;
  currency?: string;
  annualRate: number;
  method: Method;
  termMonths?: number | null;
  firstPaymentOn?: string | null;
  interestOnlyMonths?: number;
  /** The most consequential date on a loan, and not the end of the term. */
  fixedUntil?: string | null;
  commitmentRate?: number | null;
  commitmentFreeUntil?: string | null;
  monthlyFees?: number | null;
  overpayAllowancePct?: number | null;
  indexCode?: string | null;
  indexLagMonths?: number;
  note?: string | null;
};

/**
 * Every writable field, once.
 *
 * `addLoan` and `updateLoan` both walk this. Keeping a second hand-typed list in
 * the update path is how a field gets added to one write and forgotten in the
 * other — which is exactly the shape of the bug that let the edit form erase a
 * loan's term.
 */
const LOAN_FIELDS = [
  "propertyId", "name", "lender", "reference", "principal", "currency", "annualRate",
  "method", "termMonths", "firstPaymentOn", "interestOnlyMonths", "fixedUntil",
  "commitmentRate", "commitmentFreeUntil", "monthlyFees", "overpayAllowancePct",
  "indexCode", "indexLagMonths", "note",
] as const satisfies ReadonlyArray<keyof LoanInput>;

function checkLoan(input: Partial<LoanInput>, partial: boolean) {
  checkCurrency(input.currency);
  if (input.name !== undefined || !partial) {
    if (!input.name?.trim()) throw new Error("A loan needs a name.");
  }
  if (input.principal !== undefined || !partial) {
    const v = input.principal;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
      throw new Error("The principal has to be a positive amount.");
    }
  }
  if (input.annualRate !== undefined || !partial) {
    const v = input.annualRate;
    /* Zero is allowed and is not a mistake: an interest-free loan from a family
       member is a real thing, and the engine handles it rather than dividing by
       zero. Negative is not. */
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
      throw new Error("The interest rate cannot be negative.");
    }
  }
  if (input.method !== undefined || !partial) {
    if (!input.method || !METHODS.includes(input.method)) {
      throw new Error(`"${input.method ?? ""}" is not a repayment method. Pick annuity, constant-principal or bullet.`);
    }
  }
  if (input.termMonths != null) {
    if (!Number.isInteger(input.termMonths) || input.termMonths <= 0) {
      throw new Error("The term has to be a whole number of months, or left empty.");
    }
    /* A BOUND, BECAUSE THE SCHEDULE HAS ONE ROW PER MONTH AND IS REBUILT SEVERAL
       TIMES ON EVERY PROPERTY, NET-WORTH AND OVERVIEW READ. A term of two billion
       months stored by one request kept all three slow until the loan was edited. */
    if (input.termMonths > MAX_LOAN_TERM_MONTHS) {
      throw new Error(`The term cannot be longer than ${MAX_LOAN_TERM_MONTHS} months (${MAX_LOAN_TERM_MONTHS / 12} years).`);
    }
  }
  if (input.interestOnlyMonths != null) {
    const io = input.interestOnlyMonths;
    if (!Number.isInteger(io) || io < 0) {
      throw new Error("The interest-only period has to be a whole number of months, or zero.");
    }
    /* Only checkable against a term this call supplies; an update that leaves the
       term alone cannot compare, and the schedule clamps `amortMonths` at zero. */
    if (io > MAX_LOAN_TERM_MONTHS || (input.termMonths != null && io > input.termMonths)) {
      throw new Error("The interest-only period cannot be longer than the term.");
    }
  }
  for (const [key, label] of [
    ["firstPaymentOn", "first payment date"],
    ["fixedUntil", "fixed-rate expiry"],
    ["commitmentFreeUntil", "commitment-free date"],
  ] as const) {
    const v = input[key];
    if (v == null) continue;
    if (!isIsoDate(v)) throw new Error(`The ${label} is not a real date (use YYYY-MM-DD).`);
  }
}

/** Record a loan. Returns its id. */
export async function addLoan(scope: Scope, input: LoanInput): Promise<number> {
  checkLoan(input, false);
  // A loan against a property must be against one the reader owns.
  const property = input.propertyId != null ? await owned(scope, input.propertyId) : null;
  const created = await scope.store.loans.create({
    propertyId: input.propertyId,
    name: input.name.trim(),
    lender: input.lender ?? null,
    reference: input.reference ?? null,
    principal: input.principal,
    currency: input.currency ?? property?.currency ?? "EUR",
    annualRate: input.annualRate,
    method: input.method,
    termMonths: input.termMonths ?? null,
    firstPaymentOn: input.firstPaymentOn ?? null,
    interestOnlyMonths: input.interestOnlyMonths ?? 0,
    fixedUntil: input.fixedUntil ?? null,
    commitmentRate: input.commitmentRate ?? null,
    commitmentFreeUntil: input.commitmentFreeUntil ?? null,
    monthlyFees: input.monthlyFees ?? null,
    overpayAllowancePct: input.overpayAllowancePct ?? null,
    indexCode: input.indexCode ?? null,
    indexLagMonths: input.indexLagMonths ?? 0,
    note: input.note ?? null,
  });
  return created.id;
}

async function ownedLoan(scope: Scope, id: number): Promise<Loan> {
  const row = await scope.store.loans.find(id);
  if (!row) throw new Error("No such loan.");
  return row;
}

export async function updateLoan(
  scope: Scope, id: number, patch: Partial<LoanInput>,
): Promise<void> {
  await ownedLoan(scope, id);
  checkLoan(patch, true);
  if (patch.propertyId != null) await owned(scope, patch.propertyId);

  const set: Partial<NewLoan> = {};
  for (const k of LOAN_FIELDS) {
    if (patch[k] === undefined) continue;
    /* `Object.assign` RATHER THAN `set[k] = …`, WHICH IS A TYPE-SYSTEM COST AND
       NOT A BEHAVIOUR ONE. `LOAN_FIELDS` is a union of nineteen keys and TS
       cannot prove one write satisfies all nineteen value types at once. The
       LIST is the point — `addLoan` and this both walk it, and a second
       hand-typed list in the update path is the exact shape of the bug that let
       the edit form erase a loan's term. */
    Object.assign(set, { [k]: k === "name" ? String(patch[k]).trim() : patch[k] });
  }
  if (!Object.keys(set).length) return;
  await scope.store.loans.update(id, set);
}

/**
 * Mark a loan repaid.
 *
 * KEPT RATHER THAN DELETED. A repaid mortgage is history: it explains what the
 * property cost to finance and it is the record of a debt that really existed.
 * It leaves the debt figure — `listProperties` filters closed loans — without
 * pretending it never happened.
 */
export async function closeLoan(scope: Scope, id: number): Promise<void> {
  await ownedLoan(scope, id);
  // One column, through the same `update` every other loan edit takes.
  // `src/domain/property.ts` § NewLoan says why there is no `close()` on the
  // port: two ways to write one column is two things that drift.
  await scope.store.loans.update(id, { status: "closed" });
}

/** Remove a loan and its events. For a row entered by mistake. */
export async function deleteLoan(scope: Scope, id: number): Promise<void> {
  await ownedLoan(scope, id);
  await scope.store.loans.remove(id);
}

export type LoanEventInput = {
  loanId: number;
  kind: (typeof EVENT_KINDS)[number];
  date: string;
  amount: number;
  transactionId?: number | null;
  note?: string | null;
};

/**
 * A tranche arriving, or money paid off the balance.
 *
 * BOTH ARE "THE BALANCE CHANGED ON A DATE FOR A REASON", which is why they are
 * one table: splitting them would fork every query that rebuilds a schedule.
 */
export async function addLoanEvent(scope: Scope, input: LoanEventInput): Promise<number> {
  await ownedLoan(scope, input.loanId);
  if (!EVENT_KINDS.includes(input.kind)) {
    throw new Error(`"${input.kind}" is not a loan event kind. Pick disbursement or overpayment.`);
  }
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    throw new Error("A loan event needs a positive amount.");
  }
  if (!isIsoDate(input.date)) throw new Error("The event date is not a real date (use YYYY-MM-DD).");
  if (input.transactionId != null) {
    const tx = await scope.store.transactions.find(input.transactionId);
    if (!tx) throw new Error("No such transaction.");
    await refuseWorkExpense(scope, tx.id);
  }
  const created = await scope.store.loans.addEvent({
    loanId: input.loanId,
    kind: input.kind,
    date: input.date,
    amount: input.amount,
    transactionId: input.transactionId ?? null,
    note: input.note ?? null,
  });
  return created.id;
}

export async function deleteLoanEvent(scope: Scope, id: number): Promise<void> {
  const row = await scope.store.loans.findEvent(id);
  if (!row) throw new Error("No such loan event.");
  await scope.store.loans.removeEvent(id);
}

/** One year of a schedule, which is what a screen shows. */
export type LoanYear = {
  year: number;
  opening: number;
  interest: number;
  principal: number;
  extra: number;
  fees: number;
  payment: number;
  closing: number;
};

/**
 * A derived plan, or the reason there is none — never both and never neither.
 *
 * A UNION RATHER THAN AN EMPTY LIST, and AGENTS.md § "A FIGURE THAT IS NOT THERE
 * SAYS WHY" is the rule: the reason has to come from whatever decided to
 * withhold, because only this function knows which of the two conditions
 * stopped it. The screen used to read an empty `yearly` and explain it in its
 * own words, which was fine while there was one reason to be empty; there are
 * now two, and a guess states the wrong one half the time. `Stat` and `Hero`
 * are shaped this way for the same reason and it is enforced there.
 */
export type LoanScheduleView =
  | {
      yearly: LoanYear[];
      /** Only the year that was asked for. Empty otherwise — see the header. */
      months: ReturnType<typeof schedule>;
      totalInterest: number;
      /** Interest plus fees and commitment charges — what makes two offers comparable. */
      totalCostOfCredit: number;
      withheld?: never;
    }
  | {
      /**
       * `no-terms` — no agreed term or no first payment date, so there is
       * nothing to count from. `nothing-drawn` — nothing has been handed over,
       * so there is no instalment to quote.
       */
      withheld: "no-terms" | "nothing-drawn";
      yearly?: never;
      months?: never;
      totalInterest?: never;
      totalCostOfCredit?: never;
    };

/**
 * The amortisation schedule, by year, and one year's months on request.
 *
 * Recomputed rather than cached: it is a pure function of terms that are stored,
 * and the engine is fast enough that a stored copy would only be a second thing
 * to invalidate.
 */
export async function loanSchedule(
  scope: Scope, loanId: number, year?: number,
): Promise<LoanScheduleView> {
  const loan = await ownedLoan(scope, loanId);
  /* EVERY EVENT THIS SCOPE OWNS, FILTERED HERE, WHERE THIS USED TO ASK FOR ONE
     LOAN'S. `src/domain/property.ts` § events() argues the port has one read
     rather than a per-loan one, and the cost of that choice is this line: a
     handful of rows fetched to use some of them. The table is bounded by human
     effort — a row is a tranche arriving or an overpayment somebody made — and
     the alternative is a second method whose only caller is this one. */
  const events = (await scope.store.loans.events()).filter((e) => e.loanId === loanId);
  const terms = toTerms(loan, events);

  if (!schedulable(loan)) return { withheld: "no-terms" };

  /* NOTHING DRAWN IS NOTHING TO AMORTISE, and projecting it anyway produced the
     most misleading table in the app: thirty-eight years of "€0 interest · €0 off
     the balance" under a headline claiming six figures of commitment charges, on
     the assumption that a facility signed for a build in progress is never called.
     The instalment cannot be quoted before the drawdown — it is quoted FROM the
     balance on the day the money lands, which is why a lender re-quotes at
     completion. So the plan is withheld and the reason is named; what the waiting
     actually costs is a monthly figure and it is stated beside the loan. */
  if (!drawdowns(terms).length) return { withheld: "nothing-drawn" };

  const rows = schedule(terms);
  const byYear = new Map<number, LoanYear>();
  for (const r of rows) {
    const y = Number(r.date.slice(0, 4));
    const acc = byYear.get(y) ?? {
      year: y, opening: r.opening, interest: 0, principal: 0, extra: 0,
      fees: 0, payment: 0, closing: r.closing,
    };
    acc.interest = round(acc.interest + r.interest);
    acc.principal = round(acc.principal + r.principal);
    acc.extra = round(acc.extra + r.extra);
    acc.fees = round(acc.fees + r.fees + r.commitmentFee);
    acc.payment = round(acc.payment + r.payment);
    // The last row seen in the year is the one that closes it.
    acc.closing = r.closing;
    byYear.set(y, acc);
  }

  return {
    yearly: [...byYear.values()],
    months: year == null ? [] : rows.filter((r) => r.date.startsWith(String(year))),
    totalInterest: round(rows.reduce((n, r) => n + r.interest, 0)),
    totalCostOfCredit: round(rows.reduce((n, r) => n + r.interest + r.fees + r.commitmentFee, 0)),
  };
}

/** One contractual repayment, on one date. */
export type LoanPayment = {
  loanId: number;
  /** Null for borrowing with nothing behind it. The caller decides what to do. */
  propertyId: number | null;
  name: string;
  currency: string;
  date: string;
  /** What leaves the account: interest + principal + extra + fees + commitment. */
  amount: number;
};

/**
 * Every contractual repayment falling in `(from, to]`, across every open loan.
 *
 * THE FORECAST'S DOOR INTO THE AMORTISATION ENGINE, and the reason it is here
 * rather than in the planning source: `schedule` and `toTerms` are private, and
 * a forecast that reached past them would be the second place deciding what a
 * repayment is. `loanSchedule` cannot answer this — it summarises by year and
 * returns months only for a single year, which is right for a table and useless
 * for a twelve-month window that straddles a year end.
 *
 * EVERY LOAN, NOT JUST PROPERTY LOANS. A car loan is a repayment too; whether it
 * belongs in a given forecast is the caller's judgement, and `propertyId` is
 * carried so the caller can make it. Filtering here would bake one caller's
 * answer into a function that will have two.
 */
export async function loanPayments(
  scope: Scope, from: string, to: string,
): Promise<LoanPayment[]> {
  const loans = (await scope.store.loans.list())
    .filter((l) => l.status !== "closed" && schedulable(l));
  if (!loans.length) return [];

  const events = await scope.store.loans.events();

  const out: LoanPayment[] = [];
  for (const loan of loans) {
    const rows = schedule(toTerms(loan, events.filter((e) => e.loanId === loan.id)));
    for (const r of rows) {
      // Strictly after `from`: the port's rule, and the engine happily emits
      // rows for months that have already been paid.
      if (r.date <= from || r.date > to) continue;
      if (r.payment <= 0) continue;
      out.push({
        loanId: loan.id, propertyId: loan.propertyId, name: loan.name,
        currency: loan.currency, date: r.date, amount: r.payment,
      });
    }
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Proposing costs against a property that already exists.

   NOTHING HERE WRITES ANYTHING. Detecting is a read. The reader accepts a
   proposal or dismisses it, and until they do, the only trace this feature
   leaves is nothing at all — which is the same promise `suggestedCosts` makes
   about the form prefills, and for the same reason: a pack's expectation must
   never become part of what somebody's property cost by accident.

   NEVER "YOU APPEAR TO HAVE BOUGHT A FLAT". Proposals are offered against a
   Property the reader has already created. The app has no business inferring a
   purchase from a payment.

   READ THROUGH `transaction_allocations`, which is the one seam that knows what
   is already claimed. A charge a property has taken as its own must never be
   proposed again — to this property or to another — and the view derives that
   from the cost rows themselves, so accepting a proposal makes it disappear
   with no second write and no cache to clear.
--------------------------------------------------------------------------- */

/**
 * How many unclaimed allocations the cost scan reads, and how many the series
 * scan reads.
 *
 * NAMED HERE RATHER THAN WRITTEN INTO THE `.sql` FILES, because a cap is a
 * decision about this feature and not about the dialect — and because a number
 * in two files is a number that can disagree with itself. They differ because
 * the questions differ: a pack matches a statutory NAME against one charge, so
 * two thousand is already far more than any pack will match; a rhythm is a
 * property of a RUN, so the detector wants a wider window to find one in.
 *
 * NEITHER IS TOLD TO THE READER WHEN IT BITES, and that is the honest
 * description of it. If a reader ever has more unclaimed outflows than this,
 * the oldest ones silently stop being proposed. The alternative — a count and a
 * warning — is a sentence about a state nobody has ever been in, and
 * `src/storage/sqlite/sql/unclaimed-allocations.sql` says so where the cap is
 * applied.
 */
const COST_PROPOSAL_SCAN = 2000;
const SERIES_PROPOSAL_SCAN = 4000;

/** Every proposal this property has said no to. Both kinds share the table. */
async function dismissedKeys(scope: Scope, propertyId: number): Promise<Set<string>> {
  return new Set(await scope.store.properties.dismissals(propertyId));
}

/** `tx:<id>` for a whole transaction, `split:<id>` for one part of one. */
const proposalKey = (transactionId: number, splitId: number | null) =>
  splitId == null ? `tx:${transactionId}` : `split:${splitId}`;

/**
 * Charges this property's pack recognises and nobody has claimed.
 *
 * Returns nothing for a country with no pack, which is the whole design rather
 * than a missing feature — see `lib/property/detect`.
 */
export async function costProposals(
  scope: Scope, propertyId: number,
): Promise<CostProposal[]> {
  const property = await owned(scope, propertyId);
  /* PERFORMANCE ONLY, AND MUTATION SAID SO. `detectCosts` already returns
     nothing without a pack, so deleting this line changes no answer: it only
     stops the scan reading two thousand rows to match none of them. Kept for
     that, not for correctness, and labelled so nobody adds a test that pretends
     otherwise. */
  if (!getJurisdiction(property.countryCode).property) return [];

  /* THROUGH THE REPORTING PORT, BECAUSE `transaction_allocations` IS A VIEW AND
     THE CLAIM IS THE WHOLE POINT OF READING IT. This was a raw
     `$client.prepare` against SQLite; the predicate, the cap and the reason for
     each clause now live in `src/storage/{sqlite,postgres}/sql/
     unclaimed-allocations.sql`, one file per dialect, which is where ADR-0004
     wants the queries that carry domain knowledge. */
  const [rows, loans] = await Promise.all([unclaimedCharges(scope), scope.store.loans.list()]);
  return proposalsAmong(scope, property, rows, loans);
}

/** The charges nobody has claimed, as `unclaimedAllocations` returns them. */
export type UnclaimedRows = Awaited<ReturnType<Scope["store"]["reports"]["unclaimedAllocations"]>>;

/** The charges a proposal scan looks at, capped as `costProposals` caps them. */
export function unclaimedCharges(scope: Scope): Promise<UnclaimedRows> {
  return scope.store.reports.unclaimedAllocations(COST_PROPOSAL_SCAN);
}

/**
 * `costProposals` over reads the caller already holds.
 *
 * THE TAX PACK ASKS FOR EVERY PROPERTY'S AT ONCE, for every year it lists, and
 * re-reading the loans and the scan per property per year is the loop of
 * queries `lib/tax/property-facts.ts` exists to avoid. Same answer by
 * construction: `costProposals` is this with its own reads.
 */
export async function proposalsAmong(
  scope: Scope, property: Pick<Property, "id" | "countryCode" | "currency">,
  rows: UnclaimedRows, loans: Loan[],
): Promise<CostProposal[]> {
  if (!getJurisdiction(property.countryCode).property) return [];
  const propertyId = property.id;
  const dismissed = await dismissedKeys(scope, propertyId);
  /* EVERY LOAN, NOT ONLY THIS PROPERTY'S: a lender's debit names the loan it is
     for, so one naming another property's loan is that property's to propose. */
  const ref = (l: Loan) => ({ name: l.name, lender: l.lender, reference: l.reference });
  const named = {
    own: loans.filter((l) => l.propertyId === propertyId).map(ref),
    others: loans.filter((l) => l.propertyId !== propertyId).map(ref),
  };

  return detectCosts(
    rows
      .map((r) => ({
        key: proposalKey(r.transactionId, r.splitId),
        transactionId: r.transactionId,
        splitId: r.splitId,
        date: r.date,
        amount: r.amount,
        /* The property's currency, NOT the transaction's: the view does not
           carry one. Accepting writes a cost in the property's currency, so
           showing anything else here would promise a conversion that the accept
           path does not perform. */
        currency: property.currency,
        description: r.description ?? "",
        counterparty: r.counterparty,
      }))
      .filter((r) => !dismissed.has(r.key)),
    property.countryCode,
    named,
  );
}

/**
 * Take a proposal as a cost. Returns the new cost's id.
 *
 * THE KIND IS PASSED IN RATHER THAN TAKEN FROM THE PROPOSAL, because a charge
 * whose text names both the purchase and the lender's charge has two readings
 * with different purposes, and the reader is the one who decides. Accepting the
 * app's first guess silently is how a financing fee ends up inflating what the
 * property cost.
 */
export async function acceptCostProposal(
  scope: Scope, propertyId: number, key: string, kind: string,
): Promise<number> {
  const proposal = (await costProposals(scope, propertyId)).find((p) => p.key === key);
  /* Re-derived rather than trusted from the client. The key arrives through a
     server action, and an id from a form is a handle to any row in the table
     until something checks it — the same reason `checkLinks` exists. */
  if (!proposal) throw new Error("That charge is no longer being proposed.");

  const offered = [proposal.best, ...proposal.alternatives];
  if (!offered.some((m) => m.kind === kind)) {
    throw new Error("That is not one of the kinds proposed for this charge.");
  }

  return addCost(scope, {
    propertyId,
    kind,
    amount: proposal.amount,
    currency: proposal.currency,
    // The money has left, so it is Incurred, and it counts toward what the
    // property cost from the moment it is accepted.
    paidOn: proposal.date,
    transactionId: proposal.transactionId,
    splitId: proposal.splitId,
  });
}

/** Record that this charge is not a cost of this property. */
export async function dismissCostProposal(
  scope: Scope, propertyId: number, key: string,
): Promise<void> {
  await owned(scope, propertyId);
  // Dismissing twice is not an error, and the adapters are where that is now
  // spelled — `ON CONFLICT DO NOTHING` in both.
  await scope.store.properties.dismiss(propertyId, key);
}

/** Take a dismissal back. The proposal returns on the next read. */
export async function restoreCostProposal(
  scope: Scope, propertyId: number, key: string,
): Promise<void> {
  await owned(scope, propertyId);
  await scope.store.properties.restore(propertyId, key);
}

/**
 * What the reader has said no to, so the screen can offer it back.
 *
 * A DISMISSAL THE READER CANNOT FIND IS A DECISION THEY CANNOT CHANGE. Hiding
 * the charge and hiding the fact that it was hidden are different things, and
 * only the first one was asked for.
 */
export type DismissedProposal = {
  key: string;
  /** What kind of thing was refused, so the screen can word it. */
  kind: "charge" | "series";
  /** Null for a series: it is a run of dates, not one. */
  date: string | null;
  amount: number;
  description: string;
};

export async function dismissedProposals(
  scope: Scope, propertyId: number,
): Promise<DismissedProposal[]> {
  await owned(scope, propertyId);
  const keys = await scope.store.properties.dismissals(propertyId);
  if (!keys.length) return [];

  /* A SERIES KEY RESOLVES TO NO SINGLE ALLOCATION, and leaving it out made a
     dismissed instalment plan unrecoverable — refused, invisible, and with no
     way back. That is the one thing this list exists to prevent: a decision the
     reader cannot find is a decision they cannot change. The key carries enough
     to name it, so it is named from the key rather than dropped. */
  const series = keys.filter((k) => k.startsWith("series:")).map((key) => {
    const [merchant, , amount] = key.slice("series:".length).split("|");
    return {
      key,
      kind: "series" as const,
      date: null,
      amount: Number(amount) || 0,
      description: merchant ?? key,
    };
  });

  const txIds = keys.filter((k) => k.startsWith("tx:")).map((k) => Number(k.slice(3)));
  const splitIds = keys.filter((k) => k.startsWith("split:")).map((k) => Number(k.slice(6)));

  /* ASKED FOR BY ID, AND THE PLACEHOLDER-COUNTING IS GONE WITH THE RAW QUERY.
     This built `IN (?,?,?)` from the length of each list and substituted the
     literal `NULL` when a list was empty — which is almost always, since a
     reader who has only dismissed whole transactions has no split ids. A
     generated placeholder run cannot live in a `.sql` file at all, so the two
     lists are bound: as JSON text on SQLite, which binds only scalars, and as a
     real `int[]` on Postgres. `allocations-by-id.sql` carries both, including
     why it deliberately does NOT re-test whether the charge is still unclaimed. */
  const rows = await scope.store.reports.allocationsById(txIds, splitIds);

  return [
    ...rows.map((r) => ({
      key: proposalKey(r.transactionId, r.splitId),
      kind: "charge" as const,
      date: r.date,
      amount: Math.abs(r.amount),
      description: r.description ?? "",
    })),
    ...series,
  ];
}

/**
 * Runs of charges that look like instalments owed to this property's seller.
 *
 * READ FROM THE SAME SCAN AS THE COST PROPOSALS, and that is the whole fix. The
 * reader's real series never appeared as a subscription because those charges
 * are categorised in the `invest` bucket and `eligibleCharges` excludes it —
 * correctly, since an instalment that buys an asset is not spending. This scan
 * has no bucket filter, so the rows reach the detector that could always have
 * recognised them.
 *
 * NOT FILTERED BY JURISDICTION PACK. A cost is recognised by a statutory name, so
 * a country with no pack proposes none. A rhythm is a rhythm in any country, and
 * refusing to notice one because nobody has researched the local transfer duty
 * would be silence about the wrong thing.
 */
/* ---------------------------------------------------------------------------
   WHAT MAKES A CHARGE STILL SPARE IS NOW ONE QUERY AND NOT ONE STRING.

   There used to be a `SPARE_CHARGE` fragment here — a chunk of SQLite SQL
   spliced into two hand-written statements — and its own comment recorded why
   it existed: there had been two copies and they had drifted over whether a
   subscription counts. Without that clause the property page offered
   twenty-two "instalment plans" on the real database.

   A fragment spliced into two statements is a better arrangement than two
   copies and a worse one than a query. It could not be a `.sql` file, because
   a file is not a thing you can paste half of; and it could not be typechecked,
   because a string has no shape. `reports.spareCharges` is what it became —
   `src/domain/reporting.ts` carries the argument and the two `.sql` files carry
   the clauses, each with the failure it defends against written beside it.
--------------------------------------------------------------------------- */

/** A paid instalment with no payment linked, and the charge that probably was it. */
export type UnlinkedInstalment = {
  id: number;
  kind: string;
  dueOn: string;
  paidOn: string;
  paidAmount: number;
  currency: string;
  /** Null when the imported statements hold nothing that could have paid it. */
  match: PaymentMatch | null;
};

/**
 * Paid instalments this plan cannot point at a payment for.
 *
 * WHY IT MATTERS AND WHY NOTHING SAID SO. `transaction_allocations` reads
 * `transaction_id` to claim the charge, which is what takes the payment out of
 * ordinary spending — so an instalment marked paid with nothing linked leaves
 * the money counted twice, once as the plan and once as the month's run rate.
 * Two rows on the real database were in that state and no screen mentioned it.
 *
 * THE TWO ANSWERS ARE DIFFERENT AND BOTH ARE USEFUL. A near miss is an offer.
 * Nothing at all means a statement was never imported or the account is not
 * connected, which is a gap in the DATA rather than in the plan — and the same
 * gap would be hiding other spending, so it is worth saying out loud.
 *
 * CANDIDATES ARE THE UNCLAIMED OUTFLOWS, by the same rules `instalmentProposals`
 * uses: nothing already claimed by a property, nothing that is a subscription, no
 * transfer, no internal move, no trade. Reusing the rule rather than restating it
 * — a second definition of "money that is still spare" is a second thing to keep
 * in step.
 */
export async function unlinkedInstalmentPayments(
  scope: Scope, propertyId: number,
): Promise<UnlinkedInstalment[]> {
  await owned(scope, propertyId);

  /* FILTERED HERE RATHER THAN IN SQL, WHICH IS A DELIBERATE DOWNGRADE FROM WHAT
     THIS REPLACED. The raw statement selected the property's unlinked
     instalments; this reads every instalment the scope owns and keeps the same
     ones. `src/domain/property.ts` argues the general case — the table is
     bounded by a contract somebody signed, and `addInstalmentSeries` caps a run
     at 480 — and the specific reason is that `listProperties` already reads the
     whole table on the page this renders on, so a second, narrower read would
     be a second query for rows already in memory.

     ORDERED BY THE DATE *AND* THE ID, where the SQL said `ORDER BY due_on`
     alone. Two instalments can fall due on one day — a top-up beside its
     month's payment is exactly that shape — and the order decides which of them
     gets first claim on a charge in the loop below. A tie broken by whatever
     the database returned was a figure that could differ between two adapters,
     and between two runs on one. */
  /* THE PREDICATE NARROWS `paidOn`, WHERE THE RAW QUERY ASSERTED IT. The
     statement this replaces selected under `paid_on IS NOT NULL` and then cast
     the rows to a type declaring `paidOn: string` — true, and true only because
     a human had read the WHERE clause. A type predicate makes the compiler the
     one that knows, which matters because `UnlinkedInstalment.paidOn` is not
     nullable and the matcher would otherwise be handed a null date. */
  const unlinked = (await scope.store.properties.instalments())
    .filter((i): i is PropertyInstalment & { paidOn: string } =>
      i.propertyId === propertyId && i.paidOn !== null && i.transactionId === null)
    .sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.id - b.id);
  if (!unlinked.length) return [];

  /* NO CAP, AND IT IS PASSED AS `null` RATHER THAN LEFT OUT. A spare charge
     this cannot see is an instalment reported as unlinked — and an instalment
     marked paid with nothing linked leaves the money counted twice, once as the
     plan and once as the month's run rate, which is the entire defect this
     function exists to surface. `src/domain/reporting.ts` § spareCharges says
     how each dialect spells "no limit". */
  const charges = await scope.store.reports.spareCharges(null);

  /* SUMMED PER TRANSACTION, for the reason `instalmentProposals` gives below: a
     payment split into two allocations for bookkeeping is still one payment, and
     matching an instalment against half of it would miss by half.

     AND NARROWED TO THE FOUR FIELDS A MATCH IS MADE FROM. `spareCharges`
     returns eight columns because the series detector needs the account and the
     category; `PaymentMatch` spreads the charge it chose, and that spread ends
     up in a server component's payload. Copying the four keeps the wire shape
     from growing by whatever a future column adds to that read. */
  const byTransaction = new Map<number, PaymentCharge>();
  for (const c of charges) {
    const seen = byTransaction.get(c.id);
    if (seen) { seen.amount += c.amount; continue; }
    byTransaction.set(c.id, {
      id: c.id, date: c.date, amount: c.amount, currency: c.currency,
    });
  }
  const spare = [...byTransaction.values()];

  /* A CHARGE IS OFFERED TO AT MOST ONE INSTALMENT. Two instalments within the
     tolerances — three days and under one per cent apart, which a top-up beside
     its month's payment can be — would otherwise both be offered the same
     charge, and accepting both would claim one payment twice. Nothing downstream
     refuses that: there is no unique index on `transaction_id` and
     `markInstalmentPaid` does not look. Taken in due order, so the earlier
     instalment gets first claim on the earlier money. */
  const taken = new Set<number>();
  return unlinked.map((i) => {
    const match = matchInstalmentPayment(
      { paidOn: i.paidOn, paidAmount: i.paidAmount ?? 0, currency: i.currency },
      spare.filter((c) => !taken.has(c.id)),
    );
    if (match && !match.ambiguous) taken.add(match.id);
    /* SIX FIELDS NAMED RATHER THAN `...i`, because `i` is now the whole stored
       row where it used to be the six columns the query selected. This answer
       is serialised into a server component's payload, so a spread would ship
       `userId`, `indexLagMonths` and whatever the table grows next to the
       browser — and grow the payload again the day a column is added. */
    return {
      id: i.id, kind: i.kind, dueOn: i.dueOn, paidOn: i.paidOn,
      paidAmount: i.paidAmount ?? 0, currency: i.currency, match,
    };
  });
}

export async function instalmentProposals(
  scope: Scope, propertyId: number,
): Promise<InstalmentProposal[]> {
  await owned(scope, propertyId);
  const dismissed = await dismissedKeys(scope, propertyId);

  // The same read `unlinkedInstalmentPayments` takes, capped: a rhythm is a
  // property of a run, so the detector wants a wide window, and
  // `SERIES_PROPOSAL_SCAN` above says why the number is not the cost scan's.
  const rows = await scope.store.reports.spareCharges(SERIES_PROPOSAL_SCAN);

  /* GROUPED BY TRANSACTION, NOT BY ALLOCATION. A rhythm is a property of the
     payment that left the account — splitting one instalment into two halves for
     bookkeeping does not make it two instalments, and feeding both to the
     detector would invent a fortnightly cycle out of a monthly one. Costs are
     proposed per allocation because a cost IS a part of an invoice; a series is
     not. */
  const byTransaction = new Map<number, ChargeRow>();
  for (const r of rows) {
    const seen = byTransaction.get(r.id);
    if (seen) { seen.amount += r.amount; continue; }
    byTransaction.set(r.id, {
      id: r.id, date: r.date, amount: r.amount, currency: r.currency,
      description: r.description ?? "", counterparty: r.counterparty,
      categoryId: r.categoryId, accountId: r.accountId,
    });
  }

  return detectInstalmentSeries([...byTransaction.values()])
    .filter((p) => !dismissed.has(p.key));
}

/**
 * Take a detected run as an instalment plan. Returns the ids written.
 *
 * WHAT IS WRITTEN IS HISTORY, NOT A FORECAST. Each detected charge becomes one
 * instalment, already paid, pointing at the transaction it came from. The plan
 * then claims those charges, which is what takes them out of ordinary spending.
 * Projecting the REMAINING instalments forward is deliberately not done here —
 * the detector knows how many have been paid and nothing whatsoever about how
 * many are left, and inventing a tail would put obligations on a screen that no
 * contract says exist. `addInstalmentSeries` is how a reader adds the rest.
 *
 * `indexCode` IS LEFT NULL EVEN ON A SERIES THAT PLAINLY MOVES. The amounts prove
 * indexation happened; they do not say which index, and naming the wrong one is
 * worse than naming none. The measured rate goes in the note, where it is
 * evidence rather than a claim.
 */
export async function acceptInstalmentSeries(
  scope: Scope, propertyId: number, key: string, kind: InstalmentKind,
): Promise<number[]> {
  const property = await owned(scope, propertyId);
  const proposal = (await instalmentProposals(scope, propertyId)).find((p) => p.key === key);
  // Re-derived, never trusted from the client — the same reason `acceptCostProposal`
  // refuses a key it did not just offer.
  if (!proposal) throw new Error("That series is no longer being proposed.");
  if (!INSTALMENT_KINDS.includes(kind)) throw new Error(`"${kind}" is not an instalment kind.`);

  const note = proposal.indexed
    ? `Detected from ${proposal.charges.length} payments to ${proposal.name}. `
      + `Measured at about ${proposal.impliedRatePct}% ${proposal.every} — check against the contract.`
    : `Detected from ${proposal.charges.length} payments to ${proposal.name}.`;

  for (const c of proposal.charges) await refuseWorkExpense(scope, c.id);

  // One insert: a half-written plan reports an outstanding total that looks
  // real. `addInstalments` is plural precisely so that is the only shape.
  return (await scope.store.properties.addInstalments(
    proposal.charges.map((c) => ({
      propertyId,
      kind,
      dueOn: c.date,
      baseAmount: c.amount,
      currency: property.currency,
      indexCode: null,
      paidOn: c.date,
      paidAmount: c.amount,
      transactionId: c.id,
      note,
    })),
  )).map((r) => r.id);
}

/* ---------------------------------------------------------------------------
   Writing a valuation, and choosing whether to believe it.
--------------------------------------------------------------------------- */

export type ValuationInput = {
  propertyId: number;
  value: number;
  low?: number | null;
  high?: number | null;
  currency?: string;
  /** The date the estimate describes. Defaults to today. */
  asOf?: string;
  method: string;
  source?: string | null;
  url?: string | null;
  confidence?: string | null;
  basis?: string | null;
};

/**
 * Record an estimate. Never replaces an earlier one — they accumulate.
 *
 * A valuation is a claim with a date on it, and three claims that disagree are
 * more informative than the last one to be written. This is also what lets the
 * model see how a property's estimates have moved, which is context no single
 * figure carries.
 */
export async function recordValuation(scope: Scope, v: ValuationInput): Promise<number> {
  if (!Number.isFinite(v.value) || v.value <= 0) throw new Error("A valuation needs a positive figure.");
  if (!(v.method in VALUATION_METHODS)) throw new Error(`Unknown valuation method: ${v.method}`);
  /* A range that excludes its own central estimate is not a range. Cheap to
     check, and it catches a model that filled the fields independently. */
  if (v.low != null && v.value < v.low) throw new Error("The estimate is below its own low.");
  if (v.high != null && v.value > v.high) throw new Error("The estimate is above its own high.");

  /* `useForNetWorth: false` IS NO LONGER PASSED, AND THAT IS THE PORT REFUSING
     IT RATHER THAN THIS FORGETTING. `src/domain/property.ts` § NewPropertyValuation
     leaves the field off: recording an estimate and believing it are two
     actions, `carryAt` is the second, and the schema default is `false` in both
     dialects. The explicit `false` said the same thing in a place where a later
     edit could have said something else. */
  const row = await scope.store.properties.addValuation({
    propertyId: v.propertyId,
    value: v.value,
    low: v.low ?? null,
    high: v.high ?? null,
    currency: v.currency ?? "EUR",
    asOf: v.asOf ?? today(),
    method: v.method,
    source: v.source ?? null,
    url: v.url ?? null,
    confidence: v.confidence ?? null,
    basis: v.basis ?? null,
  });
  return row.id;
}

/**
 * Choose which estimate a property is carried at, or go back to cost.
 *
 * NOT NAMED `useValuationForNetWorth`, which is what it was called until a server
 * action called it and oxlint reported it as a React Hook invoked outside a
 * component. The rule is right: in a React codebase a `useX` function that is not
 * a hook is a trap, and the linter cannot tell them apart by anything but the
 * name.
 *
 * THE FIRST OF TWO GATES. A `model` or `index` estimate is refused here, and
 * `listProperties` refuses it again on read — because this one can be bypassed
 * by anything that writes the row directly, and the failure it prevents is a
 * generated number quietly becoming somebody's net worth.
 *
 * At most one per property, so marking a new one unmarks the rest. Pass null to
 * return to cost.
 */
export async function carryAtValuation(
  scope: Scope, propertyId: number, valuationId: number | null,
): Promise<void> {
  if (valuationId !== null) {
    /* ASKED FOR BY ID RATHER THAN FOUND IN A LIST, and it has to be checked
       against the property as well as against the reader. `findValuation` is
       user-scoped, so a valuation belonging to somebody else is reported
       absent; the `propertyId` test is what stops one of the reader's OWN
       valuations being attached to a different one of their properties, which
       the previous shape got by filtering the list it was about to loop. */
    const target = await scope.store.properties.findValuation(valuationId);
    if (!target || target.propertyId !== propertyId) {
      throw new Error("No such valuation for this property.");
    }
    if (!isAdmissible(target.method)) {
      throw new Error(
        `A ${VALUATION_METHODS[target.method as ValuationMethod]?.label ?? target.method} `
        + "cannot be used as an asset value. It is an estimate, not evidence — it is shown "
        + "on the property with its source, and the property stays at cost.",
      );
    }
  }

  /* ONE STATEMENT WHERE THIS WAS A LOOP OF THEM, and the loop was a real hazard
     rather than merely slow. "At most one marked per property" is an invariant
     ACROSS rows, and the loop held it by reading them all, comparing, and
     writing the ones that differed — so between the write that marks the new
     one and the write that unmarks the old one the property is carried at two
     figures, and `listProperties` takes the FIRST marked row it finds. A crash
     or a lost connection in that window leaves net worth reading an estimate
     nobody chose, with nothing on screen saying so. `carryAt` sets the flag
     from a comparison against `valuationId`, so the invariant is the
     statement's. */
  await scope.store.properties.carryAt(propertyId, valuationId);
}

/**
 * Remove a valuation.
 *
 * BEYOND WHAT THE TICKET ASKED, and for a reason this feature has already learned
 * twice: loan events were recordable and invisible, which made a mistyped
 * overpayment permanent. A valuation is worse, because a wrong one can be the
 * figure a property contributes to net worth. Estimates accumulate on purpose —
 * the disagreement is the information — but a typo is not a disagreement.
 *
 * If the removed one was the chosen figure, the property falls back to cost by
 * itself: `listProperties` looks for a marked row and finds none.
 */
export async function deleteValuation(scope: Scope, id: number): Promise<void> {
  const row = await scope.store.properties.findValuation(id);
  if (!row) throw new Error("No such valuation.");
  await scope.store.properties.removeValuation(id);
}

/* ---------------------------------------------------------------------------
   What the local pack says about a property, if anything.
--------------------------------------------------------------------------- */

/** A cost the pack expects, priced against this purchase where it can be. */
export type SuggestedCost = {
  kind: string;
  /** The neutral name, from the core kind. */
  label: string;
  /** The local name where a pack supplies one. */
  localName?: string;
  purpose: CostPurpose;
  /** The applicable rate, once the region is known. Undefined when it varies. */
  ratePct?: number;
  /** What that rate comes to on this price. Undefined without a rate or a price. */
  amount?: number;
  /** Where the pack gives a spread instead of a rate. */
  typicalPctRange?: [number, number];
  note: string;
};

/**
 * The costs buying here normally involves, priced where possible.
 *
 * FOR PREFILLING A FORM, NOT FOR COMPUTING A TOTAL. Every figure is the pack's
 * expectation, not this reader's invoice, and nothing here is written anywhere
 * until they accept it — the completion statement is the fact and this is a
 * prompt to go and find it.
 *
 * An unknown country returns nothing. That is the correct output: a guessed
 * transfer-duty rate is worse than an empty field.
 */
export function suggestedCosts(
  countryCode: string | null, region: string | null, price?: number | null,
): SuggestedCost[] {
  const pack = getJurisdiction(countryCode).property;
  if (!pack) return [];

  const regional = region
    ? pack.regions.find((r) => r.code === region || r.name === region)
    : undefined;

  /* ACQUISITION AND FINANCING ONLY. This list prefills the form a reader opens
     while recording a PURCHASE, and a pack now also carries recurring charges —
     Grundsteuer, IPTU — so that detection can recognise them in a bank export.
     Offering an annual tax as a suggested purchase cost would invite it into
     `atCost`, where it would inflate the cost base a little more every year.
     The header above says this list is for prefilling a form; this is what that
     means once a pack knows about more than buying. */
  /* Nor loan interest: a financing cost, but a monthly one, which a purchase form
     would put into the cost base the same way. */
  return pack.costs.filter((c) => purposeOf(c.kind) !== "running" && !c.recurring).map((c) => {
    const ratePct = c.byRegion ? regional?.transferTaxPct : c.ratePct;
    const core = costKind(c.kind);
    return {
      kind: c.kind,
      /* The pack names it; the core says what it IS. A pack that referenced a
         kind the core does not know would otherwise show a blank line. */
      label: core?.label ?? c.kind,
      localName: c.localName,
      purpose: purposeOf(c.kind),
      ratePct,
      amount: ratePct != null && price ? round((price * ratePct) / 100) : undefined,
      typicalPctRange: c.typicalPctRange,
      note: c.note,
    };
  });
}

/**
 * The cost kinds to offer for a property, local names applied.
 *
 * ALWAYS RETURNS THE FULL NEUTRAL LIST, whether or not a pack exists — that is
 * the difference between silence about figures and an empty form. A pack only
 * changes what the lines are called.
 */
export function costKindOptions(countryCode: string | null): Array<{
  key: string; label: string; purpose: CostPurpose; note: string;
}> {
  const pack = getJurisdiction(countryCode).property;
  const local = new Map((pack?.costs ?? []).map((c) => [c.kind, c.localName]));
  return COST_KINDS.map((k) => ({
    key: k.key,
    label: local.get(k.key) ?? k.label,
    purpose: k.purpose,
    note: k.note,
  }));
}

/**
 * Which cost kind a bank description looks like, if any.
 *
 * Patterns are local and live in the pack — "Grunderwerbsteuer" is a statutory
 * name, not a guess, and would match nothing outside Germany. No pack means no
 * match, which is silence working correctly rather than a gap.
 *
 * Returns undefined rather than a best guess. A misfiled cost moves money
 * between the asset and the expense side, and the reader has to be the one who
 * decides.
 */
/** The regions a country prices differently, for a picker. Empty means one rate. */
export function propertyRegions(countryCode: string | null) {
  return getJurisdiction(countryCode).property?.regions ?? [];
}

export type HoldingMilestone = {
  label: string;
  localName?: string;
  /** YYYY-MM-DD. */
  on: string;
  /** Negative once passed. */
  daysAway: number;
  reached: boolean;
  note: string;
};

/** What the holding-period section of a Property draws: a date, or why there is none. */
export type HoldingReading = {
  milestone?: HoldingMilestone;
  /** Present exactly when there is no milestone; names the condition, not the absence. */
  withheld?: string;
  /** Present on a Property outside the reader's residence, whatever the milestone. */
  treatyNotice?: string;
};


/**
 * When a holding period is reached, for a property the reader's residence has a
 * rule for.
 *
 * THE RESIDENCE DECLARES THE PERIOD, NOT THE PROPERTY'S COUNTRY (spec #43,
 * ADR-0036, GLOSSARY "Holding period"). A resident's own tax follows the
 * resident, so a flat abroad has the same date as one at home. This used to
 * read the property's own country pack, which gave a Portuguese resident the
 * German ten years on a flat in Germany: a rule that is not theirs, shown as a
 * date. The property's country pack keeps its local facts (costs, regions) and
 * nothing here.
 *
 * Derived from the CONTRACT date where the pack says so, because on an off-plan
 * purchase the contract can precede handover by years and using the wrong one
 * moves this date by that much. With no rule or no date the answer is a
 * withheld reason, never a guess.
 *
 * A Property abroad also carries a notice that two countries are involved and
 * that Khipu does not model treaties, because a treaty may give the Property's
 * country the right to tax the sale instead.
 */
export function holdingReading(p: {
  countryCode: string | null; contractDate: string | null;
  completionDate?: string | null; handoverDate?: string | null;
}, asOf: string, residence: string | null): HoldingReading {
  const home = residence?.toUpperCase() ?? null;
  const abroad = p.countryCode?.toUpperCase() ?? null;
  const treatyNotice = home && abroad && home !== abroad
    ? `${treatyNoticeFor(home, abroad)}, so the date above follows your residence; `
      + `a treaty may give ${countryNameOf(abroad)} the right to tax a sale instead.`
    : undefined;

  if (!home) {
    return { withheld: "needs your tax residence, which has not been set (Settings, Your situation)", treatyNotice };
  }
  const rule = getJurisdiction(home).property?.holdingPeriod;
  if (!rule) {
    return { withheld: `${countryNameOf(home)} has no holding period in Khipu's rules for it`, treatyNotice };
  }

  const fromDate = rule.from === "contract" ? p.contractDate
    : rule.from === "completion" ? p.completionDate
    : p.handoverDate;
  if (!fromDate) {
    return { withheld: `needs the ${rule.from} date, which has not been entered`, treatyNotice };
  }

  /* THE DATE WAS A YEAR-ADDITION AND IT WAS A DAY EARLY. `Date.UTC(y + years,
     …)` is the anniversary, and §188(2) BGB ends the period at the END of that
     day — so a contract on 28 May 2026 is still inside the ten years on 28 May
     2036 and outside from the 29th. On the more consequential of the app's two
     holding periods, and it would have been surfaced as settled.

     Shared with the crypto rule now: `lib/holding-period` is the one place the
     statute is expressed, because two implementations of a legal rule had
     already produced two different dates for one reader. */
  const on = periodPassesOn(fromDate, rule.years);
  if (!on) return { withheld: `the ${rule.from} date is not a valid date`, treatyNotice };
  const daysAway = daysUntil(on, asOf);

  return {
    milestone: {
      label: rule.label, localName: rule.localName, on, daysAway,
      reached: daysAway <= 0, note: rule.note,
    },
    treatyNotice,
  };
}

export const holdingMilestone = (
  p: Parameters<typeof holdingReading>[0], asOf: string, residence: string | null,
): HoldingMilestone | undefined => holdingReading(p, asOf, residence).milestone;

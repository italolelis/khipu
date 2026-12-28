/* ---------------------------------------------------------------------------
   LOANS AND INSTALMENTS OVER HTTP (khipu-private#255).

   EVERY HANDLER CALLS THE SAME OPERATION THE LOAN SCREENS CALL (the server actions
   in `app/property/loan-actions.ts`), so an agent and the screen cannot disagree
   about a balance or about what a write does. The work here is the mapping to the
   wire: snake_case, UPPER_SNAKE enum values, and every figure through `../figure.ts`.

   WHERE THE PATHS ARE, AND WHY. A loan is `/loans/{id}`, not under a property,
   because borrowing with no property behind it (a car loan) is a loan too; the
   property it was taken out against is the member `property_id`. An instalment is
   always a property's, so it is listed and created under `/properties/{id}`, and
   then reached by its own id, the way a cost is not (a cost id under the wrong
   property is a 404 there because the property is on the path). A loan event is
   under its loan, and an id under the wrong loan is a 404.

   A BALANCE IS DERIVED, AND SAYS SO. Nothing stores one: `outstanding`, `drawn`,
   `balance_at_fixed_end` and the schedule's totals are figures worked out from the
   terms and the events today, so they are `DERIVED`. The schedule is withheld,
   with the reason, when there is nothing to amortise (no terms, nothing drawn);
   a zero would read as "settled".

   A MEMBER THAT IS NOT THERE IS ABSENT, NEVER `null`, as everywhere else.

   THE TRANSACTION A PAYMENT POINTS AT IS THE CALLER'S. Another user's id is a
   `404`, the same answer as one that does not exist; the Operation does the
   checking, so the handler cannot forget to.
--------------------------------------------------------------------------- */
import type {
  InstalmentInput, InstalmentView, LoanInput, LoanRecord,
} from "@/services/property";
import {
  addInstalment as addInstalmentOp, addInstalmentSeries as addInstalmentSeriesOp,
  addLoanEvent as addLoanEventOp, closeLoan as closeLoanOp, createLoan as createLoanOp,
  dayCountBasis, forecastBasis,
  getLoan as getLoanOp, getLoans as getLoansOp, getLoanSchedule as getLoanScheduleOp,
  linkInstalmentPayment as linkInstalmentPaymentOp, listInstalments as listInstalmentsOp,
  removeInstalment as removeInstalmentOp, removeLoan as removeLoanOp,
  removeLoanEvent as removeLoanEventOp, setInstalmentPaid as setInstalmentPaidOp,
  updateInstalment as updateInstalmentOp, updateLoan as updateLoanOp,
} from "@/services/property";
import { money, moneyFigure } from "../figure";
import { need, type Handler } from "../handler-types";
import { memberLocation, writeCall, deleted } from "./writes";
import type { components } from "../generated/openapi";

type S = components["schemas"];

/* --------------------------------- helpers -------------------------------- */

/** `constant-principal` -> `CONSTANT_PRINCIPAL`: the wire's enum spelling. */
const up = (s: string): string => s.toUpperCase().replace(/-/g, "_");
const down = (s: string): string => s.toLowerCase().replace(/_/g, "-");

function compact<T extends Record<string, unknown>>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined)) as T;
}

/** Wire member -> domain member, for the members a body may carry. */
function pick<T>(body: object, table: Record<string, string>): T {
  const out: Record<string, unknown> = {};
  for (const [wire, domain] of Object.entries(table)) {
    if (Object.hasOwn(body, wire)) out[domain] = (body as Record<string, unknown>)[wire];
  }
  return out as T;
}

const LOAN_FIELDS = {
  property_id: "propertyId", name: "name", lender: "lender", reference: "reference",
  facility: "principal", currency: "currency", annual_rate_pct: "annualRate", method: "method", day_count: "dayCount",
  term_months: "termMonths", first_payment_on: "firstPaymentOn",
  interest_only_months: "interestOnlyMonths", fixed_until: "fixedUntil",
  commitment_rate_pct: "commitmentRate", commitment_free_until: "commitmentFreeUntil",
  monthly_fees: "monthlyFees", overpay_allowance_pct: "overpayAllowancePct", note: "note",
};

const INSTALMENT_FIELDS = {
  kind: "kind", due_on: "dueOn", base_amount: "baseAmount", currency: "currency",
  index_code: "indexCode", note: "note",
};

/** A body's loan members as the domain names them; the enums are lower-cased and hyphenated. */
function loanInput<T>(body: object): T {
  const out = pick<Record<string, unknown>>(body, LOAN_FIELDS);
  if (typeof out.method === "string") out.method = down(out.method);
  if (typeof out.dayCount === "string") out.dayCount = down(out.dayCount);
  return out as T;
}

function instalmentInput<T>(body: object): T {
  const out = pick<Record<string, unknown>>(body, INSTALMENT_FIELDS);
  if (typeof out.kind === "string") out.kind = down(out.kind);
  return out as T;
}

/* ---------------------------------- figures -------------------------------- */

const DERIVED_BALANCE = { derivedFrom: ["the loan's terms and events, recomputed today"] };

/** The same, for a figure that forecasts interest: what that forecast rests on goes with it. */
const forecast = (...basis: string[]) => ({ derivedFrom: [...DERIVED_BALANCE.derivedFrom, ...basis] });

export function loanToWire(l: LoanRecord): S["Loan"] {
  const cur = l.currency;
  return compact({
    id: l.id, property_id: l.propertyId, name: l.name, lender: l.lender, reference: l.reference,
    status: up(l.status), currency: cur,
    facility: money(l.facility, cur),
    drawn: moneyFigure(l.drawn, cur, { derivedFrom: ["disbursement events dated up to today"] }),
    assumed_drawn_on: l.assumedDrawnOn,
    outstanding: moneyFigure(l.outstanding, cur, l.termMonths && l.firstPaymentOn ? forecast(dayCountBasis(l.dayCount)) : DERIVED_BALANCE),
    // The rates and allowance below are TERMS the owner typed from the contract (inputs), not figures Khipu worked out, so they are plain numbers.
    annual_rate_pct: l.annualRate, method: up(l.method),
    day_count: l.dayCount ? up(l.dayCount) : undefined,
    term_months: l.termMonths, first_payment_on: l.firstPaymentOn,
    interest_only_months: l.interestOnlyMonths, fixed_until: l.fixedUntil,
    balance_at_fixed_end: l.balanceAtFixedEnd === undefined
      ? undefined : moneyFigure(l.balanceAtFixedEnd, cur, forecast(dayCountBasis(l.dayCount))),
    next_payment: l.nextPayment
      ? { date: l.nextPayment.date, amount: money(l.nextPayment.amount, cur) } : undefined,
    monthly_fees: l.monthlyFees === null ? undefined : money(l.monthlyFees, cur),
    commitment_rate_pct: l.commitmentRate, commitment_free_until: l.commitmentFreeUntil,
    overpay_allowance_pct: l.overpayAllowancePct, note: l.note,
    events: l.events.map((e) => eventToWire(e, cur)),
  }) as S["Loan"];
}

function eventToWire(e: LoanRecord["events"][number], currency: string): S["LoanEvent"] {
  return compact({
    id: e.id, kind: up(e.kind), date: e.date, amount: money(e.amount, currency), note: e.note,
  }) as S["LoanEvent"];
}

export function instalmentToWire(i: InstalmentView): S["Instalment"] {
  return compact({
    id: i.id, kind: up(i.kind), due_on: i.dueOn, base_amount: money(i.baseAmount, i.currency),
    index_code: i.indexCode, indexed: i.indexed, paid_on: i.paidOn,
    paid_amount: i.paidAmount === null ? undefined : money(i.paidAmount, i.currency),
    state: up(i.state), transaction_id: i.transactionId, note: i.note,
  }) as S["Instalment"];
}

/* ---------------------------------- reads ---------------------------------- */

export const getLoans: Handler<"getLoans"> = async ({ ctx, query }) => {
  const loans = await getLoansOp(need(ctx), { propertyId: query.property_id });
  return { status: 200, body: { items: loans.map(loanToWire) } };
};

export const getLoan: Handler<"getLoan"> = async ({ ctx, path }) => {
  return { status: 200, body: loanToWire(await getLoanOp(need(ctx), { id: path.id })) };
};

const NO_SCHEDULE = {
  "no-terms": "the loan has no agreed term or no first payment date, so there is nothing to count from",
  "nothing-drawn": "nothing has been drawn on this facility, so there is no instalment to quote yet",
} as const;

export const getLoanSchedule: Handler<"getLoanSchedule"> = async ({ ctx, path, query }) => {
  /* ONE READ. The loan used to be fetched beside its schedule for the currency and the day
     count, and an edit between the two named a convention the totals were not on. */
  const view = await getLoanScheduleOp(need(ctx), { id: path.id, year: query.year });
  if (view.withheld) {
    return {
      status: 200,
      body: { status: "WITHHELD", reason: NO_SCHEDULE[view.withheld], reason_code: up(view.withheld) as "NO_TERMS" },
    };
  }
  const cur = view.currency;
  const basis = forecast(...forecastBasis(view));
  const m = (n: number) => money(n, cur);
  return {
    status: 200,
    body: {
      status: "KNOWN",
      yearly: view.yearly.map((y) => ({
        year: y.year, opening: m(y.opening), interest: m(y.interest), principal: m(y.principal),
        extra: m(y.extra), fees: m(y.fees), payment: m(y.payment), closing: m(y.closing),
      })),
      months: view.months.map((r) => ({
        date: r.date, opening: m(r.opening), indexation: m(r.indexation), interest: m(r.interest),
        principal: m(r.principal), extra: m(r.extra), commitment_fee: m(r.commitmentFee),
        fees: m(r.fees), payment: m(r.payment), closing: m(r.closing),
      })),
      total_interest: moneyFigure(view.totalInterest, cur, basis),
      total_cost_of_credit: moneyFigure(view.totalCostOfCredit, cur, basis),
    },
  };
};

export const listInstalments: Handler<"listInstalments"> = async ({ ctx, path }) => {
  const out = await listInstalmentsOp(need(ctx), { propertyId: path.id });
  return { status: 200, body: { items: out.instalments.map(instalmentToWire), currency: out.currency } };
};

/* ----------------------------------- loans --------------------------------- */

export const createLoan: Handler<"createLoan"> = async ({ request, ctx, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const parsed = loanInput<LoanInput>(body);
  const input: LoanInput = { ...parsed, propertyId: parsed.propertyId ?? null };
  const out = await createLoanOp(need(ctx), { input }, w.options);
  return {
    status: 201,
    body: { ...loanToWire(out.loan), ...w.marker() },
    headers: { location: memberLocation(request, String(out.id)), ...w.headers() },
  };
};

export const updateLoan: Handler<"updateLoan"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await updateLoanOp(
    need(ctx), { id: path.id, patch: loanInput<Partial<LoanInput>>(body) }, w.options,
  );
  return { status: 200, body: { ...loanToWire(out.loan), ...w.marker() }, headers: w.headers() };
};

export const closeLoan: Handler<"closeLoan"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await closeLoanOp(need(ctx), { id: path.id }, w.options);
  return { status: 200, body: { ...loanToWire(out.loan), ...w.marker() }, headers: w.headers() };
};

export const removeLoan: Handler<"removeLoan"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await removeLoanOp(need(ctx), { id: path.id }, w.options);
  return deleted(w, path.id, out);
};

export const addLoanEvent: Handler<"addLoanEvent"> = async ({ request, ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await addLoanEventOp(need(ctx), {
    input: {
      loanId: path.id, kind: down(body.kind) as "disbursement", date: body.date, amount: body.amount,
      transactionId: body.transaction_id, note: body.note,
    },
  }, w.options);
  return {
    status: 201,
    body: {
      event: eventToWire(out.event, out.currency), loan: loanToWire(out.loan), ...w.marker(),
    },
    headers: { location: memberLocation(request, String(out.id)), ...w.headers() },
  };
};

export const removeLoanEvent: Handler<"removeLoanEvent"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await removeLoanEventOp(need(ctx), { id: path.event_id, loanId: path.id }, w.options);
  return deleted(w, path.event_id, out);
};

/* -------------------------------- instalments ------------------------------ */

export const addInstalment: Handler<"addInstalment"> = async ({ request, ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await addInstalmentOp(
    need(ctx), { input: { ...instalmentInput<InstalmentInput>(body), propertyId: path.id } }, w.options,
  );
  return {
    status: 201,
    body: { ...instalmentToWire(out.instalment), ...w.marker() },
    headers: { location: memberLocation(request, String(out.id)), ...w.headers() },
  };
};

export const addInstalmentSeries: Handler<"addInstalmentSeries"> = async ({ request, ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const { dueOn: _unused, ...rest } = { ...instalmentInput<InstalmentInput>(body) };
  void _unused;
  const out = await addInstalmentSeriesOp(need(ctx), {
    input: {
      ...rest, propertyId: path.id, count: body.count, everyMonths: body.every_months,
      firstDueOn: body.first_due_on,
    },
  }, w.options);
  /* THE COLLECTION, not a member: a series is many rows, and no one of them is
     the thing that was made. */
  const location = new URL(request.url).pathname.replace(/\/instalment-series\/?$/, "/instalments");
  return {
    status: 201,
    body: { items: out.instalments.map(instalmentToWire), ...w.marker() },
    headers: { location, ...w.headers() },
  };
};

export const updateInstalment: Handler<"updateInstalment"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await updateInstalmentOp(
    need(ctx), { id: path.id, patch: instalmentInput<Partial<InstalmentInput>>(body) }, w.options,
  );
  return { status: 200, body: { ...instalmentToWire(out.instalment), ...w.marker() }, headers: w.headers() };
};

export const removeInstalment: Handler<"removeInstalment"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await removeInstalmentOp(need(ctx), { id: path.id }, w.options);
  return deleted(w, path.id, out);
};

export const setInstalmentPaid: Handler<"setInstalmentPaid"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await setInstalmentPaidOp(
    need(ctx), { id: path.id, paidOn: body.paid_on, paidAmount: body.paid_amount }, w.options,
  );
  return { status: 200, body: { ...instalmentToWire(out.instalment), ...w.marker() }, headers: w.headers() };
};

export const clearInstalmentPaid: Handler<"clearInstalmentPaid"> = async ({ ctx, path, query, headers }) => {
  const w = writeCall({ query, headers });
  const out = await setInstalmentPaidOp(need(ctx), { id: path.id, paidOn: null, paidAmount: null }, w.options);
  return deleted(w, path.id, out);
};

export const linkInstalmentPayment: Handler<"linkInstalmentPayment"> = async ({ ctx, path, query, headers, body }) => {
  const w = writeCall({ query, headers });
  const out = await linkInstalmentPaymentOp(
    need(ctx), { id: path.id, transactionId: body.transaction_id }, w.options,
  );
  return { status: 200, body: { ...instalmentToWire(out.instalment), ...w.marker() }, headers: w.headers() };
};

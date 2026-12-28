import { addMonths } from "@/lib/holding-period";
import { money } from "@/lib/format";
import { addDays, daysBetween } from "@/lib/subscriptions/cadence";
import type { Signal } from "@/lib/signals";
import type { InstalmentView, LoanView, PropertyView } from ".";
import { costKind } from "./kinds";
import { INSTALMENT_KIND_LABEL, dayCountBasis, refinancingSoon } from "./labels";

/* ---------------------------------------------------------------------------
   Property, as findings on the overview: money already late, a fixed rate
   ending, a large instalment ahead.

   WORTH ATTENTION, NEVER WORTH MONEY. None of the three has an annual euro value
   that can be defended — a missed bill is owed once, a refinancing balance is a
   stock, an instalment is a date — so each carries a severity and no
   `annualValue`, which keeps them out of "total on the table" by construction.

   READ, NEVER RECOMPUTED. `overdueCosts`, an instalment's `state`, `fixedUntil`,
   `balanceAtFixedEnd` and the 12-month window (`refinancingSoon`) are the
   property page's own, so a finding cannot disagree with the page it links to.
   The one balance a finding quotes is the schedule's balance on the reset date,
   already derived by the property read model: there is no second amortisation.

   CURRENCY TRAVELS WITH EVERY FIGURE. A bill, an instalment or a loan is stated
   in the currency it was recorded in and never converted: a rate nobody chose
   would turn a finding into an invention. Where one property holds bills in two
   currencies they are listed side by side, never added.

   WHOLE UNITS, as the pages print them (`PropertyDetail`): a balance quoted to the
   cent here beside a rounded one there reads as two different figures.

   SILENCE IS THE DEFAULT: a sold property, a loan with no `fixedUntil`, a
   routine instalment and a loan with nothing left to refinance all say nothing.
   A loan whose date has just passed is NOT silent — the page treats the
   refinancing as still due, and a finding quieter than its own page is a bug.

   THE TWO PLACES THIS FILE IS DELIBERATELY QUIETER THAN THE PAGE, and the reason
   for each, because "a finding quieter than its page is a bug" is the rule and
   these are the exceptions that were argued rather than missed:
     - A loan whose balance on the reset date is zero or less. The page's callout
       still lists it, but there is nothing to refinance, so a deadline to compare
       offers would be a claim about money the schedule says is not owed.
     - A reset more than `RATE_RESET_GRACE_DAYS` in the past. The page keeps the
       callout for ever (`refinancingSoon` has no lower bound), but a date years
       gone is far more often one never updated after refinancing than a deadline
       missed: a gap in the data, not a gap in the finances.

   One finding per property for money already late (never one per bill, or one
   late builder fills the overview), one per loan for a rate, one per property for
   an instalment ahead. A loan with no property (a car loan) is a loan too and is
   read the same way. Findings sort by id, numerically, before returning, so two
   of equal severity never swap between requests.
--------------------------------------------------------------------------- */

export type LoanSignalInput =
  Pick<LoanView, "id" | "name" | "currency" | "fixedUntil" | "balanceAtFixedEnd" | "dayCount">;

export type InstalmentSignalInput = Pick<
  InstalmentView, "id" | "kind" | "dueOn" | "baseAmount" | "currency" | "indexed" | "indexCode" | "state"
>;

export type PropertySignalInput =
  Pick<PropertyView, "id" | "name" | "status" | "currency" | "overdueCosts"> & {
    instalments: InstalmentSignalInput[];
    loans: LoanSignalInput[];
  };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const fmt = (n: number, currency: string) => money(n, currency);
const pageOf = (propertyId: number) => `/property/${propertyId}`;

/* ------------------------------ money already late ----------------------- */

function overdueSignal(p: PropertySignalInput, asOf: string): Signal | undefined {
  /* STRICTLY BEFORE `asOf`. A bill due today is not late: the read model's
     `overdueCosts` includes `dueOn <= today` so that it does not vanish from the
     page on its due date, but "past the due date" and a critical severity are a
     claim about money that missed its day, and today has not ended. (An
     instalment's `overdue` state is already strict; the date is checked here too
     so this pure function does not depend on the clock the state was read at.) */
  const late = [
    ...p.overdueCosts.filter((c) => c.dueOn < asOf).map((c) => ({
      label: costKind(c.kind)?.label ?? c.kind, dueOn: c.dueOn, amount: c.amount,
      currency: c.currency, daysOverdue: c.daysOverdue,
    })),
    ...p.instalments.filter((i) => i.state === "overdue" && i.dueOn < asOf).map((i) => ({
      label: INSTALMENT_KIND_LABEL[i.kind], dueOn: i.dueOn, amount: i.baseAmount,
      currency: i.currency, daysOverdue: daysBetween(i.dueOn, asOf),
    })),
  ];
  if (!late.length) return undefined;

  const oldest = late.reduce((a, b) => (b.dueOn < a.dueOn ? b : a));
  const owed = new Map<string, number>();
  for (const l of late) owed.set(l.currency, (owed.get(l.currency) ?? 0) + l.amount);
  const owedText = [...owed].sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, amount]) => fmt(amount, currency)).join(" and ");

  return {
    id: `property-${p.id}-overdue`,
    domain: "property",
    title: `${p.name}: ${plural(late.length, "payment")} past the due date`,
    detail:
      `${owedText} is already late. The oldest, ${oldest.label} due ${oldest.dueOn}, is ` +
      `${plural(oldest.daysOverdue, "day")} overdue.`,
    action: "Pay it, or mark it paid or correct its date on the property.",
    href: pageOf(p.id),
    severity: "critical",
    basedOn: [
      plural(late.length, "overdue payment"),
      `oldest due ${oldest.dueOn}, ${plural(oldest.daysOverdue, "day")} overdue`,
      `owed ${owedText}`,
    ],
  };
}

/* ---------------------------- a fixed rate ending ------------------------ */

/**
 * Within this many months of the reset, the rate ending is `high`; otherwise
 * `medium`. SIX IS HALF THE WINDOW the property page already uses (twelve, in
 * `refinancingSoon`) and the line the spec draws: past the midpoint there is
 * less time left to compare offers than there was to start, so the finding
 * grows louder rather than staying a reminder.
 */
const RATE_HIGH_WITHIN_MONTHS = 6;

/**
 * A reset this many days in the past still speaks; one further back is silent.
 * NINETY, a quarter, as `INSTALMENT_LOOKAHEAD_DAYS` is: long enough that a reader
 * who was away for a season, or whose lender has not yet written, is still told
 * the rate has rolled onto the lender's variable one and the refinancing is still
 * open; short enough that a date nobody updated after refinancing does not stay
 * `high` on the overview for years. Beyond it, the date is more likely a gap in
 * the data than a deadline, and the property page, which has no such bound,
 * remains the place that shows it.
 */
const RATE_RESET_GRACE_DAYS = 90;

/** Where to send a loan with no property. NO PAGE LISTS SUCH A LOAN: the debt is
 *  counted in net worth's liabilities and nowhere is it shown by name, so that is
 *  the closest page that explains the figure. */
const OTHER_LOAN_PAGE = "/networth";

type RatePlace = { href: string; action: string };

function rateSignals(loans: LoanSignalInput[], place: RatePlace, asOf: string): Signal[] {
  const highBy = addMonths(asOf, RATE_HIGH_WITHIN_MONTHS);
  const earliest = addDays(asOf, -RATE_RESET_GRACE_DAYS);
  const out: Signal[] = [];
  for (const l of refinancingSoon(loans, asOf)) {
    const date = l.fixedUntil!;
    if (date < earliest) continue;
    const balance = l.balanceAtFixedEnd;
    /* NOTHING TO REFINANCE IS NOT A DEADLINE: a loan the schedule says is repaid
       (or never drawn) by the reset date has no balance that needs a new rate. */
    if (balance !== undefined && balance <= 0) continue;
    const ended = date < asOf;
    const days = daysBetween(asOf, date);
    out.push({
      id: `loan-${l.id}-fixed-rate`,
      domain: "property",
      title: ended
        ? `${l.name}: the fixed rate ended on ${date}`
        : `${l.name}: the fixed rate ends on ${date}`,
      detail:
        (balance !== undefined
          ? `${fmt(balance, l.currency)} ${ended ? "was" : "will be"} owed on ${date} and ` +
            `${ended ? "needed" : "needs"} a new rate. `
          : `The balance on ${date} cannot be worked out until the loan has a term and a first ` +
            "payment date. ") +
        (ended ? `That was ${plural(-days, "day")} ago.`
          : days === 0 ? "That is today." : `That is ${plural(days, "day")} away.`),
      action: place.action,
      href: place.href,
      severity: date <= highBy ? "high" : "medium",
      basedOn: [
        `fixed until ${date}`,
        ...(balance !== undefined ? [`balance on that date ${fmt(balance, l.currency)}`, dayCountBasis(l.dayCount)] : []),
      ],
    });
  }
  return out;
}

/* ------------------------- a large instalment ahead ---------------------- */

/** How far ahead an instalment is news. A quarter: time to move the cash. */
const INSTALMENT_LOOKAHEAD_DAYS = 90;

/**
 * An instalment is LARGE when it is at least this many times the median of the
 * OTHER instalments in its plan, in its currency.
 *
 * RELATIVE TO THE PLAN, NOT AN AMOUNT: a fixed euro figure is large for one buyer
 * and routine for another, and a monthly instalment the reader already budgets
 * for must never be an alert. THE MEDIAN OF THE OTHERS, because a mean is dragged
 * up by the very balloon being judged, and a median that includes it can be the
 * balloon itself in a short plan. THREE, because indexation and rounding move
 * a routine row by a few percent, so a row three times the median is
 * unmistakably a different kind of payment, while a stage payment or handover
 * balloon is typically far beyond that. A plan with no other row in the
 * currency has no routine to compare against, so nothing is large: silence,
 * not a guess.
 */
const LARGE_INSTALMENT_MULTIPLE = 3;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

function instalmentSignal(p: PropertySignalInput, asOf: string): Signal | undefined {
  const horizon = addDays(asOf, INSTALMENT_LOOKAHEAD_DAYS);
  /* NOT YET DUE: `state` of "overdue" is the money-already-late finding's, and a
     paid one is not ahead. Judged by date against `asOf` rather than by `state`
     alone so the pure function does not depend on the clock the state was read at. */
  const candidates = p.instalments
    .filter((i) => i.state !== "paid" && i.dueOn >= asOf && i.dueOn <= horizon)
    .sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.id - b.id);
  const next = candidates.find((i) => {
    const others = p.instalments.filter((o) => o.id !== i.id && o.currency === i.currency);
    return others.length > 0 && i.baseAmount >= LARGE_INSTALMENT_MULTIPLE * median(others.map((o) => o.baseAmount));
  });
  if (!next) return undefined;

  const days = daysBetween(asOf, next.dueOn);
  const label = INSTALMENT_KIND_LABEL[next.kind];
  const amount = fmt(next.baseAmount, next.currency);
  return {
    id: `instalment-${next.id}-ahead`,
    domain: "property",
    title: `${p.name}: ${label.toLowerCase()} of ${amount} due ${next.dueOn}`,
    detail:
      `${amount} falls due on ${next.dueOn}, ${days === 0 ? "today" : `in ${plural(days, "day")}`}, ` +
      "far above the instalments around it." +
      (next.indexed
        ? ` That is the contract figure${next.indexCode ? `, indexed to ${next.indexCode}` : ""}: ` +
          "it will move, and what leaves the account will differ."
        : ""),
    action: "Have the cash where it needs to be on the day; the property lists the whole plan.",
    href: pageOf(p.id),
    severity: "medium",
    basedOn: [
      `${label} ${amount} due ${next.dueOn}`,
      `${LARGE_INSTALMENT_MULTIPLE}x or more the median of the rest of the plan`,
      ...(next.indexed ? ["contract figure, indexed"] : []),
    ],
  };
}

/* --------------------------------- the whole ----------------------------- */

const PROPERTY_RATE_ACTION =
  "Compare refinancing offers before the date; the property shows the schedule.";
const OTHER_LOAN_RATE_ACTION = "Compare refinancing offers before the date.";

export function propertySignals(
  properties: PropertySignalInput[], asOf: string, otherLoans: LoanSignalInput[],
): Signal[] {
  const out: Signal[] = [];
  for (const p of properties) {
    if (p.status === "sold") continue;
    const overdue = overdueSignal(p, asOf);
    if (overdue) out.push(overdue);
    out.push(...rateSignals(p.loans, { href: pageOf(p.id), action: PROPERTY_RATE_ACTION }, asOf));
    const ahead = instalmentSignal(p, asOf);
    if (ahead) out.push(ahead);
  }
  out.push(...rateSignals(otherLoans, { href: OTHER_LOAN_PAGE, action: OTHER_LOAN_RATE_ACTION }, asOf));
  /* BY ID, NOT BY THE ORDER THE PROPERTIES WERE LISTED IN: the report's sort is
     stable over its input, so an input order that follows the database would
     make two equal-severity findings swap places between requests. NUMERIC, so
     that loan 9 precedes loan 10 as it does in `equity-signal.ts`. */
  return out.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
}

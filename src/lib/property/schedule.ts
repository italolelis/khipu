/* ---------------------------------------------------------------------------
   What a loan actually costs, month by month.

   ONE ENGINE FOR EVERY COUNTRY, because the differences between national
   mortgage products are smaller than their vocabulary suggests. Three methods
   cover almost everything a reader will meet:

     annuity            the payment is constant and the split moves.
                        Germany's Annuitätendarlehen and Brazil's Tabela Price
                        are THE SAME FORMULA under two names, which is worth
                        knowing before writing the second one.
     constant-principal the principal repaid is constant and the payment falls.
                        Brazil's SAC, the default there. Runs the balance off
                        faster and costs less interest than annuity.
     bullet             nothing is repaid until the end.
                        Germany's endfälliges Darlehen, and also the honest way
                        to model an interest-only tranche.

   Everything else that looks like a national quirk is a MODIFIER on those
   three, and each is here because a real product needs it:

     interestOnlyMonths  KfW's tilgungsfreie Anlaufzeit — up to five years of
                         interest only. It is why a KfW tranche's balance at the
                         end of its fixed period is so much higher than people
                         expect.
     disbursements       a new build is paid to the developer in stages, so the
                         loan does not exist all at once. Interest accrues only
                         on what has been drawn.
     commitmentRate      the other half of that: a fee on what has NOT been
                         drawn (Bereitstellungszinsen, typically ~3%/yr). Real,
                         deductible, and almost never modelled.
     monthlyFees         Brazil's MIP/DFI insurance and taxa de administração
                         ride inside the instalment. A schedule with only
                         principal and interest understates the payment.
     indexation          an inflation-linked balance (TR, IPCA, INCC). The
                         correction is applied to the balance BEFORE
                         amortisation, so the balance can rise while you pay.

     dayCount            how a period's interest is counted in days. Lenders differ
                         and the contract says which; see `DayCount`.

   NOTHING HERE KNOWS WHAT COUNTRY IT IS IN. No rates, no tax, no eligibility:
   this is arithmetic. (Those lived in jurisdiction packs, which left with Tax,
   ADR-0044; nothing in core supplies them now.)

   Every figure is derived. A schedule is never stored — it is a pure function
   of terms that are, and a stored balance is one that is wrong by next month.
--------------------------------------------------------------------------- */

import { addMonths } from "@/lib/holding-period";
import { MAX_LOAN_TERM_MONTHS } from "@/lib/input-bounds";

export type Method = "annuity" | "constant-principal" | "bullet";

/**
 * How the days of an interest period are counted, and what a year is taken to be.
 *
 *   thirty-360   every month is 30 days of a 360-day year, so a full month is
 *                exactly a twelfth of the annual rate.
 *   actual-360   the calendar days, over 360. About 1.4% more interest a year.
 *   actual-365   the calendar days, over 365. A 31-day month costs more than a 30.
 *
 * DECLARED PER LOAN, NEVER GUESSED FROM A COUNTRY OR A LENDER (#42). It is a clause
 * in the contract. A loan that declares none is forecast on `ASSUMED_DAY_COUNT`, and
 * the loan's own row and schedule say it was assumed.
 *
 * THESE THREE ARE NOT A CLAIM TO MATCH EVERY LENDER. #42 records one whose full
 * month came in slightly under 30/360, which none of them reproduces. The cause is not
 * known, so no factor is applied for it: one fitted to a single statement would
 * be wrong for every other loan and look like knowledge.
 */
export type DayCount = "thirty-360" | "actual-360" | "actual-365";

/** What a loan that declares no convention is forecast on. Screens and the API name it through `labels.ts`. */
export const ASSUMED_DAY_COUNT: DayCount = "thirty-360";

/** A payment the borrower has already made outside the schedule. */
export type ExtraPayment = { date: string; amount: number };

/** Money handed over on a date — a staged build draws in several of these. */
export type Disbursement = { date: string; amount: number };

export type LoanTerms = {
  /**
   * The facility. Always the AGREED limit and never, on its own, a debt: what is
   * drawn comes from `drawdowns`, interest is charged on that, and
   * `commitmentRate` on whatever is left of this.
   */
  principal: number;
  /** Nominal annual rate, as a percentage. 3.85 means 3.85%. */
  annualRate: number;
  /** Total months from `firstPaymentOn` to the final payment. */
  termMonths: number;
  /** YYYY-MM-DD. The first instalment; also when amortisation starts counting. */
  firstPaymentOn: string;
  method: Method;
  /** The contract's day-count convention. `ASSUMED_DAY_COUNT` when not declared. */
  dayCount?: DayCount;

  /**
   * Months at the start where only interest is paid.
   *
   * KfW allows one to five years. The balance does not move during it, so the
   * whole term's amortisation is compressed into what is left — and the balance
   * at the end of the fixed-rate period is correspondingly higher.
   */
  interestOnlyMonths?: number;

  /**
   * Staged drawdown, as recorded. See `drawdowns` for what an empty one means —
   * it is not the same answer for every loan, and getting it wrong invented a
   * whole principal as debt once.
   */
  disbursements?: Disbursement[];
  /**
   * Annual percentage charged on the UNDRAWN balance, after the free period.
   *
   * Germany's Bereitstellungszinsen. It is a genuine cost of a slow build and
   * it is invisible in every model that assumes the loan exists all at once.
   */
  commitmentRate?: number;
  /** No commitment fee is charged on or before this date. */
  commitmentFreeUntil?: string;

  /** Insurance and admin riding inside the instalment. Brazil's MIP/DFI + taxa. */
  monthlyFees?: number;

  /**
   * Balance correction, as a monthly factor lookup.
   *
   * Returns the multiplier for a given month, e.g. 1.0062 for +0.62%. Supplied
   * by the caller because the series is external published data with a
   * publication lag — this file must not know what INCC-M is.
   */
  indexFactor?: (month: string) => number;

  extraPayments?: ExtraPayment[];
};

export type Instalment = {
  /** YYYY-MM-DD of the payment. */
  date: string;
  /** Balance before anything is applied. */
  opening: number;
  /** Correction added to the balance before amortisation. Zero unless indexed. */
  indexation: number;
  interest: number;
  /** Contractual repayment of capital. Excludes `extra`. */
  principal: number;
  /** Anything paid on top this month, reducing the balance further. */
  extra: number;
  /** Commitment fee on undrawn funds. Not a repayment; it buys nothing. */
  commitmentFee: number;
  /** Insurance and administration. Also buys nothing. */
  fees: number;
  /** What leaves the account: interest + principal + extra + fees + commitment. */
  payment: number;
  closing: number;
};

const month = (iso: string) => iso.slice(0, 7);
const round = (n: number) => Math.round(n * 100) / 100;

/** The mean calendar year, leap days included. */
const CALENDAR_DAYS_PER_YEAR = 365.25;

const YEAR_DAYS: Record<DayCount, number> = {
  "thirty-360": 360, "actual-360": 360, "actual-365": 365,
};

const actualDays = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/**
 * The days of interest in the period ending on `due`, and in the part of it after
 * a date in it: a payout, or the end of the commitment-free period.
 *
 * THE PAYOUT DAY ITSELF IS NOT COUNTED and the due date is. One end of a period has
 * to be left out or consecutive periods count their shared day twice, and this is
 * the end that makes a payout on a due date cost nothing until the next one.
 *
 * A PAYOUT BEFORE THE PERIOD OPENED COUNTS FOR THE WHOLE PERIOD AND NO MORE. It can
 * only happen on the first row, and the schedule has no row for the months before
 * its first payment: whether the lender billed those separately is not known here.
 *
 * ON 30/360 A FULL PERIOD IS 30 DAYS BY DEFINITION, not by subtracting its dates: the
 * 31st and the last day of February both count as the 30th, so a loan due on the 28th
 * would otherwise get 32 days to the end of February and 28 after it.
 *
 * BOTH ENDS ARE READ BY THAT ONE RULE. The due date used to keep the loan's nominal day
 * instead, so a payout on 27 February, on a loan due on the 28th, was charged to a 28th
 * that every payout date was told was the 30th: one day where the rule gives three.
 *
 * THE OPENING DAY IS COMPARED AS A DATE, BEFORE ANY DAY IS COUNTED. That February rule
 * otherwise reads a payout on the 28th, for a loan due on the 28th, as two days late
 * for a period it was there for from the start.
 */
function periodDays(convention: DayCount, firstPaymentOn: string, i: number) {
  const opens = addMonths(firstPaymentOn, i - 1);
  const due = addMonths(firstPaymentOn, i);
  if (convention !== "thirty-360") {
    const full = actualDays(opens, due);
    return { full, after: (since: string) => Math.min(Math.max(actualDays(since, due), 0), full) };
  }
  const dayOf = (iso: string) => {
    const nextDay = new Date(Date.parse(iso) + 86_400_000).toISOString().slice(5, 10);
    return nextDay === "03-01" ? 30 : Math.min(Number(iso.slice(8, 10)), 30);
  };
  const months = (iso: string) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7));
  return {
    full: 30,
    after: (since: string) => since <= opens ? 30 : Math.min(Math.max(
      (months(due) - months(since)) * 30 + dayOf(due) - dayOf(since), 0), 30),
  };
}

/**
 * The constant payment of an annuity, per period.
 *
 * `p × i / (1 − (1+i)^−n)`, and the zero-rate case handled separately because
 * the formula divides by zero there — an interest-free loan from a family
 * member is a real thing and returning NaN for it is not acceptable.
 */
export function annuityPayment(principal: number, monthlyRate: number, n: number): number {
  if (n <= 0) return 0;
  if (monthlyRate === 0) return principal / n;
  return (principal * monthlyRate) / (1 - Math.pow(1 + monthlyRate, -n));
}

/**
 * Every drawdown, in date order. THE ONE PLACE THAT DECIDES WHAT "DRAWN" MEANS.
 *
 * There were three copies of this question — here, in `balanceAt` and in the
 * view that reports `drawn` — and a rule answered in three places is a rule that
 * will be answered three ways.
 *
 * WITH NOTHING RECORDED THE TERMS DECIDE, because the absence is genuinely
 * ambiguous and the two readings are far apart:
 *
 *   no `commitmentRate` — an ordinary purchase, handed over once at completion.
 *     Nobody records a tranche for it, and reading the silence as "undrawn"
 *     would report zero debt on every plainly entered mortgage in the app.
 *
 *   a `commitmentRate` — a facility whose lender is CHARGING FOR MONEY IT HAS
 *     NOT HANDED OVER. That is what Bereitstellungszinsen are, so the drawdown
 *     of such a loan cannot be assumed; nothing has been drawn.
 *
 * THE BUG THIS FIXES ran one way only. The fallback used to be unconditional, so
 * a facility signed and not yet called reported its entire principal as debt
 * from `firstPaymentOn`, plus interest on money never advanced — and that is
 * precisely the state a staged build is in when a reader first enters it, so the
 * likeliest shape produced the largest possible error.
 *
 * `interestOnlyMonths` IS DELIBERATELY NOT READ AS INTENT. A promotional tranche
 * drawn in one go at completion commonly opens with years of interest only;
 * treating that as a staged drawdown would erase a debt that is real.
 */
export function drawdowns(terms: LoanTerms): Disbursement[] {
  if (terms.disbursements?.length) {
    return [...terms.disbursements].sort((a, b) => a.date.localeCompare(b.date));
  }
  return (terms.commitmentRate ?? 0) > 0
    ? []
    : [{ date: terms.firstPaymentOn, amount: terms.principal }];
}

/**
 * How the first period came to be charged, where that is not simply the days since a
 * recorded payout. Null when it is.
 *
 *   assumed-full   no payout is recorded, so its date is not known and the period is
 *                  charged whole.
 *   capped         a payout is recorded from before the first period opened, and the
 *                  schedule charges nothing for the time before `from`.
 *
 * DECIDED HERE because both are this file's own rules, and a total resting on one has
 * to be able to say so.
 */
export type FirstPeriod = { basis: "assumed-full" } | { basis: "capped"; from: string } | null;

export function firstPeriod(terms: LoanTerms): FirstPeriod {
  if (!terms.disbursements?.length) return { basis: "assumed-full" };
  const from = addMonths(terms.firstPaymentOn, -1);
  return drawdowns(terms)[0]!.date < from ? { basis: "capped", from } : null;
}

/**
 * The whole schedule, one row per month.
 *
 * Guaranteed: the closing balance of the last row is zero for `annuity` and
 * `constant-principal`, and the sum of principal + extra equals everything ever
 * drawn. `bullet` repays the lot in the final row. A test asserts each.
 */
export function schedule(terms: LoanTerms): Instalment[] {
  const {
    annualRate, termMonths, firstPaymentOn, method,
    interestOnlyMonths = 0, monthlyFees = 0, commitmentRate = 0,
  } = terms;

  /* NO SCHEDULE FOR A TERM PAST THE BOUND. `checkLoan` refuses to store one, but a
     loan written before that existed would otherwise allocate a row per month on
     every read; truncating instead would report a plausible, wrong balance. */
  if (termMonths > MAX_LOAN_TERM_MONTHS) return [];

  const dayCount = terms.dayCount ?? ASSUMED_DAY_COUNT;
  const rate = annualRate / 100 / 12;
  /* WHAT THE ANNUITY IS QUOTED AT, which on a calendar count is not a twelfth of the
     nominal rate: act/360 charges some 365 days a year over a basis of 360. Quoting at
     `rate` falls short every month and leaves the final instalment, which repays
     whatever is left, to collect the whole difference. */
  const quoteRate = dayCount === "thirty-360" ? rate : rate * (CALENDAR_DAYS_PER_YEAR / YEAR_DAYS[dayCount]);
  const draws = drawdowns(terms);
  const facility = terms.principal;

  const extraByMonth = new Map<string, number>();
  for (const e of terms.extraPayments ?? []) {
    extraByMonth.set(month(e.date), (extraByMonth.get(month(e.date)) ?? 0) + e.amount);
  }

  const out: Instalment[] = [];
  let balance = 0;
  let drawn = 0;
  let di = 0;

  /* The annuity, quoted below in the month amortisation begins and again whenever
     the balance moves under it. */
  let payment = 0;

  for (let i = 0; i < termMonths; i++) {
    const date = addMonths(firstPaymentOn, i);
    const days = periodDays(dayCount, firstPaymentOn, i);
    let opening = balance;

    /* A DRAW IS CHARGED FOR THE DAYS IT WAS OUTSTANDING (#42). `late` is the part of
       this period's balance that was not there yet: a tranche paid out with 26 of 30
       days left adds 4/30 of itself. This used to charge the whole month, which
       overstated the first period of every tranche.

       ONLY A RECORDED DRAW HAS A DATE TO COUNT FROM. The one `drawdowns` assumes is
       dated on the first payment because nothing better is known, and counting from
       it would make the first month of every ordinary mortgage free. */
    let drewThisMonth = false;
    let late = 0;
    /* THE SAME DAYS, THE OTHER WAY ROUND. Until a tranche lands it is undrawn, so the
       days it is not charged interest for are charged commitment, where the loan has
       such a fee. Not the days inside the free period, and not money drawn beyond the
       facility, which was never the lender's to keep available. */
    let lateUndrawn = 0;
    const chargeable = terms.commitmentFreeUntil ? days.after(terms.commitmentFreeUntil) : days.full;
    while (di < draws.length && draws[di]!.date <= date) {
      const draw = draws[di]!;
      if (terms.disbursements?.length) {
        const outstanding = days.after(draw.date);
        late += draw.amount * (1 - outstanding / days.full);
        lateUndrawn += Math.min(draw.amount, Math.max(facility - drawn, 0))
          * (Math.max(chargeable - outstanding, 0) / days.full);
      }
      balance += draw.amount; drawn += draw.amount; di++;
      drewThisMonth = true;
    }
    // Anything disbursed before the first payment is already owed on day one.
    if (i === 0) opening = balance;

    /* INDEXATION FIRST. On a TR- or IPCA-linked loan the balance is corrected
       before amortisation is applied, which is how a Brazilian borrower can pay
       every month and watch the balance rise. Modelling it after amortisation
       flatters the loan. */
    const factor = terms.indexFactor?.(month(date)) ?? 1;
    const indexation = round(balance * (factor - 1));
    balance += indexation;
    // The correction on a draw is no older than the draw, so its late part grows with it.
    late *= factor;

    // This period in months of the convention's year: exactly 1 on 30/360.
    const accrual = days.full / (YEAR_DAYS[dayCount] / 12);
    const interest = round((balance - late) * rate * accrual);
    /* WHAT IS STILL UNDRAWN PAYS FOR THE CHARGEABLE DAYS ONLY, as `lateUndrawn` does. The
       period the free months end in used to be billed whole here. */
    const undrawn = Math.max(facility - drawn, 0) * (chargeable / days.full) + lateUndrawn;
    const commitmentFee = commitmentRate > 0
      ? round(((undrawn * (commitmentRate / 100)) / 12) * accrual)
      : 0;

    const amortising = i >= interestOnlyMonths;
    const left = termMonths - i;

    /* RE-QUOTE WHENEVER THE BALANCE MOVED UNDER THE PAYMENT.
       Including the month amortisation begins, which is the one that caught a
       real bug: on a staged build the payment was quoted at the start against
       whatever had been drawn by then, a later tranche arrived during the
       interest-only period, and nothing re-quoted — so the loan amortised as if
       it were the size of its first tranche and finished tens of thousands short. A
       lender re-quotes at completion for exactly this reason. */
    if (method === "annuity"
      && (i === interestOnlyMonths || (amortising && (drewThisMonth || indexation !== 0)))) {
      payment = annuityPayment(balance, quoteRate, left);
    }

    let principal = 0;
    if (amortising) {
      if (left === 1) {
        /* THE FINAL INSTALMENT REPAYS WHATEVER IS LEFT, whatever the formula
           says. Rounding each month to the cent leaves the sum a few cents off
           the balance, and a schedule closing at €0.05 is not closed — a reader
           who sees a residue on the last row has no reason to trust the rows
           above it. Real lenders adjust the last payment for the same reason. */
        principal = balance;
      } else if (method === "annuity") {
        /* AGAINST A FULL PERIOD'S INTEREST, not the interest charged. In the month a
           draw lands they differ, and the instalment is smaller by the difference.
           Taking it as principal instead closed a 360-month loan in 359. */
        principal = Math.min(round(payment - round(balance * rate * accrual)), balance);
      } else if (method === "constant-principal") {
        principal = Math.min(round(balance / left), balance);
      }
    }
    principal = Math.max(principal, 0);

    const extra = Math.min(extraByMonth.get(month(date)) ?? 0, balance - principal);
    balance = round(balance - principal - extra);

    /* Floating-point dust: a balance of €0.004 on the final row is not a debt,
       and rendering "€0" beside a schedule that has not closed is the kind of
       thing that makes a reader doubt every other figure. */
    if (Math.abs(balance) < 0.01) balance = 0;

    out.push({
      date, opening: round(opening), indexation, interest, principal: round(principal),
      extra: round(extra), commitmentFee, fees: monthlyFees,
      payment: round(interest + principal + extra + monthlyFees + commitmentFee),
      closing: balance,
    });

    /* REPAID EARLY — but only if there was anything to repay. A facility that
       has not been drawn also sits at zero with no draws pending, and breaking
       off here left it with a single row: no Bereitstellungszinsen at all where
       the free period outlasts the first instalment, which is the usual case.
       So the exit waits until there is nothing left to charge for either. */
    if (balance === 0 && di >= draws.length && (commitmentRate === 0 || drawn >= facility)) break;
  }

  return out;
}

/**
 * What is still owed on a date.
 *
 * THE NUMBER THE WHOLE SCREEN HANGS ON, because it is the balance that has to
 * be refinanced when a fixed-rate period ends — and the rate for the next
 * period is unknown. It is derived every time and never stored.
 */
export function balanceAt(terms: LoanTerms, on: string): number {
  const rows = schedule(terms);
  let last = 0;
  for (const r of rows) {
    if (r.date > on) break;
    last = r.closing;
  }
  // Before the first instalment, whatever has been drawn is already owed.
  if (!rows.length || on < rows[0]!.date) {
    return round(drawdowns(terms)
      .filter((d) => d.date <= on).reduce((s, d) => s + d.amount, 0));
  }
  return last;
}

/** Total interest over the life. The figure that makes two offers comparable. */
export function totalInterest(terms: LoanTerms): number {
  return round(schedule(terms).reduce((s, r) => s + r.interest, 0));
}

/** Everything paid that is not repayment of capital: interest, fees, commitment. */
export function totalCostOfCredit(terms: LoanTerms): number {
  return round(schedule(terms)
    .reduce((s, r) => s + r.interest + r.fees + r.commitmentFee, 0));
}

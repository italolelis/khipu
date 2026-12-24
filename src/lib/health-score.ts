import { money, pct } from "@/lib/format";
import { netSalesNote } from "@/lib/net-sales";
import { BROKER_DEBIT_LABEL, INVESTED_MORE_THAN_INCOME, investedAboveIncome } from "@/lib/selectors";
import { ownTransfersNote, type OwnTransfers } from "@/lib/own-transfers";

/* ---------------------------------------------------------------------------
   The financial health score — nine checks, 100 points, every point traceable.

   THE SCORE IS ONLY THE SUM OF ITS CHECKS. Each check asks one plain question —
   is there a month of fixed costs in the current account? does a savings
   account cover the emergency target? — scores partially rather than pass or
   fail (half the target earns half the points), and says what it found and
   what full marks would need. A reader who disagrees with the 72 can see which
   check cost what, which is the whole reason to build it this way rather than
   as a weighted index nobody can take apart.

   THREE AREAS, 30 / 35 / 35, agreed with the owner and expected to move:
     Safety net   — a month of fixed costs on hand; the emergency fund in savings
     Monthly flow — fixed and day-to-day costs as a share of income; investing
                    against the reader's own target
     Investing    — a private pension; broad ETFs; spread across asset classes;
                    investing month after month
   Goals join the third area when the reader starts using them.

   A CHECK WITHOUT ITS DATA IS LEFT OUT, NOT ZEROED. With no closed month there
   is nothing to say about a surplus, and scoring it 0 would report the app's
   ignorance as the reader's failure. The score is then out of what could be
   measured, and the page says so. An absence that IS a finding — no pension on
   record — scores 0 and is worded as an absence of records, because the app
   cannot tell an unimported pension from none.

   THE THRESHOLDS ARE DEFAULTS, named below with where they come from. Fixed at
   most half of income and day-to-day at most three tenths is the 50/30/20
   budgeting rule of thumb; the emergency months and the investing target are
   the reader's own preferences.
--------------------------------------------------------------------------- */

export type ScoreInputs = {
  /** Closed months the flow figures cover (up to twelve). Zero: none yet. */
  months: number;
  /** Totals over those months, in the base currency. */
  income: number; fixed: number; variable: number; invest: number;
  /** Of those months, how many had any investing at all. */
  investedMonths: number;
  /** What those months' share trades sold over what they bought. Not in `invest`, not income: named beside the rate. */
  netSales?: number;
  /** What moved to or from accounts Khipu does not hold across those months. Not in `income`: named beside the rate. */
  ownTransfers?: OwnTransfers;
  /** Closed months left out of the totals above because their rate is withheld for that gap. */
  ownGapMonths?: number;
  /** Balances now: current accounts, and savings accounts — never the two mixed. */
  checking: number; savings: number;
  emergencyMonths: number;
  /** The reader's target for investing, as a percentage of income. */
  targetInvestRate: number;
  pension: { held: number; contributing: boolean };
  /** Gross assets by class: Cash, Property, Pension, and the portfolio's own classes. */
  classes: Array<{ label: string; value: number }>;
  currency?: string;
};

export type AreaId = "safety" | "flow" | "investing";

export type Check = {
  id: string;
  area: AreaId;
  label: string;
  max: number;
  /** Earned, rounded to whole points. Undefined when the data is not there. */
  points?: number;
  /** Why it could not be scored. Present exactly when `points` is not. */
  withheld?: string;
  /** What the check found, in a sentence a reader can verify. */
  found: string;
  /** What full marks needs, when it falls short. */
  next?: string;
};

export type HealthScore = {
  score: number;
  /** The points that could be scored: 100 when every check had its data. */
  measurable: number;
  areas: Array<{ id: AreaId; label: string; max: number; points: number; measurable: number }>;
  checks: Check[];
};

export type Band = "strong" | "steady" | "fragile" | "at-risk";

/* ----------------------------- the thresholds ---------------------------- */

/** Months of fixed costs a current account should hold for out-of-pocket spending. */
export const BUFFER_MONTHS = 1;
/** Fixed costs at or under this share of income score full; none at `FIXED_ZERO_AT`. (50/30/20.) */
export const FIXED_FULL_AT = 0.5;
export const FIXED_ZERO_AT = 0.7;
/** Day-to-day costs at or under this share score full; none at `VARIABLE_ZERO_AT`. (50/30/20.) */
export const VARIABLE_FULL_AT = 0.3;
export const VARIABLE_ZERO_AT = 0.5;
/** ETFs at this share of the securities held is full marks: the broad core of a portfolio. */
export const ETF_FULL_SHARE = 0.4;
/** A class counts toward diversification at this share of gross assets. */
export const CLASS_COUNTS_FROM = 0.05;
/** Classes that earn full diversification marks. */
export const CLASSES_FOR_FULL = 4;
/** Months out of twelve with any investing that earn full consistency marks. */
export const INVESTED_MONTHS_FOR_FULL = 10;

/** Classes that are not securities — what the ETF share is NOT measured against. A broker debit is no class at all. */
const NOT_SECURITIES = new Set(["Cash", "Property", "Pension", BROKER_DEBIT_LABEL]);

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
/* POINTS ROUND DOWN, so full marks means the target was met. Rounded to the
   nearest, 7.6 of 8 printed as 8 / 8 beside "bring them to 30% for full
   marks" — found on real data. The epsilon is float arithmetic's: 0.7 − 0.6 is
   0.0999…, and half of 12 must still be 6. */
const earned = (max: number, share: number) => Math.floor(max * share + 1e-9);
/** Full marks at or under `full`, nothing at or over `zero`, linear between. */
const underIs = (share: number, full: number, zero: number) => clamp01((zero - share) / (zero - full));

export function healthScore(i: ScoreInputs): HealthScore {
  const c = i.currency ?? "EUR";
  const m = (n: number) => money(n, c);
  const flow = i.months > 0 && i.income > 0;
  const perMonth = (n: number) => n / Math.max(i.months, 1);
  /* A YEAR OF MONTHS ALL WITHHELD FOR THEIR OWN-NAME LEGS IS NOT A YEAR WITH NO
     CLOSED MONTH, and saying so would send the reader to wait for one. */
  const noMonth = i.months <= 0 && i.ownGapMonths
    ? "every closed month moved most of its income to or from accounts Khipu does not hold, so none can be measured"
    : "no closed month on record yet — every figure here is a whole month's";
  const checks: Check[] = [];

  /* ------------------------------- safety net ------------------------------ */

  const fixedMonthly = perMonth(i.fixed);
  if (i.months > 0 && fixedMonthly > 0) {
    const need = fixedMonthly * BUFFER_MONTHS;
    const got = clamp01(i.checking / need);
    checks.push({
      id: "buffer", area: "safety", label: "A month on hand", max: 10, points: earned(10, got),
      found: `${m(i.checking)} in current accounts against ${m(need)} of fixed costs a month`,
      next: got < 1 ? `${m(need - i.checking)} more in your current account` : undefined,
    });
  } else {
    checks.push({ id: "buffer", area: "safety", label: "A month on hand", max: 10, withheld: noMonth, found: "no fixed costs on record yet" });
  }

  const living = perMonth(i.fixed + i.variable);
  if (i.months > 0 && living > 0) {
    const need = living * i.emergencyMonths;
    const got = clamp01(i.savings / need);
    checks.push({
      id: "emergency", area: "safety", label: "Emergency fund", max: 20, points: earned(20, got),
      found: `${m(i.savings)} in savings accounts — ${(i.savings / living).toFixed(1)} of ${i.emergencyMonths} months of living costs`,
      /* AND WHERE IT MIGHT ALREADY BE. Only savings accounts count, so a fund
         kept in an account the bank sent as a current account reads as none —
         found in testing. When current accounts hold beyond their month, the
         advice says so rather than telling the reader to save money they have. */
      next: got < 1
        ? `${m(need - i.savings)} more in savings for ${i.emergencyMonths} months`
          + (i.checking - fixedMonthly * BUFFER_MONTHS > need - i.savings
            ? " — or, if a current account already holds it, mark it as Savings on the Accounts page"
            : "")
        : undefined,
    });
  } else {
    checks.push({ id: "emergency", area: "safety", label: "Emergency fund", max: 20, withheld: noMonth, found: "no living costs on record yet" });
  }

  /* ------------------------------ monthly flow ----------------------------- */

  const share = (n: number) => (flow ? n / i.income : 0);
  const flowCheck = (id: string, label: string, max: number, value: number, full: number, zero: number, what: string) => {
    if (!flow) return checks.push({ id, area: "flow", label, max, withheld: noMonth, found: `no income on record to take a share of` });
    const got = underIs(value, full, zero);
    checks.push({
      id, area: "flow", label, max, points: earned(max, got),
      found: `${what} take ${pct(value * 100, 0)} of income`,
      next: got < 1 ? `bring them to ${pct(full * 100, 0)} of income for full marks` : undefined,
    });
  };
  flowCheck("fixed-share", "Fixed costs", 12, share(i.fixed), FIXED_FULL_AT, FIXED_ZERO_AT, "fixed costs");
  flowCheck("variable-share", "Day-to-day costs", 8, share(i.variable), VARIABLE_FULL_AT, VARIABLE_ZERO_AT, "day-to-day costs");

  /* A YEAR THAT INVESTED MORE THAN CAME IN HAS NO RATE, for the reason a month has none
     (ADR-0028): 130% of income is money that was held already, not a measure of saving. */
  if (flow && investedAboveIncome(i.invest, i.income)) {
    checks.push({
      id: "invest-rate", area: "flow", label: "Investing", max: 15, withheld: INVESTED_MORE_THAN_INCOME,
      found: `${m(i.invest)} invested against ${m(i.income)} of income`
        + (i.netSales ? ` — ${netSalesNote(i.netSales, c)}` : ""),
    });
  } else if (flow) {
    const rate = share(i.invest) * 100;
    const got = clamp01(rate / i.targetInvestRate);
    checks.push({
      id: "invest-rate", area: "flow", label: "Investing", max: 15, points: earned(15, got),
      found: `${pct(rate, 1)} of income invested, against a ${pct(i.targetInvestRate, 0)} target`
        + (i.netSales ? ` — ${netSalesNote(i.netSales, c)}` : "")
        + (i.ownTransfers ? ` — ${ownTransfersNote(i.ownTransfers)}` : "")
        + (i.ownGapMonths
          ? ` ${i.ownGapMonths === 1 ? "One month is" : `${i.ownGapMonths} months are`} left out of these figures for it.`
          : ""),
      next: got < 1 ? `${m(perMonth(i.income) * (i.targetInvestRate - rate) / 100)} more a month to reach the target` : undefined,
    });
  } else {
    checks.push({ id: "invest-rate", area: "flow", label: "Investing", max: 15, withheld: noMonth, found: "no income on record to take a share of" });
  }

  /* -------------------------------- investing ------------------------------ */

  const hasPension = i.pension.held > 0 || i.pension.contributing;
  checks.push({
    id: "pension", area: "investing", label: "Private pension", max: 8, points: hasPension ? 8 : 0,
    found: hasPension
      ? [i.pension.held > 0 && `${m(i.pension.held)} held`, i.pension.contributing && "paid into in the last year"].filter(Boolean).join(", ")
      : "none on record — no pension account, and nothing filed under a pension category",
    next: hasPension ? undefined : "import a pension, or file its contributions under a pension category",
  });

  const securities = i.classes.filter((x) => !NOT_SECURITIES.has(x.label)).reduce((n, x) => n + x.value, 0);
  const etfs = i.classes.filter((x) => /ETF/.test(x.label)).reduce((n, x) => n + x.value, 0);
  const etfShare = securities > 0 ? etfs / securities : 0;
  const etfGot = clamp01(etfShare / ETF_FULL_SHARE);
  checks.push({
    id: "etfs", area: "investing", label: "Broad ETFs", max: 9, points: earned(9, etfGot),
    found: securities > 0 ? `${pct(etfShare * 100, 0)} of ${m(securities)} in securities is in ETFs` : "no securities on record",
    next: etfGot < 1 ? `ETFs at ${pct(ETF_FULL_SHARE * 100, 0)} of what you invest for full marks` : undefined,
  });

  const gross = i.classes.reduce((n, x) => n + x.value, 0);
  const counted = i.classes.filter((x) => gross > 0 && x.value / gross >= CLASS_COUNTS_FROM);
  const divGot = clamp01((counted.length - 1) / (CLASSES_FOR_FULL - 1));
  checks.push({
    id: "diversification", area: "investing", label: "Spread", max: 10, points: earned(10, divGot),
    found: counted.length
      ? `${counted.length} asset ${counted.length === 1 ? "class" : "classes"} at ${pct(CLASS_COUNTS_FROM * 100, 0)} or more: ${counted.map((x) => x.label).join(", ")}`
      : "no assets on record",
    next: divGot < 1 ? `${CLASSES_FOR_FULL} classes each at ${pct(CLASS_COUNTS_FROM * 100, 0)} of what you own for full marks` : undefined,
  });

  if (i.months > 0) {
    const need = (i.months * INVESTED_MONTHS_FOR_FULL) / 12;
    const got = clamp01(i.investedMonths / need);
    checks.push({
      id: "consistency", area: "investing", label: "Every month", max: 8, points: earned(8, got),
      found: `invested in ${i.investedMonths} of the last ${i.months} closed months`,
      next: got < 1 ? `invest in ${Math.ceil(need)} of every ${i.months} months for full marks` : undefined,
    });
  } else {
    checks.push({ id: "consistency", area: "investing", label: "Every month", max: 8, withheld: noMonth, found: "no closed month to count" });
  }

  const AREAS: Array<{ id: AreaId; label: string; max: number }> = [
    { id: "safety", label: "Safety net", max: 30 },
    { id: "flow", label: "Monthly flow", max: 35 },
    { id: "investing", label: "Investing", max: 35 },
  ];
  const areas = AREAS.map((a) => {
    const own = checks.filter((x) => x.area === a.id);
    return {
      ...a,
      points: own.reduce((n, x) => n + (x.points ?? 0), 0),
      measurable: own.filter((x) => x.points !== undefined).reduce((n, x) => n + x.max, 0),
    };
  });
  return {
    score: areas.reduce((n, a) => n + a.points, 0),
    measurable: areas.reduce((n, a) => n + a.measurable, 0),
    areas, checks,
  };
}

/**
 * A word for the score, judged on the share of what could be measured.
 *
 * KHIPU'S OWN WORDS, deliberately not the Financial Health Network's Healthy /
 * Coping / Vulnerable: those name bands of THEIR score, from their survey, and
 * borrowing them would make this read as a FinHealth Score it is not.
 */
export function band(score: number, measurable: number): Band | undefined {
  if (measurable <= 0) return undefined;
  const r = score / measurable;
  return r >= 0.8 ? "strong" : r >= 0.6 ? "steady" : r >= 0.4 ? "fragile" : "at-risk";
}

export const BAND_LABEL: Record<Band, string> = {
  strong: "Strong", steady: "Steady", fragile: "Fragile", "at-risk": "At risk",
};

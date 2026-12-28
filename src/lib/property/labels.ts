/* ---------------------------------------------------------------------------
   The words both property screens use for the same things.

   THEY HAD ALREADY DRIFTED BY THE TIME THIS FILE EXISTED, which is the whole
   argument for it: the list page said "at cost — price plus the acquisition
   costs that have been paid" and the detail page said "at cost — THE price plus
   …", from one copy-paste minutes apart. That is exactly how twenty hand-rolled
   cards ended up on different line heights.

   No imports on purpose. It is read by client components, so anything reaching
   the database must stay out of it.
--------------------------------------------------------------------------- */

import type { CostPurpose } from "./kinds";
import { ASSUMED_DAY_COUNT, type DayCount, type FirstPeriod, type Method } from "./schedule";
import type { InstalmentKind, InstalmentState } from ".";
import type { PropertyStatus } from ".";

/** building | held | sold, as a reader sees them. */
export const STATUS_LABEL: Record<PropertyStatus, string> = {
  building: "Building",
  held: "Held",
  sold: "Sold",
};

/** `outline` for the two transitional states, `secondary` for the settled one. */
export const STATUS_VARIANT: Record<PropertyStatus, "secondary" | "outline"> = {
  building: "outline",
  held: "secondary",
  sold: "outline",
};

/**
 * The one line under a property's figure saying which kind of number it is.
 *
 * Cost is a fact, checkable against the transactions that paid it. A valuation
 * is somebody's claim. The same 46px figure means two different things depending
 * on which, so it is never shown without this.
 */
export function basisNote(basis: "cost" | "valuation", methodLabel?: string): string {
  if (basis === "cost") {
    return "at cost — the price plus the acquisition costs that have been paid";
  }
  /* "a index-adjusted" was on screen for a while. Worth the three lines, because
     the note sits directly under a 46px figure and reads as the app's own voice. */
  const label = (methodLabel ?? "valuation").toLowerCase();
  const article = /^[aeiou]/.test(label) ? "an" : "a";
  return `${article} ${label} you chose to carry it at`;
}

/**
 * What a cost's purpose means, in words.
 *
 * HERE RATHER THAN IN THE DIALOG, because it drifted within one commit: the
 * dialog spelled it "Acquisition — part of what the property cost" while the
 * cost list beside it rendered the raw key, "acquisition". Two spellings of one
 * label in one change is exactly what this file exists to stop.
 */
export const PURPOSE_LABEL: Record<CostPurpose, string> = {
  acquisition: "Acquisition — part of what the property cost",
  financing: "Financing — bought the borrowing, not the asset",
  running: "Running — the cost of owning, not of buying",
};

/** The same distinction at badge length, for a dense list. */
export const PURPOSE_SHORT: Record<CostPurpose, string> = {
  acquisition: "acquisition",
  financing: "financing — not part of cost",
  running: "running — not part of cost",
};

/** What state a cost is in, and why it does or does not count. */
export const COST_STATE_LABEL: Record<"incurred" | "committed" | "undated", string> = {
  incurred: "paid",
  committed: "invoiced, unpaid",
  undated: "no date — counts toward nothing",
};

/**
 * The three repayment methods, with the names a reader may know them by.
 *
 * ONE LIST. The dialog's dropdown and the loan row's badge were two spellings of
 * the same vocabulary in the same commit, so a fourth method would have needed
 * finding in two places.
 */
export const METHOD_LABEL: Record<Method, string> = {
  annuity: "annuity",
  "constant-principal": "constant principal",
  bullet: "bullet",
};

export const METHOD_CHOICES: Array<{ value: Method; label: string }> = [
  { value: "annuity", label: "Annuity — payment stays level (Annuitätendarlehen, Tabela Price)" },
  { value: "constant-principal", label: "Constant principal — payment falls (SAC)" },
  { value: "bullet", label: "Bullet — interest only, capital at the end (endfälliges)" },
];

/** The day-count conventions, by the names a contract prints. */
export const DAY_COUNT_LABEL: Record<DayCount, string> = {
  "thirty-360": "30/360",
  "actual-360": "act/360",
  "actual-365": "act/365",
};

export const DAY_COUNT_CHOICES: Array<{ value: DayCount; label: string }> = [
  { value: "thirty-360", label: "30/360 — every month is 30 days (deutsche Zinsmethode)" },
  { value: "actual-360", label: "act/360 — calendar days over 360 (Eurozinsmethode)" },
  { value: "actual-365", label: "act/365 — calendar days over 365" },
];

/** Short enough to sit beside one figure. From the engine's own default, never retyped. */
export const DAY_COUNT_ASSUMED = `${DAY_COUNT_LABEL[ASSUMED_DAY_COUNT]} assumed`;

/** How a forecast's interest was counted. AN ASSUMPTION IS NAMED AS ONE: every figure rests on it. */
export const dayCountBasis = (dayCount: DayCount | null): string => dayCount
  ? `interest counted ${DAY_COUNT_LABEL[dayCount]}, as the loan declares`
  : `interest counted ${DAY_COUNT_LABEL[ASSUMED_DAY_COUNT]}, which is assumed because the loan declares no`
    + " day count, so the lender's own figures may differ";

/**
 * Everything a schedule's totals rest on that the reader did not enter.
 *
 * ONE LIST FOR THE SCREEN AND THE API, so neither can disclose less than the other.
 */
export function forecastBasis(plan: { dayCount: DayCount | null; firstPeriod: FirstPeriod }): string[] {
  const out = [dayCountBasis(plan.dayCount)];
  if (plan.firstPeriod?.basis === "assumed-full") {
    out.push("the first period is charged in full, because no payout date is recorded");
  } else if (plan.firstPeriod?.basis === "capped") {
    out.push(`interest before ${plan.firstPeriod.from} is not included: the first payout is more than one`
      + " period before the first payment, and whether the lender billed that time separately is not known");
  }
  return out;
}

/**
 * Which loans are close enough to fixed-rate expiry to be worth a notice.
 *
 * TWELVE MONTHS AHEAD, AND NO LOWER BOUND. Earlier than a year it is not yet a
 * decision and the notice would sit on the page for years, which is how a notice
 * stops being read. A date already passed still counts: the refinancing did not
 * stop being due because the page was opened late.
 *
 * A function rather than an inline filter so it can be tested — "appears ONLY
 * within twelve months" is half a rule, and the half that matters is the loan
 * fixed to 2035 saying nothing.
 */
export function refinancingSoon<T extends { fixedUntil: string | null }>(
  loans: T[], today: string,
): T[] {
  const cutoff = new Date(`${today}T00:00:00Z`);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() + 1);
  const limit = cutoff.toISOString().slice(0, 10);
  return loans.filter((l) => l.fixedUntil && l.fixedUntil <= limit);
}

/**
 * The four things an instalment can be, and the three states it can be in.
 *
 * EXHAUSTIVE `Record`s, not `Record<string, string>`. The loose version needs a
 * `?? kind` fallback, and that fallback is how a raw key like "top-up" reaches
 * the screen — the same leak this file was created to stop. Typed against the
 * unions, a new kind fails to compile until it is named here.
 */
export const INSTALMENT_KIND_LABEL: Record<InstalmentKind, string> = {
  deposit: "Deposit",
  instalment: "Instalment",
  "top-up": "Top-up",
  handover: "Handover balloon",
};

export const INSTALMENT_STATE: Record<
  InstalmentState, { label: string; variant: "secondary" | "outline" | "destructive" }
> = {
  paid: { label: "paid", variant: "secondary" },
  due: { label: "due", variant: "outline" },
  overdue: { label: "overdue", variant: "destructive" },
};

/**
 * How a valuation was arrived at, offered to a reader.
 *
 * THE INADMISSIBLE ONES ARE NOT IN THIS LIST, and that is the point rather than
 * an omission: a model estimate and an index adjustment are written by the app
 * itself, never chosen by hand, and offering them here would invite somebody to
 * type in a number and label it as evidence. What a reader can record by hand is
 * exactly what may become an asset value.
 */
export const VALUATION_CHOICES: Array<{ value: string; label: string; hint: string }> = [
  {
    value: "appraisal", label: "Appraisal",
    hint: "A surveyor's or valuer's report. The strongest thing you can record.",
  },
  {
    value: "sale-comparable", label: "Comparable sale",
    hint: "What something genuinely like it actually sold for.",
  },
  {
    value: "agent", label: "Agent estimate",
    hint: "What an agent says it would fetch. An opinion with an incentive attached.",
  },
  {
    value: "owner", label: "Your own estimate",
    hint: "Your read. Recorded as yours, so nobody later mistakes it for evidence.",
  },
];

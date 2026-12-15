/* ---------------------------------------------------------------------------
   User preferences: the type and its defaults, and nothing else.

   Separate from profile.ts on purpose. Preferences are read by client
   components — every view that renders a number needs to know what counts as
   too much of it — while profile.ts talks to SQLite. Keeping them in one file
   dragged better-sqlite3 into the browser bundle, which fails at build with a
   bare "Can't resolve 'fs'" and no hint as to why.

   Nothing in this file may import the database.
--------------------------------------------------------------------------- */

import { DEFAULT_STALE_DAYS, type StaleThresholds } from "@/lib/source-freshness";

/** The model's own confidence scale, which is what the threshold is measured on. */
export type AutoRuleConfidence = "high" | "medium" | "low";
export const AUTO_RULE_CONFIDENCES: readonly AutoRuleConfidence[] = ["high", "medium", "low"];

export type RiskTolerance = "conservative" | "moderate" | "aggressive";

/**
 * What the section rail is doing, and whether the reader chose it.
 *
 * `auto` is the state of never having been asked: the frame follows the measured
 * breakpoint. The other two are the reader's own answer and hold at every width.
 */
export type RailState = "auto" | "open" | "icon";

/**
 * The date spellings on offer.
 *
 * `iso` stays the default and stays first. It is the only one of these that is
 * unambiguous to every reader on earth, it sorts as text, and it is what every
 * date in the database already is — so a reader who never opens this setting is
 * never shown a date that could be read two ways.
 */
export type DateFormat = "iso" | "dmy-slash" | "dmy-dot" | "mdy-slash" | "long";

export const DATE_FORMATS: ReadonlyArray<{ key: DateFormat; label: string; example: string }> = [
  { key: "iso", label: "Year first", example: "2026-05-11" },
  { key: "dmy-slash", label: "Day first", example: "11/05/2026" },
  { key: "dmy-dot", label: "Day first, dots", example: "11.05.2026" },
  { key: "mdy-slash", label: "Month first", example: "05/11/2026" },
  { key: "long", label: "Written out", example: "11 May 2026" },
];

export type Preferences = {
  /* --- what counts as enough, or too much --- */
  /**
   * Months of LIVING COSTS the emergency fund should cover: fixed costs and
   * day-to-day spending, not investing. It said "committed spend" while the runway
   * it is compared against was already divided by living costs (`signals.ts`
   * § cashPositionOf), so the setting named one figure and the finding used another.
   */
  emergencyMonths: number;
  /**
   * People who depend on the reader's income, a non-negative whole number. The
   * emergency fund Khipu proposes is scaled for them (`DEPENDANT_BUFFER_STEP`),
   * and the figure says so. Zero is the default and means none.
   */
  dependants: number;
  /**
   * A debt charging at or above this annual percentage is a candidate Goal, ahead of
   * investing. 7 is KHIPU'S OWN DEFAULT, NOT A PUBLISHED FIGURE: no regulator or
   * standard sets a line between ordinary and expensive debt, and a long-run equity
   * return is an estimate that differs by market and period, so none is cited. 7 is
   * chosen to sit above typical mortgage rates and below card and overdraft rates,
   * so a repayment at or above it is a certain return few investments can promise.
   * The reader may disagree, which is why it is a setting (the same stance as
   * `DEPENDANT_BUFFER_STEP`).
   */
  highInterestRate: number;
  /** Cash earning below this annual rate is flagged as idle. */
  idleCashRate: number;
  /** What idle cash is compared against — roughly a money-market rate. */
  cashBenchmarkRate: number;
  /** Savings rate the user is aiming at, as a percentage of net income. */
  targetSavingsRate: number;
  /**
   * Take-home pay per month, after tax. Zero means "work it out from the data".
   *
   * Stated rather than derived on purpose. Gross annual income is already on
   * the profile for tax reasons, but turning it into net needs the whole tax
   * code — the jurisdiction packs deliberately encode a marginal rate and not
   * a full computation, and a marginal rate cannot produce a take-home figure.
   * The number is on a payslip, so ask for it rather than approximating it and
   * presenting the approximation as fact.
   */
  netMonthlyIncome: number;

  /* --- portfolio policy --- */
  /** A single position above this share of the portfolio is flagged. */
  concentrationWarn: number;
  /**
   * A share price older than this many days is called old, news or no news.
   *
   * A DEFAULT, NOT A LAW, which is the rule for every threshold here. Nothing
   * refreshes a private company's price and nothing can, so this is the only
   * thing that will ever tell a reader theirs has aged — and a year is a
   * judgement about how often a private valuation moves, not a fact. Someone at
   * a company that reprices quarterly will want it shorter.
   */
  equityPriceAgeDays: number;
  /**
   * A Source on SYNC whose newest day is older than this many days is called stale
   * (#103). A DEFAULT, NOT A LAW, like every threshold here: a week with nothing new
   * means the Connection has stopped. Read by `lib/source-freshness.ts`, the one
   * function the Sources hero and the rail's count share, which argues the split.
   */
  syncStaleDays: number;
  /**
   * A Source read from FILES whose newest day is older than this many days is called
   * stale. Forty-five because a monthly Statement covers up to its month's last day
   * and is imported some time in the next; fourteen, the first version, called it
   * stale for half of every month. A reader who imports quarterly will want it longer.
   */
  fileStaleDays: number;
  riskTolerance: RiskTolerance;
  /** Years until the money is needed. Drives how drawdown is framed. */
  horizonYears: number;
  /**
   * The day the reader expects to stop working, `YYYY-MM-DD`, or "" for not said.
   *
   * EMPTY IS THE DEFAULT AND IT IS A REFUSAL, not a guess: there is no sensible
   * date to assume for somebody, and `horizonYears` above is an investment
   * horizon rather than a retirement, so reusing it would print a date the reader
   * never chose. Asked once here and used by the projected pot (khipu-private#65); the
   * Retirement reading lets the reader try another date without saving it.
   */
  retirementDate: string;
  /**
   * Annual return on provision NET OF INFLATION, in percent: today's money.
   * A DEFAULT, NOT A LAW — a rate of the future is a judgement, and the
   * projected pot prints it beside the figure it produced.
   */
  expectedRealReturn: number;
  /** Paid into provision each month until retirement, in today's money. Zero is "nothing more". */
  retirementMonthlyFunding: number;
  /**
   * What the reader wants to live on each month in retirement, in today's money.
   * Zero means none is set, and the shortfall then says so rather than assume one.
   */
  targetRetirementIncome: number;
  /**
   * Percent of the projected pot drawn a year, to turn a pot into an income.
   * A DEFAULT, NOT A LAW, and the one modelling choice of the shortfall.
   */
  withdrawalRate: number;

  /* --- application --- */
  /**
   * How a date is written wherever the app writes one.
   *
   * ASKED FOR RATHER THAN DERIVED FROM A LOCALE. A reader living in Germany,
   * buying in Brazil and reading an app in English has three plausible answers
   * and only they know which they want; guessing from a browser setting picks
   * one of the three and never mentions it. It is also the setting most likely
   * to be wrong in a way that changes meaning — 05.11.2025 is two different days
   * depending on where you learned to read.
   */
  dateFormat: DateFormat;
  /** Round to whole units and use compact forms (1.2k) where space is tight. */
  compactNumbers: boolean;
  /**
   * Blur every amount until hovered. For screen-sharing and screenshots —
   * the reason people otherwise keep a finance app closed in meetings.
   */
  privacyMode: boolean;
  /** Which tab opens first. The overview exists to be that answer. */
  defaultTab: string;
  /**
   * The section rail: open with labels, collapsed to icons, or neither yet.
   *
   * THREE STATES AND NOT A BOOLEAN, because "collapsed below the breakpoint" is a
   * DEFAULT rather than a rule and a boolean cannot express one. A reader who has
   * never touched the toggle and a reader who deliberately opened the rail on a
   * 1024px laptop both store "not collapsed"; the first should get icons at that
   * width and the second should get what they asked for. `auto` is the difference,
   * and it is what the toggle spends: pressing it once records a width-independent
   * choice and the default never applies again.
   *
   * A PREFERENCE RATHER THAN A COOKIE, unlike the theme, and the difference is
   * what each one has to beat. The theme has to be right before the first paint
   * of the FIRST request — a cookie is the only thing the server can read that
   * early. The rail is read in the dashboard layout, which already loads the
   * profile to render the app bar, so it costs nothing to read from there and
   * gains what a cookie cannot: it follows the account rather than the browser.
   *
   * See `FRAME` in `lib/navigation.ts` for the breakpoint `auto` obeys and the
   * measurement it came from.
   */
  sidebar: RailState;
  /** Master switch for anything that calls a model. */
  aiEnabled: boolean;
  /**
   * The least confidence at which the model may WRITE a Rule by itself rather than
   * propose one (ADR-0031). `high` is the default and the strictest the model's own
   * scale offers short of never: a Rule it writes is applied at once, to
   * uncategorised Transactions only, and stays unconfirmed until the reader acts.
   * A default, not a law: a reader who would rather confirm everything can leave it,
   * and one who trusts the model's `medium` can lower it.
   */
  autoRuleConfidence: AutoRuleConfidence;
  /**
   * Fetch a logo from each provider's OWN website.
   *
   * On by default, and worth understanding rather than just toggling. Nothing is
   * ever sent to a third-party logo service: doing that would mean handing a
   * company you have no relationship with a list of everything you subscribe
   * to, which is a fair summary of a private life. This asks example.com for
   * example.com's icon — a company you already pay every month — and caches the
   * bytes locally so it asks once.
   *
   * Turn it off if you would rather this instance made no outbound requests at
   * all. The letter marks it falls back to are designed to look deliberate.
   */
  fetchLogos: boolean;
};

export const DEFAULT_PREFERENCES: Preferences = {
  dateFormat: "iso",
  emergencyMonths: 6,
  dependants: 0,
  highInterestRate: 7,
  idleCashRate: 1.0,
  cashBenchmarkRate: 2.5,
  targetSavingsRate: 20,
  netMonthlyIncome: 0,
  concentrationWarn: 25,
  equityPriceAgeDays: 365,
  syncStaleDays: DEFAULT_STALE_DAYS.sync,
  fileStaleDays: DEFAULT_STALE_DAYS.file,
  riskTolerance: "moderate",
  horizonYears: 15,
  retirementDate: "",
  /* 3% real is a common planning assumption and nothing more: it is what long-run
     equity returns are usually quoted at after inflation, less a margin for
     fees and for the share held in bonds. It is shown beside every projection. */
  expectedRealReturn: 3,
  retirementMonthlyFunding: 0,
  targetRetirementIncome: 0,
  /* 4% is the conventional "4% rule" (US historical studies of 30-year
     retirements). It is a rule of thumb, not a forecast, and is shown beside
     every shortfall it produces. */
  withdrawalRate: 4,
  compactNumbers: false,
  privacyMode: false,
  defaultTab: "overview",
  sidebar: "auto",
  aiEnabled: true,
  autoRuleConfidence: "high",
  /* OFF, AND THE ONLY MODEL FEATURE THAT IS. See the field's own note: this one
     posts a document the reader supplied rather than figures the app imported. */
  fetchLogos: true,
};

/* ---------------------------------------------------------------------------
   The horizon the app reasons with, derived from the retirement date when one is
   saved. Asking for both let them disagree (a date ten years out beside a typed
   fifteen), and the ladder, the goal proposals and the model's brief each read a
   different one. Every reader calls `effectiveHorizon`, so none derives its own.
   Pure and DB-free, so the settings form can import it too.
--------------------------------------------------------------------------- */

export type EffectiveHorizon = { years: number; basis: "retirement-date" | "typed" };

/**
 * Whole years from `today` to `date` (both `YYYY-MM-DD`), or undefined when the
 * date is empty, malformed, today or past: no date is a refusal, not a zero.
 * A year counts when completed, but a future date under a year away is 1, because
 * a horizon of 0 would size a savings target at nothing.
 */
export function yearsUntil(date: string, today: string): number | undefined {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/;
  const d = iso.exec(date), t = iso.exec(today);
  if (!d || !t) return undefined;
  const [dy, dm, dd] = [+d[1], +d[2], +d[3]];
  const [ty, tm, td] = [+t[1], +t[2], +t[3]];
  if (dy * 10000 + dm * 100 + dd <= ty * 10000 + tm * 100 + td) return undefined;
  let years = dy - ty;
  if (dm < tm || (dm === tm && dd < td)) years -= 1;
  return Math.max(1, years);
}

/** The saved retirement date's years when there is one, else the typed horizon. */
export function effectiveHorizon(
  prefs: Pick<Preferences, "horizonYears" | "retirementDate">, today: string,
): EffectiveHorizon {
  const derived = yearsUntil(prefs.retirementDate, today);
  return derived !== undefined
    ? { years: derived, basis: "retirement-date" }
    : { years: prefs.horizonYears, basis: "typed" };
}


/** The per-Route stale thresholds a reader's preferences set, in the shape `sourceFreshness` takes. */
export const staleThresholdsOf = (p: Pick<Preferences, "syncStaleDays" | "fileStaleDays">): StaleThresholds =>
  ({ sync: p.syncStaleDays, file: p.fileStaleDays });

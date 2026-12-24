/* ---------------------------------------------------------------------------
   THE YEAR'S FACTS (#152, ADR-0042, docs/research/wrapped-proposal.md § 5–6).

   WRAPPED ADDS WINDOWING, NOT DEFINITIONS. Every figure here is one the app
   already computes, over a window it did not have before:
     - whole months come from `mergedPeriods`, so `coversSources` shadows a
       reconstructed month exactly as it does on Cashflow;
     - the cutoff's month is a PARTIAL month, the same rollup asked for rows on or
       before the Wrapped cutoff (`through`), so a partial month and a whole one
       cannot disagree about what spending or income is;
     - the savings rate is ADR-0028's, `cashflowMetrics` over one period that is the
       window's months added together, so it is withheld for exactly the reasons
       Cashflow withholds a month's (no income; invested more than came in; mostly
       moves to accounts Khipu does not hold). There is no second rate to drift.

   A STORED AGGREGATE IN THE CUTOFF'S MONTH LEAVES THAT MONTH OUT. An aggregate is
   a whole month typed off a statement; it cannot be cut at the 22nd, and the
   transactions it claims are already inside it. Counting either would be wrong in
   a way the story could not show, so the month is dropped and the intro says so,
   once (proposal § 2, decision 11).

   LIKE FOR LIKE (§ 6). Last year's rate is shown only when every Source behind
   this year's figure has a transaction on or before 1 January of last year, and
   the months that are stored aggregates are the same months in both windows.
   Otherwise it is withheld with a reason naming what broke it: a new bank must not
   read as a change in behaviour.

   THE SHAPE IS A CONTRACT (ADR-0042, consequences). `FACTS_VERSION` names it and
   is stored on every row. Adding a field is allowed; removing or renaming one is a
   new version, and `readFacts` keeps a reader for every version a row still uses.
   A later card ticket adds its section here (an optional key, so a version-1 row
   written before the card existed still reads), computes it in `computeFacts`, and
   draws it in the design folder.
--------------------------------------------------------------------------- */
import { createHash } from "node:crypto";
import type { Period } from "@/lib/schema";
import type { Scope } from "@/lib/scope";
import { mergedPeriods } from "@/db/rollup";
import { spelledDate } from "@/lib/format";
import { getBaseCurrency } from "@/lib/profile";
import { cashflowMetrics, bucketTotals, NO_INCOME_FOR_RATE } from "@/lib/selectors";
import { getAdapter, institutionLabel } from "@/lib/sources/registry";
/* --- #154 --- */
import { parentIn } from "@/lib/category-tree";
/* --- end #154 --- */
import { wrappedWindow, type WrappedCutoff } from "./cutoff";
/* --- #157 --- */
import { legacyRoute } from "@/lib/sources/spans";
import { residenceFor } from "@/lib/tax/residence";
import type { RowRoute } from "@/domain/transactions";
import type { TransactionRecord } from "@/domain/reporting";
/* --- end #157 --- */
/* --- #156 --- */
import { portfolioFacts, type PortfolioFacts } from "./portfolio";
/* --- end #156 --- */
/* --- #158 --- */
import { investedShareOf, personalityOf, spendChangeOf, type Personality } from "./personality";
/* --- end #158 --- */
/* --- #155 --- */
import { merchantFacts } from "./merchants";
import { subscriptionFacts } from "./subscriptions";
/* --- end #155 --- */

/** Which shape `facts` has. Bump it when a field is removed or renamed, never when one is added. */
export const FACTS_VERSION = 1;

/** A figure is a value or the reason there is none, never a bare null (AGENTS.md § A figure that is not there says why). */
export type Figure = { kind: "known"; value: number } | { kind: "withheld"; reason: string };

export type WrappedFacts = {
  /** The reporting currency every amount below is in, converted at each row's own date. */
  currency: string;
  window: {
    from: string;
    through: string;
    /** January up to the month before the cutoff's, as `YYYY-MM`. */
    wholeMonths: string[];
    /** The cutoff's month, or null when it was left out (see `intro.partialMonthLeftOut`). */
    partialMonth: string | null;
  };
  intro: {
    /** Transactions dated in the months the story counts. */
    transactions: number;
    /** Sources with at least one of those transactions. */
    sources: number;
    /** The one coverage caveat, when the cutoff's month had to be left out. */
    partialMonthLeftOut?: { month: string; coveredBy: string[] };
    /**
     * Transactions in the counted months left out of every amount because their
     * currency had no published rate on the day. Absent on a row wrapped before it was
     * counted; 0 when nothing was left out.
     */
    unconverted?: number;
    /**
     * True when the Actor that wrapped the year could not sync (a token without
     * `khipu.sources.write`) and there was a connected Source to sync: the story rests
     * on whatever each had delivered before. Set by the wrap, not by `computeFacts`.
     */
    syncSkipped?: boolean;
  };
  money: {
    moneyIn: number;
    /** Fixed plus variable spending: what was spent, not what was invested. */
    spent: number;
    invested: number;
    /** ADR-0028's rate, a percentage, over the window's months. */
    savingsRate: Figure;
    /** The same rate over last year's same window, or why it cannot be compared. */
    lastYearSavingsRate: Figure;
    /** Whole months where spending was larger than money in, as `YYYY-MM`. */
    monthsSpentOverIncome: string[];
    /**
     * Whole months with any row at all, as `YYYY-MM`: the months `monthsSpentOverIncome`
     * was looked for in. A whole month missing here is a gap in the data, not a month
     * within income, so a share image counts against this and not `window.wholeMonths`.
     * Absent on a row wrapped before it was recorded; the image then says nothing.
     */
    monthsWithData?: string[];
  };
  /* --- #154 --- */
  /** Where the money went (absent from a snapshot wrapped before the card existed). */
  categories?: {
    /**
     * The five top-level Categories in the spend Buckets that the most went to, largest
     * first. A Subcategory counts toward its parent. `share` is a percentage of
     * `money.spent`, so the five need not add up to 100.
     */
    top: { name: string; amount: number; share: number }[];
    /** Spending with no Category: inside `money.spent`, never ranked as one. */
    uncategorised: number;
    /** Which of `top` rose most against last year's same window, by percentage. */
    biggestChange: CategoryChange;
  };
  /** The year month by month (absent from a snapshot wrapped before the card existed). */
  months?: {
    /**
     * Spending (fixed plus variable) in each month the story counts, in order. A whole
     * month with no rows at all is not listed: that is a gap in the data, not a month in
     * which nothing was spent. The cutoff's month, when counted, is last and `partial`.
     */
    spend: { month: string; amount: number; partial: boolean }[];
    /** The biggest and quietest month, among WHOLE months only, or why none is named. */
    ranked: { kind: "known"; biggest: string; quietest: string } | { kind: "withheld"; reason: string };
  };
  /* --- end #154 --- */
  /* --- #157 --- */
  /** Where the year's payments were made. Absent when no Source in the window recorded a country. */
  travel?: TravelFacts;
  /* --- end #157 --- */
  /* --- #156 --- */
  /** The portfolio card: the year's time-weighted return, or why there is none. Absent on a row wrapped before #156. */
  portfolio?: PortfolioFacts;
  /* --- end #156 --- */
  /* --- #158 --- */
  /** The money personality: three axes and the animal, or the Egg naming what was missing (`./personality.ts`). */
  personality?: Personality;
  /* --- end #158 --- */
  /* --- #155 --- */
  /** Where the money went, by merchant. Absent when nothing was spent in the window. */
  merchant?: WrappedMerchant;
  /** The tracked subscriptions active in the window. Absent when none were. */
  subscriptions?: WrappedSubscriptions;
  /* --- end #155 --- */
};

/* --- #154 --- */
/**
 * The biggest rise among the top five against last year's same window.
 * `none-rose` is a fact about the finances (the years compare, and nothing in the top
 * five that was also bought last year cost more); `withheld` is a gap in the data
 * (the years are not like for like), and its reason is the shared like-for-like one.
 */
export type CategoryChange =
  | { kind: "known"; name: string; rise: number }
  | { kind: "none-rose" }
  | { kind: "withheld"; reason: string };
/* --- end #154 --- */

/* --- #157 --- */
export type TravelFacts = {
  /** The year's residence (ISO 3166-1 alpha-2), as `residenceFor` reads it, or null when none is known: then nothing is home or abroad. */
  home: string | null;
  /** Distinct countries with a payment, home included. `atLeast` when a Source in the window cannot record one, or did not for part of it. */
  countries: { count: number; atLeast: boolean };
  /** The currencies payments were made in, plus the reporting currency, sorted. `atLeast` as for countries. */
  currencies: { codes: string[]; atLeast: boolean };
  /** Distinct dates with a payment in each country, most first, then by code. */
  days: Array<{ country: string; days: number }>;
  /**
   * The Sources in the window whose payments may not all carry a country, by name: why
   * `countries.atLeast`. Either their adapter cannot record one, or they made a payment
   * before the first row they ever stored with one.
   */
  noCountry: string[];
  /** The same for what a foreign payment charged: why `currencies.atLeast`. */
  noOriginalAmount: string[];
};
/* --- end #157 --- */

/** The cards whose Share draws an image of its own: the four `shareable` cards of every design. */
export type ShareCard = "money" | "portfolio" | "personality" | "summary";

/**
 * What a share image may carry (proposal § 11), as paths into the facts, which
 * card's image each may go on, and whether each starts ticked. The share sheet
 * (#160) reads this list and nothing else. NEVER an amount, a merchant, an account
 * or a country name: a count is a figure about the reader, a name is where they were.
 *
 * ONE IMAGE PER CARD. A fact goes on the image of the card that tells it, and on the
 * summary's, which closes the story with all of them. The list was one image for
 * every card until the owner found a sheet with one checkbox on it: most of the year's
 * shareable figures were on cards that could not share.
 */
export const SHARE_ALLOW_LIST: ReadonlyArray<{
  fact: string;
  ticked: boolean;
  /** The cards whose image may carry it. */
  cards: readonly ShareCard[];
  /** Paths copied WITH the fact when it is ticked, never on their own: what qualifies it. */
  with?: readonly string[];
}> = [
  /* --- #157 --- */
  /* The count's "at least" rides with it: shared alone, a floor read as an exact count
     ("5 countries I paid in" when it was at least 5). A boolean names no place. */
  { fact: "travel.countries.count", ticked: false, cards: ["summary"], with: ["travel.countries.atLeast"] },
  /* --- end #157 --- */
  /* --- #160 --- */
  /* A rate is the `value` inside its Figure, so a withheld one resolves to nothing
     and is left off the image; the return is `twr` on a known portfolio only. The
     top Category is the one NAME on the list (it is on READER_NAMED too): a
     Category can say more than its owner would post, so it starts unticked. */
  { fact: "money.savingsRate.value", ticked: true, cards: ["money", "personality", "summary"] },
  { fact: "money.lastYearSavingsRate.value", ticked: true, cards: ["money", "summary"] },
  { fact: "portfolio.twr", ticked: true, cards: ["portfolio", "summary"] },
  { fact: "categories.top.0.name", ticked: false, cards: ["summary"] },
  /* --- end #160 --- */
  /* Month keys, `YYYY-MM`, and the image draws only how many of the months with data were
     not over income. Counted against `monthsWithData`, never every whole month: a month
     with no rows would otherwise be shared as a month within income. A row wrapped
     before the field existed resolves to nothing, and the item is not offered. */
  { fact: "money.monthsWithData", ticked: true, cards: ["money", "summary"], with: ["money.monthsSpentOverIncome"] },
  /* Month names, never what was spent in them. Both or neither: one ranked month alone
     reads as a superlative the other half qualified. Withheld ranks resolve to nothing. */
  { fact: "months.ranked.biggest", ticked: false, cards: ["money", "summary"], with: ["months.ranked.quietest"] },
  /* A count, never a name: the newest subscription's name is READER_NAMED. */
  { fact: "subscriptions.count", ticked: false, cards: ["summary"] },
  /* The Steady / Seasonal axis, a percentage; withheld, it is left off like a rate. */
  { fact: "personality.spendChange.value", ticked: true, cards: ["personality", "summary"] },
];
/* --- #155 --- */
export type WrappedMerchant = {
  /** The merchant paid on the most distinct days, named by the normaliser's `displayName`. */
  mostVisited: { name: string; days: number };
  /** The merchant with the largest spending over the window, in `currency`. */
  mostSpent: { kind: "known"; name: string; amount: number } | { kind: "withheld"; reason: string };
  /** Spending lines left out of the amounts because their currency had no rate on their day. */
  unconverted: number;
};

export type WrappedSubscriptions = {
  /** Tracked subscriptions whose life overlaps the window. */
  count: number;
  /** What they cost a year (`perYear`, summed), in `currency`, at the cutoff. */
  costPerYear: Figure;
  /** Counted, but with no price yet, so not in `costPerYear`. */
  unpriced: number;
  /** The one that started last, and when. */
  newest: { name: string; since: string };
};

/**
 * EVERY PATH IN THE FACTS THAT HOLDS A NAME THE READER'S OWN DATA GAVE IT: a
 * merchant as the bank printed it, a subscription as the reader named it. The
 * story's face may show them; a shared image never may (proposal § 11), so the
 * share allow-list (#160) is checked against this list, and the API harness
 * asserts no such name sits anywhere else in a snapshot.
 */
export const READER_NAMED = [
  "merchant.mostVisited.name",
  "merchant.mostSpent.name",
  "subscriptions.newest.name",
  /* --- #160 --- */
  /* A Category is named by the reader ("Therapy", a child's name), so it is theirs
     too. `*` stands for any index in a list. */
  "categories.top.*.name",
  "categories.biggestChange.name",
  /* --- end #160 --- */
] as const;
/* --- end #155 --- */

/**
 * The facts as a reader of `version` understands them. Throws for a version this Khipu
 * cannot read, and for a row that does not have its version's shape.
 *
 * A STORED ROW IS READ, NOT TRUSTED. This was a bare cast, so a row with a key missing
 * or an amount stored as text reached the cards, which print what they are given:
 * "NaN%", "undefined transactions". The check is LIGHT: the keys every card reads, and
 * each optional card section being an object when present. Each section's own reader
 * already withholds what it cannot state; this only refuses a row that is not facts.
 * A refusal is an ordinary `Error`, so the caller's answer is a server error naming
 * the path, not a story with a hole in it.
 */
export function readFacts(version: number, raw: unknown): WrappedFacts {
  if (version === 1) return checkedV1(raw);
  throw new Error(`Wrapped facts version ${version} has no reader in this Khipu.`);
}

const OPTIONAL_SECTIONS = ["categories", "months", "travel", "portfolio", "personality", "merchant", "subscriptions"] as const;

function checkedV1(raw: unknown): WrappedFacts {
  const fail = (path: string, what: string): never => {
    throw new Error(`The stored Wrapped facts are not version 1's shape: \`${path}\` ${what}.`);
  };
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const object = (v: unknown, path: string) => (isObject(v) ? v : fail(path, "is not an object"));
  const finite = (v: unknown, path: string) => { if (typeof v !== "number" || !Number.isFinite(v)) fail(path, "is not a finite number"); };
  const text = (v: unknown, path: string) => { if (typeof v !== "string") fail(path, "is not text"); };
  const figure = (v: unknown, path: string) => {
    const f = object(v, path);
    if (f.kind === "known" && typeof f.value === "number" && Number.isFinite(f.value)) return;
    if (f.kind === "withheld" && typeof f.reason === "string") return;
    fail(path, "is neither a known number nor a withheld reason");
  };

  const facts = object(raw, "facts");
  text(facts.currency, "currency");
  const window = object(facts.window, "window");
  text(window.from, "window.from");
  text(window.through, "window.through");
  if (!Array.isArray(window.wholeMonths)) fail("window.wholeMonths", "is not a list");
  if (window.partialMonth !== null) text(window.partialMonth, "window.partialMonth");
  const intro = object(facts.intro, "intro");
  finite(intro.transactions, "intro.transactions");
  finite(intro.sources, "intro.sources");
  const money = object(facts.money, "money");
  for (const k of ["moneyIn", "spent", "invested"]) finite(money[k], `money.${k}`);
  figure(money.savingsRate, "money.savingsRate");
  figure(money.lastYearSavingsRate, "money.lastYearSavingsRate");
  if (!Array.isArray(money.monthsSpentOverIncome)) fail("money.monthsSpentOverIncome", "is not a list");
  for (const k of OPTIONAL_SECTIONS) if (facts[k] !== undefined) object(facts[k], k);
  return facts as unknown as WrappedFacts;
}

/* --------------------------------- months --------------------------------- */

const pad = (n: number) => String(n).padStart(2, "0");

/** `YYYY-01` .. the month before `cutoff.month`. */
const wholeMonthsOf = (year: number, cutoff: WrappedCutoff): string[] =>
  Array.from({ length: cutoff.month - 1 }, (_, i) => `${year}-${pad(i + 1)}`);

/** The last day of the month before `month` (`YYYY-MM`), as an ISO date. */
function endOfMonthBefore(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
}

/**
 * The window's months added together, as one period, so `cashflowMetrics` can read a year as it reads a month.
 *
 * WHAT EACH MONTH COULD NOT CONVERT IS ADDED UP TOO. This once stamped the window
 * "full" and dropped every month's count, so a year missing a foreign salary read as
 * a complete year: the rate, the shares and the personality all came out of totals
 * short by lines nothing on screen mentioned.
 */
function combine(periods: Period[], currency: string): Period {
  let ownIn = 0, ownOut = 0, ownUnconverted = 0;
  const short = { income: 0, spend: 0, invest: 0 };
  for (const p of periods) {
    ownIn += p.ownTransfers?.in ?? 0;
    ownOut += p.ownTransfers?.out ?? 0;
    ownUnconverted += p.ownTransfers?.unconverted ?? 0;
    short.income += p.unconverted?.income ?? 0;
    short.spend += p.unconverted?.spend ?? 0;
    short.invest += p.unconverted?.invest ?? 0;
  }
  return {
    id: "window", label: "window", coverage: "full", derived: true,
    netIncome: periods.reduce((s, p) => s + p.netIncome, 0),
    lines: periods.flatMap((p) => p.lines),
    ...(ownIn + ownOut > 0 || ownUnconverted > 0
      ? { ownTransfers: { in: ownIn, out: ownOut, currency, ...(ownUnconverted ? { unconverted: ownUnconverted } : {}) } }
      : {}),
    ...(short.income + short.spend + short.invest > 0 ? { unconverted: short } : {}),
  } as Period;
}

/**
 * Cashflow's "no income" reason, said of the year's window. Cashflow's own says "in this
 * month", which on a year's card is false; the condition is the same one `cashflowMetrics`
 * decides, so only the words change, and Cashflow's are left alone.
 */
export const NO_INCOME_IN_YEAR =
  "no income landed between 1 January and the Wrapped cutoff, so a share of it cannot be stated (this is not a savings rate of zero)";

const unconvertedIn = (p: Period) => (p.unconverted?.income ?? 0) + (p.unconverted?.spend ?? 0) + (p.unconverted?.invest ?? 0);

/**
 * ADR-0028's rate over the window, or why there is none.
 *
 * A LINE OF INCOME OR INVESTING WITH NO RATE WITHHOLDS IT: the rate is invest ÷ income,
 * and either side short by an amount Khipu cannot know is a rate Khipu cannot state.
 * A spending line with no rate leaves it standing, because the rate does not read
 * spending; the intro names that line instead.
 */
function rateOf(period: Period): Figure {
  const touching = (period.unconverted?.income ?? 0) + (period.unconverted?.invest ?? 0);
  if (touching > 0) {
    return {
      kind: "withheld",
      reason: `${touching === 1 ? "one transaction" : `${touching} transactions`} of income or investing `
        + `${touching === 1 ? "is" : "are"} in a currency with no published rate on the day, so the rate would rest on totals short by an amount Khipu cannot know`,
    };
  }
  const m = cashflowMetrics(period);
  if (!m.savingsWithheld) return { kind: "known", value: m.savingsRate };
  return { kind: "withheld", reason: m.savingsWithheld === NO_INCOME_FOR_RATE ? NO_INCOME_IN_YEAR : m.savingsWithheld };
}

/* ------------------------------ what was read ------------------------------ */

type Counted = { transactions: number; sources: Map<string, string[]> };

/** Transactions in `[from, to]` and the Sources (by institution) that have any, with their accounts. */
async function countWindow(scope: Scope, from: string, to: string): Promise<Counted> {
  const accounts = await scope.store.reports.accountActivity();
  let transactions = 0;
  const sources = new Map<string, string[]>();
  for (const a of accounts) {
    const rows = await scope.store.reports.transactionMatches({
      view: "all", q: null, categoryId: null, accountId: a.id, from, to, direction: null, kind: null, bucket: null,
    });
    const n = rows.reduce((s, r) => s + r.transactions, 0);
    if (n === 0) continue;
    transactions += n;
    const key = a.institution ?? "";
    sources.set(key, [...(sources.get(key) ?? []), a.id]);
  }
  return { transactions, sources };
}

/* ---------------------------------- facts ---------------------------------- */

/**
 * Compute `year`'s facts under `cutoff`, and a hash of what they were computed from.
 * Reads only; the caller stores them.
 */
export async function computeFacts(
  scope: Scope, year: number, cutoff: WrappedCutoff,
): Promise<{ facts: WrappedFacts; inputsHash: string }> {
  const currency = await getBaseCurrency(scope);
  const window = wrappedWindow(year, cutoff);
  const last = wrappedWindow(year - 1, cutoff);
  const cutoffMonth = window.through.slice(0, 7);
  const lastCutoffMonth = last.through.slice(0, 7);

  /* THREE ROLLUPS: the whole history for whole months, and each year's cutoff month
     bounded at its own Wrapped cutoff. Not memoised under the shared key, because a
     bounded rollup is not the history every other page reads. */
  const [all, bounded, lastBounded] = await Promise.all([
    mergedPeriods(scope),
    mergedPeriods(scope, { through: window.through }),
    mergedPeriods(scope, { through: last.through }),
  ]);
  const byId = new Map(all.map((p) => [p.id, p]));

  const wholeMonths = wholeMonthsOf(year, cutoff);
  const whole = wholeMonths.map((m) => byId.get(m)).filter((p): p is Period => p !== undefined);
  const partial = bounded.find((p) => p.id === cutoffMonth);
  /* LEFT OUT ONLY WHEN THE AGGREGATE CLAIMS A SOURCE THAT HAS ROWS IN THE PARTIAL MONTH
     (proposal § 3): only then are those rows inside a whole month's figure that cannot be
     cut. This once left the month out for ANY stored aggregate, so one claiming nothing
     dropped December and wrote a caveat naming an empty list of Sources. */
  const claimed = partial?.covers?.length
    ? (await countWindow(scope, `${cutoffMonth}-01`, window.through)).sources
    : undefined;
  const leftOut = partial?.covers && claimed && partial.covers.some((src) => claimed.has(src))
    ? { month: cutoffMonth, coveredBy: partial.covers.map((s) => institutionLabel(s)) }
    : undefined;
  const counted = [...whole, ...(partial && !leftOut ? [partial] : [])];

  const total = combine(counted, currency);
  const t = bucketTotals(total);
  const savingsRate = rateOf(total);

  const tight = whole
    .filter((p) => { const b = bucketTotals(p); return b.fixed + b.variable > p.netIncome + 0.005; })
    .map((p) => p.id)
    .sort();

  /* What the story rests on: the rows in the months it counted. */
  const countedThrough = leftOut ? endOfMonthBefore(cutoffMonth) : window.through;
  const rows = countedThrough >= window.from
    ? await countWindow(scope, window.from, countedThrough)
    : { transactions: 0, sources: new Map<string, string[]>() };

  /* ONE LIKE-FOR-LIKE TEST FOR EVERY COMPARISON WITH LAST YEAR (the savings rate, and
     #154's biggest change): last year's counted months, or why there are none. */
  const lastYearWindow = await lastYear();
  const lastYearSavingsRate: Figure = lastYearWindow.kind === "withheld"
    ? lastYearWindow : rateOf(combine(lastYearWindow.periods, currency));
  /* --- #157 --- */
  /* ONE HOME FOR THE WHOLE STORY: the year's residence, the question `benchmarksFor`
     asks for the population line, so travel cannot call one country home while the
     money card compares the reader with another's households. */
  const home = (await residenceFor(scope, year, year)).country;
  const travelRead = countedThrough >= window.from ? await travelFacts(scope, window.from, countedThrough, currency, home) : undefined;
  const travel = travelRead?.facts;
  /* --- end #157 --- */

  /* --- #155 --- */
  /* Over the days the intro counts: a partial month left out is left out here too. */
  const merchant = await merchantFacts(scope, currency, window.from, countedThrough);
  const subscriptions = await subscriptionFacts(scope, currency, window.from, window.through);
  /* --- end #155 --- */

  async function lastYear(): Promise<{ kind: "comparable"; periods: Period[] } | { kind: "withheld"; reason: string }> {
    /* EVERY CONTRIBUTING SOURCE MUST HAVE BEEN THERE A WHOLE YEAR EARLIER. */
    const firsts = await scope.store.reports.firstTransactions([...rows.sources.values()].flat());
    const firstOf = new Map(firsts.map((f) => [f.accountId, f.date]));
    const late = [...rows.sources.entries()]
      .filter(([, ids]) => !ids.some((id) => (firstOf.get(id) ?? "9999") <= last.from))
      .map(([inst]) => institutionLabel(inst || null))
      .sort();
    if (late.length) {
      return {
        kind: "withheld",
        reason: `${late.join(", ")} ${late.length === 1 ? "has" : "have"} no transactions on or before ${spelledDate(last.from)}, `
          + "so last year cannot be compared like for like",
      };
    }
    /* THE SAME MONTHS, AND THE SAME MONTHS RECONSTRUCTED BY HAND, IN BOTH WINDOWS. */
    const lastById = new Map(all.map((p) => [p.id, p]));
    const lastWhole = wholeMonthsOf(year - 1, cutoff).map((m) => lastById.get(m));
    const lastPartial = lastBounded.find((p) => p.id === lastCutoffMonth);
    const thisAgg = wholeMonths.filter((m) => byId.get(m)?.covers !== undefined).map((m) => m.slice(5));
    const lastAgg = lastWhole.filter((p) => p?.covers !== undefined).map((p) => p!.id.slice(5));
    if (thisAgg.join() !== lastAgg.join() || (!leftOut && lastPartial?.covers !== undefined)) {
      return {
        kind: "withheld",
        reason: "a month entered by hand is in one year's window and not the other's, so the two years are not like for like",
      };
    }
    const lastCounted = [
      ...lastWhole.filter((p): p is Period => p !== undefined),
      ...(lastPartial && !leftOut ? [lastPartial] : []),
    ];
    return { kind: "comparable", periods: lastCounted };
  }

  /* --- #154 --- */
  const categoryRows: CategoryRow[] = (await scope.store.reports.categoryRows())
    .map((r) => ({ id: r.id, name: r.name, bucket: r.bucket, parentId: r.parentId }));
  const spentTotal = t.fixed + t.variable;
  const thisYear = spendByCategory(counted, categoryRows);
  const ranked = [...thisYear.totals.entries()]
    .filter(([, c]) => c.amount > 0.005)
    .sort(([, a], [, b]) => b.amount - a.amount || a.name.localeCompare(b.name))
    .slice(0, 5);
  const top = ranked
    .map(([, c]) => ({ name: c.name, amount: round2(c.amount), share: spentTotal > 0 ? round2((c.amount / spentTotal) * 100) : 0 }));
  const biggestChange = changeOf(ranked, lastYearWindow, categoryRows);
  const spentIn = (p: Period) => { const b = bucketTotals(p); return round2(b.fixed + b.variable); };
  const monthSpend = [
    ...whole.map((p) => ({ month: p.id, amount: spentIn(p), partial: false })),
    ...(partial && !leftOut ? [{ month: partial.id, amount: spentIn(partial), partial: true }] : []),
  ];
  /* --- end #154 --- */
  /* --- #156 --- */
  const portfolio = await portfolioFacts(scope, window, wholeMonths);
  /* --- end #156 --- */

  const facts: WrappedFacts = {
    currency,
    window: { ...window, wholeMonths, partialMonth: leftOut ? null : cutoffMonth },
    intro: {
      transactions: rows.transactions,
      sources: rows.sources.size,
      ...(leftOut ? { partialMonthLeftOut: leftOut } : {}),
      unconverted: unconvertedIn(total),
    },
    money: {
      moneyIn: round2(total.netIncome),
      spent: round2(t.fixed + t.variable),
      invested: round2(t.invest),
      savingsRate,
      lastYearSavingsRate,
      monthsSpentOverIncome: tight,
      monthsWithData: whole.map((p) => p.id).sort(),
    },
    /* --- #154 --- */
    categories: { top, uncategorised: round2(thisYear.uncategorised), biggestChange },
    months: { spend: monthSpend, ranked: rankMonths(monthSpend.filter((m) => !m.partial)) },
    /* --- end #154 --- */
    /* --- #157 --- */
    ...(travel ? { travel } : {}),
    /* --- end #157 --- */
    /* --- #156 --- */
    portfolio: portfolio.facts,
    /* --- end #156 --- */
    /* --- #158 --- */
    personality: personalityOf(
      savingsRate,
      spendChangeOf(whole.map((p) => { const b = bucketTotals(p); return { month: p.id, spent: b.fixed + b.variable }; })),
      investedShareOf({ moneyIn: total.netIncome, spent: t.fixed + t.variable, invested: t.invest }),
    ),
    /* --- end #158 --- */
    /* --- #155 --- */
    ...(merchant.facts ? { merchant: merchant.facts } : {}),
    ...(subscriptions.facts ? { subscriptions: subscriptions.facts } : {}),
    /* --- end #155 --- */
  };

  /* THE INPUTS, NOT THE OUTPUT: the months and counts the facts were computed from,
     the way `advice.inputs_hash` names what advice was generated over. */
  const inputsHash = createHash("sha256")
    .update(JSON.stringify({
      year, cutoff: cutoff.text, currency, counted, rows: rows.transactions,
      /* --- #154 --- */ categoryRows, /* --- end #154 --- */
      /* --- #157 --- what travel was read from, never the travel facts themselves */
      travel: travelRead?.inputs ?? null,
      /* --- end #157 --- */
      /* --- #156 --- */
      portfolio: portfolio.inputs,
      /* --- end #156 --- */
    }))
    /* --- #155 --- */
    .update(JSON.stringify({ merchantLines: merchant.lines, subscriptions: subscriptions.inputs }))
    /* --- end #155 --- */
    .digest("hex");
  return { facts, inputsHash };
}

const round2 = (n: number) => Math.round(n * 100) / 100 || 0;

/* --- #154 --- */
/* ------------------------------- categories ------------------------------- */

type CategoryRow = { id: string; name: string; bucket: string; parentId: string | null };

/**
 * Spending (fixed and variable lines) of `periods`, by top-level Category, and what
 * had no Category at all.
 *
 * THE LINES ARE THE MONTHS' OWN, the ones `money.spent` adds up, so a share can never
 * be of a total the money card does not show, and a month an aggregate shadows
 * counts its typed lines and not the transactions inside it (`coversSources`).
 *
 * A LINE WITH NO CATEGORY ID IS ONE OF TWO THINGS. A line typed off a statement whose
 * name matches no Category is still a Category the reader named, so it ranks under
 * that name. A line summed from transactions with no id is the rollup's
 * "Uncategorised": counted in the total, never ranked, because "Uncategorised" in a
 * top five is a gap in the data presented as a place the money went.
 */
function spendByCategory(periods: Period[], rows: CategoryRow[]) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const totals = new Map<string, { name: string; amount: number }>();
  let uncategorised = 0;
  for (const l of periods.flatMap((p) => p.lines)) {
    if (l.bucket !== "fixed" && l.bucket !== "variable") continue;
    if (!l.categoryId && !l.reconstructed) { uncategorised += l.amount; continue; }
    const row = l.categoryId ? byId.get(l.categoryId) : undefined;
    const top = row ? parentIn(rows, row) ?? row : undefined;
    const key = top ? `id:${top.id}` : `name:${l.category}`;
    const prev = totals.get(key) ?? { name: top?.name ?? l.category, amount: 0 };
    prev.amount += l.amount;
    totals.set(key, prev);
  }
  return { totals, uncategorised };
}

/**
 * The biggest and quietest of the WHOLE months.
 *
 * THE PARTIAL MONTH IS NEVER A CANDIDATE: 22 days of December would win "quietest"
 * nearly every year, and say something about the calendar rather than the reader. Ties
 * go to the earlier month. A year whose whole months all cost the same has no biggest
 * month to name, so it is withheld rather than naming one month as both.
 */
function rankMonths(whole: { month: string; amount: number }[]): NonNullable<WrappedFacts["months"]>["ranked"] {
  if (whole.length < 2) {
    return { kind: "withheld", reason: "fewer than two whole months were counted, so no month is named the biggest or the quietest" };
  }
  const biggest = whole.reduce((a, b) => (b.amount > a.amount ? b : a));
  const quietest = whole.reduce((a, b) => (b.amount < a.amount ? b : a));
  if (biggest.amount - quietest.amount < 0.005) {
    return { kind: "withheld", reason: "every whole month cost the same, so no month is named the biggest or the quietest" };
  }
  return { kind: "known", biggest: biggest.month, quietest: quietest.month };
}

/**
 * The top-five Category that rose most, as a percentage of last year's spending on it.
 *
 * A CATEGORY WITH NOTHING SPENT IN LAST YEAR'S WINDOW IS NOT RANKED: a rise from zero
 * has no percentage, and "infinitely more on Clothes" is not a figure. Ties go to the
 * larger Category, the one higher in the top five.
 */
function changeOf(
  ranked: [string, { name: string; amount: number }][],
  last: { kind: "comparable"; periods: Period[] } | { kind: "withheld"; reason: string },
  rows: CategoryRow[],
): CategoryChange {
  if (last.kind === "withheld") return last;
  const before = spendByCategory(last.periods, rows).totals;
  let best: { name: string; rise: number } | null = null;
  for (const [key, c] of ranked) {
    const was = before.get(key)?.amount ?? 0;
    if (was <= 0.005) continue;
    const rise = ((c.amount - was) / was) * 100;
    if (rise > 0.005 && (!best || rise > best.rise)) best = { name: c.name, rise };
  }
  return best ? { kind: "known", name: best.name, rise: round2(best.rise) } : { kind: "none-rose" };
}
/* --- end #154 --- */
/* --- #157 ----------------------------------------------------------------------
   TRAVEL (proposal § 9): where the year's payments were made, from the country a
   Source recorded on each one (#150) and the currency it was made in (#151).

   A PAYMENT is a row that is not internal and moves money out. A refund is not a
   place you paid, and an own-account move, a currency conversion between your own
   Wise balances among them, is not a payment at all.

   "AT LEAST" IS DECIDED BY WHAT EACH SOURCE'S ADAPTER DECLARES (`capabilities.
   countries`, `capabilities.originalAmounts`), for the Route its rows came by,
   never by whether its rows happen to carry a country: a Source that cannot record
   one and a reader who stayed home look the same in the table. bunq read through
   an Aggregator is not bunq's API, and records nothing. A row typed in by hand
   records neither.

   AND BY WHEN IT STARTED RECORDING. A Source that can record a country did not for
   the rows imported before the country was read (#150, never backfilled), so a
   capability alone called a bunq year exact while its spring carried no country at
   all. A declaring Source is a floor too when it made a payment in the window before
   the first row it ever stored with a country (`recordingSince`, over all history),
   or stored none. A payment without one AFTER that day is a transfer with no place,
   not a gap. The same rule holds for original amounts (#151).

   NO CARD WITHOUT EVIDENCE. When no payment in the window has a country there is
   no section at all, rather than a home year the data cannot support.
--------------------------------------------------------------------------- */

/** Whether rows of `institution` that came by `route` can carry `what`, as its adapter declares. */
function declares(institution: string | null, route: RowRoute, what: "countries" | "originalAmounts"): boolean {
  const adapter = institution ? getAdapter(institution) : undefined;
  if (!adapter) return false;
  const own: RowRoute = adapter.kind === "api" ? "api" : "statement";
  return route === own && adapter.capabilities[what] === "records";
}

const BY_HAND = "transactions you added by hand";
const PAGE = 1000;

/**
 * The year's travel facts, and what they were read from for `inputsHash`. The hash once
 * took the facts themselves, an OUTPUT: two years whose payments differed only where
 * the facts do not look (a second payment on a day already counted) hashed alike.
 */
async function travelFacts(
  scope: Scope, from: string, to: string, currency: string, home: string | null,
): Promise<{ facts: TravelFacts | undefined; inputs: unknown }> {
  const payments: TransactionRecord[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await scope.store.reports.transactionPage({
      view: "all", q: null, categoryId: null, accountId: null, from, to, direction: "out", kind: null, bucket: null,
    }, PAGE, offset);
    payments.push(...page.filter((r) => !r.isInternal && r.amount < 0));
    if (page.length < PAGE) break;
  }

  /* Which Source, by which Route, delivered the payments: the days each Route
     delivered to each paying account. Manual rows are not in `routeDays`. */
  const paying = [...new Set(payments.filter((r) => !r.isManual).map((r) => r.accountId))];
  const routes = new Map<string, { institution: string | null; route: RowRoute }>();
  /* Which Source and Route delivered each account's day, so a payment can be put to one. */
  const delivered = new Map<string, Set<string>>();
  const keyOf = (institution: string | null, route: RowRoute) => `${institution}\n${route}`;
  const routeDays = await scope.store.reports.routeDays(paying, from, to);
  for (const d of routeDays) {
    const route = d.route ?? legacyRoute(d.institution);
    routes.set(keyOf(d.institution, route), { institution: d.institution, route });
    const day = `${d.accountId}\n${d.date}`;
    delivered.set(day, (delivered.get(day) ?? new Set()).add(keyOf(d.institution, route)));
  }
  const since = await scope.store.reports.recordingSince(paying);
  /** The first day `source` stored `what` on any row, or null when it never has. */
  const firstOf = (source: string, what: "countries" | "originalAmounts"): string | null => {
    const days = since
      .filter((r) => keyOf(r.institution, r.route ?? legacyRoute(r.institution)) === source)
      .map((r) => (what === "countries" ? r.country : r.originalAmount))
      .filter((d): d is string => d !== null)
      .sort();
    return days[0] ?? null;
  };
  /** Whether `source` made a payment in the window before it ever recorded `what`. */
  const late = (source: string, what: "countries" | "originalAmounts"): boolean => {
    const first = firstOf(source, what);
    return payments.some((p) => !p.isManual && (first === null || p.date < first)
      && (delivered.get(`${p.accountId}\n${p.date}`)?.has(source) ?? false));
  };
  const missing = (what: "countries" | "originalAmounts") => [
    ...new Set([...routes.entries()]
      .filter(([key, r]) => !declares(r.institution, r.route, what) || late(key, what))
      .map(([, r]) => institutionLabel(r.institution))),
  ].sort().concat(payments.some((r) => r.isManual) ? [BY_HAND] : []);

  const dates = new Map<string, Set<string>>();
  for (const r of payments) {
    if (!r.country) continue;
    dates.set(r.country, (dates.get(r.country) ?? new Set()).add(r.date));
  }
  const inputs = {
    home, currency, routeDays, since,
    payments: payments.map((p) => [p.accountId, p.date, p.country, p.originalCurrency ?? p.currency, p.isManual]),
  };
  if (dates.size === 0) return { facts: undefined, inputs };

  const days = [...dates].map(([country, ds]) => ({ country, days: ds.size }))
    .sort((a, b) => b.days - a.days || a.country.localeCompare(b.country));
  const codes = [...new Set([currency, ...payments.map((r) => r.originalCurrency ?? r.currency)])].sort();
  const noCountry = missing("countries");
  const noOriginalAmount = missing("originalAmounts");
  return {
    facts: {
      home,
      countries: { count: days.length, atLeast: noCountry.length > 0 },
      currencies: { codes, atLeast: noOriginalAmount.length > 0 },
      days,
      noCountry,
      noOriginalAmount,
    },
    inputs,
  };
}
/* --- end #157 --- */

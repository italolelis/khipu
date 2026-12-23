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
import { getBaseCurrency } from "@/lib/profile";
import { cashflowMetrics, bucketTotals } from "@/lib/selectors";
import { institutionLabel } from "@/lib/sources/registry";
import { wrappedWindow, type WrappedCutoff } from "./cutoff";
/* --- #157 --- */
import { getAdapter } from "@/lib/sources/registry";
import { legacyRoute } from "@/lib/sources/spans";
import type { RowRoute } from "@/domain/transactions";
import type { TransactionRecord } from "@/domain/reporting";
/* --- end #157 --- */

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
  };
  /* --- #157 --- */
  /** Where the year's payments were made. Absent when no Source in the window recorded a country. */
  travel?: TravelFacts;
  /* --- end #157 --- */
};

/* --- #157 --- */
export type TravelFacts = {
  /** The reader's country of residence (ISO 3166-1 alpha-2), or null when it is not set: then nothing is home or abroad. */
  home: string | null;
  /** Distinct countries with a payment, home included. `atLeast` when a Source in the window cannot record one. */
  countries: { count: number; atLeast: boolean };
  /** The currencies payments were made in, plus the reporting currency, sorted. `atLeast` as for countries. */
  currencies: { codes: string[]; atLeast: boolean };
  /** Distinct dates with a payment in each country, most first, then by code. */
  days: Array<{ country: string; days: number }>;
  /** The Sources in the window that cannot record a country, by name: why `countries.atLeast`. */
  noCountry: string[];
  /** The Sources in the window that cannot record what a foreign payment charged: why `currencies.atLeast`. */
  noOriginalAmount: string[];
};
/* --- end #157 --- */

/**
 * What a share image may carry (proposal § 11), as paths into the facts, and
 * whether each starts ticked. The share sheet (#160) reads this list and nothing
 * else. NEVER an amount, a merchant, an account or a country name: a count is a
 * figure about the reader, a name is where they were.
 */
export const SHARE_ALLOW_LIST: ReadonlyArray<{ fact: string; ticked: boolean }> = [
  /* --- #157 --- */
  { fact: "travel.countries.count", ticked: false },
  /* --- end #157 --- */
];

/** The facts as a reader of `version` understands them. Throws for a version this Khipu cannot read. */
export function readFacts(version: number, raw: unknown): WrappedFacts {
  if (version === 1) return raw as WrappedFacts;
  throw new Error(`Wrapped facts version ${version} has no reader in this Khipu.`);
}

/* --------------------------------- months --------------------------------- */

const pad = (n: number) => String(n).padStart(2, "0");

/** `YYYY-01` .. the month before `cutoff.month`. */
const wholeMonthsOf = (year: number, cutoff: WrappedCutoff): string[] =>
  Array.from({ length: cutoff.month - 1 }, (_, i) => `${year}-${pad(i + 1)}`);

const longDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** The last day of the month before `month` (`YYYY-MM`), as an ISO date. */
function endOfMonthBefore(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
}

/** The window's months added together, as one period, so `cashflowMetrics` can read a year as it reads a month. */
function combine(periods: Period[], currency: string): Period {
  let ownIn = 0, ownOut = 0, ownUnconverted = 0;
  for (const p of periods) {
    ownIn += p.ownTransfers?.in ?? 0;
    ownOut += p.ownTransfers?.out ?? 0;
    ownUnconverted += p.ownTransfers?.unconverted ?? 0;
  }
  return {
    id: "window", label: "window", coverage: "full", derived: true,
    netIncome: periods.reduce((s, p) => s + p.netIncome, 0),
    lines: periods.flatMap((p) => p.lines),
    ...(ownIn + ownOut > 0 || ownUnconverted > 0
      ? { ownTransfers: { in: ownIn, out: ownOut, currency, ...(ownUnconverted ? { unconverted: ownUnconverted } : {}) } }
      : {}),
  } as Period;
}

function rateOf(period: Period): Figure {
  const m = cashflowMetrics(period);
  return m.savingsWithheld ? { kind: "withheld", reason: m.savingsWithheld } : { kind: "known", value: m.savingsRate };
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
  const leftOut = partial?.covers !== undefined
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

  const lastYearSavingsRate = await lastYear();
  /* --- #157 --- */
  const travel = countedThrough >= window.from ? await travelFacts(scope, window.from, countedThrough, currency) : undefined;
  /* --- end #157 --- */

  async function lastYear(): Promise<Figure> {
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
        reason: `${late.join(", ")} ${late.length === 1 ? "has" : "have"} no transactions on or before ${longDate(last.from)}, `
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
    return rateOf(combine(lastCounted, currency));
  }

  const facts: WrappedFacts = {
    currency,
    window: { ...window, wholeMonths, partialMonth: leftOut ? null : cutoffMonth },
    intro: {
      transactions: rows.transactions,
      sources: rows.sources.size,
      ...(leftOut ? { partialMonthLeftOut: leftOut } : {}),
    },
    money: {
      moneyIn: round2(total.netIncome),
      spent: round2(t.fixed + t.variable),
      invested: round2(t.invest),
      savingsRate,
      lastYearSavingsRate,
      monthsSpentOverIncome: tight,
    },
    /* --- #157 --- */
    ...(travel ? { travel } : {}),
    /* --- end #157 --- */
  };

  /* THE INPUTS, NOT THE OUTPUT: the months and counts the facts were computed from,
     the way `advice.inputs_hash` names what advice was generated over. */
  const inputsHash = createHash("sha256")
    .update(JSON.stringify({ year, cutoff: cutoff.text, currency, counted, rows: rows.transactions, travel }))
    .digest("hex");
  return { facts, inputsHash };
}

const round2 = (n: number) => Math.round(n * 100) / 100 || 0;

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

async function travelFacts(scope: Scope, from: string, to: string, currency: string): Promise<TravelFacts | undefined> {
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
  for (const d of await scope.store.reports.routeDays(paying, from, to)) {
    const route = d.route ?? legacyRoute(d.institution);
    routes.set(`${d.institution}\n${route}`, { institution: d.institution, route });
  }
  const missing = (what: "countries" | "originalAmounts") => [
    ...new Set([...routes.values()].filter((r) => !declares(r.institution, r.route, what)).map((r) => institutionLabel(r.institution))),
  ].sort().concat(payments.some((r) => r.isManual) ? [BY_HAND] : []);

  const dates = new Map<string, Set<string>>();
  for (const r of payments) {
    if (!r.country) continue;
    dates.set(r.country, (dates.get(r.country) ?? new Set()).add(r.date));
  }
  if (dates.size === 0) return undefined;

  const days = [...dates].map(([country, ds]) => ({ country, days: ds.size }))
    .sort((a, b) => b.days - a.days || a.country.localeCompare(b.country));
  const codes = [...new Set([currency, ...payments.map((r) => r.originalCurrency ?? r.currency)])].sort();
  const noCountry = missing("countries");
  const noOriginalAmount = missing("originalAmounts");
  return {
    home: (await scope.store.meta.read())?.residence ?? null,
    countries: { count: days.length, atLeast: noCountry.length > 0 },
    currencies: { codes, atLeast: noOriginalAmount.length > 0 },
    days,
    noCountry,
    noOriginalAmount,
  };
}
/* --- end #157 --- */

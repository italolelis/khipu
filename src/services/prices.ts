/* ---------------------------------------------------------------------------
   SECURITIES, BENCHMARKS AND LIVE PRICES, AS A SERVICE (khipu-private#251, ADR-0009).

   The portfolio's market-data half: which instrument resolved to which symbol,
   what the reader compares the portfolio against, and today's session. It is a
   separate Service from `portfolio.ts` because it has a separate reason to
   change (a provider, a symbol, a feed) and because the two actions it replaces
   (`app/prices/actions.ts`, the two routes under `app/internal`) never touched
   a position.

   `POST /price-refreshes` STAYS WHERE khipu-private#247 PUT IT (`services/jobs.ts`). A
   refresh is a job; this file reads and corrects what a refresh produced.

   SECURITIES ARE SHARED, A READER'S VIEW OF THEM IS NOT. The `securities` table
   has no user column and must not (one ISIN-to-ticker mapping, resolved once,
   for everybody: AGENTS.md § Price providers), so `scope.shared.securities.list()`
   returns every instrument any reader holds. Listing that on the wire would
   show one reader the other's portfolio by name. The Operations here narrow it
   to the instruments THIS reader holds or has traded, and refuse a write on any
   other as not found, which also stops a token from creating override rows for
   instruments that are not its owner's. The settings table, fed by the same
   Operation, therefore lists the reader's own instruments: identical for the
   single reader this app was built for, and correct for the second.

   LIVE PRICES ARE TWO FEEDS IN ONE ANSWER: securities and coins, asked at the
   same time and failing apart. One being down leaves the other's positions
   priced and names its own as excluded.

   THE LIVE FEED IS A SEAM. `liveFeed` is the three outbound calls and nothing
   else, exported so a test replaces them: no test of this repository reaches
   the network. Its caches moved here with the code that used them, unchanged in
   size and lifetime (see each).
--------------------------------------------------------------------------- */
import type { ClassConflict } from "@/domain/market";
import { recordDailyScore } from "@/lib/health-score-read";
import { loadFxRates } from "@/lib/money/currency";
import { costOf, storedValue } from "@/lib/portfolio";
import { parseAccountKind } from "@/lib/schema";
import { portfolioHoldings } from "@/lib/selectors";
import { availableBenchmarks, defaultBenchmark, OVERRIDE_KEY, type Benchmark } from "@/lib/prices/benchmark";
import { CRYPTO_PROVIDER } from "@/lib/prices/routing";
import { coinAnswer, seedUrl, type CoinAnswer } from "@/lib/prices/kraken-live";
import {
  holdingSecurityIds, listSecurities, readerListings, resolvedSymbols, securityKeyFor, setSymbol,
  syncPrices, syncSecurities, type SyncReport,
} from "@/lib/prices/sync";
import { PRICE_JOB_KIND, PRICE_JOB_PHASE } from "@/lib/prices/refresh-job";
import {
  buildLive, chunkSymbols, coinPairs, effectiveTotal, parseSpark, parseStockRange, positionChange, NO_COMMON_INSTANT, NO_PREVIOUS, sparkUrl, sumLive, tailLong, totalChange,
  type LiveAnswer, type LiveHolding, type LiveSecurity, type RangeChange, type SparkSeries,
} from "@/lib/prices/yahoo-live";
import { getBaseCurrency } from "@/lib/profile";
import { normaliseSecurityId } from "@/lib/security-id";
import { RANGE_KEYS, type RangeKey } from "@/lib/time-range";
import { refreshDecision, type RefreshDecision } from "@/lib/prices/freshness";
import {
  assertMay, defineOperation, OperationNotFound, OperationRefused, type Ctx, type RunReport,
} from "./operation";
import { defineJobOperation, getJob, getJobResult, JobBusy, requestPriceRefresh } from "./jobs";

export { NO_COMMON_INSTANT, NO_PREVIOUS, positionChange, RANGE_KEYS, totalChange };
export type { Benchmark, RangeChange, RangeKey, SyncReport };
/** An unknown range is the caller's mistake, not a Day; null says so. */
export const parseLiveRange = parseStockRange;

/** The feed did not answer. The route says 502 and the API says so too. */
export class PriceFeedUnavailable extends Error {}

/* -------------------------------- securities -------------------------------- */

/** The ids THIS reader's instruments are filed under: held now, or traded once. */
async function ownSecurityIds(ctx: Ctx): Promise<Set<string>> {
  const ids = await holdingSecurityIds(ctx.scope);
  for (const t of await ctx.scope.store.reports.tradedSecurities()) ids.add(normaliseSecurityId(t.id));
  return ids;
}

export type SecurityRow = {
  id: string; name: string; isin: string | null; symbol: string | null; currency: string | null;
  exchange: string | null; manualSymbol: boolean; resolveError: string | null;
  lastPrice: number | undefined; lastPriceDate: string | undefined; priceDays: number;
  /** This reader's import says one class and pricing routes on another (ADR-0041). */
  classConflict: ClassConflict | null;
};

export type SecuritiesData = {
  securities: SecurityRow[];
  /** Matched to a listing, out of how many there are: over the same set as `securities`. */
  coverage: { resolved: number; total: number };
};

/** The instrument table: symbol, last close, and any failure to resolve. */
export const getSecurities = defineOperation({
  name: "getSecurities",
  permission: "khipu.portfolio.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<SecuritiesData> => {
    const own = await ownSecurityIds(ctx);
    const rows = (await listSecurities(ctx.scope)).filter((x) => own.has(x.id)).map((x) => ({
      id: x.id, name: x.name, isin: x.isin, symbol: x.symbol, currency: x.currency,
      exchange: x.exchange, manualSymbol: x.manualSymbol, resolveError: x.resolveError,
      lastPrice: x.lastPrice, lastPriceDate: x.lastPriceDate, priceDays: x.priceDays,
      classConflict: x.classConflict,
    }));
    return {
      securities: rows,
      coverage: { resolved: rows.filter((r) => r.symbol).length, total: rows.length },
    };
  },
});

export type SymbolResult = { id: string; ok: true; message: string; manualSymbol: boolean };

/**
 * Correct (or clear) the listing an instrument is priced on. Verified at the
 * security's own provider before it is stored: `BTCEUR` is a pair at Binance
 * and nothing at Yahoo, so a correction checked against the wrong provider
 * would make a coin impossible to correct at all.
 */
export const setSecuritySymbol = defineOperation<{ id: string; symbol: string | null }, SymbolResult>({
  name: "setSecuritySymbol",
  permission: "khipu.portfolio.write",
  kind: "write",
  target: (i) => `security:${i.id}`,
  run: async (ctx, input) => {
    /* DERIVE THE SECURITIES FIRST. `security_overrides.security_id` is a foreign
       key onto `securities`, and rows there only appear during a sync — so an
       instrument imported since the last one has no row, and setting its ticker
       threw a constraint error instead of returning a message. Cheap and
       idempotent: it reads the reader's own holdings and inserts what is missing. */
    await syncSecurities(ctx.scope);
    const id = normaliseSecurityId(input.id);
    if (!(await ownSecurityIds(ctx)).has(id)) throw new OperationNotFound("No such instrument.");

    const trimmed = input.symbol?.trim() ?? "";
    const r = await setSymbol(ctx.scope, id, trimmed === "" ? null : trimmed);
    if (!r.ok) throw new OperationRefused(r.message);
    return { id, ok: true, message: r.message, manualSymbol: trimmed !== "" };
  },
});

/**
 * The whole market-data pipeline from a chosen date, with its FULL report as the
 * job's result: `npm run prices` and `prices -- from <date>`. The same single
 * flight (`PRICE_JOB_KIND`) as `requestPriceRefresh`, because two pulls against
 * a rate-limited provider only make each other slower — and a job rather than a
 * plain write, because the pull is minutes of network that must stay out of a
 * transaction. `requestPriceRefresh` summarises for the job indicator; a terminal
 * wants the unresolved names and the manual-value conflicts in full.
 */
export const requestPriceSync = defineJobOperation<{ from?: string }>({
  name: "requestPriceSync",
  permission: "khipu.portfolio.write",
  jobKind: PRICE_JOB_KIND,
  phase: PRICE_JOB_PHASE,
  workingPhase: "Fetching closes and rates…",
  precheck: async (_scope, i) => {
    if (i.from !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(i.from)) {
      throw new OperationRefused("`from` must be a date, YYYY-MM-DD.");
    }
  },
  work: async (scope, _beat, i) => {
    const r = await syncPrices(scope, { from: i.from });
    return { message: `${r.holdingsValued} positions revalued`, result: r };
  },
});

/**
 * `requestPriceSync`, awaited to its end, with the report: for a caller that is a
 * terminal and has nothing else to do while it runs. A failed job throws with the
 * reason the job recorded, since a script has no feed to look it up in.
 */
export async function syncPricesNow(ctx: Ctx, input: { from?: string } = {}): Promise<SyncReport> {
  const report: RunReport = {};
  const claimed = await requestPriceSync(ctx, input, { report });
  await report.settled;
  const job = await getJob(ctx, { id: claimed.id });
  if (job.status !== "done") throw new OperationRefused(`The price sync ${job.status}: ${job.message ?? "no reason recorded"}`);
  return (await getJobResult(ctx, { id: claimed.id })).result as SyncReport;
}

/* -------------------------------- benchmark --------------------------------- */

export type BenchmarkData = {
  /** What the growth chart compares against now; absent when nothing can be plotted. */
  selected: Benchmark | null;
  /** The candidates with enough stored history to plot. */
  available: Benchmark[];
};

/** The benchmark in use and the ones on offer. */
export const getBenchmark = defineOperation({
  name: "getBenchmark",
  permission: "khipu.portfolio.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void): Promise<BenchmarkData> => ({
    selected: (await defaultBenchmark(ctx.scope)) ?? null,
    available: await availableBenchmarks(ctx.scope),
  }),
});

/**
 * Which index the growth chart compares against. Stored per reader through
 * `scope.store.settings` under `OVERRIDE_KEY`, which the read in
 * `defaultBenchmark` shares, so the write and the read cannot drift onto two
 * spellings of one setting.
 */
export const setBenchmark = defineOperation<Benchmark, Benchmark & { message: string }>({
  name: "setBenchmark",
  permission: "khipu.portfolio.write",
  kind: "write",
  target: (i) => `benchmark:${i.symbol}`,
  run: async (ctx, input) => {
    const symbol = input.symbol.trim();
    const label = input.label.trim();
    if (!symbol) throw new OperationRefused("A benchmark needs a symbol.");
    if (!label) throw new OperationRefused("A benchmark needs a label to be shown by.");
    await ctx.scope.store.settings.set(OVERRIDE_KEY, JSON.stringify({ symbol, label }));
    return { symbol, label, message: `Comparing against ${label}.` };
  },
});

/* ------------------------------- live prices -------------------------------- */

const TTL_MS = 30_000;
const MAX_ENTRIES = 64;
const cache = new Map<string, { at: number; spark: Record<string, SparkSeries> }>();
const currencies = new Map<string, string>();
const failed = new Map<string, number>();
const FAILED_TTL_MS = 10 * 60_000;
const TIMEOUT_MS = 8_000;
const LOOKUP_CONCURRENCY = 4;
/* The same header the daily provider sends: Yahoo refuses a bare client. */
const HEADERS = { "User-Agent": "Mozilla/5.0", Accept: "application/json" };

/**
 * Each symbol's RAW quote currency, once per process.
 *
 * NOT THE STORED ONE. `securities.currency` is what the RESOLVED listing quotes
 * in, but a hand correction stores only the symbol — so a fund corrected from
 * its Xetra line to its London one would be read in euros while spark returns
 * pence. The provider's own answer for the exact symbol, `GBp` and all, is the
 * only one that cannot be out of step. A FAILED LOOKUP IS REMEMBERED TOO, for
 * ten minutes: uncached, a symbol the provider rejects would be asked for again
 * on every poll from every tab.
 */
async function quoteCurrency(symbol: string): Promise<string | null> {
  const known = currencies.get(symbol);
  if (known) return known;
  const at = failed.get(symbol);
  if (at && Date.now() - at < FAILED_TTL_MS) return null;
  try {
    const r = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1d`,
      { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS) },
    );
    if (!r.ok) throw new Error(String(r.status));
    const body = await r.json() as { chart?: { result?: Array<{ meta?: { currency?: string } }> } };
    const c = body.chart?.result?.[0]?.meta?.currency;
    if (!c) throw new Error("no currency");
    currencies.set(symbol, c);
    return c;
  } catch {
    failed.set(symbol, Date.now());
    return null;
  }
}

/**
 * CACHED FOR THIRTY SECONDS PER SYMBOL SET AND RANGE, so two tabs, or a reader
 * flicking between Day and Week, cost Yahoo one request rather than one each. A
 * small capped Map of a few kilobytes per entry — not the data-fingerprint cache
 * AGENTS.md § Models warns about.
 */
async function fetchSpark(symbols: string[], range: RangeKey): Promise<Record<string, SparkSeries>> {
  const key = `${range}|${[...symbols].sort().join(",")}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.spark;

  const out: Record<string, SparkSeries> = {};
  for (const chunk of chunkSymbols(symbols)) {
    const r = await fetch(sparkUrl(chunk, range), { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!r.ok) throw new Error(`spark ${r.status}`);
    Object.assign(out, parseSpark(await r.json()));
  }
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
  cache.set(key, { at: Date.now(), spark: out });
  return out;
}

export type CoinBatch = { asOf: string; answers: Record<string, CoinAnswer> };

const coinCache = new Map<string, { at: number; batch: CoinBatch }>();
const refusedPairs = new Map<string, { at: number; reason: string }>();

/**
 * Every pair's bars over one range, read at one instant.
 *
 * ONE DEADLINE FOR THE BATCH, because the endpoint takes one pair a call and
 * thirty coins must not mean thirty timeouts in a row.
 *
 * A REFUSED PAIR IS REMEMBERED for ten minutes and A DOWN FEED IS NOT: a
 * remembered one-poll blip would take a coin out of the answer for ten
 * minutes. A batch in which nothing asked was answered is not cached either, so
 * the next poll asks again.
 */
async function fetchCoins(pairs: string[], range: RangeKey): Promise<CoinBatch> {
  const key = `${range}|${[...pairs].sort().join(",")}`;
  const hit = coinCache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.batch;

  const answers: CoinBatch["answers"] = {};
  const ask: string[] = [];
  for (const pair of pairs) {
    const no = refusedPairs.get(pair);
    if (no && Date.now() - no.at < FAILED_TTL_MS) answers[pair] = { refused: no.reason };
    else ask.push(pair);
  }

  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let answered = 0;
  await pool(ask, LOOKUP_CONCURRENCY, async (pair) => {
    let answer: CoinAnswer;
    try {
      const r = await fetch(seedUrl(pair, range, Date.now()), { headers: HEADERS, signal });
      if (!r.ok) throw new Error(`ohlc ${r.status}`);
      answer = coinAnswer(await r.json(), range, pair.split("/")[1]!);
    } catch (e) {
      answer = { down: e instanceof Error ? e.message : "unknown" };
    }
    if ("refused" in answer) refusedPairs.set(pair, { at: Date.now(), reason: answer.refused });
    if (!("down" in answer)) answered++;
    answers[pair] = answer;
  });

  /* AFTER THE LAST ANSWER, so no bar in the batch begins after it. */
  const batch = { asOf: new Date(Date.now()).toISOString(), answers };
  if (pairs.length && (!ask.length || answered)) {
    if (coinCache.size >= MAX_ENTRIES) coinCache.delete(coinCache.keys().next().value!);
    coinCache.set(key, { at: Date.now(), batch });
  }
  return batch;
}

/**
 * How long one answer waits for the securities feed. Its calls have their own
 * deadlines but run one after another (currencies, then each chunk of spark,
 * then the Day tail), and the coins, already answered, were waiting behind them.
 */
const SECURITIES_BUDGET_MS = 15_000;
/** The budget in use, so a test can shorten it. */
export const liveBudget = { securitiesMs: SECURITIES_BUDGET_MS };

/**
 * `work`, or `late()` once `ms` has passed. The work is not cancelled: it
 * finishes and fills its caches for the next poll, and `race` has already
 * taken its rejection.
 */
async function within<T>(work: Promise<T>, ms: number, late: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<T>((done) => { timer = setTimeout(() => done(late()), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

/** The three outbound calls, and the only thing a test replaces. */
export const liveFeed = { quoteCurrency, fetchSpark, fetchCoins };

/** `fn` over `items`, at most `n` at a time, results in order. */
async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]!); }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

export type LivePrices = LiveAnswer & {
  /** The portfolio as `effective_total` counts it, live where priced live; null when it holds nothing. */
  effective: ReturnType<typeof effectiveTotal> | null;
};

/**
 * Today's prices for the securities and coins this reader holds. IT TAKES NO
 * SYMBOLS: a route that fetched whatever it was asked for would be an open proxy
 * onto a throttled endpoint; this prices exactly what the scoped reader holds, and its
 * only argument is the range. A READ THE PAGE POLLS, hence a route handler on
 * the UI side (AGENTS.md § Performance, mistake 1).
 */
export const getLivePrices = defineOperation({
  name: "getLivePrices",
  permission: "khipu.portfolio.read",
  kind: "read",
  run: async (ctx: Ctx, input: { range: RangeKey }): Promise<LivePrices> => {
    const { scope } = ctx;
    const { range } = input;
    const reporting = await getBaseCurrency(scope);
    /* EVERY HOLDING, including one with no share count: `buildLive` names it as
       excluded. Filtering it out here made it vanish from a total that then read
       as the whole holding. */
    const holdings = await scope.store.holdings.list();
    const routes = await readerListings(scope);
    const heldName = new Map(holdings.map((h) => [securityKeyFor(h), h.name] as const));
    const toLive = (h: (typeof holdings)[number]): LiveHolding => ({
      key: securityKeyFor(h), name: h.name, quantity: h.shares ?? null, cost: costOf(h),
      manual: h.marketValueSource === "manual", assetClass: h.assetClass,
    });
    const liveHoldings = holdings.map(toLive);
    const listedKeys = [...new Set(liveHoldings.map((h) => h.key))];

    /* Only listings the STOCK provider prices. A coin resolves too — at the
       crypto provider, under a pair symbol Yahoo has never heard of.

       ROUTED AS THIS READER'S LISTING IS, not as the shared row is
       (`readerListings`). The shared row routes on the class another reader
       filed first, so a stock ticker this reader set over a row filed as a coin
       was dropped here as a coin, and the reverse would ask this feed for a
       pair it has never heard of. */
    const keys = listedKeys.filter((key) => {
      const listing = routes.get(key);
      return listing && listing.providerId !== CRYPTO_PROVIDER;
    });
    const stored = await scope.shared.prices.latestMany(listedKeys.flatMap((key) => routes.get(key)?.symbol ?? []));

    type Securities = { listings: LiveSecurity[]; spark: Record<string, SparkSeries> | null; down?: string };
    /* EVERY SECURITY STILL NAMED when the budget runs out, as a feed that did
       not answer rather than as having no listing. */
    const late = (): Securities => ({
      listings: keys.map((key) => ({ key, name: heldName.get(key) ?? "", symbol: routes.get(key)!.symbol, currency: null })),
      spark: null,
      down: `no answer within ${liveBudget.securitiesMs / 1000} seconds`,
    });
    const securitiesFeed = async (): Promise<Securities> => {
      /* A NULL CURRENCY STAYS IN THE LIST, so the position is excluded for THAT
         reason rather than for having no listing, which would be false. */
      const listings: LiveSecurity[] = await pool(keys, LOOKUP_CONCURRENCY, async (key) => {
        const symbol = routes.get(key)!.symbol;
        const currency = await liveFeed.quoteCurrency(symbol);
        /* THE READER'S OWN NAME, off their holding: the shared row's came from
           whichever reader filed the instrument (ADR-0041). */
        return { key, name: heldName.get(key) ?? "", symbol, currency, stored: stored.get(symbol)?.close };
      });

      const priced = listings.filter((l) => l.currency).map((l) => l.symbol);
      let spark: Record<string, SparkSeries>;
      try {
        spark = await liveFeed.fetchSpark(priced, range);
      } catch (e) {
        return { listings, spark: null, down: e instanceof Error ? e.message : "unknown" };
      }
      /* BEFORE `buildLive`, so the per-point FX and the newest-point magnitude
         check both see the tail. A failure leaves the long range as it was. */
      return { listings, spark: await tailLong(range, spark, () => liveFeed.fetchSpark(priced, "day"), Date.now()) };
    };

    const [securities, coins] = await Promise.all([
      within(securitiesFeed(), liveBudget.securitiesMs, late), liveFeed.fetchCoins(coinPairs(liveHoldings, reporting), range),
    ]);

    const closes = Object.fromEntries(listedKeys.flatMap((key) => {
      const listing = routes.get(key);
      const close = listing?.providerId === CRYPTO_PROVIDER ? stored.get(listing.symbol) : undefined;
      return close ? [[key, close]] : [];
    }));

    const answers = {
      reporting, today: new Date().toISOString().slice(0, 10), rates: await loadFxRates(scope),
      securities: securities.listings,
      spark: securities.spark,
      coinFeed: { range, ...coins, closes },
    };
    const live = buildLive({ ...answers, holdings: liveHoldings });

    /* SAID AS A CONDITION, and only when a failed feed left nothing to show.
       The reading keeps what it last drew and names the failure; a blank would
       read as a portfolio with no prices. */
    const down = securities.down ?? Object.values(coins.answers).flatMap((a) => ("down" in a ? [a.down] : []))[0];
    if (!live.holdings.length && down !== undefined) {
      throw new PriceFeedUnavailable(`the price feed did not answer (${down})`);
    }

    /* THE PORTFOLIO ALONE, PRICED AGAIN FROM THE SAME ANSWERS. `effective_total`
       leaves a pension's funds out, so its live twin must, and an ISIN held in
       both a pension and a depot is priced for the depot's shares only. Accounts
       are classified as the read model classifies them, or the two sets differ. */
    const accounts = await scope.store.accounts.list();
    const portfolio = portfolioHoldings({
      accounts: accounts.map((a) => ({ id: a.id, kind: parseAccountKind(a.kind, a.name) })),
      holdings: holdings.map((row) => ({ accountId: row.accountId ?? undefined, row })),
    }).map((h) => h.row);
    const own = buildLive({ ...answers, holdings: portfolio.map(toLive) });
    const priced = new Set(own.holdings.map((p) => p.key));
    const rest = portfolio.filter((h) => !priced.has(securityKeyFor(h))).map(storedValue);

    return {
      range, reporting, fetchedAt: new Date().toISOString(), ...live, total: sumLive(live.holdings),
      effective: portfolio.length ? effectiveTotal(own.holdings, rest, range) : null,
    };
  },
});

/* ------------------------- the automatic refresh -------------------------- */

/* ---------------------------------------------------------------------------
   "CONSIDER REFRESHING THE PRICES", AND THE SERVER DECIDES (khipu-private#258). This was
   `/internal/prices/refresh`'s own body, with its OWN way of starting the job
   (`startPriceRefresh`) beside the one `POST /price-refreshes` uses. Two start
   paths is how the two drift: one audited, one not; one refusing a second pull,
   the other swallowing every error as "already running". It now ends in
   `requestPriceRefresh`, the same Operation, so the claim, the single-flight
   lock and the audit row are the API's, with the actor naming who asked.

   NOT ITSELF `defineOperation`, for the reason `stageImport` is not: it decides,
   stamps the cooldown and THEN starts a job, and the job must start after its
   claim commits, which cannot happen inside a wrapper's transaction. It checks
   the Permission first and hands the one real write to a real Operation.

   THE CLIENT DOES NOT OWN THE RULE. The caller says only "consider it"; every
   guard is here: stale? (`refreshDecision`, which knows a weekend holds no
   closes), cooled off? (the same function), running? (the job claim refuses).
--------------------------------------------------------------------------- */

/** When a refresh was last ATTEMPTED, successful or not. See the cooldown. */
const LAST_ATTEMPT = "prices.lastAutoRefresh";

/**
 * The newest close held for anything THIS reader holds, not `MAX(date) FROM
 * prices`: prices are a shared table, and another reader's freshly synced symbol
 * would make this portfolio look current while every position in it aged.
 * Through `resolvedSymbols` (a per-user override is the listing the reader just
 * corrected) and `holdingSecurityIds` (a coin has no ISIN, so a coins-only
 * portfolio read as empty and ran a full backfill on every page load).
 */
async function newestClose(ctx: Ctx): Promise<string | null> {
  const held = await holdingSecurityIds(ctx.scope);
  const symbols = [...await resolvedSymbols(ctx.scope)]
    .filter(([id]) => held.has(id))
    .map(([, symbol]) => symbol);
  if (!symbols.length) return null;
  /* Dates are YYYY-MM-DD text on both adapters, so string comparison sorts
     correctly. */
  const dates = await ctx.scope.shared.prices.lastDates(symbols);
  let newest: string | null = null;
  for (const d of dates.values()) if (!newest || d > newest) newest = d;
  return newest;
}

export type PriceRefreshConsideration =
  | ({ started: true } & RefreshDecision)
  | ({ started: false } & RefreshDecision)
  | ({ started: false; why: "already-running" } & Omit<RefreshDecision, "why">);

/** Start a refresh if one is due. The cooldown is stamped BEFORE the work: an attempt that dies must still hold it. */
export async function considerPriceRefresh(
  ctx: Ctx,
  input: { now?: string } = {},
  options: { report?: RunReport } = {},
): Promise<PriceRefreshConsideration> {
  assertMay(ctx, "considerPriceRefresh", "khipu.portfolio.write");
  /* THE DAILY HEALTH SNAPSHOT RIDES THIS CALL, because it is the one thing left
     that runs on a page load and decides server-side whether anything is due.
     It used to ride the Source sync trigger, which ADR-0017 removed. One
     snapshot a day, written only if no import or sync has written one
     already (ADR-0008); never throws. */
  await recordDailyScore(ctx.scope);
  const now = input.now ?? new Date().toISOString();
  const settings = ctx.scope.store.settings;

  const decision = refreshDecision({
    newest: await newestClose(ctx), now, lastAttempt: (await settings.get(LAST_ATTEMPT)) ?? null,
  });
  if (!decision.due) return { started: false, ...decision };

  await settings.set(LAST_ATTEMPT, now);
  try {
    await requestPriceRefresh(ctx, undefined, { report: options.report });
  } catch (e) {
    /* ONLY the single-flight refusal is "already running". The old starter
       caught everything, so a database error read as a pull in progress. */
    if (e instanceof JobBusy) {
      const { why: _why, ...rest } = decision;
      void _why;
      return { started: false, ...rest, why: "already-running" };
    }
    throw e;
  }
  return { started: true, ...decision };
}

import { signedQuery } from "../binance/sign";
import { FIAT, mapBinance, type BinanceFxRate, type BinanceMapInput } from "../binance/map";
import { convert, fxRatesFrom } from "@/lib/money/currency";
import { fetchFxSeries } from "@/lib/prices/fx";
import { binanceProvider, getBinanceSymbols } from "@/lib/prices/binance";
import type { Credentials, FetchResult, SourceAdapter, TestResult } from "../types";
import { noAnswer, requestTimeout, SourceUnreachable } from "../timeout";

/* ---------------------------------------------------------------------------
   Binance.com, over its read-only REST API.

   THE ADAPTER MOVES BYTES; `binance/map.ts` decides what those bytes mean.
   Balances are parsed at this boundary, then every wallet and history walk has
   to finish before a complete holdings snapshot is returned. Missing a wallet
   would otherwise look like a smaller but successful portfolio.

   A full sync walks every candidate trade pair and dated windows for other
   histories because Binance has no all-trades ledger. Binance.US is a different
   platform and is not served here. Signing stays in `binance/sign.ts`.
--------------------------------------------------------------------------- */

const API = "https://api.binance.com";

/* Binance's answer left a field out, so the key was never shown to be read-only.
   A refusal, because a key is stored only on Binance saying it is safe. */
const NOT_SHOWN_READ_ONLY = "Binance's answer did not show the key is read-only, so Khipu refuses "
  + "it. Create a new key with only 'Enable Reading' ticked, then paste it again.";

/* HTTP 451 is a legal block, not a fault: Binance.com does not serve the region the
   request came from, and retrying cannot change that. Said in one sentence for the
   check and for a sync alike. Binance.US is deliberately not named: it is a different
   platform, and suggesting it would send the reader somewhere this adapter does not read. */
const REGION_BLOCKED = "Binance.com does not serve this region (HTTP 451), so Khipu cannot read "
  + "this account from here. Retrying will not change that.";

/** The fields of Binance's API-key restrictions answer that this check reads. */
type Restrictions = {
  enableReading?: boolean;
  enableWithdrawals?: boolean;
  enableSpotAndMarginTrading?: boolean;
  enableMargin?: boolean;
  enableFutures?: boolean;
  enableVanillaOptions?: boolean;
  enablePortfolioMarginTrading?: boolean;
  enableFixApiTrade?: boolean;
  enableInternalTransfer?: boolean;
};

/* Each switch that lets the key trade or move money. Internal transfer is listed
   though it is not trading: it moves funds between the owner's own Binance
   accounts, which is exactly what a read-only key must not do, so it is warned. */
const TRADING_FLAGS: ReadonlyArray<keyof Restrictions> = [
  "enableSpotAndMarginTrading", "enableMargin", "enableFutures", "enableVanillaOptions",
  "enablePortfolioMarginTrading", "enableFixApiTrade", "enableInternalTransfer",
];

/**
 * A refusal Binance made in its own words: an HTTP error whose body carries a
 * code and a message. Kept apart from a network failure so each is named as
 * what it was.
 */
class BinanceRefusal extends Error {
  constructor(readonly code: number, readonly msg: string) {
    super(`Binance answered ${code}: ${msg}`);
  }
}

/** fetch rejected with no answer at all: the connection, not the key. */
class BinanceUnreachable extends Error {}

/** Binance answered, but not with anything Khipu can use. The message is the sentence the reader sees. */
class BinanceUnusable extends Error {}
class BinanceHttpLimit extends Error {
  constructor(readonly status: 429 | 418, readonly retryAfter: string | null, readonly responseMessage = "") {
    super(`Binance returned HTTP ${status}.`);
  }
}

async function signedGet<T>(creds: Credentials, path: string, params: Record<string, string> = {}, method = "GET"): Promise<T> {
  const query = signedQuery(params, creds.apiSecret ?? "");
  /* This request's own deadline, made here, so a retry from the caller gets a fresh one. */
  const signal = AbortSignal.timeout(requestTimeout.ms);
  let res: Response;
  try {
    res = await fetch(`${API}${path}?${query}`, {
      method,
      headers: { "X-MBX-APIKEY": creds.apiKey ?? "" },
      signal,
    });
  } catch (e) {
    /* An abort is the deadline: Binance did not answer, which is a connection
       problem, not a key problem. fetch rejects with a TypeError when the connection
       fails. Any other rejection is not a dropped connection, so it is not reported as one. */
    if (signal.aborted) throw new BinanceUnreachable(noAnswer());
    if (e instanceof TypeError) throw new BinanceUnreachable(e.message);
    throw e;
  }
  /* BEFORE THE BODY IS READ: the status is the whole answer. Checked after it, a 451
     whose body stalled read as "no answer within 30 seconds", not as the region. */
  if (res.status === 451) throw new BinanceUnusable(REGION_BLOCKED);
  /* A stall while the body is read is the same timeout, so it is named the same way
     and not mistaken for an answer Khipu cannot read. */
  const text = await res.text().catch(() => {
    if (signal.aborted) throw new BinanceUnreachable(noAnswer());
    return "";
  });
  const body = parseExact(text);
  if (!res.ok) {
    if (res.status === 429 || res.status === 418) {
      const e = body as { msg?: unknown } | undefined;
      throw new BinanceHttpLimit(res.status, res.headers.get("Retry-After"), String(e?.msg ?? ""));
    }
    const e = body as { code?: unknown; msg?: unknown } | undefined;
    if (typeof e?.code === "number") throw new BinanceRefusal(e.code, String(e.msg ?? ""));
    /* 429 and 418 were thrown above. Any other status is named by its number only,
       since guessing a cause is what the reader cannot act on. */
    throw new BinanceUnusable(`Binance answered HTTP ${res.status} with no reason Khipu can read. `
      + "Try again in a few minutes.");
  }
  /* A 200 that is not JSON is Binance's answer, unreadable, not a dropped connection.
     A captive portal or proxy returns exactly this, so the reader is pointed there. */
  if (typeof body !== "object" || body === null) {
    throw new BinanceUnusable("Binance answered, but not with data Khipu can read. A proxy or "
      + "captive portal between this computer and Binance can cause this. Check the connection, "
      + "then try again.");
  }
  return body as T;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/* TWO BUDGETS, AND MIXING THEM COST THREE HOURS. IP-weighted calls share
   6,000 a minute, so a 150-weight call waits 1.5s. UID-weighted calls
   (Convert 3000, withdraw history 18000, fiat orders 45000) count against
   the ACCOUNT's own budget, 180,000 a minute: the withdraw-history docs
   allow 10 requests a second, which only fits a UID budget of that size.
   The first version paced UID calls against the IP budget, so one withdraw
   window waited three minutes, and a small account's sync was estimated at
   3h12m on every run. UNVERIFIED against the portal: the live check reads
   `x-sapi-used-uid-weight-1m`, and a 429 still waits and retries below.
   `uid` is milliseconds per unit of UID weight; zeroable in tests. */
export const pacing = { request: 250, weighted: 1500, uid: 60_000 / 180_000, retry: 1000 };
const QUOTES = ["EUR", "USDT", "USDC", "BTC", "BNB", "BUSD"];
/** Binance launch date; source: https://www.binance.com/en-KZ/support/announcement/detail/115000599831 */
const START = Date.parse("2017-07-14T00:00:00Z");
/** Days of FX fetched before the first activity, so a first fill on a day the ECB did not publish still has a prior rate. */
const FX_LEAD_DAYS = 5;
const DAY = 86_400_000;

function object(value: unknown, where: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Binance ${where} was not an object.`);
  return value as Record<string, unknown>;
}
function rows(value: unknown, where: string): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error(`Binance ${where} was not a list.`);
  return value.map((row, i) => object(row, `${where} row ${i + 1}`));
}
function string(value: unknown, where: string): string {
  if (typeof value !== "string" || !value) throw new Error(`Binance ${where} was missing.`);
  return value;
}
/* AN INTEGER PAST 2^53 IS KEPT AS ITS DIGITS. Binance writes a Convert orderId as an
   18-digit JSON number; res.json() rounded it to the nearest double, and the id check
   refused it, stopping the sync on a real account. Accepted rounded, it would have been
   worse: two orders one apart can share a double, so one externalId, so one import.
   The reviver's `source` is the number's text as Binance sent it. Decimals are left
   alone: every amount Binance sends is already a string. */
function parseExact(text: string): unknown {
  try {
    return JSON.parse(text, (_key, value: unknown, context?: { source?: string }) =>
      typeof value === "number" && !Number.isSafeInteger(value) && context?.source && /^-?\d+$/.test(context.source)
        ? context.source : value);
  } catch {
    return undefined;
  }
}
function identifier(value: unknown, where: string): string {
  if ((typeof value === "string" && value.length > 0) || (typeof value === "number" && Number.isSafeInteger(value))) return String(value);
  throw new Error(`Binance ${where} was missing or malformed.`);
}
function numericString(value: unknown, where: string): string {
  if (typeof value !== "string" || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim()) || !Number.isFinite(Number(value))) {
    throw new Error(`Binance returned a malformed number for ${where}.`);
  }
  return value;
}
function finite(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Binance returned a malformed number for ${where}.`);
  return value;
}
function timestamp(value: unknown, where: string): number {
  const time = finite(value, where);
  if (time <= 0) throw new Error(`Binance returned an invalid time for ${where}.`);
  return time;
}
/* UID WEIGHTS, from each endpoint's page in Binance's docs. Every other signed call here is
   IP-weighted and paced by `pacing.request`; /sapi/v1/fiat/payments is one of those (IP 1).
   FIAT_ORDERS_UID_WEIGHT is disputed: binance-sdk 67 says 45000, while the fiat change log
   records a move to 90000. 45000 is what a full live sync completed under; a 429 still
   waits and retries once in privateGet. */
const CONVERT_UID_WEIGHT = 3000;
const WITHDRAW_HISTORY_UID_WEIGHT = 18000;
const FIAT_ORDERS_UID_WEIGHT = 45000;
const UID_WEIGHTS: ReadonlyArray<[suffix: string, weight: number]> = [
  ["/convert/tradeFlow", CONVERT_UID_WEIGHT],
  ["/capital/withdraw/history", WITHDRAW_HISTORY_UID_WEIGHT],
  ["/fiat/orders", FIAT_ORDERS_UID_WEIGHT],
];
function apiError(e: unknown, where: string): string {
  return e instanceof Error ? e.message : `Binance ${where} failed: ${String(e)}`;
}
async function privateGet<T>(creds: Credentials, path: string, params: Record<string, string> = {}): Promise<T> {
  const uidWeight = UID_WEIGHTS.find(([suffix]) => path.endsWith(suffix))?.[1];
  const attempt = async () => {
    const delay = uidWeight === undefined ? pacing.request : pacing.uid * uidWeight;
    if (delay) await wait(delay);
    return signedGet<T>(creds, path, params);
  };
  try { return await attempt(); }
  catch (e) {
    if (e instanceof BinanceHttpLimit && e.status === 418) throw new BinanceUnusable(banSentence(e.retryAfter, e.responseMessage));
    if (e instanceof BinanceHttpLimit && e.status === 429) {
      const delay = e.retryAfter ? retryDelay(e.retryAfter) : pacing.retry;
      if (delay) await wait(delay);
      try { return await attempt(); }
      catch (retry) {
        if (retry instanceof BinanceHttpLimit && retry.status === 418) {
          throw new BinanceUnusable(banSentence(retry.retryAfter, retry.responseMessage));
        }
        if (retry instanceof BinanceHttpLimit && retry.status === 429) {
          throw new BinanceUnusable(limitSentence(retry.retryAfter));
        }
        throw retry;
      }
    }
    /* A refusal is a BinanceUnusable, not a plain Error: the check and the sync show its
       sentence as-is, rather than prefixing it with "The check stopped before Binance answered". */
    if (e instanceof BinanceRefusal && e.code !== -1121) throw new BinanceUnusable(explain(e.code, e.msg));
    throw e;
  }
}
/* A rate limit the reader can act on: a time to wait until, never the name of a
   header they cannot see. */
function limitSentence(retryAfter: string | null): string {
  return retryAfter
    ? `Binance is limiting requests (HTTP 429). Try again after ${retryTime(retryAfter)}.`
    : "Binance is limiting requests (HTTP 429). Wait a minute, then try again.";
}
function retryDelay(value: string): number {
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : pacing.retry;
}
function retryTime(value: string): string {
  const date = new Date(Number.isFinite(Number(value)) ? Date.now() + Number(value) * 1000 : value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : value;
}
/* When Binance says a ban ends: its Retry-After, or the time in its own message
   (`IP banned until <epoch ms>`). Undefined when neither says, so no time is invented. */
function banTime(retryAfter: string | null, msg: string): string | undefined {
  if (retryAfter) return retryTime(retryAfter);
  const match = /banned until\s+([\d-]+(?:T[\d:.Z+-]+)?)/i.exec(msg);
  if (!match) return undefined;
  const raw = match[1]!;
  const epoch = Number(raw);
  const date = new Date(Number.isFinite(epoch) ? (epoch < 10_000_000_000 ? epoch * 1000 : epoch) : raw);
  return Number.isFinite(date.getTime()) ? date.toISOString() : raw;
}

/* The one sentence for a ban, whichever call met it, so the check and a sync say the same
   thing. It gives the time and says not to retry before it. It does not claim that retrying
   extends a ban: Binance's pages Khipu relies on do not say so. */
function banSentence(retryAfter: string | null, msg: string): string {
  const until = banTime(retryAfter, msg);
  return until === undefined
    ? "Binance has banned this IP and its answer gives no end time. Do not retry until the ban is lifted."
    : `Binance has banned this IP until ${until}. Do not retry before then.`;
}
async function privatePost<T>(creds: Credentials, path: string, params: Record<string, string> = {}): Promise<T> {
  if (pacing.request) await wait(pacing.request);
  try { return await signedGet<T>(creds, path, params, "POST"); }
  catch (e) {
    if (e instanceof BinanceHttpLimit && e.status === 418) throw new BinanceUnusable(banSentence(e.retryAfter, e.responseMessage));
    if (!(e instanceof BinanceHttpLimit)) throw e;
    const delay = e.retryAfter ? retryDelay(e.retryAfter) : pacing.retry;
    if (delay) await wait(delay);
    try { return await signedGet<T>(creds, path, params, "POST"); }
    catch (retry) {
      if (retry instanceof BinanceHttpLimit && retry.status === 418) throw new BinanceUnusable(banSentence(retry.retryAfter, retry.responseMessage));
      if (retry instanceof BinanceHttpLimit) throw new BinanceUnusable(limitSentence(retry.retryAfter));
      throw retry;
    }
  }
}

type Trade = BinanceMapInput["trades"][number];
async function walkTrades(creds: Credentials, symbol: string, baseAsset: string, quoteAsset: string): Promise<Trade[]> {
  const out = new Map<string, Trade>();
  let fromId = 0;
  /* UNVERIFIED against live data: the saved SPOT docs say `fromId` is inclusive;
     advancing to last id + 1 is the pagination inference that prevents a repeat. */
  for (let page = 0; page < 1000; page++) {
    const got = rows(await privateGet(creds, "/api/v3/myTrades", { symbol, fromId: String(fromId), limit: "1000" }), `myTrades ${symbol}`);
    for (const r of got) {
      if (string(r.symbol, `${symbol} trade symbol`) !== symbol) {
        throw new Error(`Binance returned a ${symbol} trade under another symbol.`);
      }
      const id = finite(r.id, `${symbol} trade id`);
      const trade: Trade = { id, symbol, baseAsset, quoteAsset,
        qty: numericString(r.qty, "trade quantity"), quoteQty: numericString(r.quoteQty, "trade quote quantity"),
        isBuyer: typeof r.isBuyer === "boolean" ? r.isBuyer : (() => { throw new Error("Binance trade isBuyer was missing."); })(),
        commission: numericString(r.commission, "trade commission"), commissionAsset: string(r.commissionAsset, "trade commission asset"),
        time: timestamp(r.time, "trade time") };
      out.set(`${symbol}:${id}`, trade);
    }
    if (got.length < 1000) return [...out.values()];
    const last = finite(got.at(-1)?.id, `${symbol} last trade id`);
    if (last < fromId) throw new Error(`Binance ${symbol} trade pagination did not advance.`);
    fromId = last + 1;
  }
  throw new Error(`Binance ${symbol} history stopped at the 1,000-page safety limit.`);
}

async function pageEarn(creds: Credentials, path: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (let current = 1; current <= 1000; current++) {
    const p = object(await privateGet(creds, path, { current: String(current), size: "100" }), path);
    const batch = rows(p.rows, `${path} rows`);
    const total = finite(p.total, `${path} total`);
    out.push(...batch);
    if (!batch.length || out.length >= total) return out;
  }
  throw new Error(`Binance ${path} history stopped at the 1,000-page safety limit.`);
}

async function historyRows(creds: Credentials, path: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (let from = START; from < Date.now(); from += 90 * DAY) {
    const end = Math.min(Date.now(), from + 90 * DAY - 1);
    for (let offset = 0; ; offset += 1000) {
      const batch = rows(await privateGet(creds, path, { startTime: String(from), endTime: String(end), limit: "1000", offset: String(offset) }), path);
      out.push(...batch);
      if (batch.length < 1000) break;
    }
  }
  return out;
}

/* MORE REMAINS, SO SPLIT. Convert answers a window with `moreData` when it holds more
   than `limit` rows. The rows it did return are only a prefix, so they are dropped and both
   halves are asked for again. THE HALVES SHARE THEIR BOUNDARY MILLISECOND, as the
   30-day windows do, and the caller keeps each orderId once: whether Binance's `endTime`
   is inclusive is undocumented, and if it is exclusive, an order at exactly the split
   point would otherwise be dropped with no word. A duplicate is harmless; a gap is not. The splitting stops at
   CONVERT_SPLIT_DEPTH (30 days becomes about 3 hours). Past that the sync refuses, because a
   partial Convert history costs holdings wrongly and the sync cannot say which orders are missing. */
const CONVERT_SPLIT_DEPTH = 8;
async function convertWindow(creds: Credentials, from: number, end: number, depth: number): Promise<Record<string, unknown>[]> {
  const body = object(await privateGet(creds, "/sapi/v1/convert/tradeFlow", { startTime: String(from), endTime: String(end), limit: "1000" }), "Convert history");
  if (body.moreData !== true) return rows(body.list, "Convert history list");
  if (depth >= CONVERT_SPLIT_DEPTH) {
    throw new Error(`Binance Convert history for ${new Date(from).toISOString().slice(0, 10)} still has more rows after ${CONVERT_SPLIT_DEPTH} splits. `
      + "The sync stopped rather than cost a partial history.");
  }
  const middle = from + Math.floor((end - from) / 2);
  return [...await convertWindow(creds, from, middle, depth + 1), ...await convertWindow(creds, middle, end, depth + 1)];
}

async function fiatRows(creds: Credentials, path: string, transactionType: "0" | "1"): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (let page = 1; ; page++) {
    const body = object(await privateGet(creds, path, { transactionType, beginTime: String(START), endTime: String(Date.now()), page: String(page), rows: "500" }), path);
    if (body.success !== true || !Array.isArray(body.data) || typeof body.total !== "number") {
      throw new Error(`Binance ${path} returned an incomplete history response.`);
    }
    const batch = rows(body.data, `${path} data`);
    out.push(...batch);
    if (!batch.length || out.length >= body.total) return out;
  }
}

async function earnRewards(creds: Credentials, path: string, extra: Record<string, string> = {}): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (let from = START; from < Date.now(); from += 30 * DAY) {
    const end = Math.min(Date.now(), from + 30 * DAY - 1);
    for (let current = 1; ; current++) {
      const p = object(await privateGet(creds, path, { ...extra, startTime: String(from), endTime: String(end), current: String(current), size: "100" }), path);
      const batch = rows(p.rows, `${path} rows`); out.push(...batch);
      const total = finite(p.total, `${path} total`);
      if (!batch.length || current * 100 >= total) break;
    }
  }
  return out;
}

function utcMillis(value: string): number {
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value.replace(" ", "T")}Z`;
  return Date.parse(normalized);
}

function successfulStatus(value: unknown): boolean {
  if (typeof value !== "string" || !value) throw new Error("Binance returned a row without its status.");
  return /^(successful|finished|success|completed|order partial credit stopped)$/i.test(value);
}

async function priceData(assets: Set<string>, earned: Map<string, number>, firstActivity: number[]): Promise<{
  prices: Record<string, number>; closes: Record<string, Record<string, number>>; fx: Record<string, BinanceFxRate>; warnings: string[]; fxFailed: boolean;
}> {
  const coins = [...assets].filter((a) => !FIAT.has(a));
  const warnings: string[] = [];
  let earliest = firstActivity.reduce((min, time) => Math.min(min, time), Infinity);
  for (const time of earned.values()) earliest = Math.min(earliest, time);
  if (!Number.isFinite(earliest)) earliest = Date.now();
  earliest = Math.max(START, earliest);
  /* A few days BEFORE the first activity: the mapper looks back to the last rate the
     ECB published, and a first fill on a weekend or holiday found none inside a range
     that began on its own day, so both legs were dropped and the coin's Lots never
     matched its balance again. Five covers a long weekend plus a holiday. */
  const from = new Date(earliest - FX_LEAD_DAYS * 86_400_000).toISOString().slice(0, 10);
  let usdPoints: Awaited<ReturnType<typeof fetchFxSeries>> = [];
  let fxFailed = false;
  try { usdPoints = await fetchFxSeries("USD", from); }
  catch (e) { fxFailed = true; warnings.push(`USD to EUR FX history could not be read (${apiError(e, "FX history")}); stablecoin trades may be uncosted.`); }
  const rates = fxRatesFrom(usdPoints.map((p) => ({ quote: "USD", ...p })));
  const fx: Record<string, BinanceFxRate> = {};
  for (const p of usdPoints) if (p.rate > 0) fx[p.date] = { from: "USD", to: "EUR", rate: 1 / p.rate };
  const convertToEur = (amount: number, currency: string, date: string) => convert(amount, currency, "EUR", date, rates);
  const prices: Record<string, number> = {}, closes: Record<string, Record<string, number>> = {};
  const today = new Date().toISOString().slice(0, 10);
  for (const coin of coins) {
    try {
      const resolution = await binanceProvider.resolve({ name: coin, preferCurrency: "EUR" });
      if (!resolution) continue;
      const [quote, candles] = await Promise.all([
        binanceProvider.quote(resolution.symbol),
        earned.has(coin) ? binanceProvider.history(resolution.symbol, new Date(earned.get(coin)!).toISOString().slice(0, 10)) : Promise.resolve([]),
      ]);
      if (quote) {
        const value = convertToEur(quote.price, quote.currency, today);
        if (value !== null && Number.isFinite(value) && value > 0) prices[coin] = value;
      }
      if (earned.has(coin)) {
        const days: Record<string, number> = {};
        for (const c of candles) if (c.date < today) {
          const value = convertToEur(c.close, resolution.currency, c.date);
          if (value !== null && Number.isFinite(value) && value > 0) days[c.date] = value;
        }
        closes[coin] = days;
      }
    } catch (e) {
      /* A STALL IS NOT A MISSING PAIR, as in Kraken's pricesFor: warned, the coin was stored
         at no market value while the holdings were still called complete. */
      if (e instanceof SourceUnreachable) throw e;
      warnings.push(`${coin}: Binance market price history could not be read (${apiError(e, "market data")}).`);
    }
  }
  return { prices, closes, fx, warnings, fxFailed };
}

/**
 * Binance's error codes, as something the reader can act on.
 *
 * -2015 is the catch-all for a rejected key: one message for a missing
 * permission and for an IP that is not whitelisted, so the sentence names both
 * rather than let the reader rule one out by a message that names only the other.
 */
function explain(code: number, msg: string): string {
  switch (code) {
    case -1021:
      /* Named as a difference, not a tolerance: this fires for a clock a second AHEAD too,
         so "more than N seconds" is wrong in one direction. */
      return "This computer's clock differs from Binance's, so Binance refused the signed request. "
        + "Turn on automatic time sync, then try again.";
    case -1022:
      return "Binance did not accept the signature, so the secret is wrong or was pasted "
        + "incompletely. Paste the secret again, whole. The key itself may be fine.";
    case -2014:
      return "Binance says the API key is not in its format. Paste the whole key from API "
        + "Management, with nothing before or after it.";
    case -2015:
      return "Binance refused the key: it is missing the 'Enable Reading' permission, or the IP "
        + "Khipu runs from is not on the key's IP whitelist. Tick the permission, or add the IP, "
        + "then try again.";
    case -1003:
      /* Binance's ban and its rate limit share this code. Only the ban names a time. */
      if (/banned until/i.test(msg)) return banSentence(null, msg);
      return "Binance is limiting requests from this IP. Wait for its rate window to reset, then "
        + "try again; another app using the same network can contribute to the limit.";
    default:
      return `Binance answered ${code}: ${msg}`;
  }
}

export const binanceAdapter: SourceAdapter = {
  id: "binance",
  name: "Binance",
  kind: "api",
  category: "broker",
  /* SHORT ON PURPOSE, as Kraken's is: the capability badges beside it already say
     accounts, transactions and holdings. What they cannot say is that the key is
     read-only, and that Khipu refuses one that can withdraw. */
  description: "Coins and cash on Binance.com, from a read-only key.",
  /* Checked against https://www.binance.com/en/support/faq/how-to-create-api-keys-on-binance-360002502072
     on 2026-11-08 (the page is dated 2026-11-06). The menu path and 'Enable Reading' are on the
     page. The trading and withdrawal checkboxes are not confirmed as labels there, so the hint
     describes them instead of quoting labels this source does not confirm. */
  setupHint:
    "Binance.com → Profile → Account → API Management → Create API. Tick 'Enable Reading' and "
    + "leave every other permission unticked, withdrawals included. Paste the API key and "
    + "the secret key.",
  capabilities: {
    accounts: true, transactions: true, balances: "reports", holdings: "reports",
    /* FALSE BECAUSE COST NEEDS THE WHOLE HISTORY. Binance gives no cost basis, and a
       trade's cost is reconstructed from every fill that built the position. */
    incremental: false,
  },
  backfill: {
    speed: "slow",
    note: "Binance has no all-trades ledger: Khipu reads each possible pair and walks its "
      + "full history, plus dated deposit, Convert and Earn windows, on every sync. The "
      + "pacing Binance asks for makes even a small account take about ten to fifteen "
      + "minutes, every time.",
  },
  credentialFields: [
    { key: "apiKey", label: "API key", type: "secret", required: true,
      placeholder: "from Binance → API Management",
      help: "Read-only: Khipu never trades or withdraws." },
    { key: "apiSecret", label: "Secret key", type: "secret", required: true,
      help: "Shown once by Binance when the key is created." },
  ],

  async test(creds: Credentials): Promise<TestResult> {
    try {
      const r = await privateGet<Restrictions>(creds, "/sapi/v1/account/apiRestrictions");
      /* REFUSED, NOT WARNED. A key that can withdraw is never stored: a stored
         credential that can move money is the one mistake here with no undo. */
      if (r.enableWithdrawals === true) {
        return {
          ok: false,
          error: "This key can withdraw, so Khipu refuses to store it. Create a new key with "
            + "withdrawals unticked.",
        };
      }
      /* PASSED ONLY ON BINANCE SAYING SO. An omitted field is Binance not answering,
         so it is refused as unshown, not read as a no and waved through. */
      if (r.enableWithdrawals !== false) return { ok: false, error: NOT_SHOWN_READ_ONLY };
      if (r.enableReading === false) {
        return {
          ok: false,
          error: "This key cannot read. Tick 'Enable Reading' on the key in API Management, "
            + "then paste it again.",
        };
      }
      if (r.enableReading !== true) return { ok: false, error: NOT_SHOWN_READ_ONLY };
      /* WARNED, NOT REFUSED: a key that trades is still a read key Khipu can use, and
         the reader is told how to narrow it. "Off" is said only when Binance said so
         for every switch; a switch it left out is not called off. */
      if (TRADING_FLAGS.some((f) => r[f] === true)) {
        return { ok: true, detail: "Read access confirmed, and withdrawals are off. This key can "
            + "also trade or move funds between Binance accounts: untick every trading permission "
            + "and any transfer permission in API Management to narrow it to read-only." };
      }
      if (TRADING_FLAGS.every((f) => r[f] === false)) {
        return { ok: true, detail: "Read access confirmed. Withdrawals and trading are both off." };
      }
      return { ok: true, detail: "Read access confirmed, and withdrawals are off. Binance's answer "
          + "left out some trading permissions, so Khipu cannot tell whether this key can trade." };
    } catch (e) {
      if (e instanceof BinanceHttpLimit && e.status === 418) {
        return { ok: false, error: banSentence(e.retryAfter, e.responseMessage) };
      }
      if (e instanceof BinanceHttpLimit) return { ok: false, error: limitSentence(e.retryAfter) };
      if (e instanceof BinanceRefusal) return { ok: false, error: explain(e.code, e.msg) };
      if (e instanceof BinanceUnusable) return { ok: false, error: e.message };
      if (e instanceof BinanceUnreachable) return { ok: false, error: `Could not reach Binance: ${e.message}` };
      const reason = e instanceof Error ? e.message : String(e);
      return { ok: false, error: `The check stopped before Binance answered: ${reason}` };
    }
  },

  async fetch(creds: Credentials): Promise<FetchResult> {
    try {
      const warnings: string[] = [];
      const spot = object(await privateGet(creds, "/api/v3/account"), "Spot account");
      const spotRows = rows(spot.balances, "Spot balances");
      const balances: BinanceMapInput["balances"] = spotRows.map((r) => ({
        asset: string(r.asset, "Spot asset"), free: numericString(r.free, "Spot free"), locked: numericString(r.locked, "Spot locked"),
      }));

      /* UNVERIFIED: Binance's SDK documents get-funding-asset as covering Pay,
         Card, Gift Card and Stock Token business assets. Whether this includes
         the ordinary Funding wallet in khipu-private#388 must be settled by the live check.
         Keep the response visible, and never claim this call alone proves coverage. */
      const funding = rows(await privatePost(creds, "/sapi/v1/asset/get-funding-asset", { needBtcValuation: "false" }), "Funding wallet");
      for (const r of funding) {
        const asset = string(r.asset, "Funding asset");
        const free = numericString(r.free, `${asset} Funding free`);
        const locked = r.locked === undefined ? "0" : numericString(r.locked, `${asset} Funding locked`);
        const frozen = r.freeze === undefined ? "0" : numericString(r.freeze, `${asset} Funding frozen`);
        const withdrawing = r.withdrawing === undefined ? "0" : numericString(r.withdrawing, `${asset} Funding withdrawing`);
        let target = balances.find((b) => b.asset === asset);
        if (!target) { target = { asset }; balances.push(target); }
        target.funding = String(Number(target.funding ?? 0) + Number(free) + Number(locked) + Number(frozen) + Number(withdrawing));
      }

      const flex = await pageEarn(creds, "/sapi/v1/simple-earn/flexible/position");
      const locked = await pageEarn(creds, "/sapi/v1/simple-earn/locked/position");
      for (const r of flex) {
        const asset = string(r.asset, "Flexible Earn asset");
        const amount = numericString(r.totalAmount, `${asset} Flexible Earn amount`);
        let target = balances.find((b) => b.asset === asset);
        if (!target) { target = { asset }; balances.push(target); }
        target.earnFlexible = String(Number(target.earnFlexible ?? 0) + Number(amount));
      }
      for (const r of locked) {
        const asset = string(r.asset, "Locked Earn asset");
        const amount = numericString(r.amount, `${asset} Locked Earn amount`);
        let target = balances.find((b) => b.asset === asset);
        if (!target) { target = { asset }; balances.push(target); }
        target.earnLocked = String(Number(target.earnLocked ?? 0) + Number(amount));
      }

      const convertRows: BinanceMapInput["convert"] = [];
      /* A 30-day window is split, not warned about, when Binance says more remains: see convertWindow. */
      const seenConvert = new Set<string>();
      for (let from = START; from < Date.now(); from += 30 * DAY) {
        const end = Math.min(Date.now(), from + 30 * DAY);
        for (const r of await convertWindow(creds, from, end, 0)) {
          if (!successfulStatus(r.orderStatus)) continue;
          /* Windows overlap by a millisecond (see convertWindow), so an order can come twice. */
          const orderId = identifier(r.orderId, "Convert order id");
          if (seenConvert.has(orderId)) continue;
          seenConvert.add(orderId);
        convertRows.push({ id: identifier(r.orderId, "Convert order id"), fromAsset: string(r.fromAsset, "Convert from asset"),
            toAsset: string(r.toAsset, "Convert to asset"), fromAmount: numericString(r.fromAmount, "Convert from amount"),
            toAmount: numericString(r.toAmount, "Convert to amount"), time: timestamp(r.createTime, "Convert time") });
        }
      }

      const fiat: NonNullable<BinanceMapInput["fiat"]> = [];
      for (const type of ["0", "1"] as const) {
        for (const r of await fiatRows(creds, "/sapi/v1/fiat/orders", type)) {
          if (!successfulStatus(r.status)) continue;
          /* `amount` IS NET OF THE FEE: Binance's docs call it the "actual amount (after fee
             deduction)". A deposit's is what arrived, so it is booked as it is. A withdrawal
             took that plus the fee out of the account, so the fee is added back; booked at
             `amount`, every withdrawal understated what left by its fee. */
          const fee = Number(numericString(r.totalFee, "fiat order totalFee"));
          const net = Number(numericString(r.amount, "fiat order amount"));
          const asset = string(r.fiatCurrency, "fiat order currency");
          fiat.push({ id: string(r.orderNo, "fiat order id"), asset, amount: String(type === "1" ? Number((net + fee).toFixed(8)) : net),
            time: timestamp(r.createTime, "fiat order time"), kind: type === "1" ? "withdrawal" : "deposit" });
        }
      }
      for (const type of ["0", "1"] as const) {
        for (const r of await fiatRows(creds, "/sapi/v1/fiat/payments", type)) {
          if (!successfulStatus(r.status)) continue;
          numericString(r.totalFee, "fiat payment totalFee");
          if (type === "0") fiat.push({ id: string(r.orderNo, "fiat payment id"), asset: string(r.fiatCurrency, "fiat payment currency"),
            amount: numericString(r.sourceAmount, "fiat payment source amount"), time: timestamp(r.createTime, "fiat payment time"), kind: "card",
            cryptoAsset: string(r.cryptoCurrency, "fiat payment crypto currency"), cryptoAmount: numericString(r.obtainAmount, "fiat payment crypto amount"),
            paymentMethod: typeof r.paymentMethod === "string" ? r.paymentMethod : undefined });
          else warnings.push(`Binance fiat sell ${String(r.orderNo ?? "(unknown)")} completed; the mapper has no fiat-sell payment input.`);
        }
      }

      const deposits: NonNullable<BinanceMapInput["deposits"]> = [];
      for (const r of await historyRows(creds, "/sapi/v1/capital/deposit/hisrec")) {
        if (![1, 6].includes(finite(r.status, "deposit status"))) continue;
      deposits.push({ id: identifier(r.id ?? r.txId, "deposit id"), asset: string(r.coin, "deposit coin"), amount: numericString(r.amount, "deposit amount"),
          time: timestamp(r.insertTime, "deposit time") });
      }
      const withdrawals: NonNullable<BinanceMapInput["withdrawals"]> = [];
      for (const r of await historyRows(creds, "/sapi/v1/capital/withdraw/history")) {
        if (finite(r.status, "withdrawal status") !== 6) continue;
      withdrawals.push({ id: identifier(r.id, "withdrawal id"), asset: string(r.coin, "withdrawal coin"), amount: numericString(r.amount, "withdrawal amount"),
          time: timestamp(utcMillis(string(r.applyTime, "withdrawal time")), "withdrawal time") });
      }

      const rewards: NonNullable<BinanceMapInput["rewards"]> = [];
      const earned = new Map<string, number>();
      const rewardRows = [
        /* type is MANDATORY on the flexible endpoint, despite reading as a filter: without
           it Binance answers -1102 and the sync stops, found in testing. ALL asks
           for every reward kind at once; each row still names its own type, and the id
           below carries it, so kinds cannot collide. The locked endpoint takes no type. */
        ...await earnRewards(creds, "/sapi/v1/simple-earn/flexible/history/rewardsRecord", { type: "ALL" }),
        ...await earnRewards(creds, "/sapi/v1/simple-earn/locked/history/rewardsRecord"),
      ];
      for (const r of rewardRows) {
        const asset = string(r.asset, "Earn reward asset"), amount = numericString(r.rewards ?? r.amount, `${asset} Earn reward amount`);
        const time = timestamp(r.time, "Earn reward time");
        /* NEITHER ID IS GUARANTEED. A real account returned a reward row with no projectId
           and no positionId, and requiring one stopped the whole sync over money that was
           received. With neither, the amount stands in: it is fixed once paid, so the id is
           the same on every sync. Two rewards alike in asset, kind, millisecond and amount
           would share it; that is the cost, and it is the narrowest key the row allows. */
        const where = r.projectId ?? r.positionId;
        const project = (typeof where === "string" && where.length > 0) || (typeof where === "number" && Number.isSafeInteger(where))
          ? String(where) : `amount${amount}`;
        const kind = string(r.type, "Earn reward type");
        const id = `${asset}-${project}-${kind}-${time}`;
        rewards.push({ id, asset, amount, time });
        earned.set(asset, Math.min(earned.get(asset) ?? Infinity, time));
      }

      /* A zero row is not evidence the account ever used the coin; scanning it
         created one delisted-pair warning for every asset Binance lists at zero. */
      const activeAssets = new Set<string>();
      for (const b of balances) if ([b.free, b.locked, b.funding, b.earnFlexible, b.earnLocked].some((v) => Number(v ?? 0) !== 0)) activeAssets.add(b.asset);
      for (const c of convertRows) { activeAssets.add(c.fromAsset); activeAssets.add(c.toAsset); }
      for (const f of fiat) { activeAssets.add(f.asset); if (f.cryptoAsset) activeAssets.add(f.cryptoAsset); }
      for (const d of deposits) activeAssets.add(d.asset);
      for (const w of withdrawals) activeAssets.add(w.asset);
      for (const r of rewards) activeAssets.add(r.asset);

      const trades: Trade[] = [];
      const symbols = (await getBinanceSymbols()).map((s) => ({
        symbol: string(s.symbol, "exchangeInfo symbol"),
        base: string(s.baseAsset, "exchangeInfo base asset"),
        quote: string(s.quoteAsset, "exchangeInfo quote asset"),
      }));
      const activeCoins = [...activeAssets].filter((a) => !FIAT.has(a));
      const candidates = new Map<string, { base: string; quote: string }>();
      for (const pair of symbols) if (activeAssets.has(pair.base) || activeAssets.has(pair.quote)) {
        candidates.set(pair.symbol, { base: pair.base, quote: pair.quote });
      }
      const listedFor = new Set<string>();
      for (const pair of symbols) for (const coin of activeCoins) {
        if (pair.base === coin || pair.quote === coin) listedFor.add(coin);
      }
      for (const coin of activeCoins) for (const quote of QUOTES) {
        if (coin === quote) continue;
        const pair = symbols.find((p) => p.base === coin && p.quote === quote);
        candidates.set(pair?.symbol ?? `${coin}${quote}`, pair
          ? { base: pair.base, quote: pair.quote } : { base: coin, quote });
      }
      const delisted = new Set<string>();
      /* Pairs refused as unknown for a coin Binance still lists. Most never existed (every
         coin is tried against every quote); some, like ETHBUSD, are delisted and held fills
         that can no longer be read. Which is which cannot be told, so they are named only
         for a coin whose trades fail to explain its balance, after mapping. */
      const refused = new Map<string, string[]>();
      for (const [symbol, pair] of candidates) {
        try { trades.push(...await walkTrades(creds, symbol, pair.base, pair.quote)); }
        catch (e) {
          if (e instanceof BinanceRefusal && e.code === -1121) {
            const coin = activeCoins.find((c) => pair.base === c) ?? activeCoins.find((c) => pair.quote === c);
            if (coin && !listedFor.has(coin)) delisted.add(coin);
            else if (coin) refused.set(coin, [...refused.get(coin) ?? [], symbol]);
          } else throw e;
        }
      }
      for (const coin of delisted) warnings.push(`${coin}: no readable spot history was found (a pair may be delisted); costs may be incomplete.`);

      for (const b of balances) if (activeAssets.has(b.asset) && /^LD[A-Z0-9]+$/.test(b.asset)) {
        /* UNVERIFIED: saved endpoint research has no authoritative mapping from
           Binance's LD* Spot asset codes to their underlying Earn positions. Keep
           the reported asset instead of stripping a prefix and risking a false coin. */
        warnings.push(`Binance Spot reports ${b.asset}; its relationship to Simple Earn is unverified, so it is kept as reported.`);
      }

      const firstActivity = [
        ...trades.map((r) => r.time), ...convertRows.map((r) => r.time), ...fiat.map((r) => r.time),
        ...deposits.map((r) => r.time), ...withdrawals.map((r) => r.time), ...rewards.map((r) => r.time),
      ];
      const priced = await priceData(activeAssets, earned, firstActivity);
      const input: BinanceMapInput = { balances, trades, convert: convertRows, fiat, deposits, withdrawals, rewards,
        prices: priced.prices, closes: priced.closes, fx: priced.fx, reportingCurrency: "EUR", asOf: new Date().toISOString().slice(0, 10) };
      const mapped = mapBinance(input);
      for (const [coin, pairs] of refused) {
        const costed = mapped.holdings.some((h) => h.name === coin && h.costBasis !== undefined);
        if (costed || !mapped.holdings.some((h) => h.name === coin)) continue;
        warnings.push(`${coin}: Binance did not recognise ${pairs.join(", ")}. If any was delisted, its fills `
          + "can no longer be read and are missing from this coin's cost.");
      }
      return { ...mapped, holdingsComplete: true, warnings: [...warnings, ...priced.warnings,
        ...(priced.fxFailed ? mapped.warnings.filter((w) => !/USD to EUR FX rate/i.test(w)) : mapped.warnings)] };
    } catch (e) {
      if (e instanceof BinanceRefusal) throw new Error(explain(e.code, e.msg));
      if (e instanceof BinanceUnusable) throw new Error(e.message);
      if (e instanceof BinanceUnreachable) throw new Error(`Could not reach Binance: ${e.message}`);
      throw e;
    }
  },
};

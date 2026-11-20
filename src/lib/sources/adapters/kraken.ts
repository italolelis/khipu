import {
  coinCode, isAsset, KRAKEN_DEPOSIT, KRAKEN_WITHDRAWAL, mapKraken, quoteOf, type LedgerEntry,
} from "../kraken/map";
import { isReward } from "@/lib/rewards";
import { nextNonce, signKraken } from "../kraken/sign";
import type { Credentials, FetchResult, SourceAdapter, TestResult } from "../types";
import { bounded, SourceUnreachable } from "../timeout";

/* ---------------------------------------------------------------------------
   Kraken, over its read-only REST API.

   THE API, NOT A CSV, because Kraken offers one that fits exactly: granular
   key permissions, so a key can read balances and the ledger and do nothing
   else — no trading, no withdrawals. Two are needed, named as the docs name
   them: "Funds permissions - Query" for `Balance`, and "Data - Query ledger
   entries" for `Ledgers`. docs.kraken.com, fetched 2026-09-30.

   THIS FILE ONLY MOVES BYTES. What a ledger entry means — which legs are one
   trade, where the fee goes, what a position cost — is `kraken/map.ts`, pure
   and tested against literals. Signing is `kraken/sign.ts`, tested against
   Kraken's own published vector.

   THE WHOLE LEDGER, EVERY SYNC, and that is what `incremental: false` says.
   A position's cost is the FIFO remainder of every trade that built it, so a
   window of recent entries cannot state one. Fifty entries a page; a personal
   account is tens of pages at most. The walk is paced for Kraken's rate
   limit, which is why a first sync is slow and says so.
--------------------------------------------------------------------------- */

const API = "https://api.kraken.com";

/**
 * How long to wait, and why each wait exists.
 *
 *   page     between ledger pages. The arithmetic, from Kraken's rate-limit
 *            page (fetched 2026-10-01): a ledger call adds 2 to a counter
 *            capped at 15 on the Starter tier, which decays by 0.33 a second.
 *            Break-even is 2 / 0.33 ≈ 6.1 s. The first version waited three,
 *            claimed that stayed under the ceiling, and netted about +1 a page
 *            — hitting the cap after roughly thirteen pages, on exactly the
 *            long histories that most need a complete walk. Starter is where a
 *            new personal account begins; faster tiers are covered by this.
 *   public   Kraken's public endpoints allow about one call a second.
 *   retry    after "EAPI:Rate limit exceeded" or "EService: Throttled", once.
 *
 * AN OBJECT RATHER THAN CONSTANTS so the adapter's own test can set them to
 * zero. That test exists to prove the walk stops at the right page and keeps
 * every entry — the property whose failure silently drops the oldest trades,
 * which are exactly the ones a cost basis is built from — and a test that has
 * to sleep through the real pacing is one nobody runs.
 */
export const pacing = { page: 6500, public: 1100, retry: 15_000 };
/** 20,000 entries. A cap exists so a runaway walk ends; it says so if reached. */
const MAX_PAGES = 400;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type KrakenResponse<T> = { error?: string[]; result?: T };

/**
 * Kraken's error codes, as something the reader can act on.
 *
 * "EAPI:Invalid key" is the one that matters: it is also what a wrong
 * signature produces, so the message says to check the paste rather than
 * implying the key itself was revoked.
 */
function explain(errors: string[]): string {
  const e = errors.join("; ");
  if (/Permission denied/i.test(e)) {
    return "Kraken refused the request: the key is missing a permission. It needs "
      + "'Funds permissions - Query' and 'Data - Query ledger entries'.";
  }
  if (/Invalid key/i.test(e)) {
    return "Kraken did not accept the key and secret. Check both were pasted whole — "
      + "the private key ends in '==' — and that the key has not been deleted.";
  }
  if (/Invalid nonce/i.test(e)) {
    return "Kraken rejected the request order (invalid nonce). If this key is also used by "
      + "another app, give Khipu a key of its own.";
  }
  return `Kraken answered: ${e}`;
}

async function unwrap<T>(res: Response): Promise<T> {
  if (!res.ok && res.status !== 200) throw new Error(`Kraken returned HTTP ${res.status}.`);
  const body = (await res.json()) as KrakenResponse<T>;
  if (body.error?.length) {
    const err = new Error(explain(body.error));
    (err as Error & { codes?: string[] }).codes = body.error;
    throw err;
  }
  if (!body.result) throw new Error("Kraken returned no result.");
  return body.result;
}

/* Each request is bounded where it is made, body read included, so a server that
   stalls mid-answer is named as unreachable too. A private POST builds its nonce
   before this, so a retry that re-enters privatePost gets a fresh one. */
async function publicGet<T>(path: string, params: Record<string, string> = {}): Promise<T> {
  const qs = new URLSearchParams(params).toString();
  return bounded("Kraken", async (signal) =>
    unwrap<T>(await fetch(`${API}/0/public/${path}${qs ? `?${qs}` : ""}`, { signal })));
}

async function privatePost<T>(
  creds: Credentials, method: string, params: Record<string, string> = {},
): Promise<T> {
  const path = `/0/private/${method}`;
  const nonce = nextNonce();
  const body = new URLSearchParams({ nonce, ...params }).toString();
  return bounded("Kraken", async (signal) => unwrap<T>(await fetch(`${API}${path}`, {
    method: "POST",
    headers: {
      "API-Key": creds.apiKey ?? "",
      "API-Sign": signKraken(path, nonce, body, creds.apiSecret ?? ""),
      "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
    },
    body,
    signal,
  })));
}

/**
 * Private POST, with one patient retry on Kraken's rate limit.
 *
 * A NEW NONCE ON THE RETRY, which is why this re-enters `privatePost` rather
 * than re-sending the request: Kraken rejects a nonce it has already seen.
 */
async function privateWithRetry<T>(
  creds: Credentials, method: string, params: Record<string, string> = {},
): Promise<T> {
  try {
    return await privatePost<T>(creds, method, params);
  } catch (e) {
    const codes = (e as Error & { codes?: string[] }).codes ?? [];
    /* BOTH OF KRAKEN'S REFUSALS. "EService: Throttled" is the one for
       concurrent requests, and retrying only the rate limit let it abort a
       sync one pause would have saved. */
    if (!codes.some((c) => /Rate limit|Throttled/i.test(c))) throw e;
    await sleep(pacing.retry);
    return privatePost<T>(creds, method, params);
  }
}

type RawLedger = Omit<LedgerEntry, "id" | "time"> & { time: number | string };

async function walkLedger(creds: Credentials): Promise<{ entries: LedgerEntry[]; warnings: string[] }> {
  /* KEYED BY LEDGER ID, because the walk pages by OFFSET over a newest-first
     stream that can grow while it runs. An entry posted mid-walk shifts every
     offset by one and the entry at a page boundary comes back twice — and a
     duplicated trade leg makes three legs under one refid, which the mapper
     refuses as unpaired, dropping a real trade and the cost it carried. */
  const byId = new Map<string, LedgerEntry>();
  const warnings: string[] = [];
  let ofs = 0, count = Infinity, pages = 0;
  while (ofs < count && pages < MAX_PAGES) {
    if (pages > 0) await sleep(pacing.page);
    const page = await privateWithRetry<{ ledger: Record<string, RawLedger>; count: number }>(
      creds, "Ledgers", { ofs: String(ofs) },
    );
    pages++;
    count = page.count;
    const rows = Object.entries(page.ledger ?? {});
    if (!rows.length) break;
    for (const [id, r] of rows) byId.set(id, { ...r, id, time: Number(r.time) });
    ofs += rows.length;
  }
  const entries = [...byId.values()];
  if (ofs < count) {
    warnings.push(`The ledger stopped after ${entries.length} of ${count} entries — the `
      + `${MAX_PAGES}-page ceiling. Older history was not read, so costs may be incomplete.`);
  }
  return { entries, warnings };
}

/**
 * The coins actually held, by normalised code, once each.
 *
 * Kraken's Balance lists assets at zero and a staked balance under its own
 * code. Taken verbatim, every sync paid about a second per dead asset in
 * ticker calls, and the Test reported "20 coins held" for an account with two.
 */
function heldCoins(balances: Record<string, string>, alt: Record<string, string>): string[] {
  const held = new Map<string, number>();
  for (const [raw, amount] of Object.entries(balances)) {
    if (!isAsset(raw)) continue;
    const { code, fiat } = coinCode(raw, alt);
    if (!fiat) held.set(code, (held.get(code) ?? 0) + (Number(amount) || 0));
  }
  return [...held].filter(([, q]) => q > 1e-9).map(([c]) => c);
}

/** Kraken's own name for a coin, which is what its pairs are built from. */
const PAIR_BASE: Record<string, string> = { BTC: "XBT", DOGE: "XDG" };

/**
 * One unit of each held coin, in the quote fiat, from Kraken's own ticker.
 *
 * WHY PRICE HERE WHEN THE APP PRICES COINS ANYWAY. The price sync values coins
 * against Binance later, and wins. This is for the one case it cannot help:
 * a coin whose cost is unknown needs a `value` NOW, and the only honest figure
 * for it is market — without one it would be carried at the cost of whatever
 * trades were seen, which understates it. One pair at a time, because Kraken
 * returns pairs under its own canonical names rather than the ones requested.
 */
async function pricesFor(coins: string[], quote: string): Promise<Record<string, number>> {
  const prices: Record<string, number> = {};
  for (const [i, c] of coins.entries()) {
    if (i > 0) await sleep(pacing.public);
    try {
      const r = await publicGet<Record<string, { c?: [string, string] }>>(
        "Ticker", { pair: `${PAIR_BASE[c] ?? c}${quote}` },
      );
      const last = Number(Object.values(r)[0]?.c?.[0]);
      if (Number.isFinite(last) && last > 0) prices[c] = last;
    } catch (e) {
      /* A STALL IS NOT A MISSING PAIR. Swallowed here, a timeout read as "Kraken
         has no EUR price" and carried the coin at nothing: a false reason. */
      if (e instanceof SourceUnreachable) throw e;
      /* No pair in this fiat. The mapper names the coin and what it did instead. */
    }
  }
  return prices;
}

/**
 * Each rewarded coin's daily closes in the quote fiat, from the day its first
 * reward arrived — what a Reward cost, by `GLOSSARY.md` § Reward.
 *
 * KRAKEN'S OWN MARKET, because the reward arrived there and a close from
 * another venue would be a second source for the same fact. Daily candles
 * start at 00:00 UTC, which is the same day `kraken/map.ts` files a ledger
 * entry under.
 *
 * ONLY FINISHED DAYS. The newest candle is still trading, and its "close" is
 * the price this minute; `last` is Kraken's own word for the newest finished
 * one. The importer never rewrites `price_per_share` on a re-sync, so a basis
 * taken from a half-day would be frozen at whatever minute the sync ran. A
 * reward from today is refused for now, by name, and costed by tomorrow's.
 *
 * AT MOST 720 CANDLES, Kraken's cap, so a reward older than about two years
 * finds no close and is refused rather than costed at zero.
 */
async function closesFor(
  first: Map<string, number>, quote: string,
): Promise<Record<string, Record<string, number>>> {
  const closes: Record<string, Record<string, number>> = {};
  for (const [i, [c, since]] of [...first].entries()) {
    if (i > 0) await sleep(pacing.public);
    try {
      const r = await publicGet<Record<string, unknown>>(
        "OHLC", { pair: `${PAIR_BASE[c] ?? c}${quote}`, interval: "1440", since: String(since - 86_400) },
      );
      const last = Number(r.last);
      const candles = Object.entries(r).find(([k]) => k !== "last")?.[1] as
        Array<[number, string, string, string, string]> | undefined;
      const days: Record<string, number> = {};
      for (const [time, , , , close] of candles ?? []) {
        if (!(time <= last)) continue;
        const v = Number(close);
        if (Number.isFinite(v) && v > 0) days[new Date(time * 1000).toISOString().slice(0, 10)] = v;
      }
      closes[c] = days;
    } catch (e) {
      if (e instanceof SourceUnreachable) throw e; // a stall, not a missing pair: see pricesFor
      /* No pair in this fiat. The mapper refuses each reward by name. */
    }
  }
  return closes;
}

/** The coins that earned a reward, each with the time of its first one. */
function rewarded(entries: LedgerEntry[], alt: Record<string, string>): Map<string, number> {
  const first = new Map<string, number>();
  for (const e of entries) {
    if (e.type !== "staking" || e.subtype !== "") continue;
    const { code, fiat } = coinCode(e.asset, alt);
    if (fiat) continue;
    first.set(code, Math.min(first.get(code) ?? Infinity, Math.floor(e.time)));
  }
  return first;
}

async function altnames(): Promise<Record<string, string>> {
  const assets = await publicGet<Record<string, { altname: string }>>("Assets");
  return Object.fromEntries(Object.entries(assets).map(([k, v]) => [k, v.altname]));
}

export const krakenAdapter: SourceAdapter = {
  id: "kraken",
  name: "Kraken",
  kind: "api",
  category: "broker",
  /* Every row `kraken/map.ts` emits internal, recognised from its own wording: the
     cash legs (whose bank side is the transfer) and staking rewards (no money moved).
     Without this the one-off upgrade could not attribute a stored Kraken flag, cleared
     it, and a deposit counted as income until the next sync. */
  flagsInternal: (row) =>
    row.description === KRAKEN_DEPOSIT || row.description === KRAKEN_WITHDRAWAL
    || isReward(row.description),
  /* SHORT ON PURPOSE. The Connections reading is held to the word budget, and
     the capability badges beside this already say accounts, transactions and
     holdings. What they cannot say is that the key is read-only. */
  description: "Coins, cash and the full trade ledger, from a read-only key.",
  setupHint:
    "Kraken Pro → Settings → API → Create API key. Tick only 'Funds permissions - Query' "
    + "and 'Data - Query ledger entries' — nothing that can trade or withdraw. Paste the "
    + "API key and the private key.",
  capabilities: {
    accounts: true, transactions: true, balances: "reports", holdings: "reports",
    /* FALSE BECAUSE COST NEEDS THE WHOLE HISTORY. See the file header. */
    incremental: false,
  },
  backfill: {
    speed: "slow",
    note: "Kraken paces how fast its ledger can be read — about fifty entries every six "
      + "seconds on a new account — and every sync reads all of it so each coin's cost is "
      + "complete. A long history takes a few minutes.",
  },
  credentialFields: [
    { key: "apiKey", label: "API key", type: "secret", required: true,
      placeholder: "from Kraken Pro → Settings → API",
      help: "Read-only: Khipu never trades or withdraws." },
    { key: "apiSecret", label: "Private key", type: "secret", required: true,
      help: "Shown once by Kraken when the key is created. It ends in '=='." },
  ],

  async test(creds: Credentials): Promise<TestResult> {
    try {
      const alt = await altnames();
      const balances = await privatePost<Record<string, string>>(creds, "Balance");
      /* THE LEDGER IS CHECKED TOO, because the two permissions are separate and
         a key with only one would pass a balance-only test, then fail every
         sync with nothing but positions and no history behind them. */
      const ledger = await privatePost<{ count: number }>(creds, "Ledgers", { ofs: "0" });
      const coins = heldCoins(balances, alt).length;
      return {
        ok: true,
        detail: `${coins} ${coins === 1 ? "coin" : "coins"} held · ${ledger.count} ledger `
          + `${ledger.count === 1 ? "entry" : "entries"} readable`,
      };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  },

  async fetch(creds: Credentials): Promise<FetchResult> {
    const alt = await altnames();
    const balances = await privateWithRetry<Record<string, string>>(creds, "Balance");
    const { entries, warnings } = await walkLedger(creds);

    const quote = quoteOf(balances, entries, alt);
    const prices = await pricesFor(heldCoins(balances, alt), quote);
    const closes = await closesFor(rewarded(entries, alt), quote);

    const result = mapKraken({
      balances, ledger: entries, altnames: alt, prices, closes, quote,
      asOf: new Date().toISOString().slice(0, 10),
    });
    /* COMPLETE, because `Balance` answered — a failure there throws before
       this line. So an account whose last coin was sold reports an empty set
       and the importer clears it, rather than keeping the coin for ever. */
    return { ...result, holdingsComplete: true, warnings: [...warnings, ...result.warnings] };
  },
};

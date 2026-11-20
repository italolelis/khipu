import { buildLots, type LotTrade } from "@/lib/lots";
import { isReward, REWARD_PREFIX, rewardBasis } from "@/lib/rewards";

/* The wording of Kraken's own cash legs, exported because the adapter's
   `flagsInternal` reads it back: the upgrade (ADR-0026) attributes a stored flag to
   the adapter only when the adapter can recognise the row from its text, and a
   literal copied into the adapter would drift from the one written here. */
export const KRAKEN_DEPOSIT = "Deposit to Kraken";
export const KRAKEN_WITHDRAWAL = "Withdrawal from Kraken";
import type { FetchResult, RawAccount, RawHolding, RawTransaction } from "../types";

/* ---------------------------------------------------------------------------
   Kraken's balances and ledger, as accounts, trades and positions.

   PURE ON PURPOSE, AND THIS IS THE AGREED SEAM. Arrays in, a `FetchResult`
   out: no network, no clock, no database. Every way this source goes wrong is
   a believable number rather than an error, so the whole decision lives where
   it can be tested against literals and the adapter only moves bytes.

   THE LEDGER, NOT THE TRADE HISTORY. `Ledgers` is one paginated stream holding
   every movement — trades, deposits, withdrawals, staking — so one walk covers
   all of it. A spot trade appears as TWO entries sharing a `refid`: the fiat
   leg and the coin leg. Pairing them gives the quantity, the execution price
   and the fee with nothing inferred.

   THE FEE IS SEPARATE FROM THE AMOUNT, which is the opposite of bunq's export
   and the thing most likely to be got wrong by analogy. Kraken's own example
   is a GBP leg of `-24.5000` with a `0.0490` fee, and the resulting balance
   moves by both. So cash moved is `amount - fee` on every leg, the coin that
   actually arrived is `amount - fee` on the coin leg, and the execution price
   is the fiat AMOUNT over the coin AMOUNT — before either fee.

   POSITIONS ARE WHAT KRAKEN REPORTS, NOT A RECONSTRUCTION. `Balance` is the
   truth as of now; the ledger explains it. Where the trades fully explain a
   coin, its cost is the FIFO remainder from `lib/lots.ts` — the same code, and
   the same order, the Realised screen uses — so the two cannot disagree.
   Where they do not, because coins arrived by staking or a transfer in, there
   is no cost to claim, and the position is valued at market instead of at
   zero. `portfolio.ts` reads cost as `costBasis ?? value`, so a zero `value`
   would report the coin's whole worth as gain for ever.
--------------------------------------------------------------------------- */

/** One entry of `POST /0/private/Ledgers`, with the ledger id it was keyed by. */
export type LedgerEntry = {
  id: string;
  refid: string;
  /** Unix seconds, fractional. */
  time: number;
  type: string;
  subtype: string;
  aclass: string;
  /** Kraken's code: `ZEUR`, `XXBT`, `ETH.F`. */
  asset: string;
  /** Strings, as Kraken sends them. Parsed once, here. */
  amount: string;
  fee: string;
  balance: string;
};

export type MapInput = {
  /** `POST /0/private/Balance` → `result`, verbatim. */
  balances: Record<string, string>;
  ledger: LedgerEntry[];
  /** `GET /0/public/Assets` → code to `altname`. `XXBT` → `XBT`. */
  altnames: Record<string, string>;
  /** Price of one unit of each coin, by normalised code, in `quote`. */
  prices: Record<string, number>;
  /**
   * Each rewarded coin's daily close in `quote`, by normalised code then
   * YYYY-MM-DD — what a Reward is worth on the day it arrived, and therefore
   * what it cost (`GLOSSARY.md` § Reward). A day missing here is a reward
   * refused, never one given a basis of zero.
   */
  closes: Record<string, Record<string, number>>;
  /** The fiat positions are valued and costed in. */
  quote: string;
  /** YYYY-MM-DD, for the market value's stamp. The caller owns the clock. */
  asOf: string;
};

/**
 * Kraken's fiat currencies, named.
 *
 * A LIST AND NOT AN ISO LOOKUP, because some coin tickers ARE ISO codes. `MNT`
 * is both the Mongolian tögrög and Mantle, which Kraken lists, so asking
 * `Intl` would have filed a Mantle position as cash in tögrög. A fiat Kraken
 * adds later falls through to "coin", fails to price, and says so — the loud
 * failure rather than the quiet one.
 */
export const KRAKEN_FIAT = new Set(["EUR", "USD", "GBP", "CHF", "CAD", "JPY", "AUD", "AED"]);

/**
 * Where Kraken's name for an asset is not the one the rest of the world uses.
 *
 * XBT is Kraken's Bitcoin and XDG its Dogecoin; the pricer, and every Binance
 * pair, say BTC and DOGE. ETH2 was the beacon-chain stake of the one ETH.
 */
const RENAME: Record<string, string> = { XBT: "BTC", XDG: "DOGE", ETH2: "ETH" };

/**
 * Balances that are not assets, by KRAKEN'S code. KFEE is fee credit — points,
 * not a coin.
 *
 * MATCHED BEFORE NORMALISING, NOT AFTER. Kraken's `Assets` gives KFEE the
 * altname `FEE`, so a check on the normalised code never fired and fee credit
 * arrived as a coin called FEE. The test fixture lacked KFEE, so the lookup fell
 * back to the raw code and the guard passed against a shape the live endpoint
 * does not have. Checked against the live endpoint 2026-10-01.
 */
export const NOT_ASSETS = new Set(["KFEE"]);
export const isAsset = (raw: string) => !NOT_ASSETS.has(raw.split(".")[0]!);

/** Below this a coin balance is rounding, not a position. */
const DUST = 1e-9;

/**
 * A Kraken asset code, as the ticker the pricer knows and whether it is cash.
 *
 * THE SUFFIX IS A STATE, NOT A COIN. `ETH.F` is ETH in flexible earn, `DOT.S`
 * is DOT staked, `EUR.HOLD` is euros held against an order. Each is the asset
 * it names, so it is folded into it — read as distinct coins they would be
 * priced separately, fail to resolve, and split one position into several.
 */
export function coinCode(raw: string, altnames: Record<string, string>): { code: string; fiat: boolean } {
  const base = raw.split(".")[0]!;
  const alt = altnames[base] ?? altnames[raw] ?? base;
  const code = RENAME[alt] ?? alt;
  return { code, fiat: KRAKEN_FIAT.has(code) };
}

/* Kraken keeps four decimals of fiat and up to ten of a coin. Sums of parsed
   decimals leave float residue — 0.01 - 0.00002 is 0.009980000000000001 — and
   that residue would be stored, compared and summed. Rounded to what the
   source actually records, it is the number the ledger holds. */
const money = (n: number) => Math.round(n * 1e4) / 1e4;
const units = (n: number) => Math.round(n * 1e10) / 1e10;
const num = (s: string) => {
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};
/**
 * A price as a sentence writes it: cents above one unit of fiat, and enough
 * significant digits below it for a coin worth cents to still say something.
 * Only the DESCRIPTION — `pricePerShare` keeps the full figure returns use.
 */
const readablePrice = (p: number) =>
  p >= 1 ? p.toFixed(2) : String(Number(p.toPrecision(4)));
/** A coin quantity for a sentence: two significant figures, never ten decimals. */
const readableUnits = (n: number) => String(Number(n.toPrecision(2)));
const dayOf = (time: number) => new Date(time * 1000).toISOString().slice(0, 10);

/** Counts of what was read and deliberately not imported, by what it is. */
class Skipped {
  private counts = new Map<string, [number, string, string]>();
  add(key: string, one: string, many = `${one}s`) {
    const c = this.counts.get(key) ?? [0, one, many];
    c[0]++;
    this.counts.set(key, c);
  }
  get size() { return this.counts.size; }
  toString() {
    return [...this.counts.values()].map(([n, one, many]) => `${n} ${n === 1 ? one : many}`).join(", ");
  }
}

/**
 * The fiat positions are costed and valued in.
 *
 * THE ONE TRADED IN, FIRST. A cost is a number in one currency, and the
 * evidence of which one is where the money actually changed hands — a few
 * dollars left on the side does not make euro purchases dollar positions.
 * Failing trades, the fiat actually held. Failing both — coins deposited from
 * a wallet and never traded — there is no evidence, and EUR is a stated
 * default rather than an inference; the price sync revalues every coin in the
 * app's own base currency regardless.
 */
export function quoteOf(
  balances: Record<string, string>, ledger: LedgerEntry[], altnames: Record<string, string>,
): string {
  const traded = new Map<string, number>();
  for (const e of ledger) {
    if (e.type !== "trade") continue;
    const { code: c, fiat } = coinCode(e.asset, altnames);
    if (fiat) traded.set(c, (traded.get(c) ?? 0) + 1);
  }
  const most = (m: Map<string, number>) =>
    [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];

  const byTrades = most(traded);
  if (byTrades) return byTrades;

  const held = new Map<string, number>();
  for (const [raw, amount] of Object.entries(balances)) {
    const { code: c, fiat } = coinCode(raw, altnames);
    if (fiat && num(amount) > 0) held.set(c, (held.get(c) ?? 0) + num(amount));
  }
  return most(held) ?? "EUR";
}

export function mapKraken(input: MapInput): FetchResult {
  const { altnames, quote } = input;
  const code = (raw: string) => coinCode(raw, altnames);
  const warnings: string[] = [];
  const transactions: RawTransaction[] = [];
  const skipped = new Skipped();

  /* ----------------------------- the ledger ------------------------------ */

  /* OLDEST FIRST, BECAUSE KRAKEN SENDS NEWEST FIRST. `buildLots` sorts by date
     and keeps the given order within a day, so a morning buy and an afternoon
     sell handed over newest-first replay the sell first — it finds too little
     to consume, is refused, and the position loses its cost. The transactions
     are also STORED in this order, and `lotsFor` breaks same-day ties by row
     id, so the Realised screen would replay them backwards too. */
  const chronological = [...input.ledger].sort((a, b) => a.time - b.time);
  const byRef = new Map<string, LedgerEntry[]>();
  for (const e of chronological) {
    const list = byRef.get(e.refid) ?? [];
    list.push(e);
    byRef.set(e.refid, list);
  }

  for (const [refid, legs] of byRef) {
    const type = legs[0]!.type;

    if (type === "trade") {
      const fiat = legs.filter((l) => code(l.asset).fiat);
      const coins = legs.filter((l) => !code(l.asset).fiat);
      if (legs.length !== 2) { skipped.add("unpaired", "unpaired trade entry", "unpaired trade entries"); continue; }
      /* NO FIAT LEG MEANS NO PRICE ANYBODY RECORDED. Valuing BTC-for-ETH would
         mean pricing both sides at a rate that is nowhere in the data. */
      if (coins.length === 2) { skipped.add("swap", "coin-for-coin trade"); continue; }
      if (fiat.length === 2) { skipped.add("fx", "currency conversion"); continue; }

      const f = fiat[0]!, k = coins[0]!;
      const cash = money(num(f.amount) - num(f.fee));
      const quantity = units(num(k.amount) - num(k.fee));
      const coinAmount = Math.abs(num(k.amount));
      /* ONE SIDE IN, ONE SIDE OUT. A trade whose cash and coin move the same
         way is not something the fields can mean; refusing it is cheaper than
         discovering later what it was. */
      if (!coinAmount || Math.sign(cash) === Math.sign(quantity)) {
        skipped.add("odd", "trade whose legs move the same way", "trades whose legs move the same way");
        continue;
      }
      const price = units(Math.abs(num(f.amount)) / coinAmount);
      const c = code(k.asset).code, currency = code(f.asset).code;
      const side = quantity > 0 ? "BUY" : "SELL";
      transactions.push({
        externalId: refid,
        accountExternalId: `spot-${currency}`,
        date: dayOf(Math.min(...legs.map((l) => l.time))),
        amount: cash,
        currency,
        /* THE LEADING BUY/SELL IS LOAD-BEARING. The priority-1 seed rule marks
           it internal, so buying a coin is never counted as spending — the
           same arrangement Trading 212's orders rely on. */
        description: `${side} ${c} ${Math.abs(quantity)} @ ${readablePrice(price)}`,
        counterparty: "Kraken",
        counterpartyIban: null,
        securityIsin: `coin:${c}`,
        quantity,
        pricePerShare: price,
      });
      continue;
    }

    if (type === "deposit" || type === "withdrawal") {
      for (const e of legs) {
        const { code: c, fiat } = code(e.asset);
        /* A COIN MOVED IN OR OUT CARRIES NO PRICE. It still changes the
           reported balance, so the position is right; its cost is what is
           unknown, and the positions below say so coin by coin. */
        if (!fiat) { skipped.add(`coin-${type}`, `coin ${type}`); continue; }
        transactions.push({
          externalId: e.id,
          accountExternalId: `spot-${c}`,
          date: dayOf(e.time),
          amount: money(num(e.amount) - num(e.fee)),
          currency: c,
          description: type === "deposit" ? KRAKEN_DEPOSIT : KRAKEN_WITHDRAWAL,
          counterparty: "Kraken",
          counterpartyIban: null,
          /* THE CORROBORATING SIDE `lib/transfers.ts` NEEDS. The money came
             from the reader's own bank; flagged here, the matching debit
             there is netted rather than counted as spending on one side and
             income on this one. */
          isInternal: true,
        });
      }
      continue;
    }

    /* A STAKING REWARD, IN THE ONE SHAPE THAT HAS BEEN SEEN (khipu-private#31). Observed
       2026-10-02 on two payouts: one row per payout, `type: "staking"` with
       an EMPTY subtype, credited to the SPOT code — `XETH`, `SOL`, no `.S` —
       and Kraken's commission in the coin as a separate `fee`, laid out like a
       trade leg. So what arrived is `amount - fee`.

       Recorded as `GLOSSARY.md` § Reward decided before any row existed:
       income at market value on the day it arrived, which is the lot's basis.
       The row moves NO MONEY — amount 0 — because none moved: written as a
       purchase it would be a contribution, and as cash it would put euros in
       an account that received none. `lib/rewards.ts` carries the rest.

       ANYTHING ELSE CALLED "staking" IS NOT READ. A subtype, a fiat credit, an
       outflow: none has been seen, and a guessed layout yields a plausible
       number rather than an error. They fall through to be counted by kind. */
    if (type === "staking" && legs.length === 1) {
      const e = legs[0]!;
      const { code: c, fiat } = code(e.asset);
      const arrived = units(num(e.amount) - num(e.fee));
      if (e.subtype === "" && !fiat && num(e.amount) > 0 && arrived > 0) {
        const day = dayOf(e.time);
        const close = input.closes[c]?.[day];
        if (!(close !== undefined && close > 0)) {
          skipped.add(`reward-unpriced-${c}`,
            `staking reward with no ${c} price for the day it arrived`,
            `staking rewards with no ${c} price for the days they arrived`);
          continue;
        }
        transactions.push({
          externalId: e.id,
          accountExternalId: `spot-${quote}`,
          date: day,
          amount: 0,
          currency: quote,
          description: `${REWARD_PREFIX} ${c} ${arrived} @ ${readablePrice(close)} · staking`,
          counterparty: "Kraken",
          counterpartyIban: null,
          securityIsin: `coin:${c}`,
          quantity: arrived,
          pricePerShare: close,
          /* No money moved, so there is nothing to categorise — and a
             countable zero would sit in Uncategorised for ever. */
          isInternal: true,
        });
        continue;
      }
    }

    /* Everything else — staking, earn, transfers between wallets, adjustments —
       moves a balance without a price. Counted by what Kraken calls it. */
    for (let i = 0; i < legs.length; i++) skipped.add(`type-${type}`, `${type} entry`, `${type} entries`);
  }

  if (skipped.size) {
    warnings.push(
      `Not imported as transactions: ${skipped}. The positions still include them, because `
      + `Kraken reports its balances — but the trade history does not explain every coin.`,
    );
  }

  /* NAMED, BECAUSE IT IS THE LIKELY REASON A WHOLE ACCOUNT HAS NO COST. The
     Kraken APP's instant Buy, Sell and Convert write `spend` and `receive`
     legs rather than `trade`, and those types are not in Kraken's Ledgers
     documentation — so their fee layout has never been observed here. Reading
     them by analogy with `trade` is the bunq lesson over again: a guessed
     layout yields a plausible number, not an error. Refused until a real row
     has been seen, and said plainly rather than left as a count. */
  if (input.ledger.some((e) => e.type === "spend" || e.type === "receive")) {
    warnings.push(
      "Some coins were bought with the Kraken app's instant Buy or Convert. Those are not "
      + "read as trades yet, so they carry no cost here. Trades made in Kraken Pro are.",
    );
  }

  /* ------------------------------ positions ------------------------------ */

  const held = new Map<string, number>();
  const cash = new Map<string, number>();
  for (const [raw, amount] of Object.entries(input.balances)) {
    if (!isAsset(raw)) continue;
    const { code: c, fiat } = code(raw);
    const into = fiat ? cash : held;
    into.set(c, (into.get(c) ?? 0) + num(amount));
  }

  const holdings: RawHolding[] = [];
  const arrived: Array<{ coin: string; gap: number; value: number }> = [];
  for (const [c, rawQty] of held) {
    const shares = units(rawQty);
    if (shares <= DUST) continue;

    const own = transactions.filter((t) => t.securityIsin === `coin:${c}`);
    const inQuote = own.filter((t) => t.currency === quote);
    const lots = buildLots(inQuote.map((t): LotTrade => ({
      date: t.date, quantity: t.quantity!, amount: t.amount,
      basis: rewardBasis({ ...t, quantity: t.quantity!, pricePerShare: t.pricePerShare ?? null }),
    })));
    const remaining = units(lots.lots.reduce((s, l) => s + l.quantity, 0));
    const cost = money(lots.lots.reduce((s, l) => s + l.quantity * l.unitCost, 0));

    /* EXPLAINED MEANS THE TRADES ACCOUNT FOR EVERY UNIT, IN ONE CURRENCY, WITH
       NOTHING REFUSED. A tolerance of a millionth of the position, because
       fees in the coin are rounded by Kraken to its own decimals. */
    const tolerance = Math.max(1e-8, shares * 1e-6);
    const explained = inQuote.length === own.length
      && lots.refusals.length === 0
      && Math.abs(remaining - shares) <= tolerance;

    const price = input.prices[c];
    const marketValue = price !== undefined ? money(shares * price) : undefined;
    const costBasis = explained ? cost : undefined;

    /* WHAT THE POSITION IS CARRIED AT WHEN TRADES DO NOT EXPLAIN IT, and it is
       the one place this file departs from "`value` is cost basis" — bounded,
       and on purpose. Two answers were wrong in opposite directions:

         a zero basis for the unexplained units — reads as pure gain for ever,
           because `portfolio.ts` takes cost as `costBasis ?? value`;
         the whole position at market — discards the cost that IS known, so a
         tenfold position with a small staking reward reports no gain at all.

       So the known part keeps its FIFO cost and ONLY the unknown units are
       carried at market, which claims no gain for them either way. A staking
       reward is no longer one of these units — khipu-private#31 costs it at its value on
       arrival, above — so what lands here is a coin moved in from a wallet, or
       a reward Kraken had no close for. This neither invents a cost for them
       nor hides the gain the reader actually made. `costBasis` stays empty, so
       nothing reads the blend as a pure cost.

       MORE EXPLAINED THAN HELD means coins left Kraken, and a withdrawal does
       not say which units — so what is left is costed pro rata, the one answer
       that picks no lot. */
    const gap = units(shares - remaining);
    let value: number;
    if (explained) value = cost;
    else if (gap > 0) value = money(cost + (price !== undefined ? gap * price : 0));
    else value = remaining > 0 ? money(cost * (shares / remaining)) : (marketValue ?? 0);

    /* WHAT IS SAID ABOUT IT, sized to what it is. A coin that arrived by staking
       or a transfer in is usually a reward of a few cents, and every sync used to
       spend a sixty-word paragraph with ten decimals on each one. Those are
       collected into ONE line below. The cases that mean something different —
       traded in two currencies, coins that left, no price at all — keep a line
       of their own, because each asks a different thing of the reader. */
    if (!explained) {
      if (own.length !== inQuote.length) {
        warnings.push(`${c}: traded in more than one currency, so no single cost can be stated.`);
      } else if (gap <= 0) {
        warnings.push(`${c}: ${readableUnits(units(-gap))} left Kraken, and a withdrawal does not `
          + `say which units, so what is left is costed pro rata.`);
      } else if (price === undefined) {
        warnings.push(`${c}: ${readableUnits(gap)} arrived without a purchase and Kraken has no `
          + `${quote} price for it, so it is carried at nothing — its gain will be OVERSTATED by `
          + `that part once the price sync values it.`);
      } else {
        arrived.push({ coin: c, gap, value: gap * price });
      }
    }

    holdings.push({
      accountExternalId: `spot-${quote}`,
      name: c,
      /* NO ISIN: a coin has none. `assetClass` and `symbolHint` are what
         `prices/sync.ts` mints `coin:BTC` from, and what routes it to the
         crypto pricer by what it IS — the same arrangement as bunq's coins. */
      isin: undefined,
      /* The cost base by convention; see the block above for the one bounded
         case where unexplained units are carried at market instead. */
      value,
      shares,
      costBasis,
      marketValue,
      marketValueAsOf: marketValue !== undefined ? input.asOf : undefined,
      symbolHint: c,
      assetClass: "crypto",
    });
  }

  /* IN THE QUOTE CURRENCY, WITH CENTS ONLY WHEN THEY MATTER. The app's own
     `money()` rounds to whole units, which turns a five-cent reward into "€0"
     — a claim that there is nothing there. */
  const about = (total: number) => new Intl.NumberFormat("en", {
    style: "currency", currency: quote, maximumFractionDigits: total < 1 ? 2 : 0,
  }).format(total);

  if (arrived.length) {
    const total = arrived.reduce((sum, a) => sum + a.value, 0);
    warnings.push(
      `Staking rewards or transfers in, carried at market because what they cost is unknown: `
      + `${arrived.map((a) => `${readableUnits(a.gap)} ${a.coin}`).join(", ")} (about ${about(total)}).`,
    );
  }

  /* SAID ONCE, AS ONE LINE, because the treatment changes figures the reader
     will see — a cost basis that includes coins nobody paid for, and a return
     that counts them — and `GLOSSARY.md` § Reward asks that it be visible
     wherever it does. Routine, not a problem: `sources/warnings.ts` grades it. */
  const rewards = transactions.filter((t) => isReward(t.description));
  if (rewards.length) {
    const total = rewards.reduce((sum, t) => sum + t.quantity! * t.pricePerShare!, 0);
    warnings.push(
      `${rewards.length} staking ${rewards.length === 1 ? "reward" : "rewards"} recorded at `
      + `market value on the day ${rewards.length === 1 ? "it" : "they"} arrived (about `
      + `${about(total)}): that is ${rewards.length === 1 ? "its" : "their"} cost, and `
      + `${rewards.length === 1 ? "it counts" : "they count"} as return, not money paid in.`,
    );
  }

  /* ------------------------------- accounts ------------------------------ */

  /* ONE PER FIAT, because a euro balance and a dollar balance cannot be one
     figure. A BROKERAGE, NOT CUSTODY: the cash waiting on the exchange is real
     money and belongs in net worth, where a custody balance reaches no total
     at all. The coins are counted once, as holdings. */
  const fiats = new Set<string>([...cash.keys()].filter((c) => money(cash.get(c)!) !== 0));
  for (const t of transactions) fiats.add(t.currency);
  /* THE QUOTE ACCOUNT ALWAYS, not only when coins are held. It is the account
     positions attach to, and the importer's replace is scoped to the accounts
     an import resolves — so a reader who sold the last coin and holds no cash
     would emit no account, and the sold coin would survive the replace that
     `holdingsComplete` exists to trigger. */
  fiats.add(quote);

  const accounts: RawAccount[] = [...fiats].sort().map((c) => ({
    externalId: `spot-${c}`,
    name: `Kraken ${c}`,
    kind: "brokerage",
    currency: c,
    balance: money(cash.get(c) ?? 0),
    iban: null,
  }));

  return { accounts, transactions, holdings, warnings };
}

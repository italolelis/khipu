import { buildLots, type LotTrade } from "@/lib/lots";
import { isReward, REWARD_PREFIX, rewardBasis } from "@/lib/rewards";
import type { FetchResult, RawAccount, RawHolding, RawTransaction } from "../types";

/* ---------------------------------------------------------------------------
   Binance wallet balances and its separate trade, Convert, card, fiat and Earn
   histories, reconciled as fiat accounts, priced transactions and coin lots.

   THE ENDPOINTS ARE INPUTS, NOT CALLS. This keeps the mapping pure so every
   reconciliation decision can be checked against invented literals; storing
   or pricing here would make a plausible wrong number much harder to isolate.

   A fill carries its own quote amount. Fiat quotes use that fiat directly;
   USDT/USDC quotes use the recorded dollars plus a dated USD-to-reporting-FX
   rate; other coin pairs have no recorded money value and remain unexplained.
   Valuing every swap at market was rejected because that substitutes an
   estimate for a price the exchange did not record.
--------------------------------------------------------------------------- */

export type BinanceFxRate = { from: "USD"; to: string; rate: number };

export type BinanceMapInput = {
  balances: Array<{ asset: string; free?: string; locked?: string; funding?: string; earnFlexible?: string; earnLocked?: string }>;
  trades: Array<{ id: number | string; symbol: string; baseAsset: string; quoteAsset: string; qty: string; quoteQty: string; isBuyer: boolean; commission: string; commissionAsset: string; time: number }>;
  convert?: Array<{ id: string; fromAsset: string; toAsset: string; fromAmount: string; toAmount: string; time: number }>;
  fiat?: Array<{ id: string; asset: string; amount: string; time: number; kind: "deposit" | "withdrawal" | "card"; cryptoAsset?: string; cryptoAmount?: string; paymentMethod?: string }>;
  deposits?: Array<{ id: string; asset: string; amount: string; time: number }>;
  withdrawals?: Array<{ id: string; asset: string; amount: string; time: number }>;
  rewards?: Array<{ id: string; asset: string; amount: string; time: number }>;
  /** Current prices in the reporting currency. */
  prices: Record<string, number>;
  /** Daily closes in the reporting currency, by coin then YYYY-MM-DD. */
  closes: Record<string, Record<string, number>>;
  /** Per-day USD conversion with both currencies named; an untyped rate invites the wrong direction. */
  fx: Record<string, BinanceFxRate>;
  reportingCurrency: string;
  asOf: string;
};

/** The currencies Binance holds as cash, not coins. The adapter reads this same set, so a
 *  currency added here is never filed as cash by one and priced as a coin by the other.
 *
 *  A CURRENCY MISSING HERE BECOMES A COIN: its balance is minted as `coin:<code>` and then
 *  priced like one. Found in testing, which is why the list is long rather than the few
 *  currencies one reader holds. It lists currencies Binance offers as fiat and the ECB
 *  publishes a rate for, so a balance in one has a rate to convert through. Left out on
 *  purpose: RON, because Ronin's ticker is the same three letters and a coin must not become cash. */
export const FIAT: ReadonlySet<string> = new Set([
  "EUR", "USD", "GBP", "CHF", "AUD", "CAD", "JPY",
  "BRL", "MXN", "TRY", "PLN", "SEK", "NOK", "DKK", "CZK", "HUF", "ZAR", "NZD", "SGD", "HKD", "KRW", "INR", "CNY",
]);
/** The stablecoins a fill is costed through. `src/lib/binance-repair.ts` reads the same set. */
export const STABLE: ReadonlySet<string> = new Set(["USDT", "USDC"]);
/* A FILL IS A TRADE, AND THE ROW SAYS SO. Every income and spending query folds a trade by
   `movement = 'trade'`; a fill without it read as income when it sold and as saving when it
   bought, so a crypto swap showed on both sides of the month. The price and the amount are
   untouched, so a stablecoin fill is still costed at the recorded quote (ADR-0032). */
const TRADE = "trade" as const;
const n = (v?: string) => { const x = Number(v ?? 0); return Number.isFinite(x) ? x : 0; };
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const account = (c: string) => `binance-${c}`;
const epsilon = 1e-8;
/* A coin amount as the reader would see it at Binance: eight places, a satoshi. Lots
   summed in floating point printed "trades explain 0.4600000000000364" otherwise. */
const units = (q: number) => String(Number(q.toFixed(8)));

/* ONE COUNTED LINE PER KIND, NOT ONE PER ROW. A sync that meets 300 coin-for-coin swaps
   would otherwise print 300 near-identical lines, and the one fact that matters, that these
   acquisitions have no cost, would be buried under them. Kraken's `Skipped` does the same job.
   Each line is a `check`, not routine: every kind is a cost the reader cannot see. */
type SkipKind = "swap" | "coin deposit" | "coin withdrawal" | "unpriced reward";
const SKIPPED: Record<SkipKind, (n: number) => string> = {
  swap: (n) => `${n} coin-for-coin ${n === 1 ? "swap was" : "swaps were"} not imported: Binance recorded no money price, `
    + `so ${n === 1 ? "what it received is" : "what they received are"} not costed.`,
  "coin deposit": (n) => `${n} coin ${n === 1 ? "deposit came" : "deposits came"} in with no recorded cost; the cost is unexplained.`,
  "coin withdrawal": (n) => `${n} coin ${n === 1 ? "withdrawal was" : "withdrawals were"} not priced; `
    + "the balance reconciliation shows any effect on the trades.",
  "unpriced reward": (n) => `${n} Simple Earn ${n === 1 ? "reward" : "rewards"} had no positive amount or price for `
    + `${n === 1 ? "its" : "their"} day, so ${n === 1 ? "it was" : "they were"} not imported.`,
};

export function mapBinance(input: BinanceMapInput): FetchResult {
  const totals = new Map<string, number>();
  for (const b of input.balances) {
    totals.set(b.asset, (totals.get(b.asset) ?? 0) + n(b.free) + n(b.locked) + n(b.funding) + n(b.earnFlexible) + n(b.earnLocked));
  }
  const rows: Array<{ time: number; tx: RawTransaction }> = [];
  const warnings: string[] = [];
  const skipped = new Map<SkipKind, number>();
  const skip = (kind: SkipKind) => skipped.set(kind, (skipped.get(kind) ?? 0) + 1);
  const add = (t: RawTransaction, time: number) => rows.push({ time, tx: t });
  const fxFor = (date: string) => {
    if (input.reportingCurrency === "USD") return 1;
    for (let age = 0; age <= 4; age++) {
      const prior = new Date(`${date}T00:00:00Z`);
      prior.setUTCDate(prior.getUTCDate() - age);
      const fx = input.fx[prior.toISOString().slice(0, 10)];
      if (fx?.from === "USD" && fx.to === input.reportingCurrency && fx.rate > 0 && Number.isFinite(fx.rate)) return fx.rate;
    }
  };

  /** Map one known-money buy or sell; every quantity is signed at this seam. */
  const fill = (id: string, time: number, base: string, quote: string, qty: number, gross: number, buyer: boolean,
    feeAsset?: string, fee = 0) => {
    const date = day(time);
    const sign = buyer ? 1 : -1;
    const baseQty = sign * qty + (feeAsset === base ? -fee : 0);
    const stableQuote = STABLE.has(quote);
    if (fee > 0 && feeAsset && feeAsset !== base && feeAsset !== quote) {
      /* A third-asset commission is a real disposal; quote fees belong in that leg. */
      add({ externalId: `${id}-fee`, accountExternalId: account(input.reportingCurrency), date, amount: 0, currency: input.reportingCurrency,
        description: `FEE ${feeAsset} on ${base}/${quote}`, counterparty: "Binance", counterpartyIban: null,
        securityIsin: `coin:${feeAsset}`, quantity: -fee, movement: TRADE }, time);
    }
    if (!(qty > 0) || !(gross > 0)) {
      warnings.push(`${id}: skipped ${base}/${quote} trade with a non-positive recorded quantity or quote amount.`);
      return;
    }
    const isFiatQuote = FIAT.has(quote);
    if (!isFiatQuote && !stableQuote) {
      skip("swap");
      return;
    }
    let currency: string;
    let value: number;
    let tradeAccount: string;
    let conversionRate = 1;
    if (isFiatQuote) {
      currency = quote;
      value = buyer ? gross + (feeAsset === quote ? fee : 0) : gross - (feeAsset === quote ? fee : 0);
      tradeAccount = account(quote);
    } else {
      /* A stablecoin is treated as USD only when that day's explicit USD→reporting rate exists;
         defaulting to 1 would turn a missing price into a plausible cost basis. */
      const rate = fxFor(date);
      if (rate === undefined) {
        warnings.push(`${id}: skipped ${base}/${quote} trade; no USD to ${input.reportingCurrency} FX rate for ${date}.`);
        return;
      }
      conversionRate = rate;
      currency = input.reportingCurrency;
      value = (buyer ? gross + (feeAsset === quote ? fee : 0) : gross - (feeAsset === quote ? fee : 0)) * rate;
      tradeAccount = account(input.reportingCurrency);
    }
    const signedMoney = buyer ? -value : value;
    const price = gross * conversionRate / qty;
    add({ externalId: id, accountExternalId: tradeAccount, date, amount: signedMoney, currency,
      description: `${buyer ? "BUY" : "SELL"} ${base} via ${quote}`, counterparty: "Binance", counterpartyIban: null,
      securityIsin: `coin:${base}`, quantity: baseQty, pricePerShare: price, movement: TRADE }, time);

    if (stableQuote) {
      /* Binance has fiat brokerage accounts and coin holdings, not a made-up
         EUR cash account for USDT. This second priced row disposes/acquires
         the stablecoin in the same reporting-currency account and closes its
         Lots under ADR-0032; fiat-only accounts keep cash and coins stay holdings. */
      const stableGross = buyer ? gross + (feeAsset === quote ? fee : 0) : gross - (feeAsset === quote ? fee : 0);
      const stableQuantity = buyer ? -stableGross : stableGross;
      add({ externalId: `${id}-stable`, accountExternalId: tradeAccount, date, amount: -signedMoney, currency,
        description: `${buyer ? "SELL" : "BUY"} ${quote} via ${base}`, counterparty: "Binance", counterpartyIban: null,
        securityIsin: `coin:${quote}`, quantity: stableQuantity, pricePerShare: ratePrice(value, stableGross), movement: TRADE }, time);
    }

  };

  /* `myTrades` quantities are positive on both sides; isBuyer carries the
     direction. Writing the SELL sign once here avoids the common double-negation. */
  for (const t of input.trades) {
    const id = `${t.symbol}-${t.id}`;
    /* A FIAT BASE IS THE MONEY SIDE. On EURUSDT or GBPUSDT the fiat is `qty`, recorded by
       Binance, so the trade is the stablecoin bought or sold for that fiat: roles swapped,
       direction flipped. It was booked at quoteQty × the USD rate in the reporting account,
       an estimate of a figure Binance recorded, and a GBP fill never reached the GBP account. */
    if (FIAT.has(t.baseAsset) && STABLE.has(t.quoteAsset)) {
      fill(id, t.time, t.quoteAsset, t.baseAsset, n(t.quoteQty), n(t.qty), !t.isBuyer, t.commissionAsset, n(t.commission));
    } else fill(id, t.time, t.baseAsset, t.quoteAsset, n(t.qty), n(t.quoteQty), t.isBuyer, t.commissionAsset, n(t.commission));
  }

  for (const c of input.convert ?? []) {
    /* Convert records the amount on both sides, so only fiat/stablecoin pairs
       can be costed; coin-to-coin would need a price absent from this endpoint. */
    const id = `convert-${c.id}`;
    const fromFiat = FIAT.has(c.fromAsset), toFiat = FIAT.has(c.toAsset);
    const fromStable = STABLE.has(c.fromAsset), toStable = STABLE.has(c.toAsset);
    if (fromFiat && !toFiat) fill(`${id}-coin`, c.time, c.toAsset, c.fromAsset, n(c.toAmount), n(c.fromAmount), true);
    else if (toFiat && !fromFiat) fill(`${id}-coin`, c.time, c.fromAsset, c.toAsset, n(c.fromAmount), n(c.toAmount), false);
    else if (fromStable && !toStable) fill(`${id}-coin`, c.time, c.toAsset, c.fromAsset, n(c.toAmount), n(c.fromAmount), true);
    else if (toStable && !fromStable) fill(`${id}-coin`, c.time, c.fromAsset, c.toAsset, n(c.fromAmount), n(c.toAmount), false);
    else skip("swap");
  }

  for (const f of input.fiat ?? []) {
    const date = day(f.time);
    const amount = n(f.amount);
    if (f.kind === "card") {
      /* Cash Balance was already deposited, so a synthetic funding row would double it. */
      if (f.paymentMethod !== "Cash Balance") {
        add({ externalId: `fiat-${f.id}`, accountExternalId: account(f.asset), date, amount, currency: f.asset,
          description: "Binance card funding", counterparty: "Binance", counterpartyIban: null, isInternal: true }, f.time);
      }
      const cryptoQty = n(f.cryptoAmount);
      if (f.cryptoAsset && cryptoQty > 0 && amount > 0) {
        add({ externalId: `fiat-${f.id}-trade`, accountExternalId: account(f.asset), date, amount: -amount, currency: f.asset,
          description: `BUY ${f.cryptoAsset} with Binance card`, counterparty: "Binance", counterpartyIban: null,
          securityIsin: `coin:${f.cryptoAsset}`, quantity: cryptoQty, pricePerShare: amount / cryptoQty, movement: TRADE }, f.time);
      } else warnings.push(`${f.id}: card purchase has no crypto asset and quantity; only its fiat funding was imported.`);
    } else {
      const signed = f.kind === "withdrawal" ? -amount : amount;
      add({ externalId: `fiat-${f.id}`, accountExternalId: account(f.asset), date, amount: signed, currency: f.asset,
        description: `${f.kind === "withdrawal" ? "Withdrawal from" : "Deposit to"} Binance`, counterparty: "Binance", counterpartyIban: null, isInternal: true }, f.time);
    }
  }
  for (const d of input.deposits ?? []) {
    if (FIAT.has(d.asset)) add({ externalId: `deposit-${d.id}`, accountExternalId: account(d.asset), date: day(d.time), amount: n(d.amount), currency: d.asset,
      description: "Deposit to Binance", counterparty: "Binance", counterpartyIban: null, isInternal: true }, d.time);
    else skip("coin deposit");
  }
  for (const w of input.withdrawals ?? []) {
    if (FIAT.has(w.asset)) add({ externalId: `withdrawal-${w.id}`, accountExternalId: account(w.asset), date: day(w.time), amount: -n(w.amount), currency: w.asset,
      description: "Withdrawal from Binance", counterparty: "Binance", counterpartyIban: null, isInternal: true }, w.time);
    else skip("coin withdrawal");
  }
  for (const r of input.rewards ?? []) {
    const date = day(r.time), price = input.closes[r.asset]?.[date];
    if (!(price !== undefined && price > 0) || !(n(r.amount) > 0)) { skip("unpriced reward"); continue; }
    /* As Kraken: zero money plus the shared REWARD prefix lets rewardBasis cost the
       lot at arrival. Internal because no money moved, so there is nothing to
       categorise; left countable, every daily payout sat in Uncategorised for ever.
       Lot basis and returns read the prefix and quantity, never is_internal. */
    add({ externalId: `reward-${r.id}`, accountExternalId: account(input.reportingCurrency), date, amount: 0, currency: input.reportingCurrency,
      description: `${REWARD_PREFIX} ${r.asset} ${r.amount} · Simple Earn`, counterparty: "Binance", counterpartyIban: null,
      securityIsin: `coin:${r.asset}`, quantity: n(r.amount), pricePerShare: price, isInternal: true }, r.time);
  }

  rows.sort((a, b) => a.time - b.time);
  const tx = rows.map((r) => r.tx);
  const fiats = new Set([...totals.keys()].filter((c) => FIAT.has(c) && totals.get(c) !== 0));
  for (const t of tx) if (t.accountExternalId.startsWith("binance-")) fiats.add(t.accountExternalId.slice(8));
  fiats.add(input.reportingCurrency);
  const accounts: RawAccount[] = [...fiats].sort().map((c) => ({ externalId: account(c), name: `Binance ${c}`, kind: "brokerage", currency: c,
    balance: totals.get(c) ?? 0, iban: null }));

  const holdings: RawHolding[] = [];
  const coins = new Set([...totals.keys(), ...tx.flatMap((t) => t.securityIsin?.startsWith("coin:") ? [t.securityIsin.slice(5)] : [])]);
  for (const coin of coins) {
    if (FIAT.has(coin)) continue;
    const shares = totals.get(coin) ?? 0;
    const own = tx.filter((t) => t.securityIsin === `coin:${coin}` && t.quantity !== undefined);
    const inQuote = own.filter((t) => t.currency === input.reportingCurrency);
    const ledger = buildLots(inQuote.map((t): LotTrade => ({ date: t.date, quantity: t.quantity!, amount: t.amount,
      basis: rewardBasis({ description: t.description, amount: t.amount, quantity: t.quantity!, pricePerShare: t.pricePerShare ?? null }), movement: t.movement })));
    const explained = ledger.lots.reduce((sum, lot) => sum + lot.quantity, 0);
    const complete = own.length === inQuote.length && ledger.refusals.length === 0 && Math.abs(explained - shares) <= Math.max(epsilon, shares * 1e-6);
    const cost = ledger.lots.reduce((sum, lot) => sum + lot.quantity * lot.unitCost, 0);
    const gap = shares - explained;
    const candidatePrice = input.prices[coin];
    const price = candidatePrice !== undefined && candidatePrice > 0 && Number.isFinite(candidatePrice) ? candidatePrice : undefined;
    if (!complete) {
      const reason = gap > epsilon
        ? "The unexplained balance is carried at market where priced."
        : gap < -epsilon
          ? "Trades explain more units than remain; remaining cost is prorated because withdrawals do not identify Lots."
          : "One or more history rows could not be costed.";
      warnings.push(`${coin}: Binance reports ${units(shares)} held; trades explain ${units(explained)}. ${own.length !== inQuote.length ? "Trades used more than one currency, so no single cost can be stated." : reason}`);
    }
    if (shares <= 1e-9) continue;
    if (price === undefined && !(cost > 0)) {
      warnings.push(`${coin}: Binance reports ${units(shares)} held, but there is no price or cost to state; it is carried at nothing.`);
    }
    const marketValue = price === undefined ? undefined : shares * price;
    const value = complete ? cost : gap > 0 ? cost + (price !== undefined ? gap * price : 0) : (explained > 0 ? cost * shares / explained : marketValue!);
    /* NO ISIN, as Kraken: a coin has none. Given `coin:BTC` here, securityKeyFor uppercased it
       to COIN:BTC, a second security beside the trades' coin:BTC, so the coin's listing could not
       be corrected. assetClass and symbolHint are what the price sync mints the key from. */
    holdings.push({ accountExternalId: account(input.reportingCurrency), name: coin, isin: undefined, shares,
      value, ...(complete ? { costBasis: cost } : {}), ...(marketValue !== undefined ? { marketValue, marketValueAsOf: input.asOf } : {}),
      assetClass: "crypto", symbolHint: coin });
  }

  /* Before the staking line below, which stays last: it is the routine one and the reader's eye lands there. */
  for (const [kind, count] of skipped) warnings.push(SKIPPED[kind](count));
  const rewards = tx.filter((t) => isReward(t.description));
  if (rewards.length) warnings.push(`${rewards.length} staking ${rewards.length === 1 ? "reward" : "rewards"} recorded at market value on the day it arrived; that is its cost and it counts as return, not money paid in.`);
  return { accounts, transactions: tx, holdings, warnings, holdingsComplete: true };
}

/* Stablecoin quote rows share one execution value; the fee changes the units,
   never the price per unit the exchange recorded. */
function ratePrice(value: number, quantity: number): number { return quantity > 0 ? value / quantity : 0; }

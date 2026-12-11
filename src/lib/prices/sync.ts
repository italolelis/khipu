import { convert, loadFxRates, normaliseCurrency, type FxRates } from "@/lib/money/currency";
import { normaliseSecurityId } from "@/lib/security-id";
import { invalidate } from "@/lib/cache";
import { globalScope, type GlobalScope, type Scope } from "@/lib/scope";
import { fetchFxSeries } from "./fx";
import { figiCandidates } from "./openfigi";
import { brokerTickerToSymbol, getProvider } from "./registry";
import { CRYPTO_ASSET_CLASS, CRYPTO_PROVIDER, providerIdFor } from "./routing";
import type { Candle } from "./types";
import { refreshDerivedHoldings } from "@/lib/sources/importer";

/* ---------------------------------------------------------------------------
   Keeping prices current.

   The shape of the problem: holdings are per-account, prices are per-instrument,
   and the same ETF can sit at two brokers. So holdings are folded into a
   `securities` table keyed by ISIN, each security is resolved to a provider
   symbol ONCE, and from then on one fetch prices every holding of it.

   Currency is handled properly rather than hopefully. A symbol quotes in its
   own currency; the portfolio reports in one. Converting with today's rate
   would smear five years of currency moves into what looks like investment
   performance, so FX is stored as a daily series and applied per date.

   WHICH STORE EACH READ COMES OFF IS THE ONE THING khipu-private#146 MADE VISIBLE HERE, and
   it was the least legible property of this file before. `prices`, `splits` and
   `securities` carry no `user_id` and are reached through `scope.shared` — the
   port with no identity — while `holdings` and `security_overrides` are this
   reader's and come off `scope.store`. That distinction used to be a matter of
   which `WHERE` clause a line happened to carry, and getting it wrong in either
   direction has already cost something: an unscoped read of `holdings.symbol_hint`
   picked up ANOTHER user's broker ticker, which encodes an exchange, and
   yielded a correct-looking price in the wrong currency. Now a scoped read
   without an identity does not typecheck, and a shared one cannot acquire a
   user id because `GlobalStore` has none to give it.
--------------------------------------------------------------------------- */

/**
 * The currency securities pricing reports in.
 *
 * Still a constant here because the price pipeline is EUR-native end to end.
 * The USER's reporting currency is `profile.currency` and may differ; balances
 * and cashflow go through `convert` with that as the target. Unifying the two
 * means re-basing the price history as well, which is a bigger change than it
 * looks — noted rather than half-done.
 */
export const BASE_CURRENCY = "EUR";

/** How far back to pull history the first time a security is priced. */
const DEFAULT_HISTORY_FROM = "2016-01-01";

export type SyncReport = {
  securities: number;
  resolved: number;
  unresolved: Array<{ name: string; isin?: string; reason: string }>;
  pricesWritten: number;
  fxWritten: number;
  holdingsValued: number;
  warnings: string[];
  conflicts: Conflict[];
};

/**
 * Fold holdings into securities.
 *
 * Keyed by ISIN so two brokers holding the same ETF share one security, one
 * symbol and one price series. Holdings with no ISIN — a Trade Republic CSV
 * gives a ticker at best — fall back to a synthetic key on the name, which is
 * imperfect but keeps them addressable instead of silently unpriceable.
 */
/**
 * The key a holding's security is filed under.
 *
 * THREE NAMESPACES, AND WHICH ONE IS NOT A GUESS ABOUT THE IDENTIFIER'S SHAPE.
 *
 *   <ISIN>       somebody else guarantees it, so two brokers holding the same
 *                ETF share one security, one symbol and one price series.
 *   coin:BTC     a coin. Crypto has no ISIN and no cross-source standard, so
 *                the key guarantees only that the source called it that.
 *   name:<name>  the fallback, for a holding with neither.
 *
 * A COIN IS A COIN BECAUSE IT WAS IMPORTED AS ONE, not because its identifier
 * failed to look like an ISIN. `assetClass` is set at import and is the only
 * thing consulted here — which is also what lets a coin be routed to the crypto
 * price provider by what it IS. Inferring it from the shape of a string is how
 * a security with a missing ISIN quietly becomes a coin and gets priced against
 * an exchange pair that has nothing to do with it.
 */
export type SecurityIdentity = {
  isin?: string | null; name: string;
  assetClass?: string | null; symbolHint?: string | null;
};

export function securityKeyFor(h: SecurityIdentity): string {
  if (h.isin) return h.isin.toUpperCase();
  if (h.assetClass === "crypto") return `coin:${(h.symbolHint ?? h.name).toUpperCase()}`;
  return `name:${h.name.toLowerCase().slice(0, 60)}`;
}

/**
 * The security keys behind this user's holdings.
 *
 * Exists because the rule was being re-derived at every call site and the
 * copies were drifting: the price-freshness check gathered holdings by ISIN,
 * which a coin has not, so a portfolio of nothing but coins looked like a
 * portfolio of nothing — no prices, and "no prices" is the branch that runs a
 * full backfill on every page load. One expression of the key, in the same file
 * that mints it.
 */
export async function holdingSecurityIds(scope: Scope): Promise<Set<string>> {
  return new Set((await scope.store.holdings.list()).map(securityKeyFor));
}

export async function syncSecurities(scope: Scope): Promise<number> {
  const seen = new Set<string>();
  let n = 0;

  const upsert = async (
    id: string, isin: string | null, name: string, assetClass: string | null,
  ) => {
    if (seen.has(id)) return;
    seen.add(id);
    /* THE SHARED STORE, BECAUSE `securities` HAS NO `user_id` AND MUST NOT. An
       ISIN-to-ticker mapping is knowledge everybody benefits from resolving
       once, and — decisively — `prices` joins `securities` on symbol, so had
       this table gained a user id that join would return nothing for anyone but
       the owner and the whole value curve would vanish into a "no price
       history" warning rather than erroring. `src/domain/market.ts` argues it,
       and argues why only the per-user LISTING correction is scoped.

       WHICH COLUMNS THE UPSERT REFRESHES IS THE ADAPTER'S NOW, not this line's.
       Never the symbol, because a human may have corrected it and an import
       must not quietly undo that; and never a class already known, because the
       trade-history pass below carries no class and writing its null over
       "crypto" would stop routing a coin to the crypto price provider — a coin
       sold in full has no holding row left, so it arrives only that way. Both
       halves moved into `securities.upsert` so each dialect spells the
       `coalesce` in its own SQL rather than sharing a fragment typed for one of
       them. */
    await scope.shared.securities.upsert({ id, isin, name, assetClass });
    n++;
  };

  for (const h of await scope.store.holdings.list()) {
    await upsert(securityKeyFor(h), h.isin ?? null, h.name, h.assetClass ?? null);
  }

  /* Instruments that were TRADED but are no longer held.
   *
   * Easy to forget, and the value curve is wrong without them: a position
   * bought in 2021 and sold in 2024 contributed real value for three years,
   * and omitting it makes the portfolio look smaller than it was for exactly
   * that window. Closed positions have no holding row, so they have to come
   * from the trade history.
   *
   * ONE READ, SHARED WITH `resolveSymbols`, WHICH USED TO HAVE ITS OWN. That
   * one asked for `DISTINCT security_id` and did NOT require a quantity, so the
   * two disagreed about what "traded" means — harmlessly, but only because a
   * security with no quantity on any row could never have been created by this
   * loop in the first place, which is a coincidence rather than a reason. Two
   * nearly identical queries where one will do is exactly how the four copies
   * of `securityKeyFor` in this file drifted apart before.
   */
  const traded = await scope.store.reports.tradedSecurities();

  for (const t of traded) {
    const isin = /^[A-Z]{2}[A-Z0-9]{10}$/.test(t.id) ? t.id : null;
    /* A NAMESPACED KEY KEEPS ITS CASE. Uppercasing is right for a bare
       identifier — an ISIN is uppercase by convention and two brokers must not
       file the same one twice — and wrong for `coin:BTC`, which came back as
       `COIN:BTC` and became a SECOND security for the same coin: two rows, two
       price resolutions, and a holding pointing at one of them. The colon is
       the tell, and it is only ever there because this app put it there. */
    const key = normaliseSecurityId(t.id);
    /* A `coin:` KEY IS NAMED FROM ITS KEY AND FILED AS A COIN. `t.name` is the
       trade's counterparty, which for a coin is the EXCHANGE ("Binance") and not
       the coin: closed coins all carried that one name, and with no class the
       routing sent each to the securities provider, which matched the name to an
       unrelated listing and priced the coin as that. The key is only ever minted
       by `securityKeyFor` from a holding or trade that was imported as a coin, so
       reading the class back out of it here repeats that import's own decision;
       `routing.ts` still never infers a class from an identifier. */
    if (key.startsWith("coin:")) await upsert(key, null, key.slice(5), CRYPTO_ASSET_CLASS);
    else await upsert(key, isin, t.name, null);
  }

  return n;
}

/**
 * The symbol THIS user should be priced on.
 *
 * `securities` is global — one row per instrument, shared, so nobody pays to
 * fetch the same history twice. But which LISTING of that instrument someone
 * holds is emphatically not global: the same ISIN trades on Xetra in euros and
 * in London in pence, and picking the wrong one is a ~100x error that looks
 * entirely plausible on screen.
 *
 * So the global row carries a best-effort default and `security_overrides`
 * carries the per-user correction. This helper is the ONLY way a symbol should
 * be chosen. It exists because the override was previously written by
 * setSymbol, rendered by listSecurities, and then ignored by every consumer
 * that actually values a holding — the correction changed the settings table
 * and nothing else.
 */
export async function symbolsFor(scope: Scope): Promise<Map<string, string>> {
  /* THE SCOPED STORE, WHICH IS THE OTHER HALF OF THE SPLIT `syncSecurities`
     ARGUES. `security_overrides` carries a `user_id` precisely because which
     LISTING of an instrument somebody holds is not shared knowledge: the same
     ISIN trades on Xetra in euros and in London in pence, and picking the wrong
     one is a hundredfold error that looks entirely plausible on screen. */
  return new Map(
    (await scope.store.securityOverrides.list()).map((o) => [o.securityId, o.symbol]),
  );
}

/**
 * Every security's effective symbol: the shared resolution, with this user's
 * overrides laid over it.
 *
 * `symbolsFor` returns only the overrides, so every caller had to remember to
 * fall back to `securities.symbol` itself — and the moment one forgot, an
 * instrument the user had corrected by hand was read at the global listing, in
 * the wrong currency, silently. There were three copies of that fallback and a
 * fourth that omitted it. This is the merge, once.
 */
export async function resolvedSymbols(scope: Scope): Promise<Map<string, string>> {
  const merged = new Map(
    (await scope.shared.securities.list())
      .filter((r): r is typeof r & { symbol: string } => !!r.symbol)
      .map((r) => [r.id, r.symbol] as const),
  );
  for (const [id, symbol] of await symbolsFor(scope)) merged.set(id, symbol);
  return merged;
}

/**
 * Resolve every security that has no symbol yet.
 *
 * THE PROVIDER IS PER SECURITY, NOT PER RUN. There are two and they cover
 * different asset classes, so "the provider for this sync" was never a
 * coherent idea once a coin existed — see `routing.ts` for why the choice is
 * made from what the security IS rather than from what its identifier looks
 * like. `providerId` survives as the default for everything that has no
 * opinion, which is every security that is not a coin.
 */
export async function resolveSymbols(scope: Scope, providerId?: string): Promise<{
  resolved: number; unresolved: SyncReport["unresolved"];
}> {
  /* Only the caller's own securities. Walking every globally-unresolved row
     meant one user's sync resolved instruments only somebody else held, using
     whatever hint happened to be available — and the result is written to the
     one shared row.
   *
   * THE SAME READ `syncSecurities` USES, WHICH IT WAS NOT. This had its own
   * `SELECT DISTINCT security_id` with no quantity predicate; that one required
   * a quantity. So the two disagreed about which instruments a reader has
   * traded, and the disagreement was invisible because a security with no
   * quantity on any row cannot have been created by `syncSecurities` in the
   * first place. One definition, in `reports.tradedSecurities`. */
  const mine = new Set((await scope.store.reports.tradedSecurities()).map((r) => r.id));
  /* HOLDINGS THROUGH `securityKeyFor`, which is the same rule `syncSecurities`
     used to file them under. This was its own `UPPER(isin) … WHERE isin IS NOT
     NULL`, so it could not see a coin at all — reachable only because the
     crypto import always writes a transaction too, which is a coincidence of
     that import rather than a property of this query.

     THE `name:` FALLBACK IS STILL HELD BACK, and that is a decision rather than
     an oversight. A holding with neither an ISIN nor a class has only its name
     to resolve on, and searching a provider by name is how a position comes to
     be priced as a different instrument entirely — the trap the ISIN search
     already falls into, without even an identifier to anchor it. Such holdings
     have never been resolved and still are not; they show as unpriced, which is
     the honest state until somebody sets the ticker by hand. */
  for (const id of await holdingSecurityIds(scope)) if (!id.startsWith("name:")) mine.add(id);
  /* THE WHOLE SHARED TABLE, FILTERED HERE RATHER THAN IN SQL, and that is a
     measured choice rather than laziness: `securities` is a few hundred rows
     read whole by three functions in this file, and a `symbol IS NULL`
     predicate on the port would be a read only this caller wants — while the
     `mine` filter it is paired with cannot be expressed in a query against a
     table that carries no user id at all. Splitting the condition across SQL
     and TypeScript would put half the rule where a reader cannot see the other
     half. */
  const pending = (await scope.shared.securities.list())
    .filter((sec) => !sec.symbol && mine.has(sec.id));
  if (!pending.length) return { resolved: 0, unresolved: [] };

  // Ask openFIGI first, in one batch. It returns listings WITH exchange codes,
  // so the home-exchange line in the reporting currency can be chosen
  // deliberately rather than hoping the price provider's search picks it. Yahoo
  // routinely maps an ISIN to a London listing in USD or pence for a fund the
  // user actually holds on Xetra in euros.
  const figi = await figiCandidates(
    pending.map((p) => p.isin).filter((x): x is string => !!x),
  );

  const unresolved: SyncReport["unresolved"] = [];
  let resolved = 0;

  /* THE READER'S OWN HOLDINGS, READ ONCE OUTSIDE THE LOOP. This was one query
     per pending security, matched in SQL; through the port it is one read and a
     match in memory, which matters because the alternative is a round trip per
     security and `pending` is every instrument that has never resolved. A
     holding row is small and there are dozens of them.
     SCOPED, which is not a detail: an unscoped read picked up ANOTHER user's
     broker ticker, and a broker ticker encodes an exchange — yielding a
     correct-looking price in the wrong currency. The port makes an unscoped
     read of this table unwritable rather than merely discouraged. */
  const mineHeld = await scope.store.holdings.list();

  for (const sec of pending) {
    const provider = getProvider(providerIdFor(sec, providerId));
    const isCoin = sec.assetClass === CRYPTO_ASSET_CLASS;

    // The broker's own ticker, where a holding carries one, is the best hint —
    // it already encodes which exchange the position actually sits on.
    const hint = mineHeld
      .filter((h) => (sec.isin ? h.isin === sec.isin : h.name === sec.name))
      .find((h) => !!h.symbolHint)?.symbolHint ?? null;
    /* A COIN'S HINT IS A TICKER, NOT A LISTING, so it is passed through
       untranslated. `brokerTickerToSymbol` reads Trading 212's exchange suffix
       and returns nothing for a bare "BTC" — harmless today only because the
       holding happens to be NAMED after its ticker, and the crypto provider
       falls back to the name. Name a coin "Bitcoin" and the hint is the only
       thing left that says BTC. */
    const hints = isCoin
      ? [hint].filter((x): x is string => !!x)
      : [
          brokerTickerToSymbol(hint ?? undefined),
          ...(sec.isin ? figi.get(sec.isin) ?? [] : []),
        ].filter((x): x is string => !!x);

    let r = null;
    let error: string | null = null;
    try {
      r = await provider.resolve({
        isin: sec.isin ?? undefined, name: sec.name, hints, preferCurrency: BASE_CURRENCY,
      });
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }

    if (r) {
      /* `resolve` CLEARS `resolveError` AND THE PORT DOES IT, not this call
         site. A security that has just resolved must not keep the sentence
         explaining why it could not — a screen reading both would show a symbol
         and a failure side by side, which is worse than either. It is in the
         adapter so the two dialects cannot come to disagree about it. */
      await scope.shared.securities.resolve(sec.id, {
        symbol: r.symbol, currency: r.currency, exchange: r.exchange ?? null,
        provider: provider.id, resolvedAt: new Date().toISOString().slice(0, 10),
      });

      // A broker ticker is evidence about THIS user's listing and nobody
      // else's, so when one steered the resolution, pin the answer as their
      // override. Otherwise the next user to sync the same shared row can
      // overwrite the global symbol with their own exchange and silently
      // reprice this user's position in another currency.
      //
      // NOT FOR A COIN, whose hint is a ticker rather than a listing. BTC is
      // BTC for everyone, so there is nothing personal to pin — and an override
      // written here is reported as a symbol the reader set BY HAND, on a row
      // they have never touched. A correction that was never made is the same
      // class of untruth as a price that was never observed.
      if (hint && !isCoin) {
        /* `pin` AND NOT `set`, WHICH IS THE PORT NAMING THE DIFFERENCE THIS
           CALL SITE ALWAYS MEANT. It was `onConflictDoNothing`, and the reason
           it had to be is that a correction the READER made must outrank one
           this sync inferred — `src/domain/market.ts` § pin is where that now
           lives, so the next caller cannot reach for the replacing version by
           mistake. */
        await scope.store.securityOverrides.pin(
          sec.id, r.symbol, new Date().toISOString().slice(0, 10),
        );
      }
      resolved++;
    } else {
      const reason = error ?? "no listing found at this provider";
      // `fail` touches only `resolve_error`, so a security that once resolved
      // and has since stopped keeps the symbol it had — the reader can still
      // see what it WAS while the sentence says what went wrong.
      await scope.shared.securities.fail(sec.id, reason);
      unresolved.push({ name: sec.name, isin: sec.isin ?? undefined, reason });
    }
  }
  return { resolved, unresolved };
}

/**
 * Pull daily closes for every resolved security, from `from` onward.
 *
 * THE PROVIDER FOLLOWS THE SYMBOL. `BTCEUR` means something at Binance and
 * nothing at Yahoo, and asking the wrong one is not an error — it is an empty
 * response, swallowed by the `continue` below, and a coin that resolves
 * correctly and then never gains a single close.
 */
export async function fetchPrices(
  g: GlobalScope,
  from = DEFAULT_HISTORY_FROM,
  providerId?: string,
  /** `securityId` → the listing this user corrected it to. See `symbolsFor`. */
  overrides: Map<string, string> = new Map(),
): Promise<number> {
  /** The currency the global row believes a symbol quotes in, and who prices it. */
  type Wanted = { currency: string | null; providerId?: string };
  const wanted = new Map<string, Wanted>();
  // The whole shared table, filtered here: `securities` is a few hundred rows
  // and `resolveSymbols` above reads it whole for the same reason.
  const securities = (await g.shared.securities.list()).filter((sec) => sec.symbol);
  for (const sec of securities) {
    if (sec.symbol) wanted.set(sec.symbol, {
      currency: sec.currency, providerId: providerIdFor(sec, providerId),
    });
  }

  /* An overridden symbol has no `securities` row of its OWN, so it contributes
     no currency — and without being listed here the override would name a
     ticker for which no price series is ever fetched, and the holding would
     simply stop being valued. Its provider comes from the security it
     overrides, which is the row that knows what the instrument is: a coin
     corrected from BTCEUR to BTCUSDT is still priced at the exchange. */
  const byId = new Map(securities.map((sec) => [sec.id, sec]));
  for (const [securityId, symbol] of overrides) {
    if (!symbol || wanted.has(symbol)) continue;
    const sec = byId.get(securityId);
    wanted.set(symbol, {
      currency: null, providerId: sec ? providerIdFor(sec, providerId) : providerId,
    });
  }

  let written = 0;
  for (const [symbol, { currency: quoteCurrency, providerId: owner }] of wanted) {
    const provider = getProvider(owner);

    // Incremental by default: re-fetch only from the last stored close, minus a
    // few days so a late correction still lands.
    //
    // `undefined` MEANS "NO SERIES" AND FALLS BACK TO `from`, WHICH IS THE
    // WHOLE HISTORY. The port refuses to coalesce the null `max(date)` for
    // exactly this reason — a date invented in the adapter would make the FIRST
    // fetch of an instrument incremental over five days of history it has never
    // had, and the value curve would start in the present with no gap to see.
    const last = await g.shared.prices.lastDate(symbol);
    const start = last
      ? new Date(Date.parse(last) - 5 * 86_400_000).toISOString().slice(0, 10)
      : from;

    let candles: Candle[] = [];
    try {
      candles = await provider.history(symbol, start);
    } catch {
      continue;   // one dead symbol must not stop the rest
    }
    if (!candles.length) continue;

    // An overridden symbol has no recorded quote currency. Ask the provider
    // for it rather than assuming the base — assuming EUR for a London listing
    // quoted in pence is a hundredfold error that looks entirely plausible.
    const raw = quoteCurrency ?? (await provider.quote(symbol))?.currency ?? BASE_CURRENCY;
    /* PENCE ONLY, AND DELIBERATELY NOT `normaliseCurrency`. They look like the
       same rule and they are not. GBp→GBP is a rename the provider has already
       acted on — `yahoo.ts` divides pence by a hundred and reports GBP, so what
       is stored is genuinely pounds. USDT→USD is an assumption about value, and
       making it HERE would write "USD" into a price row for a pair the exchange
       quotes in USDT: the pair's own currency would stop travelling with the
       quote, which is the port's first rule. The assumption belongs at the
       moment of conversion, where `convert` states it and can be undone. */
    const currency = raw === "GBp" || raw === "GBX" ? "GBP" : raw;
    /* THE WHOLE SERIES IN ONE CALL, WHICH IS ONE TRANSACTION EITHER WAY AND
       DELIBERATELY NOT ONE STATEMENT PER DAY. `prices.record` is one method so
       the batching decision lives in the adapter that knows what it costs: on
       SQLite a loop inside a transaction is one fsync rather than hundreds, and
       on Postgres one multi-row upsert rather than hundreds of round trips.
       Both were written out by hand here before, in SQLite's dialect.

       THE CURRENCY IS A PARAMETER AND NOT A COLUMN ON EACH CANDLE, because a
       symbol quotes in one currency — putting it on every row would invite a
       batch that half changed its mind, and AGENTS.md's first rule about prices
       is that the currency travels with the quote rather than beside it. */
    written += await g.shared.prices.record(symbol, candles, currency);

    // Splits matter for the SHARE COUNT, not the price: a trade records the
    // quantity as it was, so without them a position bought before a 10-for-1
    // reads as a tenth of its real size.
    //
    // Fetched over the FULL history, never the incremental window. A split is a
    // historical fact about trades already recorded, so asking only for the last
    // few days returns nothing and silently leaves every past quantity wrong —
    // which is exactly what happened: the table stayed empty through a full
    // sync while four positions reconciled 11–63% short.
    if (provider.splits) {
      try {
        const events = await provider.splits(symbol, from);
        await g.shared.priceSplits.record(symbol, events);
      } catch { /* a missing split list must not fail the price sync */ }
    }
  }
  return written;
}

/**
 * Pull FX for every non-base currency this database actually holds money in.
 *
 * ACCOUNTS COUNT, NOT JUST SECURITIES. This looked only at `securities`, which
 * is fine while the only foreign amounts are share prices — and silently wrong
 * the moment someone adds a Brazilian bank account. No security quotes in BRL,
 * so no BRL rate was ever fetched, so the account was permanently
 * unconvertible and sat outside every total. The balance was flagged honestly,
 * which is better than being counted at par, but the flag could never clear:
 * nothing in the system would have gone and got the rate.
 *
 * Stored as units of the quote currency per 1 EUR. Frankfurter is EUR-based
 * natively, so conversion into base is always a division and there is no chain
 * of cross-rates to invert by accident.
 */
/**
 * Every currency the reader has declared anywhere, so a rate gets fetched for it.
 *
 * EVERY TABLE THAT HOLDS A CURRENCY, not just the two that used to. Properties
 * and loans were missing, so a flat bought in a currency the reader holds no
 * account in would never have a rate fetched — and net worth would exclude it for
 * ever, with a warning whose fix was unreachable. Declaring a property in a
 * currency is itself the instruction to track it.
 *
 * SEPARATED FROM `fetchFx` SO IT CAN BE TESTED. The rule lived inside a function
 * that then goes to the network, so the only test anybody could write asserted
 * that an INSERT had worked — a tautology that would pass even if this list
 * dropped a table. It is the list that matters.
 */
/* DELIBERATELY CROSS-USER, and this is the one place that is true.
 *
 * It reads the currency column of every user's accounts, properties, loans and
 * instalments — which the isolation invariant would otherwise forbid — because
 * the table it feeds is `fx_rates`, and that table is shared. Scoping this to
 * one user would fetch rates for that user's currencies only, and the next
 * reader holding a Brazilian flat would find net worth quietly excluding it.
 *
 * What crosses the boundary is a set of ISO currency codes and nothing else:
 * no amounts, no names, no account ids. That is the whole reason it is
 * acceptable, so keep it that way — if this ever selects a second column,
 * it needs a Scope and a different design. */
export async function trackedCurrencies(g: GlobalScope): Promise<Set<string>> {
  /* THE FIVE TABLES ARE THE PORT'S LIST NOW, in `currencies.all()`, and the
     ALIAS AND THE PIVOT STAY HERE. `src/domain/market.ts` § DeclaredCurrencies
     says why the split falls there: this was its own copy of the pence rule, so
     it knew GBp and not USDT — and a coin with no euro pair quotes in USDT.
     `convert` would then ask for a USD rate that nothing ever went and fetched,
     and the holding would be flagged unconvertible for ever with no way to
     clear the flag. One alias, in `src/lib/money/currency.ts`, applied by the
     caller rather than by an adapter that would have to apply it twice. */
  return new Set(
    (await g.shared.currencies.all())
      .map((c) => normaliseCurrency(c))
      .filter((c): c is string => !!c && c !== BASE_CURRENCY),
  );
}

export async function fetchFx(
  g: GlobalScope, from = DEFAULT_HISTORY_FROM,
): Promise<number> {
  const currencies = await trackedCurrencies(g);

  let written = 0;
  for (const quote of currencies) {
    // `undefined` means no series and falls back to `from`, which is the whole
    // history — `fetchPrices` above carries the argument for why the port
    // refuses to coalesce that null in the adapter.
    const last = await g.shared.fx.lastDate(quote);
    const start = last
      ? new Date(Date.parse(last) - 5 * 86_400_000).toISOString().slice(0, 10)
      : from;

    let points: Array<{ date: string; rate: number }> = [];
    try {
      points = await fetchFxSeries(quote, start);
    } catch {
      continue;
    }
    /* ONE CALL, ONE TRANSACTION, AND `DO UPDATE` RATHER THAN `DO NOTHING`. Both
       were spelled out here in SQLite's dialect before; `src/domain/global.ts`
       § record is where they live now, and the reason for the second is that
       this function deliberately re-requests the last few days on every sync
       because a published rate can be REVISED. Ignoring the conflict would
       freeze the first answer for ever. */
    await g.shared.fx.record(points.map((p) => ({ quote, date: p.date, rate: p.rate })));
    written += points.length;
  }
  return written;
}

/**
 * Convert an amount into the base currency using the rate on (or before) a date.
 *
 * Walking backwards matters: markets and FX close on different days, so an
 * exact-date lookup misses often enough to leave holes in a value series.
 *
 * THE RATES COME IN, because this is pure arithmetic and its callers walk
 * thousands of dates each. `loadFxRates` is the caller's job, once per
 * operation — see the block above `FxRates`.
 */
export function toBase(
  amount: number, currency: string, date: string, rates: FxRates,
): number | null {
  // Delegated, so there is ONE conversion in the codebase. This used to be a
  // second implementation with its own pence alias and its own backwards walk,
  // and two functions that both convert currency are two functions that will
  // eventually disagree about a number nobody can reproduce.
  return convert(amount, currency, BASE_CURRENCY, date, rates);
}

/**
 * Write current market value onto every holding whose security has a price.
 *
 * Holdings keep their own marketValue rather than deriving it on read so that
 * a hand-entered value for an unpriceable position — an old fund, a private
 * holding — still works, and so the whole app does not need a price feed to
 * render. A stored value from the feed always carries its observation date.
 */
/** How far a computed value may differ from a manual one before it is a conflict. */
const CONFLICT_TOLERANCE = 0.1;

export async function valueHoldings(scope: Scope): Promise<{
  valued: number; warnings: string[]; conflicts: Conflict[];
}> {
  const holdings = await scope.store.holdings.list();
  const symbols = await resolvedSymbols(scope);
  /* READ HERE AND NOT HIGHER UP, which matters in `syncPrices`: `fetchFx`
     writes today's rates a few lines before this runs, and a table loaded
     before that write would value tonight's holdings at yesterday's rate for
     the whole of the run that had just gone and fetched the right one. */
  const rates = (await loadFxRates(scope));
  const warnings: string[] = [];
  const conflicts: Conflict[] = [];
  let valued = 0;

  for (const h of holdings) {
    if (h.shares == null || h.shares <= 0) continue;   // nothing to multiply
    /* THROUGH `securityKeyFor`, WHICH IS THE ONE PLACE THAT KNOWS THE KEY.
       This was a fourth copy of the rule and it was already a version behind:
       it knew about ISINs and the `name:` fallback and not about `coin:`, so a
       coin resolved, its closes were fetched and stored, and the lookup here
       asked for `name:btc` and found nothing. The position stayed at cost with
       a full price series sitting beside it and nothing on screen to connect
       the two. */
    const symbol = symbols.get(securityKeyFor(h));
    if (!symbol) continue;

    /* THE SHARED STORE, BECAUSE A CLOSE BELONGS TO NOBODY. It is reached
       through `scope.shared` rather than `scope.store` — a `Scope` widens to a
       `GlobalScope` structurally, which is what makes this line legal — and the
       signature is the claim that this read is not scoped and does not need to
       be. `src/lib/scope.ts` § GlobalScope argues the direction: a scoped
       caller reading shared data is the common case, and the reverse is a type
       error. */
    const px = await scope.shared.prices.latest(symbol);
    /* A CLOSE OF ZERO OR LESS IS NOT A QUOTE, AND WRITES NOTHING. It used to be stored
       as a provider value of 0 (or of less than 0), over the last real one. Now the
       holding keeps whatever it had: a valuation made from a real close stays, dated
       as it was, through a delisting, a feed glitch or a revised candle. The sync
       NEVER CLEARS a stored value either. Which close made a stored value cannot be
       told after the fact (a refetch upserts the close for its day), and the READ
       already treats a provider value of zero or less as no price, so the position
       falls back to its cost until a positive close replaces it. */
    if (!px || !(px.close > 0)) continue;

    const gross = px.close * h.shares;
    const eur = toBase(gross, px.currency, px.date, rates);
    if (eur == null) {
      warnings.push(`${h.name}: priced in ${px.currency} but no FX rate for ${px.date}.`);
      continue;
    }
    /* ROUNDED TO CENTS, BUT NEVER TO ZERO WHEN THE PRICE IS REAL. A coin with a
       close and a dust balance would round to 0.00, which reads as no quote. The
       sub-cent figure stays; what the reader sees is formatted. */
    const rounded = Math.round(eur * 100) / 100;
    const computed = rounded === 0 && eur > 0 ? eur : rounded;

    // A manual figure outranks a computed one, and a large gap between them is
    // reported rather than resolved.
    //
    // The failure this guards against is not a bad price — it is a bad SHARE
    // COUNT. A broker export covering only part of the history reconstructs a
    // position smaller than the real one, and a correct price times a wrong
    // quantity is a confidently wrong number with nothing on screen to betray
    // it. Overwriting a figure the user took from an actual statement with that
    // product would be the worst possible trade.
    if (h.marketValueSource === "manual" && h.marketValue != null) {
      const gap = Math.abs(computed - h.marketValue) / Math.max(h.marketValue, 1);
      if (gap > CONFLICT_TOLERANCE) {
        conflicts.push({
          name: h.name, manual: h.marketValue, computed,
          impliedShares: px.close > 0 ? h.marketValue / px.close : 0,
          recordedShares: h.shares, price: px.close, date: px.date,
        });
      }
      continue;
    }

    /* `holdings.value` AND NOT A GENERAL UPDATE, which is the port making the
       narrow thing the only writable one. It touches exactly these three
       columns — a wider patch would let a price sync rewrite a SHARE COUNT, and
       a correct price times a wrong quantity is the confidently wrong number
       `market_value_source` exists to keep separable from a real one.

       `marketValueAsOf` IS THE CLOSE'S DATE AND NEVER TODAY'S. A stored value
       always carries the date of the observation it was computed from; stamping
       it with today would make a stale price look fresh, which is the one thing
       a reader checking a figure cannot recover from. */
    await scope.store.holdings.value(h.id, {
      marketValue: computed, marketValueAsOf: px.date, marketValueSource: "provider",
    });
    valued++;
  }
  return { valued, warnings, conflicts };
}

/** A manual valuation the price feed materially disagrees with. */
export type Conflict = {
  name: string; manual: number; computed: number;
  impliedShares: number; recordedShares: number; price: number; date: string;
};

/** The whole pipeline: derive securities, resolve, fetch, convert, value. */
export async function syncPrices(
  scope: Scope, opts: { from?: string; provider?: string } = {},
): Promise<SyncReport> {
  const securities = await syncSecurities(scope);
  const { resolved, unresolved } = await resolveSymbols(scope, opts.provider);
  /* scope-audit: reaches the client directly because `fetchFx` feeds the
     shared fx_rates table and discards the identity anyway — and passing
     `scope` here would read as scoped work that is not. `fetchFx` feeds the
     shared fx_rates table from EVERY user's declared currencies, so passing
     this user's scope would read as scoped work and is not — see
     `trackedCurrencies`. Handing it a scope with no identity is the honest
     call site for a function that discards the identity anyway. */
  const fxWritten = await fetchFx(globalScope(), opts.from);
  const pricesWritten = await fetchPrices(
    scope, opts.from, opts.provider, await symbolsFor(scope),
  );
  /* EVERY SYNC REBUILDS THIS USER'S DERIVED DEPOTS, because a split restates
     them and splits live in a SHARED table. On a fresh install the Statement
     lands before any symbol resolves, every split factor is then 1, and a
     position held through a 3-for-1 read 3 until somebody re-imported
     (ADR-0008: an event that changes a projection's inputs refreshes it).

     NOT GATED ON "DID THIS SYNC RECORD A SPLIT", which it was. User A's sync
     records the split; user B's next sync sees a table that did not change
     during it and skipped the rebuild, so B's depot stayed unrestated until B
     re-imported. Whether B's projection is current is not a question one sync
     can answer from its own before and after. The rebuild reads only stored
     history, so running it every time is cheap and always right.

     Before `valueHoldings`, so the rebuilt share counts are the ones priced. */
  await refreshDerivedHoldings(scope);
  /* AFTER `fetchFx`, AND THE ORDER IS LOAD-BEARING RATHER THAN INCIDENTAL.
     `valueHoldings` reads the FX table at its own top — see the note there —
     because `fetchFx` has just written today's rates a few lines above. Hoist
     that read up here and tonight's holdings are valued at yesterday's rate for
     the whole of the run that had just gone and fetched the right one. */
  const { valued, warnings, conflicts } = (await valueHoldings(scope));
  invalidate();
  return {
    securities, resolved, unresolved, pricesWritten, fxWritten,
    holdingsValued: valued, warnings, conflicts,
  };
}

/** Manual override, for when the provider picked the wrong listing. */
export async function setSymbol(scope: Scope, securityId: string, symbol: string | null) {
  if (!symbol) {
    await scope.store.securityOverrides.clear(securityId);
    return { ok: true as const, message: "Cleared — it will be resolved again on the next sync." };
  }
  /* VERIFIED AT THE SECURITY'S OWN PROVIDER, not at the default one.
     `BTCEUR` is a pair at Binance and nothing at Yahoo, so checking every
     correction against the securities provider does not merely mis-verify a
     coin — it makes one impossible to correct at all, with a refusal that
     names the symbol rather than the mismatch. Resolve-once-and-allow-a-
     correction is only true if the correction can be entered. */
  const sec = await scope.shared.securities.find(securityId);
  const provider = getProvider(providerIdFor(sec ?? {}));
  const q = await provider.quote(symbol);
  if (!q) return { ok: false as const, message: `${symbol} returns no data at ${provider.name}.` };

  /* `set` AND NOT `pin`, WHICH IS THE OTHER SIDE OF THE DISTINCTION
     `resolveSymbols` uses. This is the reader typing a correction, and it must
     REPLACE whatever was there — including an answer a previous sync pinned.
     `resolveSymbols` pins and never replaces, because a sync's inference must
     not overwrite a human's. Two methods, so neither call site can reach for
     the other by accident; `src/domain/market.ts` § pin argues it. */
  await scope.store.securityOverrides.set(
    securityId, symbol, new Date().toISOString().slice(0, 10),
  );
  return { ok: true as const, message: `${symbol} — ${q.price} ${q.currency}` };
}

/**
 * How many instruments are matched to a listing, out of how many there are.
 *
 * TWO NUMBERS, AND DELIBERATELY NOT `listSecurities().length`. The Providers
 * hint beside the settings heading reads "123/125 matched", and the settings
 * page must draw the hint for whichever panel the reader turns out to have
 * opened — a hash never reaches the server, so every panel's hint is computed
 * and one is shown. Deriving it from the full list meant the page paid 24 ms
 * for a grouped read over 202,307 closes to print two integers it could get
 * from the instrument table alone (issue 188). The table itself is fetched by
 * the panel that draws it.
 *
 * IT COUNTS INSTRUMENTS MATCHED TO A LISTING, AND THE HINT NOW SAYS SO.
 * `MarketDataCard`'s badge counts something stricter — matched AND holding
 * closes — and the two sat forty pixels apart both labelled "priced", which is
 * two figures that can legitimately disagree wearing one word. The NUMBER the
 * hint prints is unchanged; only its label is, because relabelling is the fix
 * that does not move a figure a reader was reading yesterday.
 */
export async function securityCoverage(
  scope: Scope,
): Promise<{ resolved: number; total: number; misrouted: number }> {
  const [securities, overrides] = await Promise.all([
    scope.shared.securities.list(), symbolsFor(scope),
  ]);
  /* A LISTING THE READER TYPED IS NOT FLAGGED: it is theirs, and the repair leaves it. */
  const misrouted = securities.filter((s) => !overrides.has(s.id) && isMisroutedCoin(s)).length;
  return {
    resolved: securities.filter((s) => overrides.get(s.id) ?? s.symbol).length - misrouted,
    total: securities.length,
    misrouted,
  };
}

/**
 * A coin whose listing came from a provider that is not the crypto one.
 *
 * IT IS MATCHED TO SOMETHING, AND NOT TO THE COIN. Several coins once matched an
 * unrelated stock through the securities provider's name search and counted
 * in the matched figure, so the one figure that should show the problem hid it. The
 * key is evidence here and only here: it flags a row for a human to look at and
 * decides nothing about routing, which `routing.ts` still reads from the class.
 */
export function isMisroutedCoin(
  s: { id: string; assetClass?: string | null; provider?: string | null },
): boolean {
  return (s.assetClass === CRYPTO_ASSET_CLASS || s.id.startsWith("coin:"))
    && !!s.provider && s.provider !== CRYPTO_PROVIDER;
}

/** Securities the UI needs to show: symbol, freshness, and any failure. */
export async function listSecurities(scope: Scope) {
  const overrides = await symbolsFor(scope);   // securities are global, the override is this user's
  const securities = await scope.shared.securities.list();

  /* THREE STATEMENTS FOR THE WHOLE TABLE, AND IT USED TO BE TWO PER ROW. This
     loop awaited `prices.latest(symbol)` and then `prices.closes(symbol)` for
     every security — 120 instruments on a real database, so 240 sequential
     statements to draw one settings panel. khipu-private#188 measured it at 59 ms of the
     350 ms `/settings` cost on SQLite, where a statement is a function call;
     against Postgres, at the 2.86 ms a round trip khipu-private#189 measured, the same loop
     is most of a second. `Prices.summaries` answers both questions in one
     grouped read.

     THE SYMBOL SET IS THE EFFECTIVE ONE, NOT THE GLOBAL COLUMN. A manual
     override is the symbol this reader's prices are stored under, so asking for
     `sec.symbol` here would report "no price history" for precisely the
     instruments somebody had corrected by hand — the failure `resolvedSymbols`
     above exists to prevent, one call site along.

     `priceDays` IS A COUNT AND THEREFORE AN `::int` ON POSTGRES, which is the
     one thing about this read that a reader should not have to take on trust.
     `count(*)` is `bigint` there and `pg` returns a `bigint` as a STRING, so
     this field would be `"1204"` from one adapter and `1204` from the other —
     and it is rendered into a sentence, where a string looks identical. The
     cast is in the query for that reason, and `store-parity.test.ts` asserts
     the runtime type. */
  const effective = securities.map((sec) => overrides.get(sec.id) ?? sec.symbol);
  const summaries = await scope.shared.prices.summaries(
    [...new Set(effective.filter((s): s is string => !!s))],
  );

  return securities.map((sec, i) => {
    const symbol = effective[i];
    /* ABSENT MEANS NEVER PRICED, WHICH IS NOT A PRICE OF ZERO. `summaries`
       omits a symbol with no closes, and `priceDays` falls back to 0 because
       that IS the count; `lastPrice` stays undefined, because a close nobody
       has is not a number. */
    const summary = symbol ? summaries.get(symbol) : undefined;
    return {
      ...sec,
      symbol: symbol ?? null,
      manualSymbol: overrides.get(sec.id) !== undefined,
      lastPrice: summary?.close, lastPriceDate: summary?.date,
      priceDays: summary?.days ?? 0,
      wrongProvider: !overrides.has(sec.id) && isMisroutedCoin(sec),
    };
  });
}

import type { Holding } from "@/lib/schema";

/* ---------------------------------------------------------------------------
   Portfolio analytics.

   Every number here is computed in TypeScript. Nothing is handed to a model to
   calculate — LLMs are unreliable at arithmetic and a wrong allocation figure
   is indistinguishable from a right one on screen. The model's job, when it
   runs, is to interpret this table, not produce it.

   The honest complication: importers can only derive COST BASIS from trade
   history, because exports carry no prices. Anything performance-related is
   therefore reported as unavailable rather than approximated from cost, and
   coverage is stated so a partially-priced portfolio cannot masquerade as a
   fully-priced one.
--------------------------------------------------------------------------- */

/** A manual zero records a worthless holding; a provider zero means no quote. */
export const isPriced = (h: { marketValue?: number; marketValueSource?: string }): boolean =>
  h.marketValue !== undefined && (h.marketValueSource === "manual" || h.marketValue > 0);

/**
 * WHAT AN ACCOUNT HOLDS BESIDES ITS CASH, in the one rule net worth counts positions by.
 *
 * `value` IS COST BASIS AND `marketValue` IS MARKET VALUE, and a position is valued at market where it is
 * priced (`isPriced`) and at what it cost where it is not: the same per-position fallback `netWorth`
 * applies, so this cannot disagree with the Investments figure it is stated beside. `atCost` counts the
 * positions on the fallback, so a caller can say which basis the figure is on instead of calling a mix
 * "market value".
 *
 * IT WAS WRITTEN TWICE, and the copies disagreed. The accounts page summed `marketValue ?? value`, which
 * values a provider's zero quote as a worthless position, and the Net worth table summed only the cash
 * balance, so a brokerage whose export carries no balance read as nothing while its positions were
 * counted in the total above it. One function, both readers.
 *
 * Accepts the store's rows (`null` for a missing field) as well as the read model's (`undefined`).
 */
export type AccountPositions = { count: number; value: number; atCost: number };
export function positionsByAccount(
  holdings: ReadonlyArray<{
    accountId?: string | null; value: number;
    marketValue?: number | null; marketValueSource?: string | null;
  }>,
): Map<string, AccountPositions> {
  const out = new Map<string, AccountPositions>();
  for (const h of holdings) {
    if (!h.accountId) continue;
    const priced = isPriced({ marketValue: h.marketValue ?? undefined, marketValueSource: h.marketValueSource ?? undefined });
    const p = out.get(h.accountId) ?? { count: 0, value: 0, atCost: 0 };
    p.count++;
    p.value += priced ? h.marketValue! : h.value;
    if (!priced) p.atCost++;
    out.set(h.accountId, p);
  }
  return out;
}

export type Position = Holding & {
  marketValue?: number;
  /** Best available figure: market value when known, otherwise cost. */
  effective: number;
  priced: boolean;
  gain?: number;
  gainPct?: number;
  weight: number;
};

/**
 * What a position cost, which is `costBasis` when the source gave one.
 *
 * `value` IS COST BASIS — importers fill it with what was paid, and the schema
 * says so — but a source that reports a cost basis separately is the better
 * figure. Written out at four call sites across two files before this existed,
 * which is four chances for one of them to reach for `value` alone the day
 * somebody forgets what it holds.
 */
export const costOf = (p: { costBasis?: number | null; value: number }): number =>
  p.costBasis ?? p.value;

/**
 * Shares held with no cost Khipu can stand behind: the cost is NOT KNOWN, never zero.
 *
 * Two ways it happens. An ISIN change that could not be paired, a spin-off and an
 * airdrop give shares nobody can put a price on, and the importer records that as a
 * cost of 0. Measured against 0 the whole market value reads as gain.
 *
 * Second, a crypto import that cannot explain its units leaves `costBasis` out and
 * carries `value` at market (Binance, Kraken). There `value` is not a cost. Elsewhere
 * a missing `costBasis` means `value` IS the cost (see `Holding.marketValue` in
 * `lib/schema.ts`), so only the crypto case is read this way. A market-carried value
 * from any other source still reads as cost until that source says so.
 *
 * Both are left out of the aggregate gain and named, rather than counted as gain or cost.
 */
export const isCostUnknown = (
  p: { shares?: number | null; costBasis?: number | null; value: number; assetClass?: string | null },
): boolean => (p.shares ?? 0) > 0
  && (costOf(p) <= 0 || (p.costBasis == null && p.assetClass === CRYPTO_ASSET_CLASS));

/**
 * The `assetClass` that means "coin".
 *
 * Here rather than in the pricing port because it is a fact about what a
 * holding IS, not about who prices it — `inferAssetClass` below and the crypto
 * price routing are two readers of the same domain fact, and the one that
 * decides the asset class should not import the one that decides the provider.
 */
export const CRYPTO_ASSET_CLASS = "crypto";

/**
 * Above this share of the portfolio, an overlap is a finding rather than a fact.
 *
 * ONE CONSTANT FOR TWO SURFACES. `signals.ts` raises an overlap on Insights and
 * the Allocation reading counts what is raised, and the two used to decide
 * separately — the reading listed a bond overlap at under 8% that no finding
 * ever mentioned. Raising every overlap would be "twelve amber badges"; a
 * pointer counting a different set from the page it points at would be worse.
 */
export const OVERLAP_RAISED_ABOVE = 50;

export function overlapsRaised<O extends { weight: number }>(overlaps: O[]): O[] {
  return overlaps.filter((o) => o.weight > OVERLAP_RAISED_ABOVE);
}

/** Concentration thresholds. A single position above this warrants a look. */
export const CONCENTRATION_WARN = 25;
/** Rebalancing convention: act on drift beyond this many percentage points. */
export const DRIFT_THRESHOLD = 5;

const GEO_HINTS: Array<[RegExp, string]> = [
  [/all[- ]?world|global|msci world|ftse world|acwi/i, "Global"],
  [/s&?p ?500|s&p500|us |nasdaq|united states|dow|america/i, "United States"],
  [/emerging|em imi|\bem\b/i, "Emerging markets"],
  [/europe|eurozone|euro stoxx|dax|stoxx/i, "Europe"],
  [/japan|asia|pacific/i, "Asia-Pacific"],
  [/germany|deutschland/i, "Germany"],
];

const CLASS_HINTS: Array<[RegExp, string]> = [
  [/bond|aggregate|treasury|gov/i, "Bonds"],
  [/property|reit|realty|immobil|real estate/i, "Real estate"],
  [/gold|commodit/i, "Commodities"],
  [/crypto|bitcoin|ethereum/i, "Crypto"],
];

/**
 * Fund sponsors and product families. A name carrying one of these is a
 * collective vehicle; anything else with a corporate ISIN is a single company.
 */
const FUND_HINTS =
  /vanguard|ishares|xtrackers|amundi|invesco|spdr|lyxor|hsbc |ubs |global x|wisdomtree|vaneck|\betf\b|ucits|index|tracker|msci|ftse|s&?p ?500|stoxx|nasdaq 100/i;

/**
 * ISIN prefix → where the risk sits. Sound for a single company, whose ISIN is
 * issued where it is incorporated, and deliberately NOT used for funds: a
 * world tracker is domiciled in Ireland and invested nowhere near it.
 */
const ISIN_COUNTRY: Record<string, string> = {
  US: "United States", CA: "United States", DE: "Germany", GB: "Europe",
  FR: "Europe", NL: "Europe", ES: "Europe", IT: "Europe", CH: "Europe",
  SE: "Europe", DK: "Europe", FI: "Europe", NO: "Europe", BE: "Europe",
  AT: "Europe", PT: "Europe", BR: "Emerging markets", JP: "Asia-Pacific",
  AU: "Asia-Pacific", HK: "Asia-Pacific", CN: "Emerging markets",
};

const isFund = (h: { name: string; assetClass?: string }) =>
  FUND_HINTS.test(h.name) || /etf|fund/i.test(h.assetClass ?? "");

/** Infer geography from the instrument name, then from its ISIN domicile. */
export function inferGeography(h: { name: string; isin?: string; geography?: string }): string {
  if (h.geography && h.geography !== "unknown") return h.geography;
  for (const [re, g] of GEO_HINTS) {
    // "Global" in a company's name ("Acme Global Inc") says nothing about where it earns;
    // only a fund's name says its scope. A company falls through to its domicile below.
    if (g === "Global" && !isFund(h)) continue;
    if (re.test(h.name)) return g;
  }
  // Only for single companies — a fund's domicile says nothing about exposure.
  if (h.isin && !isFund(h)) {
    const c = ISIN_COUNTRY[h.isin.slice(0, 2).toUpperCase()];
    if (c) return c;
  }
  return "Unclassified";
}

/**
 * The Crypto slice's own label, so the chart and the Crypto view cannot drift.
 *
 * Both ask `inferAssetClass` and compare against this, which is the only way
 * two readings of one portfolio are guaranteed to contain the same positions.
 * They did not: the view filtered on `assetClass` while the bar matched on the
 * name first, so "Crypto 5%" above a table of one coin worth 0.2% was reachable
 * with no error anywhere.
 */
export const CRYPTO_LABEL = "Crypto";

export function inferAssetClass(h: { name: string; isin?: string; assetClass?: string }): string {
  /* BY WHAT IT IS, NOT BY WHAT IT IS CALLED, and this is FIRST because the name
     hint below matches "crypto|bitcoin|ethereum" and does not fire for a holding
     called "BTC" — which is what the import writes, because that is the ticker
     the export gives. The coin landed in "Unclassified" beside the genuinely
     unknown, in the one chart whose job is to say what share of a portfolio is
     what. `assetClass` is set at import and is the same thing `securityKeyFor`
     keys on; inferring it from the shape of a name is how the next coin with a
     three-letter ticker goes missing too. */
  if (h.assetClass === CRYPTO_ASSET_CLASS) return CRYPTO_LABEL;

  for (const [re, c] of CLASS_HINTS) {
    if (!re.test(h.name)) continue;
    /* A BOND THE BROKER CLASSED AS ONE IS NOT REAL ESTATE because its issuer is called "Realty". The hint
       reads the instrument's name, and a name that says only who issued it says nothing of what it is. */
    if (c === "Real estate" && (h.assetClass === "bond" || h.assetClass === "bond-etf")) continue;
    /* THE NAME BEATS THE BROKER'S CLASS, EXCEPT FOR CRYPTO, and the asymmetry is
       measured rather than tidy. Two real bond funds in this database carry
       `equity-etf` — a broker's classification is coarse and the name is the
       better evidence — so making the class win outright moved genuine bonds
       into the equity slice, which is the reading of this chart a reader most
       relies on. But nothing else here reads as crypto by accident, and a fund
       with "Bitcoin" in its title is an equity wrapper rather than a coin: it
       has no quantity in coin units, so calling it Crypto puts it in a slice the
       Crypto view cannot show. The class the app itself set at import wins over
       that one hint; the broker's coarse classes still lose to the name. */
    if (c === CRYPTO_LABEL && h.assetClass) continue;
    return c;
  }

  switch (h.assetClass) {
    case "equity-etf": return "Equity ETF";
    case "stock": return "Individual stocks";
    case "bond": case "bond-etf": return "Bonds";
    case "reit-etf": return "Real estate";
    case "mixed": return "Mixed";
  }
  // An API can give a name and an ISIN but no class. Rather than dumping 70% of
  // a portfolio into "Unclassified" — which makes the allocation chart useless
  // — separate collective vehicles from single companies, which is the split
  // that actually matters for concentration risk.
  if (isFund(h)) return "Equity ETF";
  if (h.isin) return "Individual stocks";
  return "Unclassified";
}

/** One slice of the whole: what it is called, what it is worth, what share. */
export type Allocation = {
  label: string;
  value: number;
  weight: number;
  /** How many positions are in it. A slice of one is a different fact from a
   *  slice of nine at the same value, and only the count says which. */
  count: number;
};

export type PortfolioSummary = {
  positions: Position[];
  total: number;
  /** What the positions with a KNOWN cost cost; a cost-unknown position adds nothing (`gainExcludes` names them). */
  costTotal: number;
  /** Share of the portfolio, by value, that has a real market price. */
  pricedCoverage: number;
  pricedCount: number;
  gain?: number;
  gainPct?: number;
  /**
   * The positions `gain` leaves out because their cost is unknown (`isCostUnknown`).
   * Empty when the gain covers the whole portfolio. The gain is withheld, not
   * partial, whenever the positions it DOES cover are not all priced.
   */
  gainExcludes: string[];
  byAssetClass: Allocation[];
  byGeography: Allocation[];
  /**
   * Where the positions are HELD, rather than what they are.
   *
   * The one breakdown that is not inferred. Asset class is guessed from an
   * instrument name for most of this portfolio and geography for all of it, but
   * the account a holding arrived on is a fact the import carried — so this is
   * the only slice of the three the reader can take at face value, and the
   * only one that answers "who is holding my money".
   */
  byBroker: Allocation[];
  concentration: { top1: number; top3: number; top5: number; herfindahl: number };
  overlaps: Overlap[];
  duplicates: Duplicate[];
};

/**
 * The same instrument held at more than one broker.
 *
 * Not a mistake in itself, but it hides real exposure: two lines in the same
 * ETF read as diversification in a positions table and are one position. It
 * also fragments the tax position, since cost base and annual reporting are
 * generally tracked per broker.
 */
export type Duplicate = {
  isin: string;
  /** Longest of the differing names the brokers use for the same instrument. */
  name: string;
  accounts: string[];
  value: number;
  weight: number;
};

/**
 * Positions that give the same underlying exposure through different wrappers.
 *
 * This is the finding that generic trackers miss: holding a world tracker at
 * one broker and an S&P 500 tracker at another is not diversification, it is
 * the same large-cap US exposure bought twice.
 */
export type Overlap = {
  theme: string;
  names: string[];
  value: number;
  weight: number;
  note: string;
};

const OVERLAP_THEMES: Array<{ theme: string; re: RegExp; note: string }> = [
  {
    theme: "US large-cap",
    re: /all[- ]?world|msci world|s&?p ?500|nasdaq|information tech|us select|dow jones|acwi/i,
    note: "World trackers are roughly 60–70% United States. Holding one alongside an " +
          "S&P 500 or US-sector fund concentrates the same names rather than diversifying.",
  },
  {
    theme: "Real estate",
    re: /property|reit|realty|immobil/i,
    note: "Property funds and REIT shares held together duplicate the same sector exposure.",
  },
  {
    theme: "Bonds",
    re: /bond|aggregate|treasury|gov/i,
    note: "Multiple bond funds often overlap heavily in duration and issuer.",
  },
];

export function analysePortfolio(
  holdings: Holding[],
  /**
   * `accountId` → the name a person would recognise.
   *
   * OPTIONAL, AND THE FALLBACK IS THE ID rather than a blank or a guess. This
   * function is pure over holdings and is called from four places, two of which
   * (the signals engine and the AI task) have no reason to load the accounts
   * table for a label they never print. Without the map the broker slice still
   * computes and still adds up; it just reads `traderepublic-depot` instead of
   * `Trade Republic depot`, which is ugly and true rather than absent.
   */
  accountNames?: Map<string, string>,
): PortfolioSummary {
  const raw = holdings.map((h) => {
    const marketValue = (h as Holding & { marketValue?: number }).marketValue ?? undefined;
    const cost = h.costBasis ?? h.value;
    const priced = isPriced(h);
    const effective = priced ? marketValue! : h.value;
    /* NO GAIN FOR A COST THAT IS NOT KNOWN, whatever `cost` holds: a coin carried at
       market has a "cost" equal to its old value, and measured against a fresh quote
       that reads as a gain nobody earned. The aggregate below already leaves it out. */
    const gainable = priced && cost && !isCostUnknown(h);
    return {
      ...h, marketValue, effective, priced,
      gain: gainable ? marketValue! - cost : undefined,
      gainPct: gainable ? ((marketValue! - cost) / cost) * 100 : undefined,
      weight: 0,
    } as Position;
  });

  const total = raw.reduce((s, p) => s + p.effective, 0);
  /* ONLY WHAT IS KNOWN. A value carried at market is not what was paid, so summing it
     would put a market figure in the cost base the gain is measured against. */
  const costTotal = raw.reduce((s, p) => s + (isCostUnknown(p) ? 0 : p.costBasis ?? p.value), 0);
  for (const p of raw) p.weight = total > 0 ? (p.effective / total) * 100 : 0;
  const positions = raw.sort((a, b) => b.effective - a.effective);

  const pricedValue = positions.filter((p) => p.priced).reduce((s, p) => s + p.effective, 0);
  const pricedCoverage = total > 0 ? (pricedValue / total) * 100 : 0;
  const pricedCount = positions.filter((p) => p.priced).length;

  const group = (key: (p: Position) => string): Allocation[] => {
    const m = new Map<string, { value: number; count: number }>();
    for (const p of positions) {
      const k = key(p);
      const at = m.get(k) ?? { value: 0, count: 0 };
      m.set(k, { value: at.value + p.effective, count: at.count + 1 });
    }
    return [...m.entries()]
      .map(([label, x]) => ({
        label, value: x.value, count: x.count,
        weight: total > 0 ? (x.value / total) * 100 : 0,
      }))
      .sort((a, b) => b.value - a.value);
  };

  const w = positions.map((p) => p.weight);
  const concentration = {
    top1: w[0] ?? 0,
    top3: w.slice(0, 3).reduce((s, x) => s + x, 0),
    top5: w.slice(0, 5).reduce((s, x) => s + x, 0),
    // Herfindahl index: 10,000 is a single holding, lower is more spread.
    herfindahl: Math.round(w.reduce((s, x) => s + x * x, 0)),
  };

  const overlaps: Overlap[] = [];
  for (const t of OVERLAP_THEMES) {
    const hits = positions.filter((p) => t.re.test(p.name));
    if (hits.length < 2) continue;              // one fund is not an overlap
    const value = hits.reduce((s, p) => s + p.effective, 0);
    overlaps.push({
      theme: t.theme,
      names: hits.map((h) => h.name),
      value,
      weight: total > 0 ? (value / total) * 100 : 0,
      note: t.note,
    });
  }

  // Same ISIN in more than one account — only detectable now that at least one
  // source reports real ISINs rather than its own internal tickers.
  const byIsin = new Map<string, Position[]>();
  for (const p of positions) {
    if (!p.isin) continue;
    const k = p.isin.toUpperCase();
    byIsin.set(k, [...(byIsin.get(k) ?? []), p]);
  }
  const duplicates: Duplicate[] = [...byIsin.entries()]
    .filter(([, ps]) => ps.length > 1)
    .map(([isin, ps]) => {
      const value = ps.reduce((s, p) => s + p.effective, 0);
      return {
        isin,
        name: ps.map((p) => p.name).sort((a, b) => b.length - a.length)[0]!,
        accounts: [...new Set(ps.map((p) => p.accountId ?? "unknown"))],
        value,
        weight: total > 0 ? (value / total) * 100 : 0,
      };
    })
    .sort((a, b) => b.weight - a.weight);

  /* ---- gain over the positions whose cost is known (P5) ------------------- */
  // Only claim a gain when every position it covers is priced; a partial figure
  // compares market value against the full cost base and is simply wrong.
  //
  // THE COVERAGE IS THE KNOWN-COST SUBSET'S, because a position with shares and a
  // cost of nothing would otherwise count its whole market value as gain (or, if it
  // is unpriced, withhold the gain from everything else). It is named in
  // `gainExcludes`, so the figure says what it does not cover.
  const costKnown = positions.filter((p) => !isCostUnknown(p));
  const gainExcludes = positions.filter((p) => isCostUnknown(p)).map((p) => p.name);
  const knownValue = costKnown.reduce((s, p) => s + p.effective, 0);
  const knownCost = costKnown.reduce((s, p) => s + costOf(p), 0);
  const knownPriced = costKnown.filter((p) => p.priced).reduce((s, p) => s + p.effective, 0);
  const fullyPriced = knownValue > 0 && (knownPriced / knownValue) * 100 >= 99.5 && knownCost > 0;

  return {
    positions, total, costTotal, pricedCoverage, pricedCount,
    gain: fullyPriced ? knownValue - knownCost : undefined,
    gainPct: fullyPriced ? ((knownValue - knownCost) / knownCost) * 100 : undefined,
    gainExcludes,
    /* ---- end gain block ---- */
    byAssetClass: group((p) => inferAssetClass(p)),
    byGeography: group((p) => inferGeography(p)),
    /* "Unattributed" rather than dropping the position or folding it into the
       largest broker. A holding typed in by hand has no account, and a total
       that quietly leaves it out disagrees with the hero above it. */
    byBroker: group((p) => (p.accountId
      ? accountNames?.get(p.accountId) ?? p.accountId
      : "Unattributed")),
    concentration,
    overlaps: overlaps.sort((a, b) => b.weight - a.weight),
    duplicates,
  };
}

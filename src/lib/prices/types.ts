/* ---------------------------------------------------------------------------
   The market-data port.

   Same shape as the source adapters, same reason: providers differ wildly in
   what they cover, and European UCITS ETFs are exactly where most of them fall
   over. Keeping this an interface means swapping or stacking providers is one
   file, and a provider that cannot resolve an instrument says so instead of
   returning a plausible wrong listing.

   TWO THINGS THIS PORT INSISTS ON, both learned the hard way:

   1. A QUOTE CARRIES ITS CURRENCY. The same ETF resolves to a Xetra listing in
      EUR, an Amsterdam listing in EUR and a London listing in USD or in PENCE.
      Returning a bare number invites summing them.

   2. RESOLUTION IS A SEPARATE STEP FROM PRICING, and it can fail. An ISIN is
      not a ticker; the mapping is provider-specific, ambiguous, and sometimes
      wrong. It is resolved once, stored, and overridable by hand.
--------------------------------------------------------------------------- */

/** A resolved instrument at a specific provider. */
export type Resolution = {
  symbol: string;
  /** ISO 4217, or "GBp" for London pence — the caller must handle it. */
  currency: string;
  name?: string;
  exchange?: string;
  /** How many daily observations the provider has. Deeper history wins ties. */
  historyDays?: number;
  /**
   * What found this listing, when it was only the caller's own text:
   *
   * - `name`: a search for the free-text name the caller passed; no identifier,
   *   listing or hint produced a candidate.
   * - `hint`: one of the caller's `hints`, which neither the identifier search
   *   nor `listings` returned. Nothing checked it against the identifier.
   *
   * Absent means the identifier did: its search, or a `listings` entry.
   *
   * ONLY THE PROVIDER KNOWS, so it says. A name or a hint is what ONE READER'S
   * import called the instrument (the hint is a broker ticker read from a file
   * they uploaded), and an answer found by it is evidence about that reader's
   * listing and nobody else's; the caller keeps it off the row every reader is
   * valued on (X-a464344600). From outside, an ISIN search that found nothing
   * and fell back to the name looks exactly like one that found the listing.
   */
  matchedOn?: "name" | "hint";
};

export type Candle = {
  date: string;
  close: number;
  /**
   * Close adjusted for dividends and splits, when the provider offers it.
   *
   * The distinction is not cosmetic. Raw close values the position; adjusted
   * close measures the investment. Compute a return from raw closes on a
   * distributing ETF and every payout reads as a price fall.
   */
  adjClose?: number;
};

export type Quote = { symbol: string; price: number; currency: string; asOf: string };

/** A share split: `ratio` shares after, per share before, effective on `date`. */
export type Split = { date: string; ratio: number };

export interface PriceProvider {
  id: string;
  name: string;
  /** Whether this provider needs a key at all. */
  requiresKey: boolean;
  /** Shown in settings. Be honest about coverage. */
  description: string;

  /**
   * Find the best symbol for an instrument.
   *
   * `preferCurrency` is a preference, not a filter: a London-only ETF should
   * still resolve, and the caller converts. Returning null means "I do not
   * cover this", which is useful information, not an error.
   */
  resolve(q: {
    isin?: string; name?: string;
    /**
     * The caller's own candidate symbols, tried first, best guess first. Text
     * the caller supplied, so an answer only these found is `matchedOn: "hint"`.
     */
    hints?: string[];
    /**
     * Symbols an identifier service mapped `isin` to (openFIGI). Tried after
     * `hints`, and evidence of the identifier just as the provider's own ISIN
     * search is.
     */
    listings?: string[];
    preferCurrency?: string; apiKey?: string;
  }): Promise<Resolution | null>;

  /** Daily closes from `from` (inclusive) to today, in the symbol's currency. */
  history(symbol: string, from: string, apiKey?: string): Promise<Candle[]>;

  /** Share splits in the same window, if the provider reports them. */
  splits?(symbol: string, from: string, apiKey?: string): Promise<Split[]>;

  /** Latest price. May be delayed; providers differ and none of them promise. */
  quote(symbol: string, apiKey?: string): Promise<Quote | null>;
}

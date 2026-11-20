/* ---------------------------------------------------------------------------
   THE FUNDS A MODEL MAY POINT AT, AS EXAMPLES, AND NOTHING ELSE (khipu-private#301, ADR-0013).

   A LIST IN CODE, NOT A PROMPT. The model picks an `id` from this list exactly as
   it picks a Goal candidate from the ladder: the schema is an enum of these ids,
   `checkGoalProposals` drops anything else, and it never introduces an
   instrument. A fund named in free text could be a single stock, a coin, or a
   fund that does not exist and is described, plausibly, from memory; with an
   enum none of those can be expressed.

   WHAT QUALIFIES: broad, low-cost UCITS index ETFs on a euro listing. No single
   stock, no coin, no property, no sector or theme fund, nothing leveraged. Each is
   an EXAMPLE FOR THE READER TO CONSIDER AND IS LABELLED SO ON SCREEN; none is a
   recommendation, and the list is not a ranking.

   EVERY ISIN WAS RESOLVED THROUGH KHIPU'S OWN RESOLVER (openFIGI, then the Yahoo
   provider: a throwaway run of `figiCandidates` and `yahooProvider.resolve`
   that touches no database) and each resolved to a XETRA
   listing quoted in EUR. The listings are recorded in the commit that added this
   file. An ISIN that did not resolve cleanly to a euro listing was left out, not
   kept "because it is well known": an ISIN search returns the wrong listing
   routinely (AGENTS.md § Traps), and this list is shown to a reader. The ISIN's
   check digit is asserted in `example-funds.test.ts`, which catches a typo the
   resolver would not (a mistyped ISIN is usually just another valid-looking one).

   REVIEW THE LIST when a fund closes, merges or changes index; nothing here
   updates itself. The `why` is a fact about what the fund holds, never a claim
   about how it will do.
--------------------------------------------------------------------------- */

/** The classes a fund can serve. Cash has no example: it is kept as cash. */
export type FundClass = "shares" | "bonds";

export type ExampleFund = {
  /** Stable. The model names this; the schema's enum is built from it. */
  id: string;
  name: string;
  isin: string;
  assetClass: FundClass;
  /** One plain sentence about what it holds. No forecast, no "best". */
  why: string;
};

export const EXAMPLE_FUNDS: readonly ExampleFund[] = [
  {
    id: "world-core", name: "iShares Core MSCI World UCITS ETF", isin: "IE00B4L5Y983", assetClass: "shares",
    why: "Holds large and mid-sized companies from developed countries in one fund.",
  },
  {
    id: "all-world", name: "Vanguard FTSE All-World UCITS ETF", isin: "IE00BK5BQT80", assetClass: "shares",
    why: "Holds companies from developed and emerging countries in one fund.",
  },
  {
    id: "world-xtrackers", name: "Xtrackers MSCI World UCITS ETF 1C", isin: "IE00BJ0KDQ92", assetClass: "shares",
    why: "Holds large and mid-sized companies from developed countries, from a second provider.",
  },
  {
    id: "emerging-core", name: "iShares Core MSCI EM IMI UCITS ETF", isin: "IE00BKM4GZ66", assetClass: "shares",
    why: "Holds companies from emerging countries; often a smaller add-on beside a world fund.",
  },
  {
    id: "euro-govt", name: "iShares Core Euro Government Bond UCITS ETF", isin: "IE00B4WXJJ64", assetClass: "bonds",
    why: "Holds bonds issued by euro-area governments.",
  },
  {
    id: "euro-corp", name: "iShares Core Euro Corporate Bond UCITS ETF", isin: "IE00B3F81R35", assetClass: "bonds",
    why: "Holds bonds issued by companies in euros.",
  },
  {
    id: "global-agg", name: "iShares Global Aggregate Bond UCITS ETF EUR Hedged", isin: "IE00BDBRDM35", assetClass: "bonds",
    why: "Holds government and company bonds from around the world, with currency moves reduced for a euro reader.",
  },
];

export const EXAMPLE_FUND_IDS: string[] = EXAMPLE_FUNDS.map((f) => f.id);

export const exampleFundById = (id: string): ExampleFund | undefined => EXAMPLE_FUNDS.find((f) => f.id === id);

/** The funds an idle-cash plan with these classes may attach. */
export const fundsForClasses = (classes: Iterable<string>): ExampleFund[] => {
  const set = new Set(classes);
  return EXAMPLE_FUNDS.filter((f) => set.has(f.assetClass));
};

/**
 * ISO 6166: an ISIN is 2 letters, 9 alphanumerics and a check digit. Letters
 * expand to 10..35, and the whole digit string passes the Luhn test.
 */
export function isValidIsin(isin: string): boolean {
  if (!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(isin)) return false;
  const digits = [...isin].map((ch) => (/[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch)).join("");
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

/* ------------------- a reason may name no instrument off the list ---------------- */

/**
 * Index and currency acronyms a reason may use. An EXPLICIT allowlist rather than a
 * looser pattern: a word missing here costs a refused reason, which the reader can
 * re-ask for; a ticker let through costs a named instrument on screen. The funds'
 * own capitalised name words (MSCI, FTSE, ...) are added below.
 */
const SAFE_CAPS = new Set([
  "ETF", "ETFS", "UCITS", "EUR", "USD", "GBP", "CHF", "JPY", "CAD", "AUD", "SEK", "NOK", "DKK", "PLN",
  "AI", "US", "USA", "UK", "EU", "EM", "FX", "ISA", "IBAN", "ISIN", "APR", "APY", "OK",
  "MSCI", "FTSE", "ACWI", "IMI", "EMU", "ESG",
]);
const NAME_CAPS = new Set(EXAMPLE_FUNDS.flatMap((f) => f.name.match(/\b[A-Z]{2,5}\b/g) ?? []));
const ALLOWED_ISINS = new Set(EXAMPLE_FUNDS.map((f) => f.isin));

/** Coins by name, singular or plural: a ticker pattern cannot see a lower-case word. */
const COIN_WORDS =
  /\b(bitcoin|ethereum|ether|solana|dogecoin|litecoin|ripple|stablecoin|tether|cardano|polkadot|chainlink|monero|altcoin|memecoin|shiba|binance coin|crypto ?coin)s?\b/i;

/** Tickers of well-known funds, spelled in any case. Not the allowlist: the reader sees names. */
const FUND_TICKERS = /\b(vwce|vwrl|vwra|iwda|eunl|swda|vusa|cspx|sxr8|sxrt|xdwd|ssac|ioo|spy|voo|qqq)\b/i;

/** `$TSLA`, or a ticker on an exchange, in any case: `vwce.de`. */
const CASHTAG_OR_EXCHANGE = /\$[A-Za-z]{1,5}\b|\b[A-Za-z]{2,5}\.(?:de|l|pa|as|mi|sw|mx|f|to|us)\b/i;

/** A capitalised word right before shares/stock/equity is a company, not a fund. */
const COMPANY_SHARES = /\b([A-Z][a-z]+)\s+(?:shares|stocks?|equity|equities)\b/g;
/** Capitalised only because it starts a sentence or is a plain descriptor. */
const SAFE_LEAD = new Set([
  "world", "global", "spare", "more", "fewer", "your", "the", "these", "those", "some", "many", "most", "all",
  "other", "such", "emerging", "european", "developed", "euro", "company", "companies", "individual", "single",
  "listed", "local", "foreign", "domestic", "international", "large", "small", "mid", "growth", "value", "cheap",
  "any", "each", "few", "own", "our", "their", "its", "fund", "funds", "good", "safe", "risky", "those", "no",
]);

/**
 * The first token in `text` that names an instrument not on the list, or null.
 * CONSERVATIVE ON PURPOSE: any all-capitals word of two or more letters that is not
 * an allowlisted acronym counts as a ticker (`NVIDIA`, `NASDAQ`, `AAPL`), as does a
 * capitalised word before shares/stock (`Tesla shares`), a coin by name, a known
 * fund ticker in any case, and any ISIN-shaped token (any case) that is not an
 * allowlist ISIN. A reason that trips it is dropped, never edited, because editing
 * it would put Khipu's words in the model's mouth.
 * RESIDUAL (ADR-0013): a company named in ordinary prose with no "shares" or "stock"
 * beside it is not seen here; only the prompt guards that.
 */
export function foreignInstrument(text: string): string | null {
  for (const m of text.matchAll(/\b[A-Za-z]{2}[A-Za-z0-9]{9}[0-9]\b/g)) {
    if (!ALLOWED_ISINS.has(m[0].toUpperCase())) return m[0];
  }
  const coin = COIN_WORDS.exec(text);
  if (coin) return coin[0];
  const tick = FUND_TICKERS.exec(text) ?? CASHTAG_OR_EXCHANGE.exec(text);
  if (tick) return tick[0];
  for (const m of text.matchAll(COMPANY_SHARES)) {
    if (!SAFE_LEAD.has(m[1].toLowerCase())) return m[0];
  }
  for (const m of text.matchAll(/\b[A-Z]{2,}[0-9]*\b/g)) {
    if (SAFE_CAPS.has(m[0]) || NAME_CAPS.has(m[0])) continue;
    return m[0];
  }
  return null;
}

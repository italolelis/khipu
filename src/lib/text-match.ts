/* ---------------------------------------------------------------------------
   HOW A STATEMENT LINE IS READ FOR MATCHING, AND WHAT A BROKER BOOKS ON ITSELF.

   A leaf module: it imports nothing. `rules.ts` needs `isBrokerEvent` (a broker's
   own rows are never spending, ADR-0025) and `transfers.ts` needs it and `norm`;
   with both living in `transfers.ts`, `rules.ts` and `transfers.ts` imported each
   other, and `transfers.ts` builds a table from the adapter registry as it loads,
   so whichever module the graph reached first decided whether that table existed
   yet. Here, neither depends on the other for it.
--------------------------------------------------------------------------- */

/**
 * A broker booking something on its own account, recognised by how its adapters
 * word it: T212's "Dividend …", Degiro's "Dividend — …", "Interest", "Cash sweep",
 * "Currency conversion", and the fee lines ("Transaction fee", "AutoFX fee",
 * "Exchange connection fee", "SOFORT payment fee"), and Degiro's money-market
 * sweep and corporate cash ("Money-market fund conversion — …", "Return of
 * capital — …", "Cash in lieu of shares — …", "Corporate action cash — …").
 * Those last ones are flagged internal by the adapter and often carry no ISIN,
 * so without them here an internal sweep lent its flag as corroboration to an
 * unrelated equal amount in another account. The pattern is written as `norm`
 * leaves the text (a hyphen becomes a space). Matched on the START of the
 * normalised DESCRIPTION, never the counterparty and never anywhere inside it: a
 * transfer whose reference merely mentions a fee must stay a candidate, and a
 * missed event costs a double count while a swallowed transfer hides spending.
 */
export const BROKER_EVENT =
  /^(dividend|interest|coupon|cash sweep|currency conversion|money market fund|return of capital|cash in lieu|corporate action cash|fee|(transaction|autofx|exchange connection|sofort payment) fee)\b/;

/**
 * DIACRITICS ARE FOLDED, NOT DELETED, and that distinction decided whether a real
 * transfer was corroborated.
 *
 * `[^a-z0-9 ]+` replaces any accented letter with a SPACE, so "Élise" became
 * " lise" and then "lise". One bank writes the holder's name with the accent and
 * another writes it without — Wise's statement writes the holder as "Élise Martin" on its
 * own side and "Elise Martin" for the ING deposit that funded it — so the
 * third and broadest of the three corroborations in `transfers.ts`, "both sides name the
 * account holder", failed for every accented name in the database. Silently: the
 * pair still matched on amount and date, so it landed in `unconfirmed` and looked
 * like an ordinary near-miss.
 *
 * NFD splits a letter from its combining mark; dropping only the marks leaves the
 * base letter, so both spellings arrive at "elise martin".
 */
export const fold = (s: string) =>
  s.normalize("NFD").replace(/\p{Diacritic}/gu, "");
export const norm = (s: string) =>
  fold(s).toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

export const isBrokerEvent = (description: string): boolean => BROKER_EVENT.test(norm(description));

/** Whether `text` is the owner's own name: two or more words, every one of them a word of the owner's name. */
export function isOwnName(text: string | null | undefined, ownerName: string): boolean {
  const owner = new Set(norm(ownerName).split(" ").filter(Boolean));
  const words = norm(text ?? "").split(" ").filter(Boolean);
  return words.length >= 2 && words.every((w) => owner.has(w));
}

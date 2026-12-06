/* ---------------------------------------------------------------------------
   How a security id is normalised before it is stored, in one place.

   AN ISIN IS UPPERCASED, A NAMESPACED KEY IS NOT. An ISIN is uppercase by
   convention and two brokers must not file the same one twice, so folding the
   case is right. `coin:BTC` and `name:…` are keys this app mints itself, and
   folding one produced `COIN:BTC` — a SECOND security for the same coin, with
   its own price resolution, and a holding pointing at the other. The colon is
   the tell, and it is only ever there because this app put it there.

   ONE FUNCTION BECAUSE THERE WERE TWO RULES. `prices/sync.ts` kept a namespaced
   key's case and `sources/importer.ts` did not, so a coin traded through the
   generic importer was filed under a key its own holding would never meet. No
   adapter did that until Kraken, which is the only reason it had not shown.
--------------------------------------------------------------------------- */

/**
 * An ISIN's shape (ISO 6166): two letters, nine letters or digits, and a check
 * digit. THE ONE PATTERN: the adapters, the importer's positions and the tax
 * pack each had their own, and they had already drifted (one took a letter as
 * the check digit). The shape only; `goals/example-funds.ts` also verifies the
 * check digit, which an id read off a broker's export is not asked to pass.
 */
export const ISIN = /^[A-Z]{2}[A-Z0-9]{9}\d$/;

/** Whether an id is ISIN-shaped. */
export const isIsin = (id: string | null | undefined): id is string => !!id && ISIN.test(id);

export function normaliseSecurityId(id: string): string {
  return id.includes(":") ? id : id.toUpperCase();
}

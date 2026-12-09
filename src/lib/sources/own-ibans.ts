import type { Scope } from "@/lib/scope";
import { hasCredentials, getCredentials } from "@/lib/sources/credentials";
import { normaliseIban } from "@/lib/sources/importer";

/* ---------------------------------------------------------------------------
   THE IBANS THAT ARE THE READER'S OWN, for a pull through the bank connection
   (spec #73 story 32).

   A transfer to an account the reader owns is a move of their own money, not
   spending, and the importer flags it from this set. An Aggregator pull used to
   pass none, so only IBANs inside the same fetch counted: a transfer to the
   reader's account at another Source filed as an expense, and the same row read
   as internal on the API Route, which is exactly the difference condition 3 of
   the switch compares.

   THE SAME SET THE API ADAPTER USES, plus what Khipu already knows:
   - the "Other IBANs you own" setting on the Source's API Connection
     (`adapters/bunq.ts`), read only when that Connection still holds credentials;
   - the IBAN of every account the reader has stored, at every Source.
   The IBANs inside the fetch itself are added by the importer.
--------------------------------------------------------------------------- */

const IBAN_SHAPE = /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/;

/** The reader's own IBANs, normalised (no spaces, upper case), for `ingest`'s `ownIbans` and the comparison. */
export async function readerOwnIbans(scope: Scope, sourceId: string): Promise<Set<string>> {
  const own = new Set<string>();
  for (const a of await scope.store.accounts.list()) {
    const iban = normaliseIban(a.externalId);
    if (iban && IBAN_SHAPE.test(iban)) own.add(iban);
  }
  if (await hasCredentials(scope, sourceId)) {
    const creds = await getCredentials(scope, sourceId);
    for (const raw of (creds?.ownIbans ?? "").split(",")) {
      const iban = normaliseIban(raw);
      if (iban) own.add(iban);
    }
  }
  return own;
}

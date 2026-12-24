import { createHash } from "node:crypto";
import type { BankEntry } from "./types";

/* ---------------------------------------------------------------------------
   WHICH SOURCE A BANK ON AN AGGREGATOR'S LIST IS (spec #73 § Source identity,
   ADR-0016 § The port, and what a bank is called).

   A bank read through an Aggregator is still that bank, so its accounts must
   belong to a Source id: the account keys (`importer.ts` § sourceKey), the
   anti-double-count `coversSources` and the job's target all speak Source ids.
   Three answers, decided here once for every implementation of the port:

   1. AN ENTRY THAT IS A SOURCE KHIPU ALREADY HAS is named by a SHORT EXPLICIT
      MAP. bunq first: its Aggregator Connection must sit beside its API one,
      under the same Source, or the comparison that proves the new Route has
      nothing to compare against.

   2. TRADE REPUBLIC IS NOT OFFERED AT ALL. Its feed carries amount, currency and
      booking date only, so a savings-plan buy would arrive as undescribed
      spending, and its cash account states no IBAN, so it could never meet the
      Statement's account and would count twice (ADR-0016 § Trade Republic). It
      is refused here rather than in each vendor, so a second Aggregator cannot
      forget it.

   3. ANY OTHER BANK IS KEYED ON THE AGGREGATOR'S OWN ENTRY: the Aggregator, the
      country and the name. A readable slug for a person reading a log, and a hash
      of the EXACT name so two names that slug alike ("Bank Nord", "Bank-Nord")
      stay two Sources. A name with no Latin letters is the hash alone.

   NEVER A BIC PREFIX. bunq has a different BIC in every country, and a guess is
   how two Sources become one (ADR-0016). Nothing here reads a BIC, and the test
   hands one in to prove it.

   Names are compared after folding case, accents and runs of space, and match
   when the entry IS the listed name or starts with it as a whole word ("Trade
   Republic Bank GmbH"); merely containing the words is someone else.
--------------------------------------------------------------------------- */

/**
 * Entries that are a Source Khipu already has. Matched on the folded name, in every
 * country unless `countries` names the ones the Source's own adapter reads.
 */
export const KNOWN_SOURCES: ReadonlyArray<{ names: readonly string[]; sourceId: string; countries?: readonly string[] }> = [
  // Confirmed by spike #76 (2026-12-09): the vendor lists bunq as "bunq" in
  // each country it covers (NL and DE checked). A different spelling later is a
  // line here, never a BIC rule.
  { names: ["bunq"], sourceId: "bunq" },
  // Spike #76 confirmed the entry is "ING". Left unlisted, ING was minted as its
  // own Source and its synced Girokonto sat beside the statement's under a second
  // key: the same IBAN, counted twice in net worth (found in testing). Under `ing`
  // the account key is the IBAN, so the two Routes meet on one account and the
  // statement keeps the days it already delivered. GERMANY ONLY: the `ing` adapter
  // reads ING Germany's export, and ING in another country is a different bank
  // that would otherwise be filed under "ING (DE)".
  { names: ["ing"], sourceId: "ing", countries: ["DE"] },
];

/** Entries never offered through an Aggregator, with what the reader does instead. */
export const NOT_OFFERED: ReadonlyArray<{ names: readonly string[]; sourceId: string; reason: string }> = [
  {
    // Confirmed by spike #76: the entry is "Trade Republic", marked beta.
    names: ["trade republic"],
    sourceId: "traderepublic",
    reason:
      "Trade Republic stays on its statement: its bank feed carries amounts and dates only, " +
      "and its cash would be counted twice.",
  },
];

export type BankIdentity =
  | { offered: true; sourceId: string; known: boolean }
  | { offered: false; sourceId: string; reason: string };

const fold = (s: string) =>
  s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

const matches = (name: string, listed: readonly string[]) => {
  const n = fold(name);
  return listed.some((l) => {
    const f = fold(l);
    return n === f || n.startsWith(`${f} `);
  });
};

/** The Source key for an entry no map names. Stable for as long as the vendor keeps the name. */
export function entrySourceId(aggregatorId: string, entry: BankEntry): string {
  const slug = fold(entry.name).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const hash = createHash("sha256").update(`${entry.country}\n${entry.name}`, "utf8").digest("hex").slice(0, 8);
  return `${aggregatorId}:${entry.country.toUpperCase()}:${slug ? `${slug}-` : ""}${hash}`;
}

/** Which Source this entry is, or why it is not offered. Reads the name and country, nothing else. */
export function bankIdentity(aggregatorId: string, entry: BankEntry): BankIdentity {
  const refused = NOT_OFFERED.find((x) => matches(entry.name, x.names));
  if (refused) return { offered: false, sourceId: refused.sourceId, reason: refused.reason };
  const country = entry.country.toUpperCase();
  const known = KNOWN_SOURCES.find((x) => matches(entry.name, x.names) && (!x.countries || x.countries.includes(country)));
  if (known) return { offered: true, sourceId: known.sourceId, known: true };
  return { offered: true, sourceId: entrySourceId(aggregatorId, entry), known: false };
}

/**
 * A readable name for a key `entrySourceId` minted, from its slug: `enablebanking:DE:
 * sparkasse-musterstadt-1a2b3c4d` reads "Sparkasse Musterstadt". The FALLBACK for a
 * screen that has no stored name (the Connection's label is the bank's own spelling,
 * #82), so a minted key never reaches the screen raw. Null for any other id.
 */
export function mintedSourceLabel(sourceId: string | null | undefined): string | null {
  const m = sourceId ? /^[a-z0-9-]+:[A-Z]{2}:(?:([a-z0-9-]+)-)?[0-9a-f]{8}$/.exec(sourceId) : null;
  if (!m) return null;
  const words = (m[1] ?? "").split("-").filter(Boolean);
  return words.length ? words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ") : "Bank";
}

/**
 * The country a key `entrySourceId` minted carries (`enablebanking:DE:…` is `DE`). What a renewal needs and the
 * row does not otherwise know: the bank's name and country are how the vendor lists it. Null for a Source that is
 * not minted (`bunq`), whose country the reader names again. Read from the key rather than stored, so no schema
 * changes for a fact the key already holds.
 */
export function mintedSourceCountry(sourceId: string | null | undefined): string | null {
  const m = sourceId ? /^[a-z0-9-]+:([A-Z]{2}):(?:[a-z0-9-]+-)?[0-9a-f]{8}$/.exec(sourceId) : null;
  return m ? m[1]! : null;
}

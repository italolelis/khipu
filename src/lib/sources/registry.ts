import { amexAdapter } from "./adapters/amex";
import { mintedSourceLabel } from "@/lib/aggregators/identity";
import { bunqAdapter } from "./adapters/bunq";
import { bunqCryptoAdapter } from "./adapters/bunq-crypto";
import { binanceAdapter } from "./adapters/binance";
import { degiroAdapter } from "./adapters/degiro";
import { ingAdapter } from "./adapters/ing";
import { khipuPensionAdapter } from "./adapters/khipu-pension";
import { krakenAdapter } from "./adapters/kraken";
import { n26Adapter } from "./adapters/n26";
import { nubankAdapter } from "./adapters/nubank";
import { tradeRepublicAdapter } from "./adapters/traderepublic";
import { trading212Adapter } from "./adapters/trading212";
import { wiseAdapter } from "./adapters/wise";
import type { SourceAdapter } from "./types";

/**
 * The adapter registry.
 *
 * Adding an institution = write one adapter file, add one line here. Nothing
 * else in the app knows a bank exists.
 *
 * THE SENTENCE ABOUT `planned: true` IS GONE BECAUSE IT DESCRIBED A FLAG THAT
 * DOES NOT EXIST. It claimed such entries "are shown in settings as
 * not-yet-available"; the researched institutions have always lived in `PLANNED`
 * below rather than in this array, and no adapter has ever carried that field. A
 * comment asserting a behaviour nobody built is the same defect as the
 * `AGENTS.md` non-negotiable corrected in khipu-private#95 and the `STARTER_PACKS` claim filed
 * as #2 — and this one was two lines from the code that disproved it.
 */
export const ADAPTERS: SourceAdapter[] = [
  bunqAdapter, bunqCryptoAdapter, binanceAdapter, trading212Adapter, krakenAdapter, tradeRepublicAdapter, ingAdapter,
  /* N26 GOES AHEAD OF NUBANK, AND THE ORDER IS LOAD-BEARING. `detectAdapter` takes
     the first match over the file's first 4,000 bytes, and Nubank claims any head
     that mentions "nubank" or "NU PAGAMENTOS" — which an N26 export does whenever a
     transfer to Nubank is among its first thirty rows. N26 reads only its header
     line, so going earlier cannot make it claim anyone else's file.
     `n26.test.ts` routes exactly that file. */
  n26Adapter, amexAdapter, nubankAdapter, wiseAdapter, khipuPensionAdapter, degiroAdapter,
];

export type PlannedSource = {
  id: string; name: string; category: SourceAdapter["category"];
  kind: SourceAdapter["kind"]; note: string;
};

/**
 * Institutions whose export format has been researched but which have no
 * adapter yet.
 *
 * A catalogue, not a roadmap: it exists so that building the next adapter is a
 * decision rather than an investigation. Until one exists, those statements are
 * imported as generic CSV or entered by hand.
 *
 * IT NO LONGER RENDERS, AND THAT IS THE POINT OF KEEPING IT HERE. Settings drew
 * this list under "Researched, not yet built" — 118 words telling a reader that
 * the institution they cannot use is a known quantity, which is nothing they can
 * act on and was a fifth of why that reading sat at 281 resting words. The
 * research is what has value, so the data stays and the surface goes:
 * `docs/roadmap.md` § Sources cites this array by name.
 *
 * READ BY NOTHING IN `src/` ON PURPOSE. If that reads as dead code, the
 * alternative was deleting five institutions' worth of format research to save an
 * export nobody imports.
 */
export const PLANNED: PlannedSource[] = [
  { id: "sparkasse", name: "Sparkasse (DE)", category: "bank", kind: "csv",
    note: "Most Sparkassen offer CSV and the CAMT.053 standard, which is the more stable of the two." },
  { id: "revolut", name: "Revolut", category: "bank", kind: "csv",
    note: "CSV and XLSX statement export per account and currency." },
  { id: "ibkr", name: "Interactive Brokers", category: "broker", kind: "csv",
    note: "Flex Queries give scheduled CSV of trades, positions and cash — the richest export of any retail broker." },
];

export const getAdapter = (id: string) => ADAPTERS.find((a) => a.id === id);

/**
 * What to call an institution on screen.
 *
 * Accounts store the adapter id — `ing`, `traderepublic` — which is right for
 * matching and wrong for reading. The adapter already carries a human name, so
 * take it from there rather than keeping a second list that can disagree with
 * the first. An unknown id is returned as-is: better a lowercase slug than a
 * blank where the bank's name should be.
 */
/* A bank read through the Aggregator has no adapter: its minted key is read back
   as a name (`mintedSourceLabel`) rather than printed raw. Where the Connection's
   stored label is at hand, the caller prefers it (#82). */
export const institutionLabel = (id?: string | null) =>
  (id ? getAdapter(id)?.name ?? mintedSourceLabel(id) : null) ?? id ?? "Added by hand";

/** Route an uploaded file to whichever adapter claims it. */
export function detectAdapter(fileName: string, head: string): SourceAdapter | null {
  return ADAPTERS.find((a) => a.detect?.(fileName, head)) ?? null;
}

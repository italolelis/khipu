import { parseCsv } from "../csv";
import type { CryptoTrade } from "../crypto/reconcile";
import type { FetchResult, SourceAdapter } from "../types";

/* ---------------------------------------------------------------------------
   The bunq crypto export.

   bunq's public API v1 exposes no crypto at all — nine documented monetary
   account types and none of them is one, confirmed against bunq's own OpenAPI
   document (`docs/research/crypto-integration-research.md`). Its crypto is Kraken Embed
   white-label: app-only custody, no external withdrawal, and no Kraken
   credentials for the user. The one bunq-native path is a statement the owner
   exports by hand, which is this file.

   THE SHAPE, CHECKED RATHER THAN ASSUMED (the row is illustrative of the
   format, with invented values):

     "Date";"Kind";"Source Amount";"Source Unit";"Target Amount";"Target Unit";
     "Target Price";"Target Price Unit";"Fee Paid";"Fee Unit"
     "2024-03-04";"BUY";"500";"EUR";"0.00456422";"BTC";"109000.00";"EUR";"2.5";"EUR"

   Semicolon-delimited, every cell quoted, ISO dates, LF endings — and NO
   byte-order mark, which the ticket said there was. An export begins with a
   bare quote. A fixture written to the ticket would have carried a BOM, passed,
   and proved nothing about the file that actually arrives. `parseCsv` strips
   one anyway, so tolerating costs nothing.

   THE FEE IS INSIDE THE SOURCE AMOUNT, checked arithmetically on that row:
   0.00456422 × 109,000.00 = €497.50, plus €2.50, is the €500 that left the
   account. So the gross debit is the Source Amount, the execution price is the
   Target Price, and the difference between them is the fee. Dividing the gross
   by the quantity instead gives €109,547.74 — 0.50% high, entirely plausible
   for BTC, and wrong for as long as the position is held.

   THIS FILE ONLY READS. Which rows enrich an existing bank debit, which create
   one and which are refused is `crypto/reconcile.ts`, deliberately, because
   that is where every believable-wrong-number lives and it is testable against
   literal arrays.
--------------------------------------------------------------------------- */

/**
 * A number as the export writes them: plain, dot-decimal, unpadded.
 *
 * Returns null rather than NaN. A NaN quantity reaching the reconciler would
 * price a position at nothing and read as a rounding problem; the caller
 * refuses the row and names it instead.
 */
function num(raw: string | undefined): number | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * Bytes to trades, and nothing else — no decisions, no database.
 *
 * Exported separately from `parse` because the reconciler wants the row as the
 * export states it, fee and units included, and `RawTransaction` has nowhere to
 * put those.
 */
export function parseBunqCryptoTrades(
  content: Buffer,
): { trades: CryptoTrade[]; warnings: string[] } {
  const { rows } = parseCsv(content.toString("utf8"));
  const trades: CryptoTrade[] = [];
  const warnings: string[] = [];

  rows.forEach((r, i) => {
    const date = (r["Date"] ?? "").trim();
    const kind = (r["Kind"] ?? "").trim();
    const sourceAmount = num(r["Source Amount"]);
    const targetAmount = num(r["Target Amount"]);
    const targetPrice = num(r["Target Price"]);
    // A missing fee is nothing paid, which is different from an unreadable one.
    const fee = num(r["Fee Paid"]) ?? 0;

    // +2: the header is row 1, so this is the line number in the file the
    // reader is looking at, not the index of an array they cannot see.
    const line = i + 2;
    if (!date || !kind || sourceAmount == null || targetAmount == null || targetPrice == null) {
      warnings.push(
        `Row ${line} could not be read — it needs a date, a kind, a source amount, `
        + `a target amount and a target price. Skipped rather than guessed.`,
      );
      return;
    }

    trades.push({
      date, kind,
      sourceAmount, sourceUnit: (r["Source Unit"] ?? "").trim().toUpperCase(),
      targetAmount, targetUnit: (r["Target Unit"] ?? "").trim().toUpperCase(),
      targetPrice, targetPriceUnit: (r["Target Price Unit"] ?? "").trim().toUpperCase(),
      fee, feeUnit: (r["Fee Unit"] ?? "").trim().toUpperCase(),
    });
  });

  return { trades, warnings };
}

export const bunqCryptoAdapter: SourceAdapter = {
  id: "bunq-crypto",
  name: "bunq crypto",
  kind: "csv",
  country: "NL",
  formats: ["csv"],
  category: "broker",
  capabilities: {
    accounts: true, transactions: true, balances: false,
    /* FALSE, THOUGH THE COINS DO END UP IN `holdings`, and the distinction is
       about who writes them. This flag tells the IMPORTER how to merge what
       `parse` returns, and `parse` returns no positions at all — the file is
       routed to `cryptoPlan` and never reaches `ingest`. Declaring "derives"
       was tempting because coin balances are indeed built up from trades, and
       wrong for the only question the flag is asked: it would arm a rebuild
       over a path whose holdings carry fields that rebuild does not set. */
    holdings: false, incremental: false,
  },
  description:
    "The crypto statement exported from the bunq app. bunq's API exposes no crypto, "
    + "so this file is the only way the coins you hold there can be seen.",
  setupHint:
    "In the bunq app, open your crypto account and export the statement as CSV, "
    + "then drop the file here.",

  detect(fileName, head) {
    if (!/\.csv$/i.test(fileName)) return false;
    /* THE SOURCE/TARGET PAIRING IS THE DISTINCTIVE PART. No other export here
       describes a row as one thing becoming another, and requiring both halves
       plus the price unit keeps it clear of any ordinary statement that happens
       to have a "Date" and an "Amount". The filename is no help: bunq names the
       file after its date range. */
    const h = head.toLowerCase();
    return h.includes("source amount") && h.includes("target amount")
      && h.includes("target price unit");
  },

  async parse(content: Buffer): Promise<FetchResult> {
    const { trades, warnings } = parseBunqCryptoTrades(content);
    /* NO ACCOUNTS, TRANSACTIONS OR HOLDINGS FROM HERE, and that is not an
       omission. Every one of these rows may already exist in the bank feed as
       an ordinary outflow — the observed one does — so emitting them through
       the generic importer would write the €500 a second time, which is the
       exact failure this whole feature is arranged against. What happens to
       these rows is decided by `reconcileCrypto` and applied by the crypto
       import path. This method exists so the file is recognised and read at the
       same surface as every other import. */
    return {
      accounts: [], transactions: [], holdings: [],
      warnings: [
        ...warnings,
        `${trades.length} crypto ${trades.length === 1 ? "trade" : "trades"} read.`,
      ],
    };
  },
};

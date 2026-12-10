import { institutionLabel } from "@/lib/sources/registry";
import type { CurrencyTotal } from "@/lib/transactions/query";

/* ---------------------------------------------------------------------------
   What Transactions leads with, and how a row names its account (ADR-0039).

   THE BAND LEADS WITH THE TASK WHILE THERE IS ONE. Transactions had no figure of
   its own: the hero quoted the ledger's row count, which is the one thing the
   page can never be wrong about and never asks anything of the reader. The
   Review queue is what the page asks of them, so while it has rows the band
   leads with it, and when it has none the band falls back to the filtered set
   (its count and its net) so the page still opens on a figure.

   THE SWITCH IS ON THE QUEUE'S ROW COUNT, NOT `reviewCount`. `reviewCount` adds
   the model Rules awaiting confirmation, which are work but not rows to sort: a
   band saying "left to sort" over a queue with nothing in it would be a claim
   about rows that are not there.

   BOTH SETS' MONEY COMES FROM THE SERVER'S GROUPED SUM (`transactionMatches`),
   never from rows on screen. Over several currencies it is `many`, not a sum:
   adding a euro and a real is the 1:1 assumption that once put R$10,000 on the
   cashflow chart as €10,000.
--------------------------------------------------------------------------- */

/** What a set of rows comes to: one total, several that cannot be added, or nothing. */
export type LeadMoney =
  | { kind: "one"; currency: string; amount: number }
  | { kind: "many"; currencies: string[] }
  | { kind: "none" };

export type TransactionsLead =
  | { kind: "queue"; count: number; merchants: number; money: LeadMoney }
  | { kind: "filtered"; count: number; money: LeadMoney };

function moneyOf(totals: CurrencyTotal[]): LeadMoney {
  if (totals.length === 0) return { kind: "none" };
  if (totals.length > 1) return { kind: "many", currencies: totals.map((t) => t.currency) };
  return { kind: "one", currency: totals[0]!.currency, amount: totals[0]!.amount };
}

export function transactionsLead(input: {
  /** Uncategorised Transactions in the whole queue (`getNeedsReview`'s `rowCount`). */
  queueRows: number;
  /** Merchant groups in the whole queue, before its window. */
  queueMerchants: number;
  /** What the queue comes to, per currency, over the whole queue. */
  queueTotals: CurrencyTotal[];
  /** How many Transactions the ledger's filter matches, in the whole history. */
  matches: number;
  matchTotals: CurrencyTotal[];
}): TransactionsLead {
  if (input.queueRows > 0) {
    return {
      kind: "queue", count: input.queueRows, merchants: input.queueMerchants, money: moneyOf(input.queueTotals),
    };
  }
  return { kind: "filtered", count: input.matches, money: moneyOf(input.matchTotals) };
}

/**
 * An account as a row names it: "Wise EUR", not "EUR".
 *
 * Two accounts called "EUR" at two banks are indistinguishable in a list of
 * rows, and the institution is the part that tells them apart. It is left out
 * when the name already says it ("Trade Republic depot"), and when there is no
 * institution to name: an account added by hand has none, and "Added by hand
 * Wallet" is a description of how the row got here, not of where the money is.
 */
export function accountLabel(institution: string | null | undefined, name: string): string {
  const bank = institution?.trim();
  if (!bank || bank === institutionLabel(null)) return name;
  return name.toLowerCase().includes(bank.toLowerCase()) ? name : `${bank} ${name}`;
}

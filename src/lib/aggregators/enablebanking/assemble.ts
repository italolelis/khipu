import type { AccountFeed, AggregatorFetch, BankEntry, RefusalReason } from "../types";
import { quirksFor } from "./bank-quirks";
import { mapAccount, mapTransactions } from "./map";
import type { EbAccountResource, EbBalance, EbTransaction } from "./wire";

/* ---------------------------------------------------------------------------
   ONE FETCH, FROM THE VENDOR'S SHAPES TO THE PORT'S, IN ONE PLACE.

   Shared by the Enable Banking implementation and the in-process fake
   (`../__tests__/fake-aggregator.ts`), which scripts a bank in the vendor's own
   row shapes (ADR-0016: "the fake is built from the Aggregator's published
   schemas"). Both therefore produce the same ids, the same refusals and the same
   report for the same rows, and a Service test at Seam 1 sees what production
   would. Were the fake to mint its own ids, idempotency would be tested against
   a scheme nothing ships.

   Pure: no network, no store.
--------------------------------------------------------------------------- */

export type FetchedAccount = { resource: EbAccountResource; balances: readonly EbBalance[]; rows: readonly EbTransaction[] };

const REASON_WORDS: Record<RefusalReason, string> = {
  "sign-conflict": "a sign that contradicts its credit/debit marker",
  "no-direction": "no credit/debit marker",
  "unreadable-amount": "an amount that could not be read",
  "unknown-currency": "no usable currency",
  "no-date": "neither a transaction nor a booking date",
  "duplicate-reference": "a bank reference that two different payments share",
};

export function assembleFetch(
  consentAccounts: readonly string[],
  fetched: readonly FetchedAccount[],
  /** Accounts the bank would not serve, by key where known, as `[label, why]`. */
  unreadable: ReadonlyArray<{ label: string; why: string }> = [],
  /** The bank the session is for, so its quirks apply (`bank-quirks.ts`). */
  bank?: BankEntry,
): AggregatorFetch {
  const quirks = quirksFor(bank);
  const out: AggregatorFetch = { accounts: [], transactions: [], holdings: [], warnings: [], feed: [], missingAccounts: [] };

  for (const f of fetched) {
    const { account, balance } = mapAccount(f.resource, f.balances, quirks);
    const mapped = mapTransactions(account.externalId, f.rows);
    out.accounts.push(account);
    out.transactions.push(...mapped.transactions);

    const feed: AccountFeed = {
      accountExternalId: account.externalId,
      booked: mapped.booked,
      mapped: mapped.transactions.length,
      refused: mapped.refused,
      notBooked: mapped.notBooked,
      missing: mapped.missing,
      balance: balance.ok ? { reported: true, type: balance.type } : { reported: false, reason: balance.reason },
    };
    out.feed.push(feed);

    for (const [reason, n] of Object.entries(mapped.refused) as Array<[RefusalReason, number]>) {
      out.warnings.push(`${account.name}: ${n} booked row${n === 1 ? "" : "s"} refused for ${REASON_WORDS[reason]}.`);
    }
    if (!balance.ok) out.warnings.push(`${account.name}: balance withheld. ${balance.reason}`);
  }

  for (const u of unreadable) out.warnings.push(`${u.label} could not be read: ${u.why}`);

  const got = new Set(out.accounts.map((a) => a.externalId));
  out.missingAccounts = consentAccounts.filter((k) => !got.has(k));
  return out;
}

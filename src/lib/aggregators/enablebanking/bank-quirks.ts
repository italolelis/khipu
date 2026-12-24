import type { BankEntry } from "../types";
import { bankIdentity } from "../identity";

/* ---------------------------------------------------------------------------
   WHAT ONE BANK MEANS BY THE VENDOR'S WORDS, WHEN IT IS NOT WHAT THE WORDS SAY.

   The mapper's rules are general on purpose (`map.ts`): `CARD` is a card
   account, and an available balance (ITAV) is withheld because it can carry a
   credit line or payments not yet booked. A bank that breaks one of those rules
   gets an entry here, and ONLY with evidence from a run against that bank: a
   rule relaxed for every bank on one bank's word would be a guess about the
   other two thousand.

   Keyed on the SOURCE a bank is (`identity.ts`), not on the vendor's spelling,
   so one name rule decides both which Source a bank is and how it is read. Only
   a Source Khipu already knows can have an entry: a bank keyed on its own entry
   has never been checked, so it reads by the general rules.
--------------------------------------------------------------------------- */

export type BankQuirks = {
  /** The bank sends its current accounts as `CARD`; they are current accounts, not credit cards. */
  cardIsCurrentAccount?: boolean;
  /**
   * The bank sends no booked balance (CLBD, ITBD), only ITAV, and its ITAV is the
   * account's balance. Used only on an account that declares no credit limit,
   * since a credit line is exactly what would make ITAV overstate it.
   */
  availableIsBalance?: boolean;
};

const QUIRKS: Readonly<Record<string, BankQuirks>> = {
  /* Spike #76, run against a real bunq account (2026-12-09): the main account
     came back as `cash_account_type: CARD` with no credit limit, the only
     balance sent was ITAV, and that figure matched the balance the bunq app
     shows for the account. bunq offers no booked balance through the vendor at
     all, so without this every bunq account would be withheld from net worth.
     Its sub-accounts, linked in a later run, came back the same way: each a
     separate account with its own IBAN, `CARD`, ITAV only, no credit limit. */
  bunq: { cardIsCurrentAccount: true, availableIsBalance: true },
};

/** The quirks of the bank a session is for. None when the bank is unknown or not given. */
export function quirksFor(bank: BankEntry | undefined): BankQuirks {
  if (!bank) return {};
  /* The aggregator id only shapes the key of a bank no map names, and such a
     bank has no entry here, so this lookup never depends on it. */
  const id = bankIdentity("enablebanking", bank);
  return id.offered && id.known ? (QUIRKS[id.sourceId] ?? {}) : {};
}

import { createHash } from "node:crypto";
import type { AccountKind } from "@/lib/schema";
import type { RawAccount, RawTransaction } from "@/lib/sources/types";
import type { OptionalField, RefusalReason } from "../types";
import type { BankQuirks } from "./bank-quirks";
import type { EbAccountResource, EbAmount, EbBalance, EbCashAccountType, EbTransaction } from "./wire";

/* ---------------------------------------------------------------------------
   ENABLE BANKING'S ROWS INTO KHIPU'S, OR REFUSED WITH A REASON.

   The rules are spec #73 § Mapping and ADR-0016 (amended 2026-12-09); each one
   exists because the obvious alternative produces a believable wrong number.

   BOOKED ROWS ONLY. A pending row changes or vanishes, and `RawTransaction`
   cannot say "pending". Every other status is counted, never mapped.

   THE SIGN COMES FROM `credit_debit_indicator`. The reference guarantees the
   indicator and is silent on whether `amount` is signed; its samples are
   unsigned. So the amount is a magnitude, a sign already on it is accepted when
   it agrees, and one that contradicts the indicator is refused as a sign
   conflict. Applying our own sign to an already-signed figure is the trap that
   shipped twice in the broker adapters (AGENTS.md § Broker data).
   Measured on bunq by spike #76 (2026-12-09): every amount unsigned, the
   indicator on every row, both directions present.

   THE DATE IS `transaction_date`, ELSE `booking_date`, NEVER `value_date`. The
   value date is the interest date and runs weeks off on a card, which moves
   spending into the wrong month. Transaction date first because bunq's own
   adapter dates by `created`, so its months stay put when it changes Route.
   Measured on bunq by spike #76: both dates on every row and always equal; the
   value date differed on about a third of rows and is ignored, as intended.

   A ROW'S ID FOLLOWS ADR-0015 AND NEVER DEPENDS ON WHAT ELSE THE FETCH HOLDS. The
   bank's `entry_reference` where present, bare: the vendor keeps it "unique and
   immutable for accounts with the same identification hashes". Rows identical in
   reference and content get an occurrence number; one reference on rows that
   DIFFER is refused for all of them (the argument is at the id rule below).
   Otherwise a NAME-BASED hash (never random, which would
   be new on every fetch) of date, amount, currency and description, plus the
   balance after the row where sent, plus the occurrence number among rows
   otherwise identical that day, so two coffees stay two rows. Fetch windows are
   whole days, so a day's rows always arrive together and the occurrence number
   does not move with the window. `transaction_id` "may change if the list of
   transactions is retrieved again" and is never used.

   AN ACCOUNT IS ITS IBAN, else `identification_hash`, which survives
   re-consent. The session's `uid` changes with every Consent and is never a key.

   THE REPORTED BALANCE IS CLBD, ELSE ITBD. Available balances carry the credit
   line and the expected one carries pending rows; neither is net worth. A
   balance in `XXX` (multi-currency or unknown, per the reference) is not a
   candidate. With no candidate, the balance is withheld and the reason names
   the types the bank did send, so the dash on screen is never a mystery.

   ONE BANK MAY READ OTHERWISE, ON EVIDENCE (`bank-quirks.ts`). bunq sends no
   booked balance at all, only ITAV, and its current account as `CARD`; the spike
   showed its ITAV equal to the balance its own app shows. Those two readings are
   bunq's entry there, and every other bank keeps the rules above.
--------------------------------------------------------------------------- */

/* The refusal reasons and the optional fields are the PORT's words (`../types.ts`), so
   the report a fetch returns and the mapper that counts it cannot drift apart. */
export type { OptionalField, RefusalReason } from "../types";

export type MappedTransactions = {
  transactions: RawTransaction[];
  /** Booked rows refused, by reason. Only reasons that occurred appear. */
  refused: Partial<Record<RefusalReason, number>>;
  /** Rows left out because they are not booked, by status. */
  notBooked: Record<string, number>;
  /** How many booked rows arrived. Mapped plus refused. */
  booked: number;
  /** Booked rows MISSING each optional field. */
  missing: Record<OptionalField, number>;
  /** Which field dated each mapped row. */
  dateSource: { transaction_date: number; booking_date: number };
  /** How the amount strings were written, over booked rows with a readable amount. */
  amountSigns: { unsigned: number; minus: number; plus: number };
  idSource: { entryReference: number; hash: number };
  /** Entry references seen more than once in the batch, which the vendor says some banks send. */
  duplicateEntryReferences: number;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DECIMAL = /^([+-]?)(\d+(?:\.\d+)?)$/;
const CURRENCY = /^[A-Z]{3}$/;

const day = (s: string | null | undefined) => (typeof s === "string" && DAY.test(s) ? s : undefined);
const text = (s: string | null | undefined) => (typeof s === "string" && s.trim() ? s.trim() : undefined);
export const normaliseIban = (s: string) => s.replace(/\s+/g, "").toUpperCase();

/** A currency Khipu can sum: three letters and not `XXX`, which means "several, or unknown". */
const usableCurrency = (c: string | undefined) => !!c && CURRENCY.test(c) && c !== "XXX";

function parseAmount(a: EbAmount | null | undefined): { sign: "" | "+" | "-"; magnitude: number } | undefined {
  const m = typeof a?.amount === "string" ? DECIMAL.exec(a.amount.trim()) : null;
  if (!m) return undefined;
  const magnitude = Number(m[2]);
  return Number.isFinite(magnitude) ? { sign: m[1] as "" | "+" | "-", magnitude } : undefined;
}

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex").slice(0, 24);

export function mapTransactions(accountExternalId: string, rows: readonly EbTransaction[]): MappedTransactions {
  const out: MappedTransactions = {
    transactions: [],
    refused: {},
    notBooked: {},
    booked: 0,
    missing: {
      description: 0, counterpartyName: 0, counterpartyIban: 0, entryReference: 0,
      transactionDate: 0, bookingDate: 0, balanceAfter: 0,
    },
    dateSource: { transaction_date: 0, booking_date: 0 },
    amountSigns: { unsigned: 0, minus: 0, plus: 0 },
    idSource: { entryReference: 0, hash: 0 },
    duplicateEntryReferences: 0,
  };
  const refuse = (r: RefusalReason) => { out.refused[r] = (out.refused[r] ?? 0) + 1; };

  /* A repeated entry reference is counted, for the report. What it does to ids is decided below and never by
     how many rows happen to share it in THIS fetch. */
  const refCount = new Map<string, number>();
  for (const r of rows) {
    const ref = r.status === "BOOK" ? text(r.entry_reference) : undefined;
    if (ref) refCount.set(ref, (refCount.get(ref) ?? 0) + 1);
  }
  out.duplicateEntryReferences = [...refCount.values()].filter((n) => n > 1).length;

  /* Pass one: map each row; ids are assigned in pass two, once every mappable row is known, and by rules that
     read only the row itself and rows IDENTICAL to it, so no id depends on what else the fetch holds. */
  type Pending = { t: RawTransaction; groupKey: string; ref: string | undefined };
  const pending: Pending[] = [];

  for (const r of rows) {
    if (r.status !== "BOOK") {
      const s = String(r.status ?? "missing");
      out.notBooked[s] = (out.notBooked[s] ?? 0) + 1;
      continue;
    }
    out.booked++;

    const outgoing = r.credit_debit_indicator === "DBIT";
    const incoming = r.credit_debit_indicator === "CRDT";
    const party = outgoing ? r.creditor : incoming ? r.debtor : undefined;
    const partyAccount = outgoing ? r.creditor_account : incoming ? r.debtor_account : undefined;
    const remittance = (r.remittance_information ?? []).map((s) => text(s)).filter((s): s is string => !!s);
    const counterparty = text(party?.name);
    const counterpartyIban = text(partyAccount?.iban);
    const ref = text(r.entry_reference);

    if (!remittance.length) out.missing.description++;
    if (!counterparty) out.missing.counterpartyName++;
    if (!counterpartyIban) out.missing.counterpartyIban++;
    if (!ref) out.missing.entryReference++;
    if (!day(r.transaction_date)) out.missing.transactionDate++;
    if (!day(r.booking_date)) out.missing.bookingDate++;
    if (!r.balance_after_transaction) out.missing.balanceAfter++;

    const amount = parseAmount(r.transaction_amount);
    if (amount) out.amountSigns[amount.sign === "-" ? "minus" : amount.sign === "+" ? "plus" : "unsigned"]++;

    if (!outgoing && !incoming) { refuse("no-direction"); continue; }
    if (!amount) { refuse("unreadable-amount"); continue; }
    if ((amount.sign === "-" && incoming) || (amount.sign === "+" && outgoing)) { refuse("sign-conflict"); continue; }
    const currency = r.transaction_amount.currency;
    if (!usableCurrency(currency)) { refuse("unknown-currency"); continue; }

    const txDate = day(r.transaction_date);
    const date = txDate ?? day(r.booking_date);
    if (!date) { refuse("no-date"); continue; }
    out.dateSource[txDate ? "transaction_date" : "booking_date"]++;

    const signed = outgoing ? -amount.magnitude : amount.magnitude;
    const description =
      remittance.join(" ") || counterparty || text(r.bank_transaction_code?.description) || "No description from the bank";

    const t: RawTransaction = {
      externalId: "",
      accountExternalId,
      date,
      amount: signed === 0 ? 0 : signed,
      currency,
      description,
      counterparty: counterparty ?? null,
      counterpartyIban: counterpartyIban ? normaliseIban(counterpartyIban) : null,
    };

    const after = parseAmount(r.balance_after_transaction);
    const groupKey = [
      date,
      String(t.amount),
      currency,
      description,
      after ? `${after.sign === "-" ? "-" : ""}${after.magnitude} ${r.balance_after_transaction!.currency}` : "",
    ].join("|");

    pending.push({ t, groupKey, ref });
  }

  /* THE ID RULE (ADR-0015), STABLE ACROSS FETCHES.
     - A row with an `entry_reference` is `ref:<reference>`: the vendor keeps it unique and immutable.
     - Rows identical in reference AND content (`groupKey` carries the day) are told apart by an occurrence number,
       `ref:<reference>#2`, the same rule the hashed ids use. Identical rows have no order, so which is "first" is
       immaterial and a later fetch holding only one of them gets an id the earlier fetch already made.
     - ONE REFERENCE ON ROWS THAT DIFFER IN CONTENT is refused for every row carrying it, and counted. The
       alternatives each fail: the bare reference for both overwrites one payment with the other; a content hash
       added only when a fetch happens to hold the pair is the bug this replaces (a later fetch with one of them
       files it under another id, a duplicate); a content hash always is stable only if content never changes, and
       content (a description settling, a balance) is the less trustworthy half of the pair. Refusing both is the same
       answer in every fetch and in any order, and nothing is ever overwritten, so a fetch holding only one of the
       pair files it under the bare reference without conflict. It is the reader's to hear about: the report names
       the count (`refused["duplicate-reference"]`).
     - Without a reference: a hash of the content, plus the occurrence number among identical rows. */
  const contentsOf = new Map<string, Set<string>>();
  for (const p of pending) {
    if (!p.ref) continue;
    const set = contentsOf.get(p.ref) ?? new Set<string>();
    set.add(p.groupKey);
    contentsOf.set(p.ref, set);
  }
  const occurrences = new Map<string, number>();
  for (const p of pending) {
    if (p.ref && (contentsOf.get(p.ref)?.size ?? 0) > 1) { refuse("duplicate-reference"); continue; }
    const base = p.ref ? `ref:${p.ref}` : `h:${sha(p.groupKey)}`;
    const key = `${base}\n${p.groupKey}`;
    const n = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, n);
    p.t.externalId = n > 1 ? `${base}${p.ref ? "#" : "-"}${n}` : base;
    out.idSource[p.ref ? "entryReference" : "hash"]++;
    out.transactions.push(p.t);
  }

  return out;
}

/* ------------------------------- accounts -------------------------------- */

export type AccountKey = { externalId: string; by: "iban" | "identification-hash" };

export function accountKey(a: EbAccountResource): AccountKey {
  const iban =
    text(a.account_id?.iban) ??
    text(a.all_account_ids?.find((id) => id.scheme_name?.toUpperCase() === "IBAN")?.identification);
  if (iban) return { externalId: normaliseIban(iban), by: "iban" };
  /* Prefixed so an identification hash can never be read as an IBAN or meet
     one: the two are different kinds of key and ADR-0015 lets only the IBAN
     travel between Routes. */
  return { externalId: `eb-hash:${a.identification_hash}`, by: "identification-hash" };
}

const KIND: Record<EbCashAccountType, AccountKind> = {
  CACC: "checking",
  SVGS: "savings",
  CARD: "credit",
  CASH: "cash",
  LOAN: "other",
  OTHR: "other",
};

const TYPE_LABEL: Record<EbCashAccountType, string> = {
  CACC: "Current account",
  SVGS: "Savings account",
  CARD: "Card account",
  CASH: "Cash account",
  LOAN: "Loan account",
  OTHR: "Account",
};

export type ReportedBalance =
  | { ok: true; type: "CLBD" | "ITBD" | "ITAV"; amount: number; currency: string; asOf?: string }
  | { ok: false; reason: string; typesSent: string[] };

const PREFERRED = ["CLBD", "ITBD"] as const;

export function reportedBalance(
  balances: readonly EbBalance[],
  accountCurrency: string,
  /** Take ITAV after the booked types. Only for a bank whose ITAV is its balance, on an account with no credit line. */
  availableIsBalance = false,
): ReportedBalance {
  const candidates: ReadonlyArray<"CLBD" | "ITBD" | "ITAV"> = availableIsBalance ? [...PREFERRED, "ITAV"] : PREFERRED;
  for (const type of candidates) {
    for (const b of balances) {
      if (b.balance_type !== type) continue;
      const amount = parseAmount(b.balance_amount);
      const currency = b.balance_amount?.currency;
      /* In the account's own currency or not at all: `RawAccount.balance` is
         stored unconverted, so a USD figure on a EUR account would be read as euros. */
      if (!amount || !usableCurrency(currency)) continue;
      if (usableCurrency(accountCurrency) && currency !== accountCurrency) continue;
      const signed = amount.sign === "-" ? -amount.magnitude : amount.magnitude;
      const asOf = day(b.reference_date) ?? day(b.last_change_date_time?.slice(0, 10));
      return { ok: true, type, amount: signed === 0 ? 0 : signed, currency, ...(asOf ? { asOf } : {}) };
    }
  }
  const typesSent = [...new Set(balances.map((b) => String(b.balance_type)))].sort();
  if (!typesSent.length) return { ok: false, reason: "The bank sent no balance for this account.", typesSent };
  const unusable = balances
    .filter((b) => (candidates as readonly string[]).includes(String(b.balance_type)))
    .map((b) => `${b.balance_type} in ${b.balance_amount?.currency ?? "no currency"}`);
  const reason = unusable.length
    ? `The bank's booked balance cannot be used (${unusable.join(", ")}); it sent ${typesSent.join(", ")}.`
    : `The bank sent no booked balance, only ${typesSent.join(", ")}, which include credit lines or pending payments.`;
  return { ok: false, reason, typesSent };
}

export function mapAccount(
  a: EbAccountResource,
  balances: readonly EbBalance[],
  /** What the session's bank means by the vendor's words (`bank-quirks.ts`). None: the general rules. */
  quirks: BankQuirks = {},
): { account: RawAccount; key: AccountKey; balance: ReportedBalance } {
  const key = accountKey(a);
  /* A declared credit limit is what makes ITAV overstate a balance, so even a
     bank whose ITAV is its balance gets no ITAV on an account that has one. */
  const balance = reportedBalance(balances, a.currency, quirks.availableIsBalance === true && !a.credit_limit);
  const cardIsCurrent = quirks.cardIsCurrentAccount === true && a.cash_account_type === "CARD";
  /* NAMED BY `details` OR `product`, NEVER BY `name`: in the reference `name` is
     "Account holder(s) name", a person, and putting it on every screen that
     lists accounts is both wrong and a needless spread of personal data. */
  const name = text(a.details) ?? text(a.product) ?? (cardIsCurrent ? TYPE_LABEL.CACC : TYPE_LABEL[a.cash_account_type]) ?? "Account";
  const account: RawAccount = {
    externalId: key.externalId,
    name,
    kind: cardIsCurrent ? "checking" : (KIND[a.cash_account_type] ?? "other"),
    currency: a.currency,
    iban: key.by === "iban" ? key.externalId : null,
  };
  if (balance.ok) {
    account.balance = balance.amount;
    if (balance.asOf) account.balanceAsOf = balance.asOf;
  }
  return { account, key, balance };
}

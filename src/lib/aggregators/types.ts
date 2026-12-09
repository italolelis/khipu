import type { FetchResult } from "@/lib/sources/types";

/* ---------------------------------------------------------------------------
   The Aggregator port (spec #73, ADR-0016).

   An Aggregator is a licensed third party that reads a bank under a Consent the
   reader gives at the bank itself. It sits beside the Source adapters
   (`sources/types.ts`), the price providers (`prices/types.ts`) and the
   jurisdiction packs (`tax/types.ts`), for the reason each of those exists: the
   alternative is an `if (vendor === …)` that grows. Enable Banking is the first
   implementation; Plaid is the candidate second, for the US, later.

   FIVE OPERATIONS AND A CHECK, because that is the life of a Consent:

     banks(country)       what the reader can pick from, already named as Sources
     startConsent(…)      the URL to send the reader to, at their bank
     completeConsent(…)   the callback's code, turned into a Consent
     fetch(consent, …)    rows, in the SAME shapes a Source adapter returns
     endConsent(…)        disconnecting, or removing the application
     checkApplication()   Settings' Test: does the vendor accept this application

   WHY FETCH RETURNS A `FetchResult` AND NOT SOMETHING RICHER. The importer is the
   one place that persists, categorises and keeps import idempotent (AGENTS.md §
   Non-negotiables). A second persistence path for "the banks that arrive another
   way" would be a second source of truth with its own idea of a duplicate. So an
   Aggregator returns `RawAccount` and `RawTransaction` like any adapter and
   writes NOTHING; what it adds beside them is a report of what the bank sent,
   which is a statement about the feed, not a figure.

   WHY AN ERROR CARRIES A KIND, NOT A STATUS. Vendors reuse HTTP statuses for
   unrelated failures (Enable Banking answers an expired consent and a bad key
   with the same 401), so a caller that branched on the status would tell a
   reader their Consent ended when their key was wrong. Every implementation
   translates its own codes into `AggregatorErrorKind`, and the Service branches
   on that and nothing else.

   WHY A BANK ARRIVES ALREADY NAMED AS A SOURCE. A bank read through an
   Aggregator is still that bank (GLOSSARY § Aggregator), so its accounts belong
   to a Source and `coversSources`, the account keys and the job target all speak
   Source ids. The naming is `identity.ts`, shared by every implementation, so no
   vendor can name bunq differently from another, and Trade Republic is refused
   there once rather than in each implementation.
--------------------------------------------------------------------------- */

/** The Aggregator's own key for a bank: its name and country, verbatim. */
export type BankEntry = { name: string; country: string };

/** A bank the reader may connect, already resolved to the Source it is. */
export type Bank = BankEntry & {
  /** The Source this bank is (`identity.ts`): an existing one such as `bunq`, else a key on the entry. */
  sourceId: string;
  /** True when `sourceId` is a Source Khipu already had before the Aggregator, false for a key minted from the entry. */
  known: boolean;
  /** The vendor marks the bank beta. Shown, so the reader knows what they are trusting. */
  beta: boolean;
  /** The longest Consent the bank grants, in seconds. The default validity on the connect form. */
  maxConsentSeconds: number;
  logo?: string;
};

/** Where to send the reader, and what to bring back. */
export type ConsentRequest = {
  bank: BankEntry;
  /** When the Consent should end, epoch seconds. At most the bank's `maxConsentSeconds` from now. */
  validUntil: number;
  /** The callback, under `APP_BASE_URL`. */
  redirectUrl: string;
  /** The single-use random value the bank sends back untouched. The RAW value; the store keeps only its hash. */
  state: string;
  /** The language the bank's pages should use, when the vendor passes it on. */
  language?: string;
};

export type ConsentStart = { url: string };

/** A Consent the bank granted. The shape `AggregatorStore.replaceConsent` stores, plus the bank. */
export type CompletedConsent = {
  sessionId: string;
  /** Epoch seconds. */
  validUntil: number;
  bank: BankEntry;
  sourceId: string;
  /**
   * The keys of the accounts it covers: the IBAN, else the vendor's stable hash,
   * NEVER a per-session account id. EMPTY IS AN OUTCOME, NOT AN ERROR: in the
   * vendor's restricted mode an account not linked in its console is left out, and
   * the reader is told to link it there (ADR-0016 § What the reader is told).
   */
  accounts: string[];
};

/** What `fetch` needs of a stored Consent. `StoredConsent` satisfies it. */
export type ConsentRef = { sessionId: string; validUntil: number; accounts: string[] };

/**
 * The PSD2 "PSU" headers: the reader's own request, forwarded. Their presence
 * says the reader is present, which lifts a bank's four-a-day background limit.
 * Only a reader-initiated sync may send them (ADR-0017). Berlin Group names, so
 * not any one vendor's.
 */
export const PSU_HEADER_NAMES = [
  "Psu-Ip-Address", "Psu-User-Agent", "Psu-Referer", "Psu-Accept", "Psu-Accept-Charset",
  "Psu-Accept-Encoding", "Psu-Accept-Language", "Psu-Geo-Location",
] as const;

export type PsuHeaders = Partial<Record<(typeof PSU_HEADER_NAMES)[number], string>>;

export type AggregatorFetchOptions = {
  /** YYYY-MM-DD, inclusive. Absent means the FULL history the bank gives, which it gives most of in the hour after consent. */
  since?: string;
  /** The reader's headers. Sent only when they cover everything the bank requires; otherwise none are (a partial set is refused). */
  psu?: PsuHeaders;
};

/** Why a booked row was refused rather than mapped. Counted, never guessed past. */
export type RefusalReason = "sign-conflict" | "no-direction" | "unreadable-amount" | "unknown-currency" | "no-date" | "duplicate-reference";

/** The optional fields whose absence is a gap in the data, stated per bank. */
export type OptionalField =
  | "description" | "counterpartyName" | "counterpartyIban" | "entryReference"
  | "transactionDate" | "bookingDate" | "balanceAfter";

/** What one account's feed carried. Counts, never values: it describes the feed, not the money. */
export type AccountFeed = {
  accountExternalId: string;
  /** Booked rows that arrived: mapped plus refused. */
  booked: number;
  mapped: number;
  /** Booked rows refused, by reason. Only reasons that occurred appear. */
  refused: Partial<Record<RefusalReason, number>>;
  /** Rows left out because they were not booked, by the vendor's status. */
  notBooked: Record<string, number>;
  /** Booked rows MISSING each optional field: a thin feed reads here. */
  missing: Record<OptionalField, number>;
  /** The bank's booked balance was used, or it was withheld and this says what the bank sent instead. */
  balance: { reported: true; type: string } | { reported: false; reason: string };
};

export type AggregatorFetch = FetchResult & {
  /** One entry per account fetched. */
  feed: AccountFeed[];
  /**
   * Keys the Consent covered that this fetch did not return. Named so the reader
   * is told, and their rows are kept: a Consent that narrowed is not an account
   * that closed (ADR-0016).
   */
  missingAccounts: string[];
};

/** What Settings' Test learns about the application. */
export type ApplicationCheck = {
  name: string;
  /** False for a sandbox application, which reaches only the vendor's mock bank. */
  production: boolean;
  active: boolean;
  /** The redirect URLs the vendor has whitelisted, so Test can say the callback is missing from them. */
  redirectUrls: string[];
};

/* --------------------------------- errors --------------------------------- */

/**
 * What a caller branches on:
 *
 *   consent-ended       the Consent expired, was withdrawn at the bank, or was closed. Only
 *                       the reader can renew it: Connection `expired`, not `error`.
 *   rate-limited        the bank refused another fetch. Reported, never retried in the background.
 *   psu-headers         the reader-present headers were partial or invalid.
 *   application         the vendor refused the application: key, id or its state. What Test names.
 *   redirect            the callback URL is not whitelisted on the application.
 *   no-accounts         nothing linked in the vendor's console.
 *   authorization-code  the callback's code is wrong, expired or already used.
 *   bank                the bank failed, or wants the reader to act at the bank.
 *   account             one account is gone or not reachable under this Consent.
 *   request             Khipu asked for something malformed, or something it must not ask for.
 *   unknown             no code, or one the implementation does not know.
 */
export const AGGREGATOR_ERROR_KINDS = [
  "consent-ended", "rate-limited", "psu-headers", "application", "redirect", "no-accounts",
  "authorization-code", "bank", "account", "request", "unknown",
] as const;

export type AggregatorErrorKind = (typeof AGGREGATOR_ERROR_KINDS)[number];

/** How a Consent ended. `expired` and `revoked` are the Consent statuses the store keeps; `closed` is the vendor ending it. */
export type ConsentEnding = "expired" | "revoked" | "closed";

export class AggregatorError extends Error {
  constructor(
    readonly kind: AggregatorErrorKind,
    message: string,
    readonly opts: {
      /** The vendor's own code, verbatim, for the message and the log. Never branched on above the implementation. */
      code?: string | null;
      /** Set when `kind` is `consent-ended`. */
      ended?: ConsentEnding;
      cause?: unknown;
    } = {},
  ) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = "AggregatorError";
  }

  get code(): string | null { return this.opts.code ?? null; }
  get ended(): ConsentEnding | undefined { return this.opts.ended; }
}

/* --------------------------------- the port -------------------------------- */

export interface Aggregator {
  /** Stable id, part of every Source key minted from this Aggregator's entries. */
  readonly id: string;

  /** The banks for a country (ISO alpha-2), resolved to Sources, with Trade Republic never among them. */
  banks(country: string): Promise<Bank[]>;

  /** Refuses a bank `identity.ts` does not offer, before asking the vendor. */
  startConsent(req: ConsentRequest): Promise<ConsentStart>;

  completeConsent(code: string): Promise<CompletedConsent>;

  /**
   * Every account under the Consent: accounts, booked transactions and the
   * report. Writes nothing. A Consent past its `validUntil` is refused as
   * `consent-ended`/`expired` without asking the vendor.
   */
  fetch(consent: ConsentRef, opts?: AggregatorFetchOptions): Promise<AggregatorFetch>;

  /** End the Consent at the vendor. Silent when it had already ended: the goal is that it is over. */
  endConsent(sessionId: string, psu?: PsuHeaders): Promise<void>;

  checkApplication(): Promise<ApplicationCheck>;
}

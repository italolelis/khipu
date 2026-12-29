/**
 * The Aggregator's storage (#79, spec #73, ADR-0016): the reader's application, a
 * Consent beside each connected bank, and the state of a consent in flight.
 * Everything the Aggregator port (#80) and the consent callback (#81) persist goes
 * through here; nothing in this file calls a vendor.
 *
 * THREE THINGS, AND ONLY ONE OF THEM IS SECRET.
 *
 * 1. THE APPLICATION is the reader's own Aggregator credentials: one per user, held as
 *    a Connection row with `route = "application"` and the constant source key below.
 *    It is not a Source (the OpenRouter key is not either). The PRIVATE KEY is the only
 *    secret and is sealed above the port like every credential, so the adapter stores a
 *    string it cannot read (`./connections.ts` argues why the cipher is not behind the
 *    adapter). The application id, the algorithm, the key type and the key's age are not
 *    secret and sit in plain columns: "your key is 14 months old, rotate it" must never
 *    need the envelope opened.
 *
 *    ITS READ IS TWO METHODS FOR THE REASON `ConnectionStore` GIVES: `application()` has
 *    the ciphertext and is for the code about to sign a token; `applicationSummary()` has
 *    no `secret` field in its TYPE and is the one a page may call, so widening it by hand
 *    is a compile error and not a private key in an RSC payload.
 *
 * 2. A CONSENT is the reader's permission at their bank. It is its own record, and not a
 *    field in the Connection's encrypted blob, because "renew by" must be readable
 *    without decrypting, and a session id is useless without the key. ONE PER BANK
 *    CONNECTION, REPLACED AND NEVER EDITED: the vendor issues a new session on each
 *    Consent, so a renewal is a new record in the old one's place. It dies with its
 *    Connection (a foreign key `ON DELETE cascade`), which is what "disconnecting a
 *    bank drops the Consent" means.
 *
 *    `accounts` are the keys of the accounts it covers, in ADR-0016's order: the IBAN,
 *    else the vendor's identification hash, NEVER the session's account uid, which is
 *    new with every Consent. Renewal reattaches by those keys, so it makes no account.
 *
 * 3. A CONSENT STATE is the single-use random value the bank sends back untouched. It
 *    is stored as a HASH (as `link_intents` stores its token, `./identity.ts`), with the
 *    user and the Source the reader chose, and is good for thirty minutes. Spending it is
 *    one `DELETE ... RETURNING`, so two callbacks carrying the same state cannot both win,
 *    and an expired one is spent too: a replay finds nothing either way. It is SCOPED to
 *    the reader (the callback has their session), so one reader's state is not valid in
 *    another's; the isolation test asserts it.
 *
 * Row shapes are declared by hand and `row-shapes.test.ts` holds them to the schemas, for
 * the reason `./accounts.ts` gives.
 */

/** The constant source key of the application row. Nothing else may use it: it is not a Source. */
export const APPLICATION_SOURCE_ID = "aggregator";
/** The application row's route. NOT a `Route` (`./connections.ts`): the credential the `aggregator` route signs with, not a way data arrives. */
export const APPLICATION_ROUTE = "application";

/** The signing algorithm and key type recorded on a new application (ADR-0016): RS256 over RSA-3072, the vendor accepting nothing else. */
export const DEFAULT_KEY_ALGORITHM = "RS256";
export const DEFAULT_KEY_TYPE = "RSA-3072";

/** How long a consent state is good for, in seconds (ADR-0016: thirty minutes). */
export const CONSENT_STATE_TTL_SECONDS = 30 * 60;

/** A Consent's states. `active` until its date or the reader's withdrawal; both end it, neither is a fault. */
export const CONSENT_STATUSES = ["active", "expired", "revoked"] as const;
export type ConsentStatus = (typeof CONSENT_STATUSES)[number];

/** What the browser may know about the application. NO `secret`, in the type and not only in the query. */
export type ApplicationSummary = {
  /** The vendor's application id, pasted by the reader. Null between generating the key and pasting it. */
  appId: string | null;
  /** E.g. `RS256`. Recorded so moving to a post-quantum algorithm is a small change (ADR-0016). */
  keyAlgorithm: string | null;
  /** E.g. `RSA-3072`. */
  keyType: string | null;
  /** When the key pair was made, epoch seconds. The rotation prompt is "a year after this". */
  keyCreatedAt: number | null;
  /** configured | connected | error: the last Test's verdict, the same vocabulary as a bank's Connection. */
  status: string;
  statusDetail: string | null;
  lastTestedAt: number | null;
};

/** The application with its sealed private key. Server-side only, for the code that signs. */
export type StoredApplication = ApplicationSummary & {
  /** The AES-256-GCM envelope of the private key, as `src/lib/crypto.ts` writes it. Null before a key exists. */
  secret: string | null;
};

/** What a caller may write onto the application. `undefined` leaves a column alone, `null` clears it. */
export type ApplicationWrites = {
  secret?: string | null;
  appId?: string | null;
  keyAlgorithm?: string | null;
  keyType?: string | null;
  keyCreatedAt?: number | null;
  status?: string;
  statusDetail?: string | null;
  lastTestedAt?: number | null;
};

/** One Consent, with the Source it belongs to. */
export type StoredConsent = {
  id: number;
  /** The bank's Source key: that of the Aggregator Connection this Consent sits beside. */
  sourceId: string;
  /** The vendor's session id for this Consent. A new one with every renewal. */
  sessionId: string;
  /** When the Consent ends, epoch seconds. "Renew by" is this, and it needs no decryption. */
  validUntil: number;
  /** The accounts it covers, as keys (IBAN, else identification hash), never the session's uid. */
  accounts: string[];
  status: ConsentStatus;
  createdAt: number;
};

/**
 * IS THIS CONSENT IN FORCE? The one rule, for every caller (`syncRoute`, the Settings rows, the comparison, the
 * switch conditions). It was written four times and one copy checked only `status`, so a Consent past its date but
 * still stored `active` (nothing had noticed yet) reached the vendor from a sync. In force means stored `active`
 * AND not yet at its end date. `now` is epoch SECONDS, like `validUntil`.
 */
export function consentInForce(consent: Pick<StoredConsent, "status" | "validUntil"> | null | undefined, now: number): boolean {
  return !!consent && consent.status === "active" && consent.validUntil > now;
}

/** A Consent to store. The Source comes from the method, the rest is the vendor's. */
export type NewConsent = {
  sessionId: string;
  validUntil: number;
  accounts: string[];
  /** Defaults to `active`. */
  status?: ConsentStatus;
};

/** A spent consent state: the Source the reader chose to connect. */
export type SpentConsentState = { sourceId: string };

/**
 * One account on one day, as the Aggregator and the API Route each reported it when the
 * reader synced (#85, ADR-0016 condition 2). THE ONLY THING A COMPARISON WRITES.
 *
 * A comparison is the run on `comparedOn`; this is one line of it. `day` is the day of
 * the movements compared, `comparedOn` the calendar day the reader synced, which is
 * what "ten comparisons on distinct days" counts. Sums are in the account's currency,
 * rounded to the cent. A balance is a fact about the day it was observed, so it is set
 * on that line only and null on the rest: `apiBalance` null = the API Route stored none
 * that day, `aggregatorBalance` null = the bank withheld it.
 */
export type RouteComparison = {
  accountId: string;
  day: string;
  comparedOn: string;
  apiRows: number;
  apiSum: number;
  aggregatorRows: number;
  aggregatorSum: number;
  apiBalance: number | null;
  aggregatorBalance: number | null;
  /**
   * Rows of this day the importer would flag internal through each Route (ADR-0016 condition 3). Null on a
   * line recorded before this was measured, which says nothing either way.
   */
  apiInternal?: number | null;
  aggregatorInternal?: number | null;
};

/**
 * Where a bank's answer goes, asked by the callback BEFORE ANY USER IS KNOWN (#192,
 * ADR-0045): the phone's browser may hold no session, or somebody else's. So it is on
 * `GlobalStore`, and it answers one yes or no and never whose state it is.
 */
export interface ConsentReturns {
  /**
   * Whether a native app started this one. False for a state nobody issued and for a spent
   * one. An EXPIRED one not yet cleaned up is still true: the app is told it expired when it
   * completes it, where the reader is, and not by a sign-in page. Spends nothing.
   */
  startedByApp(stateHash: string): Promise<boolean>;
}

export interface AggregatorStore {
  /** The reader's application, sealed key included, or `undefined` before one exists. */
  application(): Promise<StoredApplication | undefined>;

  /** The same without the key, for a page. */
  applicationSummary(): Promise<ApplicationSummary | undefined>;

  /**
   * Create or change the application, writing only what arrived (the upsert-that-sets-
   * what-arrived rule of `ConnectionStore.save`): generating the key writes the secret,
   * the algorithm, the type and the time and leaves the id null, and pasting the id later
   * must not blank any of them. Rotating the key rewrites all four together.
   */
  saveApplication(writes: ApplicationWrites): Promise<void>;

  /**
   * Remove the application. Silent when there is none. It does NOT end the sessions at
   * the vendor, and the caller must have ended them first (ADR-0016): the banks'
   * Connections and Consents are not touched here, so removing the application never
   * deletes a row of history.
   */
  removeApplication(): Promise<void>;

  /** This bank's current Consent, or `undefined`. */
  consent(sourceId: string): Promise<StoredConsent | undefined>;

  /** Every Consent this reader has, ordered by Source. */
  consents(): Promise<StoredConsent[]>;

  /**
   * Put a new Consent in place of the bank's current one, atomically. THE CONNECTION
   * MUST EXIST: it is the Aggregator-route Connection for this Source, and a Consent
   * with no Connection beside it is a fact about nothing, so this throws rather than
   * minting one. The old record is deleted and a new one inserted, never edited, and
   * `createdAt` is the new one's.
   */
  replaceConsent(sourceId: string, consent: NewConsent): Promise<StoredConsent>;

  /** Move the current Consent to a status (`expired` when its date passes, `revoked` when withdrawn). Silent when there is none. */
  setConsentStatus(sourceId: string, status: ConsentStatus): Promise<void>;

  /** Drop the bank's Consent and keep its Connection. Silent when there is none. */
  removeConsent(sourceId: string): Promise<void>;

  /**
   * Record that this reader is sending themselves to their bank for this Source.
   * `stateHash` is the hash of the random value placed in the redirect (the caller
   * hashes it; the raw value is never stored). Also deletes this reader's expired
   * states, so the table does not grow with every abandoned attempt. Expires
   * `CONSENT_STATE_TTL_SECONDS` after `now`. `startedByApp` (default false) is where the
   * bank's answer goes: `ConsentReturns` reads it.
   */
  issueConsentState(stateHash: string, sourceId: string, now: number, startedByApp?: boolean): Promise<{ expiresAt: number }>;

  /**
   * Spend a state. Returns the Source it was issued for, or `undefined` when there is no
   * such state for this reader, it expired, or it was already spent. The row is deleted
   * in every case that finds it, so an expired state is spent too and a replay gets the
   * same answer as a stranger.
   */
  consumeConsentState(stateHash: string, now: number): Promise<SpentConsentState | undefined>;

  /**
   * Store a run's comparison lines for a Source (#85). Replaces a line already held for
   * the same account, day and `comparedOn`, so pressing Sync twice in a day is one
   * comparison, never two. Writes nothing else: no transaction, no balance.
   */
  recordComparisons(sourceId: string, lines: RouteComparison[], comparedAt: number): Promise<void>;

  /** Every comparison line stored for a Source, oldest `comparedOn` first, then account and day. */
  comparisons(sourceId: string): Promise<RouteComparison[]>;
}

/* ---------------------------------------------------------------------------
   WHAT WENT WRONG, DECIDED BY THE VENDOR'S ERROR CODE AND NEVER ITS HTTP STATUS.

   The error body is `{ message, code, error, detail }`, where `code` is "identical
   to the http response code" and `error` is the text code (API reference §
   ErrorResponse). The status is reused across unrelated failures: the
   reference's own example is a 422 whose `error` names something else entirely,
   and the FAQ gives `EXPIRED_SESSION` with a 401, which is also what a bad key
   gets. A Connection moved to `expired` on a 401 would call a wrong key "your
   consent ended", and the reader would renew a consent that was fine.

   SO THE KIND IS A TOTAL MAP OVER THE CODES THE REFERENCE LISTS (read
   2026-12-09). A code added to `EB_ERROR_CODES` without a kind is a type error;
   a code the vendor invents later arrives as `unknown`, keeps its name for the
   message, and is never guessed into a kind from its status.

   The kinds are what a caller branches on:

     consent-ended       the session expired, was revoked at the bank, or was
                         closed. Only the reader can renew it: Connection `expired`.
     rate-limited        the bank refused another fetch. Reported, never retried in
                         the background (ADR-0017).
     psu-headers         the reader-present headers were partial or invalid.
     application         the token was refused: the key, the application id or the
                         application's state. What a failed Test names.
     redirect            the redirect URL is not whitelisted on the application.
     no-accounts         nothing linked in the vendor's console (restricted mode).
     authorization-code  the callback's code is wrong, expired or already used.
     bank                the bank failed or wants the reader to act at the bank.
     account             the account is gone or not reachable under this consent.
     request             Khipu asked for something malformed. A bug here, not there.
     unknown             no code, or one this file does not know yet.
--------------------------------------------------------------------------- */

export const EB_ERROR_CODES = [
  "ACCESS_DENIED", "ACCOUNT_DOES_NOT_EXIST", "ALREADY_AUTHORIZED", "ASPSP_ACCOUNT_NOT_ACCESSIBLE",
  "ASPSP_ERROR", "ASPSP_PAYMENT_NOT_ACCESSIBLE", "ASPSP_PSU_ACTION_REQUIRED", "ASPSP_RATE_LIMIT_EXCEEDED",
  "ASPSP_TIMEOUT", "AUTHORIZATION_NOT_PROVIDED", "CLOSED_SESSION", "DATE_FROM_IN_FUTURE",
  "DATE_TO_WITHOUT_DATE_FROM", "EXPIRED_AUTHORIZATION_CODE", "EXPIRED_SESSION", "INVALID_ACCOUNT_ID",
  "INVALID_HOST", "INVALID_PAYMENT", "NO_ACCOUNTS_ADDED", "PAYMENT_LIMIT_EXCEEDED", "PAYMENT_NOT_AUTHORIZED",
  "PAYMENT_NOT_FINALIZED", "PAYMENT_NOT_FOUND", "PAYMENT_SUBMISSION_NOT_DEFERRED",
  "PAYMENT_SUBMISSION_NOT_SUPPORTED", "PSU_HEADER_INVALID", "PSU_HEADER_NOT_PROVIDED",
  "REDIRECT_URI_NOT_ALLOWED", "REVOKED_SESSION", "SESSION_DOES_NOT_EXIST", "TRANSACTION_DOES_NOT_EXIST",
  "UNAUTHORIZED_ACCESS", "UNAUTHORIZED_IP", "UNTRUSTED_PAYMENT_PARTY", "WEBHOOK_URI_NOT_ALLOWED",
  "WRONG_ASPSP_PROVIDED", "WRONG_AUTHORIZATION_CODE", "WRONG_CONTINUATION_KEY", "WRONG_CREDENTIALS_PROVIDED",
  "WRONG_DATE_INTERVAL", "WRONG_REQUEST_PARAMETERS", "WRONG_SESSION_STATUS", "WRONG_TRANSACTIONS_PERIOD",
] as const;

export type EbErrorCode = (typeof EB_ERROR_CODES)[number];

export const ERROR_KINDS = [
  "consent-ended", "rate-limited", "psu-headers", "application", "redirect", "no-accounts",
  "authorization-code", "bank", "account", "request", "unknown",
] as const;

export type EbErrorKind = (typeof ERROR_KINDS)[number];

const KIND: Record<EbErrorCode, Exclude<EbErrorKind, "unknown">> = {
  EXPIRED_SESSION: "consent-ended",
  REVOKED_SESSION: "consent-ended",
  CLOSED_SESSION: "consent-ended",

  ASPSP_RATE_LIMIT_EXCEEDED: "rate-limited",

  PSU_HEADER_NOT_PROVIDED: "psu-headers",
  PSU_HEADER_INVALID: "psu-headers",

  AUTHORIZATION_NOT_PROVIDED: "application",
  UNAUTHORIZED_ACCESS: "application",
  ACCESS_DENIED: "application",
  UNAUTHORIZED_IP: "application",
  INVALID_HOST: "application",

  REDIRECT_URI_NOT_ALLOWED: "redirect",
  NO_ACCOUNTS_ADDED: "no-accounts",

  EXPIRED_AUTHORIZATION_CODE: "authorization-code",
  WRONG_AUTHORIZATION_CODE: "authorization-code",
  ALREADY_AUTHORIZED: "authorization-code",

  ASPSP_ERROR: "bank",
  ASPSP_TIMEOUT: "bank",
  ASPSP_PSU_ACTION_REQUIRED: "bank",

  ASPSP_ACCOUNT_NOT_ACCESSIBLE: "account",
  ACCOUNT_DOES_NOT_EXIST: "account",

  /* A session id the vendor does not know is Khipu holding a wrong id, not a
     consent that ended: an ended one answers EXPIRED/REVOKED/CLOSED_SESSION. */
  SESSION_DOES_NOT_EXIST: "request",
  TRANSACTION_DOES_NOT_EXIST: "request",
  DATE_FROM_IN_FUTURE: "request",
  DATE_TO_WITHOUT_DATE_FROM: "request",
  INVALID_ACCOUNT_ID: "request",
  WRONG_ASPSP_PROVIDED: "request",
  WRONG_CONTINUATION_KEY: "request",
  WRONG_CREDENTIALS_PROVIDED: "request",
  WRONG_DATE_INTERVAL: "request",
  WRONG_REQUEST_PARAMETERS: "request",
  WRONG_SESSION_STATUS: "request",
  WRONG_TRANSACTIONS_PERIOD: "request",
  // Payment codes: Khipu never initiates a payment, so reaching one is a bug.
  ASPSP_PAYMENT_NOT_ACCESSIBLE: "request",
  INVALID_PAYMENT: "request",
  PAYMENT_LIMIT_EXCEEDED: "request",
  PAYMENT_NOT_AUTHORIZED: "request",
  PAYMENT_NOT_FINALIZED: "request",
  PAYMENT_NOT_FOUND: "request",
  PAYMENT_SUBMISSION_NOT_DEFERRED: "request",
  PAYMENT_SUBMISSION_NOT_SUPPORTED: "request",
  UNTRUSTED_PAYMENT_PARTY: "request",
  WEBHOOK_URI_NOT_ALLOWED: "request",
};

export function errorKindOf(code: string | undefined | null): EbErrorKind {
  return code && Object.hasOwn(KIND, code) ? KIND[code as EbErrorCode] : "unknown";
}

/** A refusal from the vendor. `kind` is the branch; `status` is kept for the message only. */
export class EnableBankingError extends Error {
  readonly kind: EbErrorKind;

  constructor(
    /** The vendor's text code, verbatim, even when this file does not know it. */
    readonly code: string | null,
    /** Diagnostic only. Never branch on it. */
    readonly status: number,
    message: string,
    readonly detail?: unknown,
    /** Only for a refusal the vendor sends WITHOUT a code but recognisably (`client.ts`). A code always decides. */
    kind?: EbErrorKind,
  ) {
    super(message);
    this.name = "EnableBankingError";
    this.kind = code ? errorKindOf(code) : (kind ?? "unknown");
  }
}

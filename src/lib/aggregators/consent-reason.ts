/* ---------------------------------------------------------------------------
   WHY THE BANK'S CALLBACK ENDED THE WAY IT DID, AS A CLOSED SET OF CODES.

   The callback redirects to Settings with `?bank=connected|refused&reason=<code>`.
   It used to carry the Service's sentence as `message=<text>`, and Settings drew
   it, so anyone could craft a link that put arbitrary words inside Khipu's own UI.
   A code cannot do that: the page maps each code to a fixed sentence and an
   unknown one gets a generic sentence, so nothing a URL carries is ever drawn.

   PURE, AND ONE LIST. The Service picks a code from it; the page's sentences are
   keyed by it (`components/settings/bank-model.ts`). The vendor's own error code
   and message never travel: a vendor failure is `vendor-error`, or one of the few
   kinds the reader can act on (`redirect`, `authorization-code`, `application`).
--------------------------------------------------------------------------- */

export const BANK_CONSENT_REASONS = [
  /* The outcomes that connected the bank. */
  "connected",          // connected, and its full history is being pulled
  "no-accounts",        // permission given, nothing shared: link accounts in the vendor's console
  "sync-not-started",   // connected, but the first pull could not start
  /* The outcomes that did not. */
  "state-invalid",      // the link was used, expired, or not started here
  "consent-refused",    // the reader declined, or the bank refused
  "no-code",            // the bank sent no authorisation code back
  "wrong-bank",         // the bank answered for a different bank than the link was started for
  "redirect",           // the callback URL is not whitelisted on the application
  "authorization-code", // the vendor refused the code: wrong, expired or already used
  "application",        // the vendor refused the application: key, id or state
  "vendor-error",       // any other vendor failure
] as const;

export type BankConsentReason = (typeof BANK_CONSENT_REASONS)[number];

export const isBankConsentReason = (v: unknown): v is BankConsentReason =>
  typeof v === "string" && (BANK_CONSENT_REASONS as readonly string[]).includes(v);

/** Whether this outcome left the bank connected: the callback's `bank=` parameter. */
export const CONNECTED_REASONS: readonly BankConsentReason[] = ["connected", "no-accounts", "sync-not-started"];

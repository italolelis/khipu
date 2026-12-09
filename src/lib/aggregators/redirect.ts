/* ---------------------------------------------------------------------------
   WHERE THE BANK SENDS THE READER BACK (spec #73 § Consent callback, #82).

   ONE ANSWER, READ FROM `APP_BASE_URL` AND NOTHING ELSE. The redirect URL is
   whitelisted, character for character, in the reader's application at the
   vendor, so it must be the same string on every request: Settings shows it with
   a copy button, Test compares it with the whitelist, and the Consent is started
   with it. A URL rebuilt from the incoming request would differ behind a proxy
   (an internal host, `http` where the proxy terminated TLS) and fail the first
   consent at the vendor, after the reader had already gone to their bank.

   UNSET IS "UNAVAILABLE", NOT A GUESS. `APP_BASE_URL` is required only under OIDC
   (`lib/auth/config.ts`), so a self-hosted install may have none; it is then told
   to set it, rather than handed a redirect Khipu invented.

   THE VENDOR REFUSES A REDIRECT THAT IS NOT HTTPS, including a loopback
   `http://localhost`, so connecting a bank is unavailable without HTTPS.
   Confirmed by spike #76 (2026-12-09): a production application refused
   `http://localhost:3000/banks/callback` as an "unsupported scheme" when it was
   whitelisted. A sandbox application accepted it, so a sandbox is no evidence.
--------------------------------------------------------------------------- */

/** The callback route's fixed path, under the base URL. `src/app/banks/callback/route.ts` serves it. */
export const CONSENT_CALLBACK_PATH = "/banks/callback";

export type ConsentRedirect = {
  /** The exact URL to whitelist and to start a Consent with. Null when no base URL is configured. */
  url: string | null;
  /** True only for an `https:` base URL. Connecting a bank needs it. */
  https: boolean;
  /** Why connecting is unavailable, in a sentence for the page. Null when it is available. */
  reason: string | null;
};

const SET_IT = "Set APP_BASE_URL to this installation's https:// address";

export function consentRedirect(env: Record<string, string | undefined> = process.env): ConsentRedirect {
  const raw = env.APP_BASE_URL?.trim();
  if (!raw) {
    return { url: null, https: false, reason: `Connecting a bank needs this installation's address. ${SET_IT}.` };
  }
  let base: URL;
  try { base = new URL(raw); } catch {
    return { url: null, https: false, reason: `APP_BASE_URL is not a URL. ${SET_IT}.` };
  }
  /* The path is appended to whatever path the base carries, so an install served
     under a prefix (`https://host/khipu`) is called back under that prefix too. */
  const url = `${base.origin}${base.pathname.replace(/\/+$/, "")}${CONSENT_CALLBACK_PATH}`;
  const https = base.protocol === "https:";
  return {
    url,
    https,
    reason: https ? null : `Connecting a bank needs HTTPS: your bank will only send you back to an https:// address. ${SET_IT}.`,
  };
}

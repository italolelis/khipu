import { createHmac } from "node:crypto";

/* ---------------------------------------------------------------------------
   Signing a Binance private request.

   `signature = HMAC-SHA256(secret, query string)`, lowercase hex, from the
   "SIGNED Endpoint Examples" in binance-spot-api-docs/rest-api.md. The key
   travels in the `X-MBX-APIKEY` header, and is NOT part of what is signed.

   THE SIGNED BYTES ARE THE SENT BYTES. Binance hashes the query string as it
   arrives, so the signature is computed over the exact string `signedQuery`
   returns, prefix and all. A signer that orders the parameters one way and a
   request that sends them another is refused with -1022, which reads as "the
   secret is wrong". `signedQuery` builds both from one string so they cannot
   disagree.

   Only HMAC here. Binance also issues RSA and Ed25519 keys; those would change
   this file alone, and the setup hint asks for an HMAC key.
--------------------------------------------------------------------------- */

/**
 * The window, in milliseconds, in which Binance accepts a timestamp. Its own
 * default; the server caps it at 60000. Kept small so a clock that has drifted
 * is reported as drift (-1021) instead of being quietly forgiven.
 */
export const RECV_WINDOW = 5000;

/** HMAC-SHA256 over the query string as sent, as lowercase hex. */
export function signBinance(query: string, secret: string): string {
  return createHmac("sha256", secret).update(query).digest("hex");
}

/**
 * The query string for one signed request: the parameters, then `recvWindow`
 * and `timestamp`, then the `signature` over all of it. Same order as Binance's
 * own example, which is the order its published vector was produced in.
 */
export function signedQuery(
  params: Record<string, string>,
  secret: string,
  now: () => number = Date.now,
): string {
  const unsigned = new URLSearchParams({
    ...params,
    recvWindow: String(RECV_WINDOW),
    timestamp: String(now()),
  }).toString();
  return `${unsigned}&signature=${signBinance(unsigned, secret)}`;
}

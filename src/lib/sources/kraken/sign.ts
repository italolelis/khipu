import { createHash, createHmac } from "node:crypto";

/* ---------------------------------------------------------------------------
   Signing a Kraken private request.

   `API-Sign = HMAC-SHA512(path + SHA256(nonce + body), base64decode(secret))`,
   from docs.kraken.com/api/docs/guides/spot-rest-auth. The ORDER is the whole
   difficulty: the SHA-256 is over the nonce concatenated with the entire
   url-encoded body — which itself begins `nonce=…` — and its RAW BYTES, not a
   hex string, are appended to the path. Get any of that wrong and Kraken
   answers "EAPI:Invalid key", which points at the credentials rather than the
   code. The test holds this against Kraken's own published vector.
--------------------------------------------------------------------------- */

export function signKraken(path: string, nonce: string, body: string, secret: string): string {
  const inner = createHash("sha256").update(nonce + body).digest();
  return createHmac("sha512", Buffer.from(secret, "base64"))
    .update(Buffer.concat([Buffer.from(path), inner]))
    .digest("base64");
}

/* THE LAST NONCE ISSUED, PER PROCESS. Kraken rejects a nonce that does not
   exceed the previous one for the same key and bans after repeated rejections,
   and a paginated walk issues requests faster than a millisecond clock ticks.
   Module state is the honest scope: one server process, one sequence. Two
   processes sharing a key could still collide, which is what the key's own
   "nonce window" setting exists for — the setup hint does not ask for it,
   because this app never runs two syncs of one source at once. */
let last = 0n;

/** Milliseconds since the epoch, but never the same number twice. */
export function nextNonce(now: () => number = Date.now): string {
  const t = BigInt(now());
  last = t > last ? t : last + 1n;
  return last.toString();
}

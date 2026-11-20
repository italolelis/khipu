import assert from "node:assert/strict";
import { test } from "node:test";
import { nextNonce, signKraken } from "../sign";

/* ---------------------------------------------------------------------------
   The request signature, against Kraken's own published answer.

   THE VECTOR IS KRAKEN'S, NOT OURS. Every value below is copied from
   docs.kraken.com/api/docs/guides/spot-rest-auth, fetched 2026-09-30. A test
   whose expected value was computed by this implementation would assert the
   implementation agrees with itself, which is exactly the failure a signature
   has: get the concatenation order or an encoding wrong and every request is
   refused with "EAPI:Invalid key" — an error that points at the credentials,
   never at the code, and sends the reader off to regenerate a key that was fine.
--------------------------------------------------------------------------- */

test("THE SIGNATURE MATCHES KRAKEN'S PUBLISHED TEST VECTOR", () => {
  const signature = signKraken(
    "/0/private/AddOrder",
    "1616492376594",
    "nonce=1616492376594&ordertype=limit&pair=XBTUSD&price=37500&type=buy&volume=1.25",
    "kQH5HW/8p1uGOVjbgWA7FunAmGO8lsSUXNsu3eow76sz84Q18fWxnyRzBHCd3pd5nE9qa99HAZtuZuj6F1huXg==",
  );
  assert.equal(signature,
    "4/dpxb3iT4tp/ZCVEwSnEsLxx0bqyhLpdfOpc6fn7OR8+UClSV5n9E6aSS8MPtnRfp32bAb0nmbRn6H8ndwLUQ==");
});

test("A NONCE ONLY EVER GOES UP, even within one millisecond", () => {
  /* Kraken requires "an always increasing, unsigned 64-bit integer for each
     request" per key, and warns that repeated invalid nonces earn a temporary
     ban. A paginated walk issues requests faster than a millisecond clock
     ticks, so `Date.now()` alone would repeat itself — and the ban would land
     on the reader's key in the middle of a sync. */
  const clock = () => 1_700_000_000_000;
  const a = nextNonce(clock);
  const b = nextNonce(clock);
  const c = nextNonce(clock);
  assert.ok(BigInt(b) > BigInt(a) && BigInt(c) > BigInt(b), `nonces repeated: ${a}, ${b}, ${c}`);
});

test("and it follows the clock when the clock moves ahead", () => {
  const n = nextNonce(() => 9_000_000_000_000);
  assert.equal(n, "9000000000000");
});

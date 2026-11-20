import assert from "node:assert/strict";
import { test } from "node:test";
import { signBinance, signedQuery } from "../sign";

/* ---------------------------------------------------------------------------
   The request signature, against Binance's own published answer.

   THE VECTOR IS BINANCE'S, NOT OURS. Copied from the "SIGNED Endpoint Examples"
   in github.com/binance/binance-spot-api-docs (rest-api.md), fetched 2026-11-08,
   which also gives the openssl command that produces it. A test whose expected
   value came from this implementation would only prove the implementation
   agrees with itself. The failure a signature has is a wrong byte in the signed
   string, and that answers "-1022 Signature for this request is not valid",
   which reads as "the secret is wrong" and sends the reader to regenerate a key
   that was fine.
--------------------------------------------------------------------------- */

const SECRET = "NhqPtmdSJYdKjVHjA7PZj4Mge3R5YNiP1e3UZjInClVN65XAbvqqM6A7H5fATj0j";
const EXAMPLE = "symbol=LTCBTC&side=BUY&type=LIMIT&timeInForce=GTC&quantity=1&price=0.1"
  + "&recvWindow=5000&timestamp=1499827319559";

test("THE SIGNATURE MATCHES BINANCE'S PUBLISHED EXAMPLE", () => {
  assert.equal(signBinance(EXAMPLE, SECRET),
    "c8db56825ae71d6d79447849e617115f4a920fa2acdcab2b053c4b2838bd6b71");
});

test("A SIGNED REQUEST SIGNS THE BYTES IT SENDS, with its timestamp and window", () => {
  /* The signature is over the query string EXACTLY as it goes out. Signing one
     ordering and sending another is refused with -1022, so the test takes the
     sent string apart and checks the signature against the part before it. */
  const sent = signedQuery({ symbol: "LTCBTC", side: "BUY" }, SECRET, () => 1_499_827_319_559);
  const cut = sent.lastIndexOf("&signature=");
  const signed = sent.slice(0, cut);
  const signature = sent.slice(cut + "&signature=".length);

  assert.equal(signed, "symbol=LTCBTC&side=BUY&recvWindow=5000&timestamp=1499827319559");
  assert.equal(signature, signBinance(signed, SECRET));
});

test("THE WINDOW IS THE DEFAULT 5 SECONDS, so a clock a few seconds out still passes", () => {
  /* Binance refuses a timestamp outside recvWindow (-1021). 5000 ms is its own
     default; the ceiling is 60000, and a wider window would mask a clock that
     has genuinely drifted. */
  const sent = signedQuery({}, SECRET, () => 1_000);
  assert.match(sent, /^recvWindow=5000&timestamp=1000&signature=[0-9a-f]{64}$/);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { CRYPTO_PROVIDER, providerIdFor } from "../routing";
import { getProvider } from "../registry";

/* ---------------------------------------------------------------------------
   Which provider prices a security.

   THE FAILURE THIS GUARDS IS SILENT IN BOTH DIRECTIONS. Route a coin to Yahoo
   and it never resolves, so the position sits at cost for ever with "no listing
   found" as its only explanation. Route a security to Binance and it resolves
   against whatever coin happens to share its first three letters — a real
   number, in the wrong currency, for the wrong asset.

   So the rule is a decision over data rather than a pattern match on a string,
   and it is tested here against literal objects. `coin:BTC` is a key this app
   mints from `assetClass`, and reading the class back out of the key it
   generated would make the routing circular: a security that never went through
   the crypto import could be given that key by hand and would then be priced as
   a coin.
--------------------------------------------------------------------------- */

test("A COIN IS ROUTED BY WHAT IT IS, established at import", () => {
  assert.equal(providerIdFor({ assetClass: "crypto" }), CRYPTO_PROVIDER);
});

test("NOTHING IS ROUTED TO THE CRYPTO PROVIDER BY THE SHAPE OF ITS IDENTIFIER", () => {
  /* THE SIGNATURE IS MOST OF THE ENFORCEMENT, and deliberately: the argument
     type carries neither the id nor the name, so a later "well, it starts with
     coin:" cannot be written here without first widening the type — which is a
     visible change in a diff, where a regex quietly added inside the function
     would not be.

     What is left to assert is the case the type cannot express. A Trade
     Republic CSV gives a ticker and no ISIN, so the app files the holding under
     `name:btc` with no class at all; pricing that against an exchange pair
     produces an entirely ordinary-looking figure for the wrong asset. */
  assert.notEqual(providerIdFor({ assetClass: null }), CRYPTO_PROVIDER);
  assert.notEqual(providerIdFor({ assetClass: undefined }), CRYPTO_PROVIDER);
  assert.notEqual(providerIdFor({ assetClass: "equity-etf" }), CRYPTO_PROVIDER);
});

test("A DECISION ALREADY STORED WINS, because resolution happens once", () => {
  /* `securities.provider` is written when a symbol resolves. Re-deriving it on
     every sync would mean a security whose class was later cleared — which is
     what happens to a coin sold in full, since its holding row goes and only
     the trade history remains — quietly changing provider, and being re-resolved
     against a different exchange under the symbol the old one gave it. */
  assert.equal(providerIdFor({ provider: "yahoo", assetClass: "crypto" }), "yahoo");
  assert.equal(providerIdFor({ provider: CRYPTO_PROVIDER, assetClass: null }), CRYPTO_PROVIDER);
});

test("the caller's default covers everything else, and a coin ignores it", () => {
  assert.equal(providerIdFor({ assetClass: "stock" }, "yahoo"), "yahoo");
  assert.equal(providerIdFor({ assetClass: "crypto" }, "yahoo"), CRYPTO_PROVIDER,
    "a run pinned to one provider silently repriced a coin against it");
  // No class, no stored decision, no default: the registry answers.
  assert.equal(providerIdFor({}), undefined);
});

test("THE CRYPTO PROVIDER ID NAMES A PROVIDER THAT EXISTS", () => {
  /* `getProvider` falls back to the FIRST provider for an id it does not know,
     which is Yahoo. So a typo in the constant above does not throw and does not
     log — it routes every coin to the securities provider, where none of them
     resolve, and the only symptom is a portfolio that stays at cost. */
  assert.equal(getProvider(CRYPTO_PROVIDER).id, CRYPTO_PROVIDER);
});

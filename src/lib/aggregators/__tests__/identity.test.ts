import assert from "node:assert/strict";
import { test } from "node:test";
import { bankIdentity, mintedSourceCountry } from "@/lib/aggregators/identity";

/* ---------------------------------------------------------------------------
   WHICH SOURCE A BANK ON AN AGGREGATOR'S LIST IS (spec #73 § Source identity).
   Entries are invented; only the shape of the vendor's name/country key is real.
--------------------------------------------------------------------------- */

test("BUNQ'S ENTRY IS THE bunq SOURCE IN EVERY COUNTRY, WHATEVER ITS BIC", () => {
  for (const country of ["NL", "DE", "FR"]) {
    const id = bankIdentity("enablebanking", { name: "bunq", country });
    assert.deepEqual(id, { offered: true, sourceId: "bunq", known: true });
  }
  assert.equal(bankIdentity("enablebanking", { name: "Bunq", country: "ES" }).sourceId, "bunq");
});

test("ING IN GERMANY IS THE ing SOURCE, SO A SYNC MEETS THE STATEMENT'S ACCOUNT BY ITS IBAN", () => {
  // Found in testing: minted as its own Source, the synced Girokonto sat beside the
  // statement's under a second key and the same IBAN counted twice in net worth.
  assert.deepEqual(bankIdentity("enablebanking", { name: "ING", country: "DE" }), { offered: true, sourceId: "ing", known: true });
  // The `ing` adapter reads ING Germany's export. ING elsewhere is another bank's
  // feed and keeps its own key, so it is never filed under "ING (DE)".
  for (const country of ["NL", "BE"]) {
    const id = bankIdentity("enablebanking", { name: "ING", country });
    assert.equal(id.offered && id.known, false);
    assert.notEqual(id.sourceId, "ing");
  }
});

test("IDENTITY NEVER COMES FROM A BIC: AN UNLISTED NAME IS ITS OWN SOURCE, EVEN WITH bunq'S BIC", () => {
  // The entry carries a BIC the way the vendor's list does; identity must not read it.
  const entry = { name: "Example Neobank", country: "NL", bic: "BUNQNL2A" };
  const id = bankIdentity("enablebanking", entry);
  assert.equal(id.offered, true);
  assert.notEqual(id.sourceId, "bunq");
  assert.equal(id.offered && id.known, false);
});

test("ANY OTHER BANK IS KEYED ON THE AGGREGATOR, ITS COUNTRY AND ITS NAME, AND THE KEY IS STABLE", () => {
  const a = bankIdentity("enablebanking", { name: "Sparkasse Musterstadt", country: "DE" });
  const again = bankIdentity("enablebanking", { name: "Sparkasse Musterstadt", country: "DE" });
  const otherCountry = bankIdentity("enablebanking", { name: "Sparkasse Musterstadt", country: "AT" });
  const otherAggregator = bankIdentity("plaid", { name: "Sparkasse Musterstadt", country: "DE" });
  assert.equal(a.sourceId, again.sourceId);
  assert.match(a.sourceId, /^enablebanking:DE:sparkasse-musterstadt-[0-9a-f]{8}$/);
  assert.notEqual(a.sourceId, otherCountry.sourceId);
  assert.notEqual(a.sourceId, otherAggregator.sourceId);
});

test("TWO NAMES THAT SLUG ALIKE ARE STILL TWO SOURCES", () => {
  const a = bankIdentity("enablebanking", { name: "Bank Nord", country: "DE" });
  const b = bankIdentity("enablebanking", { name: "Bank-Nord", country: "DE" });
  const c = bankIdentity("enablebanking", { name: "Bänk Nord", country: "DE" });
  assert.equal(new Set([a.sourceId, b.sourceId, c.sourceId]).size, 3);
});

test("A NAME WITH NO LATIN LETTERS STILL GETS A KEY", () => {
  const id = bankIdentity("enablebanking", { name: "Банка", country: "BG" });
  assert.match(id.sourceId, /^enablebanking:BG:[0-9a-f]{8}$/);
});

test("TRADE REPUBLIC IS NEVER OFFERED, UNDER ANY SPELLING OR COUNTRY", () => {
  for (const name of ["Trade Republic", "TRADE REPUBLIC", "Trade Republic Bank GmbH", "  trade   republic "]) {
    for (const country of ["DE", "FR", "NL"]) {
      const id = bankIdentity("enablebanking", { name, country });
      assert.equal(id.offered, false, `${name} in ${country}`);
      assert.equal(id.sourceId, "traderepublic");
      assert.ok(!id.offered && /statement/i.test(id.reason));
    }
  }
  // A name that merely contains the words is someone else.
  assert.equal(bankIdentity("enablebanking", { name: "Republic Trade Bank", country: "DE" }).offered, true);
});

test("A MINTED KEY GIVES ITS COUNTRY BACK, AND A KNOWN OR UNKNOWN SOURCE GIVES NONE", () => {
  const id = bankIdentity("enablebanking", { name: "Sparkasse Musterstadt", country: "de" });
  assert.equal(mintedSourceCountry(id.sourceId), "DE");
  assert.equal(mintedSourceCountry(bankIdentity("enablebanking", { name: "名前", country: "JP" }).sourceId), "JP");
  assert.equal(mintedSourceCountry("bunq"), null, "bunq is a Source Khipu had before: its country is the reader's to say");
  assert.equal(mintedSourceCountry(null), null);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { saveCredentials } from "@/lib/sources/credentials";
import { ingest } from "@/lib/sources/importer";
import { readerOwnIbans } from "../own-ibans";

/* THE SET AN AGGREGATOR PULL AND THE COMPARISON SHARE (story 32): the API Source's "Other IBANs you own"
   setting plus the IBAN of every account the reader has stored, at every Source. */
test("THE READER'S OWN IBANS ARE THE SETTING PLUS EVERY STORED ACCOUNT'S, NORMALISED", async () => {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `own-${scope.userId}@example.invalid` });
  await ingest(scope, "ing", {
    accounts: [{ externalId: "m", iban: "de00 0000 0000 0000 0000 07", name: "Main", kind: "checking", currency: "EUR", balance: 1 }],
    transactions: [], holdings: [], warnings: [],
  });
  assert.deepEqual([...await readerOwnIbans(scope, "bunq")], ["DE00000000000000000007"]);

  await saveCredentials(scope, "bunq", { apiKey: "k-example", ownIbans: "nl00 example 0000000001, ,DE00000000000000000008" });
  const own = await readerOwnIbans(scope, "bunq");
  assert.deepEqual([...own].sort(), ["DE00000000000000000007", "DE00000000000000000008", "NL00EXAMPLE0000000001"]);
});

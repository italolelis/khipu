import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { globalScope, scopeFor } from "@/lib/scope";
import { CONSENT_STATE_TTL_SECONDS } from "@/domain/aggregator";

/* ---------------------------------------------------------------------------
   THE AGGREGATOR'S STORAGE, AGAINST WHICHEVER DATABASE IS CONFIGURED (#79).

   Connections per Route, the reader's application, a Consent beside each bank and
   the single-use state of a consent in flight. Built through `scope.store` only, so
   `npm run test:pg` re-runs every assertion on Postgres: the two schemas and the two
   hand-written chains (000027) are only proven alike by behaviour like this.

   Every user is a fresh UUID and nothing counts rows it did not make, because the
   store is shared by the whole run (`store-parity.test.ts` says why).
--------------------------------------------------------------------------- */

async function reader(label: string) {
  const id = randomUUID();
  const scope = scopeFor(id);
  await scope.store.users.ensure({ email: `${label}-${id}@example.test`, name: label });
  return scope;
}

const NOW = 1_800_000_000;

test("A CONNECTION IS UNIQUE PER USER, SOURCE AND ROUTE, so bunq can hold an API one and an Aggregator one", async () => {
  const a = await reader("routes");
  await a.store.connections.save("bunq", { secret: "api-envelope", status: "connected" });
  await a.store.connections.save("bunq", { secret: "agg-envelope", status: "configured" }, "aggregator");

  /* Two rows, and neither overwrote the other: on the old (user, source) key the
     second save would have replaced the first's encrypted key. */
  assert.equal((await a.store.connections.find("bunq"))?.secret, "api-envelope");
  assert.equal((await a.store.connections.find("bunq", "aggregator"))?.secret, "agg-envelope");
  assert.equal((await a.store.connections.find("bunq"))?.route, "api");
  assert.equal((await a.store.connections.find("bunq", "aggregator"))?.route, "aggregator");

  /* Saving again on the same route is an update, not a second row. */
  await a.store.connections.save("bunq", { statusDetail: "synced" });
  assert.equal((await a.store.connections.listAll()).filter((c) => c.sourceId === "bunq").length, 2);
  assert.equal((await a.store.connections.find("bunq"))?.statusDetail, "synced");
  assert.equal((await a.store.connections.find("bunq", "aggregator"))?.statusDetail, null);

  /* patch and remove address one route and leave the other. */
  await a.store.connections.patch("bunq", { status: "error" }, "aggregator");
  assert.equal((await a.store.connections.find("bunq"))?.status, "connected");
  assert.equal((await a.store.connections.find("bunq", "aggregator"))?.status, "error");
  await a.store.connections.remove("bunq", "aggregator");
  assert.equal(await a.store.connections.find("bunq", "aggregator"), undefined);
  assert.equal((await a.store.connections.find("bunq"))?.secret, "api-envelope");
});

test("EXISTING CALLERS ARE UNCHANGED: with no route named, a Source is one `api` Connection and `list()` shows only those", async () => {
  const a = await reader("legacy");
  await a.store.connections.save("ing", { status: "connected" });
  await a.store.connections.save("ing", { status: "configured" }, "aggregator");
  await a.store.aggregator.saveApplication({ appId: "app-1", secret: "pem-envelope" });

  const listed = await a.store.connections.list();
  assert.deepEqual(listed.map((c) => [c.sourceId, c.route]), [["ing", "api"]],
    "list() carries a second route or the application, so the sync loop would fetch twice");
  assert.deepEqual(
    (await a.store.connections.listAll()).map((c) => [c.sourceId, c.route]),
    [["ing", "aggregator"], ["ing", "api"]].sort(),
    "listAll() names every bank route and never the application");
  assert.ok(listed.every((c) => !("secret" in c)), "the summary carries a secret");
});

test("THE APPLICATION: one per user, the private key sealed, its metadata readable without it", async () => {
  const a = await reader("app");
  assert.equal(await a.store.aggregator.application(), undefined);
  assert.equal(await a.store.aggregator.applicationSummary(), undefined);

  /* Generating the key writes the key and its metadata and leaves the id for later. */
  await a.store.aggregator.saveApplication({
    secret: "iv.tag.cipher", keyAlgorithm: "RS256", keyType: "RSA-3072", keyCreatedAt: NOW, status: "configured",
  });
  /* Pasting the id must not blank what was written. */
  await a.store.aggregator.saveApplication({ appId: "00000000-0000-4000-8000-000000000000" });

  const full = await a.store.aggregator.application();
  assert.equal(full?.secret, "iv.tag.cipher");
  assert.equal(full?.appId, "00000000-0000-4000-8000-000000000000");
  assert.equal(full?.keyAlgorithm, "RS256");
  assert.equal(full?.keyType, "RSA-3072");
  assert.equal(full?.keyCreatedAt, NOW);

  const summary = await a.store.aggregator.applicationSummary();
  assert.ok(summary && !("secret" in summary), "the page projection carries the private key");
  assert.equal(summary.keyCreatedAt, NOW);

  /* Rotation rewrites the four together; `null` clears the id, which the new key needs re-registered. */
  await a.store.aggregator.saveApplication({
    secret: "iv2.tag2.cipher2", keyCreatedAt: NOW + 10, appId: null,
  });
  const rotated = await a.store.aggregator.application();
  assert.equal(rotated?.secret, "iv2.tag2.cipher2");
  assert.equal(rotated?.appId, null);
  assert.equal(rotated?.keyAlgorithm, "RS256", "an unmentioned column was blanked");

  /* It is not a bank: no Connection list shows it, and no source lookup reaches it. */
  assert.deepEqual(await a.store.connections.list(), []);
  assert.deepEqual(await a.store.connections.listAll(), []);
  assert.equal(await a.store.connections.find("aggregator"), undefined);

  await a.store.aggregator.removeApplication();
  assert.equal(await a.store.aggregator.application(), undefined);
});

test("A CONSENT SITS BESIDE ITS BANK'S CONNECTION, IS REPLACED ON RENEWAL, AND DIES WITH THE CONNECTION", async () => {
  const a = await reader("consent");
  const input = { sessionId: "session-1", validUntil: NOW + 90 * 86400, accounts: ["DE00TEST0001", "hash-b"] };

  /* No Connection, no Consent: a Consent is a fact about a bank's Connection. */
  await assert.rejects(a.store.aggregator.replaceConsent("ing", input), /no aggregator connection/i);
  assert.equal(await a.store.aggregator.consent("ing"), undefined);

  await a.store.connections.save("ing", { status: "configured" }, "aggregator");
  const first = await a.store.aggregator.replaceConsent("ing", input);
  assert.equal(first.sourceId, "ing");
  assert.equal(first.sessionId, "session-1");
  assert.equal(first.status, "active");
  assert.deepEqual(first.accounts, ["DE00TEST0001", "hash-b"]);
  assert.equal(first.validUntil, NOW + 90 * 86400);

  /* The Consent is NOT a column of the Connection and its summary does not carry it. */
  assert.deepEqual((await a.store.aggregator.consent("ing")), first);

  /* Renewal replaces: a new session, a new id, and still exactly one. */
  const renewed = await a.store.aggregator.replaceConsent("ing", {
    sessionId: "session-2", validUntil: NOW + 180 * 86400, accounts: ["DE00TEST0001"],
  });
  assert.notEqual(renewed.id, first.id, "renewal edited the record instead of replacing it");
  assert.equal((await a.store.aggregator.consents()).length, 1);
  assert.equal((await a.store.aggregator.consent("ing"))?.sessionId, "session-2");
  assert.deepEqual((await a.store.aggregator.consent("ing"))?.accounts, ["DE00TEST0001"]);

  await a.store.aggregator.setConsentStatus("ing", "expired");
  assert.equal((await a.store.aggregator.consent("ing"))?.status, "expired");
  /* The Connection's own state is the caller's to move, not a side effect here. */
  assert.equal((await a.store.connections.find("ing", "aggregator"))?.status, "configured");

  /* Removing the Connection takes the Consent (the foreign key's cascade, per dialect). */
  await a.store.connections.remove("ing", "aggregator");
  assert.equal(await a.store.aggregator.consent("ing"), undefined);
  assert.deepEqual(await a.store.aggregator.consents(), []);

  /* And dropping only the Consent keeps the Connection. */
  await a.store.connections.save("ing", {}, "aggregator");
  await a.store.aggregator.replaceConsent("ing", input);
  await a.store.aggregator.removeConsent("ing");
  assert.equal(await a.store.aggregator.consent("ing"), undefined);
  assert.ok(await a.store.connections.find("ing", "aggregator"));
});

test("A CONSENT ATTACHES TO THE AGGREGATOR CONNECTION, NOT THE API ONE", async () => {
  const a = await reader("which");
  await a.store.connections.save("bunq", { status: "connected" });
  await assert.rejects(
    a.store.aggregator.replaceConsent("bunq", { sessionId: "s", validUntil: NOW, accounts: [] }),
    /no aggregator connection/i,
  );
  await a.store.connections.save("bunq", {}, "aggregator");
  await a.store.aggregator.replaceConsent("bunq", { sessionId: "s", validUntil: NOW, accounts: [] });
  /* Removing the API Connection leaves the Consent; the Aggregator Connection owns it. */
  await a.store.connections.remove("bunq");
  assert.equal((await a.store.aggregator.consent("bunq"))?.sessionId, "s");
});

test("A CONSENT STATE IS SINGLE-USE, EXPIRES AFTER THIRTY MINUTES, AND NAMES THE BANK", async () => {
  const a = await reader("state");
  assert.equal(CONSENT_STATE_TTL_SECONDS, 1800);
  /* A state's hash is the table's key, shared by every reader and every run, so these are per-run. */
  const run = randomUUID();
  const h = (name: string) => `${name}-${run}`;

  const { expiresAt } = await a.store.aggregator.issueConsentState(h("hash-1"), "ing", NOW);
  assert.equal(expiresAt, NOW + 1800);

  /* Spent once; the second try is a replay and finds nothing. */
  assert.deepEqual(await a.store.aggregator.consumeConsentState(h("hash-1"), NOW + 5), { sourceId: "ing" });
  assert.equal(await a.store.aggregator.consumeConsentState(h("hash-1"), NOW + 6), undefined);

  /* Unknown is the same answer as spent. */
  assert.equal(await a.store.aggregator.consumeConsentState(h("never-issued"), NOW), undefined);

  /* The last second it is good for, and the first it is not; an expired one is spent by the attempt. */
  await a.store.aggregator.issueConsentState(h("hash-2"), "bunq", NOW);
  assert.equal(await a.store.aggregator.consumeConsentState(h("hash-2"), NOW + 1800), undefined,
    "a state is good for thirty minutes, not thirty minutes and a second");
  await a.store.aggregator.issueConsentState(h("hash-3"), "bunq", NOW);
  assert.deepEqual(await a.store.aggregator.consumeConsentState(h("hash-3"), NOW + 1799), { sourceId: "bunq" });

  /* Issuing sweeps this reader's expired states, so abandoned attempts do not accumulate. */
  await a.store.aggregator.issueConsentState(h("hash-old"), "ing", NOW);
  await a.store.aggregator.issueConsentState(h("hash-new"), "ing", NOW + 5000);
  assert.equal(await a.store.aggregator.consumeConsentState(h("hash-old"), NOW + 5000 - 1), undefined,
    "an expired state was accepted");
});

test("ONE READER'S APPLICATION, CONSENTS AND STATES ARE INVISIBLE TO ANOTHER", async () => {
  const alice = await reader("alice");
  const bob = await reader("bob");
  const aliceState = `alice-state-${randomUUID()}`;

  await alice.store.aggregator.saveApplication({ appId: "alice-app", secret: "alice-envelope" });
  await alice.store.connections.save("ing", { status: "configured" }, "aggregator");
  await alice.store.aggregator.replaceConsent("ing", { sessionId: "alice-session", validUntil: NOW, accounts: ["A"] });
  await alice.store.aggregator.issueConsentState(aliceState, "ing", NOW);

  assert.equal(await bob.store.aggregator.application(), undefined);
  assert.equal(await bob.store.aggregator.applicationSummary(), undefined);
  assert.equal(await bob.store.aggregator.consent("ing"), undefined);
  assert.deepEqual(await bob.store.aggregator.consents(), []);
  assert.equal(await bob.store.aggregator.consumeConsentState(aliceState, NOW), undefined,
    "Bob spent Alice's consent state");
  /* Bob's failed attempt did not spend it: it is still Alice's. */
  assert.deepEqual(await alice.store.aggregator.consumeConsentState(aliceState, NOW), { sourceId: "ing" });

  /* Bob has no Aggregator Connection for the Source, so he cannot hang a Consent on Alice's. */
  await assert.rejects(
    bob.store.aggregator.replaceConsent("ing", { sessionId: "bob-session", validUntil: NOW, accounts: [] }),
    /no aggregator connection/i,
  );
  /* His own removals reach only his own. */
  await bob.store.aggregator.removeApplication();
  await bob.store.aggregator.removeConsent("ing");
  await bob.store.aggregator.setConsentStatus("ing", "revoked");
  assert.equal((await alice.store.aggregator.application())?.appId, "alice-app");
  assert.equal((await alice.store.aggregator.consent("ing"))?.status, "active");
});

test("WHO STARTED A CONSENT IS READ BY ITS HASH ALONE, and reading it spends nothing (#192)", async () => {
  const s = await reader("returns");
  const { consentReturns } = globalScope().shared;
  const [app, web] = [randomUUID(), randomUUID()];
  await s.store.aggregator.issueConsentState(app, "ing", NOW, true);
  await s.store.aggregator.issueConsentState(web, "ing", NOW);
  assert.equal(await consentReturns.startedByApp(app), true);
  assert.equal(await consentReturns.startedByApp(web), false);
  assert.equal(await consentReturns.startedByApp(randomUUID()), false);
  assert.deepEqual(await s.store.aggregator.consumeConsentState(app, NOW + 5), { sourceId: "ing" });
  assert.equal(await consentReturns.startedByApp(app), false, "a spent one is a stranger");
});

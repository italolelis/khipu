import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor, type Scope } from "@/lib/scope";
import { generateApplicationKey } from "@/lib/aggregators/enablebanking/signing";
/* Aliased: oxlint's rules-of-hooks reads any call named `use*` as a React hook. */
import { sealApplicationKey, useAggregator as installAggregator } from "@/lib/aggregators/registry";
import { fakeAggregator, type FakeAggregator } from "@/lib/aggregators/__tests__/fake-aggregator";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   THE BANK-CONNECTIONS APPLICATION OVER HTTP (#81), through `callApi`, so every
   response is also checked against the spec. The vendor is the in-process fake:
   NO TEST HERE REACHES THE NETWORK.

   Pinned: what a token may read and do, that no response of any call carries a
   private key (the walk over every body below), that Test names the vendor's
   error code, that DELETE ends the sessions and keeps the banks, and that one
   reader's token sees none of another's application. Making or replacing the key
   is not an operation of the API at all, which `operation-parity.test.ts` holds.
--------------------------------------------------------------------------- */

const PAIR = generateApplicationKey();
const DAY = 86_400;
const nowSeconds = () => Math.floor(Date.now() / 1000);
const PEM_PRIVATE = /PRIVATE KEY/;

const seen: string[] = [];
/** Every response body is kept, and the last test walks them for a private key. */
async function call(...args: Parameters<typeof callApi>) {
  const r = await callApi(...args);
  seen.push(JSON.stringify(r.body ?? null));
  return r;
}

async function owner(permissions: Permission[] = ["khipu.sources.read", "khipu.sources.write"]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `bank-app-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { scope, headers: { authorization: `Bearer ${t.secret}` } };
}

async function seed(scope: Scope, over: { appId?: string | null; keyCreatedAt?: number } = {}) {
  await scope.store.aggregator.saveApplication({
    secret: sealApplicationKey(PAIR.privateKeyPem), keyAlgorithm: "RS256", keyType: "RSA-3072",
    keyCreatedAt: over.keyCreatedAt ?? nowSeconds(), appId: over.appId === undefined ? "app-1" : over.appId, status: "configured",
  });
}

async function withFake<T>(fake: FakeAggregator, fn: () => Promise<T>): Promise<T> {
  const restore = installAggregator(() => fake);
  try { return await fn(); } finally { restore(); }
}

const patch = (headers: Record<string, string>, json: unknown, query = "") =>
  call("PATCH", `/api/bank-application${query}`, { headers, raw: { body: JSON.stringify(json), contentType: "application/merge-patch+json" } });

test("THE APPLICATION IS NONE BEFORE ANYTHING IS SET UP, THEN SHOWS ITS KEY'S AGE AND NO KEY", async () => {
  const { scope, headers } = await owner();
  const none = await call("GET", "/api/bank-application", { headers });
  assert.equal(none.status, 200);
  assert.equal((none.body as { state: string }).state, "NONE");
  assert.equal((none.body as { has_key: boolean }).has_key, false);

  await seed(scope, { keyCreatedAt: nowSeconds() - 400 * DAY });
  const got = (await call("GET", "/api/bank-application", { headers })).body as Record<string, unknown>;
  assert.equal(got.state, "CONFIGURED");
  assert.equal(got.has_key, true);
  assert.equal(got.application_id, "app-1");
  assert.equal(got.key_algorithm, "RS256");
  assert.equal(got.key_type, "RSA-3072");
  assert.equal(got.key_age_days, 400);
  assert.equal(got.rotation_suggested, true);
});

test("THE PUBLIC HALF IS DOWNLOADABLE; BEFORE A KEY IT IS 404", async () => {
  const { scope, headers } = await owner();
  assert.equal((await call("GET", "/api/bank-application/public-key", { headers })).status, 404);
  await seed(scope);
  const r = await call("GET", "/api/bank-application/public-key", { headers });
  assert.equal(r.status, 200);
  assert.equal((r.body as { public_key: string }).public_key, PAIR.publicKeyPem);
});

test("THE ID IS SAVED BY MERGE PATCH, REFUSED WITHOUT A KEY, AND A DRY RUN CHANGES NOTHING", async () => {
  const { scope, headers } = await owner();
  const early = await patch(headers, { application_id: "app-1" });
  assert.equal(early.status, 422, "an id before a key is a refusal that names the step");
  assert.match(JSON.stringify(early.body), /key/i);

  await seed(scope, { appId: null });
  const dry = await patch(headers, { application_id: "app-1" }, "?dry_run=true");
  assert.equal(dry.status, 200);
  assert.equal((dry.body as { dry_run?: boolean }).dry_run, true);
  assert.equal((await scope.store.aggregator.applicationSummary())?.appId, null);

  const done = await patch(headers, { application_id: " app-2 " });
  assert.equal(done.status, 200);
  assert.equal((done.body as { application_id: string }).application_id, "app-2");
  assert.equal((await scope.store.aggregator.applicationSummary())?.appId, "app-2");

  assert.equal((await patch(headers, { application_id: null })).status, 400);
});

test("TEST ANSWERS 200 WITH A VERDICT, AND A REFUSAL NAMES THE VENDOR'S ERROR CODE", async () => {
  const { scope, headers } = await owner();
  const noKey = await call("POST", "/api/bank-application/tests", { headers, json: {} });
  assert.equal(noKey.status, 422);

  await seed(scope);
  const fake = fakeAggregator({ banks: [{ name: "Alpha Bank", country: "DE", accounts: [] }] });
  const ok = await withFake(fake, () => call("POST", "/api/bank-application/tests", { headers, json: { country: "DE" } }));
  assert.equal(ok.status, 200);
  const verdict = ok.body as { ok: boolean; bank_count: number; application: { state: string } };
  assert.equal(verdict.ok, true);
  assert.equal(verdict.bank_count, 1);
  assert.equal(verdict.application.state, "CONNECTED");

  fake.failNext("checkApplication", "application", { code: "UNAUTHORIZED_ACCESS" });
  const bad = await withFake(fake, () => call("POST", "/api/bank-application/tests", { headers, json: {} }));
  assert.equal(bad.status, 200, "a refusal by the vendor is a verdict, not an error");
  assert.equal((bad.body as { ok: boolean }).ok, false);
  assert.match((bad.body as { detail: string }).detail, /UNAUTHORIZED_ACCESS/);
  assert.equal((bad.body as { application: { state: string } }).application.state, "ERROR");
});

test("DELETE ENDS EVERY SESSION AND KEEPS THE BANKS; A RETRY IS 404; A DRY RUN CHANGES NOTHING", async () => {
  const { scope, headers } = await owner();
  await seed(scope);
  const fake = fakeAggregator({ banks: [{ name: "Alpha Bank", country: "DE", accounts: [{ iban: "DE00API0000000001", balance: 1 }] }] });
  const state = randomUUID();
  await fake.startConsent({ bank: { name: "Alpha Bank", country: "DE" }, validUntil: nowSeconds() + 30 * DAY, redirectUrl: "https://khipu.example.invalid/cb", state });
  const done = await fake.completeConsent(fake.codeFor(state));
  await scope.store.connections.save(done.sourceId, { status: "connected" }, "aggregator");
  await scope.store.aggregator.replaceConsent(done.sourceId, { sessionId: done.sessionId, validUntil: done.validUntil, accounts: done.accounts });

  const dry = await withFake(fake, () => call("DELETE", "/api/bank-application?dry_run=true", { headers }));
  assert.equal(dry.status, 200);
  assert.equal(fake.calls.filter((c) => c.op === "endConsent").length, 0);
  assert.ok(await scope.store.aggregator.application());

  const r = await withFake(fake, () => call("DELETE", "/api/bank-application", { headers }));
  assert.equal(r.status, 200);
  const del = r.body as { deleted: { id: string; effects: Record<string, number> } };
  assert.equal(del.deleted.id, "bank-application");
  assert.deepEqual(del.deleted.effects, { ended_sessions: 1, failed_sessions: 0, connections_kept: 1 });
  assert.deepEqual(fake.calls.filter((c) => c.op === "endConsent").map((c) => c.sessionId), [done.sessionId]);
  assert.equal((await scope.store.connections.find(done.sourceId, "aggregator"))?.status, "expired");

  const again = await withFake(fake, () => call("DELETE", "/api/bank-application", { headers }));
  assert.equal(again.status, 404);
});

test("A TOKEN WITHOUT sources.write CANNOT TEST OR REMOVE; ONE READER'S TOKEN SEES NONE OF ANOTHER'S", async () => {
  const alice = await owner(["khipu.sources.read"]);
  const bob = await owner();
  await seed(alice.scope);
  assert.equal((await call("POST", "/api/bank-application/tests", { headers: alice.headers, json: {} })).status, 403);
  assert.equal((await call("DELETE", "/api/bank-application", { headers: alice.headers })).status, 403);
  assert.equal((await patch(alice.headers, { application_id: "x" })).status, 403);
  assert.equal(((await call("GET", "/api/bank-application", { headers: bob.headers })).body as { state: string }).state, "NONE");
  assert.equal((await call("GET", "/api/bank-application/public-key", { headers: bob.headers })).status, 404);
});

test("THERE IS NO ROUTE TO MAKE OR REPLACE THE KEY, AND NO RESPONSE ABOVE CARRIED A PRIVATE KEY", async () => {
  const { headers } = await owner();
  for (const [method, path] of [["POST", "/api/bank-application/keys"], ["PUT", "/api/bank-application"], ["POST", "/api/bank-application/key-rotations"]] as const) {
    const r = await callApi(method, path, { headers, json: {} });
    assert.ok(r.status === 404 || r.status === 405, `${method} ${path} answered ${r.status}`);
  }
  assert.ok(seen.length > 10, "the walk saw too few responses to mean anything");
  for (const body of seen) assert.doesNotMatch(body, PEM_PRIVATE);
});

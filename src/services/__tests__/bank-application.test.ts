import assert from "node:assert/strict";
import { test } from "node:test";
import { createPrivateKey, createPublicKey, randomUUID } from "node:crypto";
import { scopeFor, type Scope } from "@/lib/scope";
import { decrypt } from "@/lib/crypto";
import { ingest } from "@/lib/sources/importer";
import { generateApplicationKey } from "@/lib/aggregators/enablebanking/signing";
/* Aliased: oxlint's rules-of-hooks reads any call named `use*` as a React hook, outside a component too. */
import { sealApplicationKey, useAggregator as installAggregator } from "@/lib/aggregators/registry";
import { fakeAggregator, type FakeAggregator } from "@/lib/aggregators/__tests__/fake-aggregator";
import {
  OperationNotFound, OperationRefused, PermissionDenied, sessionContext, systemContext,
  type Actor, type Ctx, type Permission,
} from "@/services/operation";
import {
  generateBankApplicationKey, getBankApplication, getBankApplicationPublicKey, removeBankApplication,
  rotateBankApplicationKey, saveBankApplicationId, testBankApplication,
  KEY_ROTATION_SUGGESTED_AFTER_DAYS,
} from "@/services/bank-application";

/* ---------------------------------------------------------------------------
   THE READER'S OWN APPLICATION, DRIVEN AT SEAM 1 (spec #73 § Testing Decisions):
   the Operations run against an in-process fake Aggregator and a real store, and
   assert what comes back and what the store holds, never which internal call
   was made. NO TEST HERE REACHES THE NETWORK.

   The one thing asserted on a call record is what a Service SENT to the vendor
   (which sessions it ended), because "removing the application ends every
   session" is a statement about what was sent.

   RSA-3072 is slow to generate, so every test that is not about generation
   seeds a pair made once for the file.
--------------------------------------------------------------------------- */

const PAIR = generateApplicationKey();
const DAY = 86_400;
const nowSeconds = () => Math.floor(Date.now() / 1000);

async function user(): Promise<Scope> {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `app-${scope.userId}@example.invalid` });
  return scope;
}

const ctxOf = (scope: Scope) => sessionContext(scope);

/** A token with exactly these Permissions: the shape `authenticate` forges for a PAT. */
function patCtx(scope: Scope, permissions: Permission[]): Ctx {
  const actor: Actor = { kind: "PAT", id: "tok", permissions } as Actor;
  return { scope, actor };
}

/** An application as `generateBankApplicationKey` plus a pasted id would leave it, with the shared pair. */
async function seedApplication(scope: Scope, over: { appId?: string | null; keyCreatedAt?: number } = {}) {
  await scope.store.aggregator.saveApplication({
    secret: sealApplicationKey(PAIR.privateKeyPem), keyAlgorithm: "RS256", keyType: "RSA-3072",
    keyCreatedAt: over.keyCreatedAt ?? nowSeconds(), appId: over.appId === undefined ? "app-1" : over.appId,
    status: "configured",
  });
}

async function withFake<T>(fake: FakeAggregator, fn: () => Promise<T>): Promise<T> {
  const restore = installAggregator(() => fake);
  try { return await fn(); } finally { restore(); }
}

const bankOf = (name: string) => ({
  name, country: "DE",
  accounts: [{ iban: `DE00${name.length}0000000001`, balance: 10, rows: [] }],
});

/** A connected bank: a Consent through the fake and the Connection + Consent rows the callback (#82) will write. */
async function connectBank(scope: Scope, fake: FakeAggregator, name: string): Promise<{ sourceId: string; sessionId: string }> {
  const state = randomUUID();
  await fake.startConsent({
    bank: { name, country: "DE" }, validUntil: nowSeconds() + 90 * DAY, redirectUrl: "https://khipu.example.invalid/cb", state,
  });
  const done = await fake.completeConsent(fake.codeFor(state));
  await scope.store.connections.save(done.sourceId, { status: "connected" }, "aggregator");
  await scope.store.aggregator.replaceConsent(done.sourceId, {
    sessionId: done.sessionId, validUntil: done.validUntil, accounts: done.accounts,
  });
  return { sourceId: done.sourceId, sessionId: done.sessionId };
}

const PEM_MARKER = /-----BEGIN [A-Z ]*PRIVATE KEY-----|-----END [A-Z ]*PRIVATE KEY-----/;

/** Every string reachable from a value, so a private key hidden in a nested field is found. */
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => strings(x, out));
  return out;
}
function assertNoKey(label: string, value: unknown) {
  for (const s of strings(value)) {
    assert.doesNotMatch(s, PEM_MARKER, `${label} carries a private key`);
    assert.notEqual(s.length > 1000, true, `${label} carries a string long enough to be a key or its envelope`);
  }
}

/* --------------------------------- the key --------------------------------- */

test("GENERATING A KEY: RSA-3072 stored sealed, only the public half returned", async () => {
  const scope = await user();
  const out = await generateBankApplicationKey(ctxOf(scope), undefined);

  assert.match(out.publicKey, /^-----BEGIN PUBLIC KEY-----/);
  assert.equal(out.application.keyAlgorithm, "RS256");
  assert.equal(out.application.keyType, "RSA-3072");
  assert.equal(out.application.hasKey, true);
  assert.equal(out.application.appId, null, "the id is pasted later");
  assertNoKey("generate output", out);

  /* What the store holds: an envelope, not a PEM, that opens to the pair's other half. */
  const stored = await scope.store.aggregator.application();
  assert.ok(stored?.secret);
  assert.doesNotMatch(stored.secret, PEM_MARKER);
  const pem = decrypt(stored.secret);
  assert.equal(createPrivateKey(pem).asymmetricKeyDetails?.modulusLength, 3072);
  const derived = createPublicKey(createPrivateKey(pem)).export({ type: "spki", format: "pem" });
  assert.equal(derived, out.publicKey, "the returned public half is not the stored key's");
  assert.equal(stored.keyCreatedAt, out.application.keyCreatedAt);

  /* Not a bank, and no audit row names a key. */
  assert.deepEqual(await scope.store.connections.listAll(), []);
  const audit = await scope.store.audit.list(10);
  assert.ok(audit.some((a) => a.operation === "storeBankApplicationKey"));
  assertNoKey("audit", audit);
});

test("A SECOND GENERATE IS REFUSED, so a key is never replaced by accident; rotating is the way", async () => {
  const scope = await user();
  await seedApplication(scope);
  const before = (await scope.store.aggregator.application())?.secret;
  await assert.rejects(generateBankApplicationKey(ctxOf(scope), undefined), (e) => e instanceof OperationRefused && /rotate/i.test(e.message));
  assert.equal((await scope.store.aggregator.application())?.secret, before);
});

test("ROTATING needs an existing key, replaces it, and asks for a new Test", async () => {
  const scope = await user();
  await assert.rejects(rotateBankApplicationKey(ctxOf(scope), undefined), (e) => e instanceof OperationRefused && /generate/i.test(e.message));

  await seedApplication(scope, { keyCreatedAt: nowSeconds() - 400 * DAY });
  await scope.store.aggregator.saveApplication({ status: "connected", statusDetail: "ok", lastTestedAt: nowSeconds() - 100 });
  const old = await scope.store.aggregator.application();

  const out = await rotateBankApplicationKey(ctxOf(scope), undefined);
  assertNoKey("rotate output", out);
  const now = await scope.store.aggregator.application();
  assert.notEqual(now?.secret, old?.secret, "the key was not replaced");
  assert.ok((now?.keyCreatedAt ?? 0) > nowSeconds() - 60, "the key's age was not reset");
  assert.equal(now?.appId, "app-1", "rotation keeps the application id: it is the same application");
  assert.equal(out.application.state, "configured", "an untested key reads as untested");
  assert.equal(out.application.lastTestedAt, null);
  assert.equal(out.application.rotationSuggested, false);
  assert.match(out.application.stateDetail ?? "", /upload/i, "the reader is told the new public half must be uploaded");
});

test("THE KEY'S AGE IS REPORTED, and rotation is suggested after a year, not before", async () => {
  const scope = await user();
  assert.equal((await getBankApplication(ctxOf(scope), undefined)).state, "none");

  await seedApplication(scope, { keyCreatedAt: nowSeconds() - 100 * DAY });
  const young = await getBankApplication(ctxOf(scope), undefined);
  assert.equal(young.keyAgeDays, 100);
  assert.equal(young.rotationSuggested, false);

  await scope.store.aggregator.saveApplication({ keyCreatedAt: nowSeconds() - (KEY_ROTATION_SUGGESTED_AFTER_DAYS + 1) * DAY });
  const old = await getBankApplication(ctxOf(scope), undefined);
  assert.equal(old.keyAgeDays, KEY_ROTATION_SUGGESTED_AFTER_DAYS + 1);
  assert.equal(old.rotationSuggested, true);
  assertNoKey("view", old);
});

test("THE PUBLIC HALF CAN BE DOWNLOADED AGAIN, derived from the stored key; none before a key exists", async () => {
  const scope = await user();
  await assert.rejects(getBankApplicationPublicKey(ctxOf(scope), undefined), OperationNotFound);
  await seedApplication(scope);
  const got = await getBankApplicationPublicKey(ctxOf(scope), undefined);
  assert.equal(got.publicKey, PAIR.publicKeyPem);
  assert.equal(got.algorithm, "RS256");
  assert.equal(got.keyType, "RSA-3072");
  assertNoKey("public key", got);
});

/* ------------------------------- the id and Test --------------------------- */

test("SAVING THE ID needs a key first, trims, refuses nonsense, and marks the application untested", async () => {
  const scope = await user();
  await assert.rejects(saveBankApplicationId(ctxOf(scope), { appId: "app-1" }), (e) => e instanceof OperationRefused && /key/i.test(e.message));

  await seedApplication(scope, { appId: null });
  for (const bad of ["", "   ", "has space inside", "x".repeat(200)]) {
    await assert.rejects(saveBankApplicationId(ctxOf(scope), { appId: bad }), OperationRefused, `accepted ${JSON.stringify(bad)}`);
  }
  await scope.store.aggregator.saveApplication({ status: "connected", lastTestedAt: nowSeconds() });
  const view = await saveBankApplicationId(ctxOf(scope), { appId: "  11111111-2222-4333-8444-555555555555  " });
  assert.equal(view.appId, "11111111-2222-4333-8444-555555555555");
  assert.equal(view.state, "configured", "a new id has not been tested");
  assert.equal(view.hasKey, true, "pasting the id blanked the key");
});

test("TEST: a working application is connected, and lists banks for the reader's country", async () => {
  const scope = await user();
  await seedApplication(scope);
  const fake = fakeAggregator({ banks: [bankOf("Alpha Bank"), bankOf("Beta Bank"), { ...bankOf("Gamma Bank"), country: "NL" }] });
  const out = await withFake(fake, () => testBankApplication(ctxOf(scope), { country: "DE" }));

  assert.equal(out.ok, true);
  assert.equal(out.bankCount, 2, "banks of another country were counted");
  assert.equal(out.application.state, "connected");
  assert.ok(out.application.lastTestedAt);
  assert.equal((await scope.store.aggregator.applicationSummary())?.status, "connected");
  assertNoKey("test output", out);
});

test("TEST names the vendor's error and records it, so the reader knows whether the key, id or redirect is wrong", async () => {
  const scope = await user();
  await seedApplication(scope);
  const fake = fakeAggregator();
  fake.failNext("checkApplication", "application", { code: "UNAUTHORIZED_ACCESS" });
  const out = await withFake(fake, () => testBankApplication(ctxOf(scope), { country: "DE" }));

  assert.equal(out.ok, false);
  assert.match(out.detail, /UNAUTHORIZED_ACCESS/, "the vendor's code is not named");
  assert.equal(out.application.state, "error");
  assert.match((await scope.store.aggregator.applicationSummary())?.statusDetail ?? "", /UNAUTHORIZED_ACCESS/);
});

test("TEST: an inactive application, a sandbox one and a redirect URL that is not whitelisted each say so", async () => {
  const scope = await user();
  await seedApplication(scope);

  const inactive = await withFake(
    fakeAggregator({ application: { name: "App", production: true, active: false, redirectUrls: [] } }),
    () => testBankApplication(ctxOf(scope), {}),
  );
  assert.equal(inactive.ok, false);
  assert.match(inactive.detail, /not active/i);

  const sandbox = await withFake(
    fakeAggregator({ application: { name: "App", production: false, active: true, redirectUrls: [] } }),
    () => testBankApplication(ctxOf(scope), {}),
  );
  assert.equal(sandbox.ok, true);
  assert.equal(sandbox.production, false);
  assert.match(sandbox.detail, /sandbox/i, "a sandbox application cannot read real banks and must say so");

  const listed = ["https://khipu.example.invalid/other"];
  const wrong = await withFake(
    fakeAggregator({ application: { name: "App", production: true, active: true, redirectUrls: listed } }),
    () => testBankApplication(ctxOf(scope), { redirectUrl: "https://khipu.example.invalid/cb" }),
  );
  assert.equal(wrong.ok, false);
  assert.match(wrong.detail, /redirect/i);
  assert.equal((await scope.store.aggregator.applicationSummary())?.status, "error");

  const right = await withFake(
    fakeAggregator({ application: { name: "App", production: true, active: true, redirectUrls: ["https://khipu.example.invalid/cb"] } }),
    () => testBankApplication(ctxOf(scope), { redirectUrl: "https://khipu.example.invalid/cb" }),
  );
  assert.equal(right.ok, true);
});

test("TEST with no country known checks the application and says why no banks were listed", async () => {
  const scope = await user();
  await seedApplication(scope);
  const out = await withFake(fakeAggregator(), () => testBankApplication(ctxOf(scope), {}));
  assert.equal(out.ok, true);
  assert.equal(out.bankCount, null);
  assert.match(out.detail, /country/i);
});

test("TEST before there is a key or an id is a refusal that names the step, and records nothing", async () => {
  const scope = await user();
  const fake = fakeAggregator();
  await withFake(fake, async () => {
    await assert.rejects(testBankApplication(ctxOf(scope), {}), (e) => e instanceof OperationRefused && /key/i.test(e.message));
    await seedApplication(scope, { appId: null });
    await assert.rejects(testBankApplication(ctxOf(scope), {}), (e) => e instanceof OperationRefused && /id/i.test(e.message));
  });
  assert.equal(fake.calls.length, 0, "the vendor was asked about an application that was not ready");
  assert.equal((await scope.store.aggregator.applicationSummary())?.status, "configured");
});

test("A DRY-RUN TEST asks the vendor and records nothing", async () => {
  const scope = await user();
  await seedApplication(scope);
  const out = await withFake(fakeAggregator(), () => testBankApplication(ctxOf(scope), {}, { dryRun: true }));
  assert.equal(out.ok, true);
  assert.equal((await scope.store.aggregator.applicationSummary())?.status, "configured");
  assert.equal((await scope.store.aggregator.applicationSummary())?.lastTestedAt, null);
  assert.deepEqual((await scope.store.audit.list(10)).filter((a) => a.operation === "recordBankApplicationTest"), []);
});

/* -------------------------------- removal ---------------------------------- */

async function seedRows(scope: Scope, sourceId: string) {
  await ingest(scope, sourceId, {
    accounts: [{ externalId: "a1", name: "Current", kind: "checking", currency: "EUR", iban: "DE00TEST0000000001" }],
    transactions: [
      { externalId: "t1", accountExternalId: "a1", date: "2026-11-01", amount: -10, currency: "EUR", description: "one" },
      { externalId: "t2", accountExternalId: "a1", date: "2026-11-02", amount: 25, currency: "EUR", description: "two" },
    ],
    holdings: [], warnings: [],
  });
}
const counts = async (scope: Scope) => ({
  accounts: (await scope.store.accounts.list()).length,
  transactions: (await scope.store.transactions.list()).length,
});

test("REMOVING THE APPLICATION ENDS EVERY SESSION, KEEPS EVERY BANK AND EVERY IMPORTED ROW", async () => {
  const scope = await user();
  await seedApplication(scope);
  const fake = fakeAggregator({ banks: [bankOf("Alpha Bank"), bankOf("Beta Bank")] });
  const a = await connectBank(scope, fake, "Alpha Bank");
  const b = await connectBank(scope, fake, "Beta Bank");
  await seedRows(scope, a.sourceId);
  const before = await counts(scope);
  assert.equal(before.transactions, 2);

  const out = await withFake(fake, () => removeBankApplication(ctxOf(scope), {}));

  const ended = fake.calls.filter((c) => c.op === "endConsent").map((c) => c.sessionId).sort();
  assert.deepEqual(ended, [a.sessionId, b.sessionId].sort(), "a session was left open at the vendor");
  assert.equal(out.endedSessions, 2);
  assert.deepEqual(out.failed, []);
  assert.equal(await scope.store.aggregator.application(), undefined);
  assert.equal((await getBankApplication(ctxOf(scope), undefined)).state, "none");

  assert.deepEqual(await counts(scope), before, "removing the application removed imported rows");
  const kept = await scope.store.connections.listAll();
  assert.deepEqual(kept.map((c) => c.sourceId).sort(), [a.sourceId, b.sourceId].sort(), "a bank's Connection was removed");
  assert.ok(kept.every((c) => c.status === "expired"), "a bank whose session was ended must read expired, not connected");
  for (const c of await scope.store.aggregator.consents()) assert.equal(c.status, "revoked");
  assertNoKey("remove output", out);
});

test("A SESSION THAT WILL NOT END STOPS THE REMOVAL, naming the bank, and leaves the application to retry", async () => {
  const scope = await user();
  await seedApplication(scope);
  const fake = fakeAggregator({ banks: [bankOf("Alpha Bank"), bankOf("Beta Bank")] });
  await connectBank(scope, fake, "Alpha Bank");
  await connectBank(scope, fake, "Beta Bank");
  fake.failNext("endConsent", "rate-limited");

  await withFake(fake, async () => {
    await assert.rejects(
      removeBankApplication(ctxOf(scope), {}),
      (e) => e instanceof OperationRefused && /Alpha Bank|Beta Bank/.test(e.message)
        && /ASPSP_RATE_LIMIT_EXCEEDED/.test(e.message)
        /* A BANK'S NAME, NEVER ITS SOURCE KEY (#83 decision 2): `enablebanking:DE:…` is storage, not a word. */
        && !/enablebanking:|alpha-bank/.test(e.message),
    );
  });
  assert.ok(await scope.store.aggregator.application(), "the application was removed with a session still open");

  /* Retry succeeds: the failure was scripted once. */
  const out = await withFake(fake, () => removeBankApplication(ctxOf(scope), {}));
  assert.equal(out.failed.length, 0);
  assert.equal(await scope.store.aggregator.application(), undefined);
});

test("FORCING THE REMOVAL goes ahead past a session that will not end, and says which", async () => {
  const scope = await user();
  await seedApplication(scope);
  const fake = fakeAggregator({ banks: [bankOf("Alpha Bank")] });
  const a = await connectBank(scope, fake, "Alpha Bank");
  fake.failNext("endConsent", "bank");
  const out = await withFake(fake, () => removeBankApplication(ctxOf(scope), { force: true }));
  assert.equal(await scope.store.aggregator.application(), undefined);
  assert.equal(out.endedSessions, 0);
  assert.deepEqual(out.failed.map((f) => f.sourceId), [a.sourceId]);
  assert.match(out.message, /Alpha Bank/, "the forced removal names the bank, not its key");
  assert.doesNotMatch(out.message, /enablebanking:/);
  assert.equal((await scope.store.connections.find(a.sourceId, "aggregator"))?.status, "expired");
});

test("A SESSION THE VENDOR HAD ALREADY ENDED IS NOT A FAILURE, and an expired Consent is not asked about", async () => {
  const scope = await user();
  await seedApplication(scope);
  const fake = fakeAggregator({ banks: [bankOf("Alpha Bank"), bankOf("Beta Bank")] });
  const a = await connectBank(scope, fake, "Alpha Bank");
  const b = await connectBank(scope, fake, "Beta Bank");
  fake.expire(a.sessionId);
  await scope.store.aggregator.setConsentStatus(b.sourceId, "expired");
  const out = await withFake(fake, () => removeBankApplication(ctxOf(scope), {}));
  assert.deepEqual(out.failed, []);
  assert.deepEqual(fake.calls.filter((c) => c.op === "endConsent").map((c) => c.sessionId), [a.sessionId]);
});

test("A DRY-RUN REMOVAL ends nothing and removes nothing, and answers what a real one would", async () => {
  const scope = await user();
  await seedApplication(scope);
  const fake = fakeAggregator({ banks: [bankOf("Alpha Bank")] });
  await connectBank(scope, fake, "Alpha Bank");
  const out = await withFake(fake, () => removeBankApplication(ctxOf(scope), {}, { dryRun: true }));
  assert.equal(out.endedSessions, 1);
  assert.equal(fake.calls.filter((c) => c.op === "endConsent").length, 0, "a dry run ended a real session");
  assert.ok(await scope.store.aggregator.application());
  assert.equal((await scope.store.aggregator.consents())[0].status, "active");
});

test("REMOVING WITH NO APPLICATION is not found; with no banks it just removes", async () => {
  const scope = await user();
  await assert.rejects(removeBankApplication(ctxOf(scope), {}), OperationNotFound);
  await seedApplication(scope);
  const fake = fakeAggregator();
  const out = await withFake(fake, () => removeBankApplication(ctxOf(scope), {}));
  assert.equal(out.endedSessions, 0);
  assert.equal(fake.calls.length, 0, "the vendor was called with nothing to end");
  assert.equal(await scope.store.aggregator.application(), undefined);
});

/* ---------------------------- permissions and secrecy ----------------------- */

test("A KEY CAN ONLY BE MADE OR REPLACED FROM A SESSION: every token is refused, whatever it holds", async () => {
  const scope = await user();
  const all = patCtx(scope, ["khipu.sources.read", "khipu.sources.write", "khipu.read"]);
  await assert.rejects(generateBankApplicationKey(all, undefined), PermissionDenied);
  await seedApplication(scope);
  await assert.rejects(rotateBankApplicationKey(all, undefined), PermissionDenied);
  assert.equal((await scope.store.aggregator.application())?.secret?.length ? true : false, true);
  /* The system actor (a script) may. */
  await rotateBankApplicationKey(systemContext(scope), undefined);
});

test("PERMISSIONS: reads need sources.read, the rest sources.write", async () => {
  const scope = await user();
  await seedApplication(scope);
  const reader = patCtx(scope, ["khipu.sources.read"]);
  const writer = patCtx(scope, ["khipu.sources.write"]);
  assert.equal((await getBankApplication(reader, undefined)).hasKey, true);
  assert.equal((await getBankApplicationPublicKey(reader, undefined)).publicKey, PAIR.publicKeyPem);
  await assert.rejects(getBankApplication(writer, undefined), PermissionDenied);
  await assert.rejects(saveBankApplicationId(reader, { appId: "x" }), PermissionDenied);
  await assert.rejects(testBankApplication(reader, {}), PermissionDenied);
  await assert.rejects(removeBankApplication(reader, {}), PermissionDenied);
  const out = await withFake(fakeAggregator(), () => testBankApplication(writer, {}));
  assert.equal(out.ok, true);
});

test("THE PRIVATE KEY IS IN NO OPERATION'S OUTPUT, ERROR OR AUDIT ROW", async () => {
  const scope = await user();
  const seen: unknown[] = [];
  const ctx = ctxOf(scope);
  seen.push(await generateBankApplicationKey(ctx, undefined));
  seen.push(await saveBankApplicationId(ctx, { appId: "11111111-2222-4333-8444-555555555555" }));
  seen.push(await getBankApplication(ctx, undefined));
  seen.push(await getBankApplicationPublicKey(ctx, undefined));
  const fake = fakeAggregator({ banks: [bankOf("Alpha Bank")] });
  seen.push(await withFake(fake, () => testBankApplication(ctx, { country: "DE" })));
  seen.push(await rotateBankApplicationKey(ctx, undefined));
  fake.failNext("checkApplication", "application");
  seen.push(await withFake(fake, () => testBankApplication(ctx, {})));
  await withFake(fake, () => connectBank(scope, fake, "Alpha Bank"));
  seen.push(await withFake(fake, () => removeBankApplication(ctx, {})));
  for (const e of [
    await generateBankApplicationKey(ctx, undefined).catch((x: Error) => x.message),
    await removeBankApplication(ctx, {}).catch((x: Error) => x.message),
  ]) seen.push(e);

  assertNoKey("an Operation", seen);
  assertNoKey("the audit log", await scope.store.audit.list(100));
  /* Nor does the plain value of the sealed envelope appear anywhere a caller can read. */
  const stored = (await scope.store.aggregator.application());
  if (stored?.secret) for (const s of strings(seen)) assert.equal(s.includes(stored.secret), false, "the sealed key leaked");
});

test("ONE READER'S APPLICATION IS INVISIBLE TO ANOTHER", async () => {
  const alice = await user();
  const bob = await user();
  await seedApplication(alice);
  assert.equal((await getBankApplication(ctxOf(bob), undefined)).state, "none");
  await assert.rejects(getBankApplicationPublicKey(ctxOf(bob), undefined), OperationNotFound);
  await assert.rejects(removeBankApplication(ctxOf(bob), {}), OperationNotFound);
  assert.ok(await alice.store.aggregator.application(), "Bob removed Alice's application");
  assert.equal((await getBankApplication(ctxOf(alice), undefined)).hasKey, true);
});

test("THE APPLICATION CAN ONLY BE REMOVED FROM A SESSION: a token holding every Permission is refused and nothing is ended (F-2f9b359863)", async () => {
  const scope = await user();
  await seedApplication(scope);
  const fake = fakeAggregator();
  const all = patCtx(scope, ["khipu.sources.read", "khipu.sources.write", "khipu.read"]);
  await assert.rejects(
    withFake(fake, () => removeBankApplication(all, { force: true })), PermissionDenied,
  );
  assert.equal(fake.calls.length, 0, "the vendor was asked to end a session for a token");
  assert.notEqual(await scope.store.aggregator.application(), undefined, "the key was destroyed for a token");
  assert.equal(removeBankApplication.sessionOnly, true);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { globalScope, scopeFor } from "@/lib/scope";
import {
  OperationRefused, PermissionDenied, sessionContext, systemContext, type Actor,
} from "@/services/operation";
import {
  createToken, hashToken, listTokenChanges, listTokens, revokeToken, TOKEN_PREFIX,
} from "@/services/tokens";
import { createAccount } from "@/services/accounts";
import { SignInAgain } from "@/services/recent-sign-in";

/* ---------------------------------------------------------------------------
   PERSONAL ACCESS TOKENS THROUGH THEIR SERVICE. What is proved here is what
   ADR-0010 promises: the secret is shown once and only its hash is kept, the
   expiry is bounded, a token cannot manage tokens, and revoking bites at once.
   Runs on both adapters.
--------------------------------------------------------------------------- */

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `pat-${scope.userId}@example.invalid` });
  return { scope, ctx: sessionContext(scope) };
}

const DAY = 86_400;
const now = () => Math.floor(Date.now() / 1000);
const forged = (kind: string) => ({ kind, permissions: ["khipu.read", "khipu.profile.write"] }) as unknown as Actor;

test("THE SECRET IS SHOWN ONCE AND ONLY ITS SHA-256 IS KEPT", async () => {
  const { scope, ctx } = await fresh();
  const out = await createToken(ctx, { signIn: { auth: "off" }, name: "agent", permissions: ["khipu.read"] });

  assert.match(out.secret, /^khipu_pat_[A-Za-z0-9_-]{43}$/, "32 random bytes, base64url");
  assert.ok(out.secret.startsWith(TOKEN_PREFIX));

  const listed = await listTokens(ctx, undefined);
  assert.equal(listed.length, 1);
  assert.ok(!JSON.stringify(listed).includes(out.secret.slice(TOKEN_PREFIX.length)), "the list never carries the secret");
  assert.ok(!JSON.stringify(listed).includes(hashToken(out.secret)), "nor its hash");
  assert.ok(out.secret.startsWith(listed[0].prefix));
  assert.ok(listed[0].prefix.length < out.secret.length / 2, "the display prefix is short");

  /* The hash is what finds it: SHA-256, computed independently of the Service. */
  const expected = createHash("sha256").update(out.secret).digest("hex");
  const found = await globalScope().shared.tokenAuth.byHash(expected);
  assert.equal(found?.id, out.id);
  assert.equal(found?.userId, scope.userId);
  assert.equal(await globalScope().shared.tokenAuth.byHash(out.secret), undefined, "the secret itself is not a key");
});

test("EXPIRY DEFAULTS TO 90 DAYS, AND CANNOT EXCEED A YEAR OR BE UNLIMITED", async () => {
  const { ctx } = await fresh();
  const t0 = now();
  const dflt = await createToken(ctx, { signIn: { auth: "off" }, name: "d", permissions: ["khipu.read"] });
  assert.ok(Math.abs(dflt.expiresAt - (t0 + 90 * DAY)) < 60);

  const year = await createToken(ctx, { signIn: { auth: "off" }, name: "y", permissions: ["khipu.read"], expiresInDays: 365 });
  assert.ok(Math.abs(year.expiresAt - (t0 + 365 * DAY)) < 60);

  for (const bad of [366, 0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER]) {
    await assert.rejects(
      createToken(ctx, { signIn: { auth: "off" }, name: "x", permissions: ["khipu.read"], expiresInDays: bad }),
      OperationRefused, `${bad} days`,
    );
  }
  assert.equal((await listTokens(ctx, undefined)).length, 2, "refused ones left nothing behind");
});

test("MINTING A TOKEN ASKS A SIGNED-IN SESSION FOR A RECENT SIGN-IN: a token outlives the session (khipu-private#327)", async () => {
  const { ctx } = await fresh();
  const before = (await listTokens(ctx)).length;
  for (const signIn of [
    { auth: "on" as const, signedInAt: now() - 3600 },
    { auth: "on" as const, signedInAt: null },
  ]) {
    await assert.rejects(createToken(ctx, { signIn, name: "x", permissions: ["khipu.read"] }), SignInAgain);
  }
  assert.equal((await listTokens(ctx)).length, before, "no token was made");
  const made = await createToken(ctx, {
    signIn: { auth: "on", signedInAt: now() }, name: "fresh", permissions: ["khipu.read"],
  });
  assert.ok(made.secret, "a sign-in a moment ago is recent enough");
});

test("A TOKEN NEEDS A NAME AND KNOWN PERMISSIONS", async () => {
  const { ctx } = await fresh();
  await assert.rejects(createToken(ctx, { signIn: { auth: "off" }, name: "  ", permissions: ["khipu.read"] }), OperationRefused);
  await assert.rejects(createToken(ctx, { signIn: { auth: "off" }, name: "n", permissions: [] }), OperationRefused);
  await assert.rejects(
    createToken(ctx, { signIn: { auth: "off" }, name: "n", permissions: ["khipu.everything.write" as never] }), OperationRefused,
  );
  const ok = await createToken(ctx, { signIn: { auth: "off" },
    name: "n", permissions: ["khipu.rules.write", "khipu.read", "khipu.rules.write"],
  });
  const [row] = await listTokens(ctx, undefined);
  assert.equal(row.id, ok.id);
  assert.deepEqual([...row.permissions].sort(), ["khipu.read", "khipu.rules.write"]);
});

test("REVOKING TAKES EFFECT AT ONCE AND THE LIST STILL SHOWS IT", async () => {
  const { scope, ctx } = await fresh();
  const a = await createToken(ctx, { signIn: { auth: "off" }, name: "a", permissions: ["khipu.read"] });
  const b = await createToken(ctx, { signIn: { auth: "off" }, name: "b", permissions: ["khipu.read"] });
  await revokeToken(ctx, { id: a.id });

  const byHash = await globalScope().shared.tokenAuth.byHash(hashToken(a.secret));
  assert.ok(byHash?.revokedAt, "the very next lookup sees it revoked");
  assert.equal((await globalScope().shared.tokenAuth.byHash(hashToken(b.secret)))?.revokedAt, null);

  const rows = await listTokens(ctx, undefined);
  assert.notEqual(rows.find((r) => r.id === a.id)?.revokedAt, null);
  assert.equal(rows.find((r) => r.id === b.id)?.revokedAt, null);

  const first = rows.find((r) => r.id === a.id)!.revokedAt;
  await revokeToken(ctx, { id: a.id });
  assert.equal((await listTokens(ctx, undefined)).find((r) => r.id === a.id)!.revokedAt, first, "the first revocation stands");

  const audit = (await scope.store.audit.list(10)).map((r) => [r.operation, r.target]);
  assert.deepEqual(audit.filter(([op]) => op === "revokeToken").map(([, t]) => t), [`token:${a.id}`]);
});

test("USE IS STAMPED, AND ONE USER CANNOT SEE OR REVOKE ANOTHER'S TOKEN", async () => {
  const alice = await fresh();
  const bob = await fresh();
  const t = await createToken(alice.ctx, { signIn: { auth: "off" }, name: "a", permissions: ["khipu.read"] });
  assert.equal((await listTokens(bob.ctx, undefined)).length, 0);
  await assert.rejects(revokeToken(bob.ctx, { id: t.id }), OperationRefused);

  assert.equal((await listTokens(alice.ctx, undefined))[0].lastUsedAt, null);
  await globalScope().shared.tokenAuth.touch(t.id, 1_800_000_000);
  assert.equal((await listTokens(alice.ctx, undefined))[0].lastUsedAt, 1_800_000_000);
});

test("TOKEN MANAGEMENT REFUSES EVERY ACTOR BUT A SESSION (AND THE APP ITSELF)", async () => {
  const { scope, ctx } = await fresh();
  const made = await createToken(ctx, { signIn: { auth: "off" }, name: "a", permissions: ["khipu.read"] });

  for (const kind of ["PAT", "AUTH0_TOKEN"]) {
    const denied = { scope, actor: forged(kind) };
    await assert.rejects(createToken(denied, { signIn: { auth: "off" }, name: "mint", permissions: ["khipu.read"] }), PermissionDenied, kind);
    await assert.rejects(listTokens(denied, undefined), PermissionDenied, kind);
    await assert.rejects(revokeToken(denied, { id: made.id }), PermissionDenied, kind);
  }
  assert.equal((await listTokens(ctx, undefined)).length, 1, "nothing was minted");
  assert.equal((await listTokens(ctx, undefined))[0].revokedAt, null, "nothing was revoked");
  assert.equal((await listTokens(systemContext(scope), undefined)).length, 1);
  for (const op of [createToken, listTokens, revokeToken]) assert.equal(op.sessionOnly, true);
});

test("CREATING A TOKEN WRITES ONE SESSION AUDIT ROW, A DRY RUN NONE, AND NEITHER HOLDS THE SECRET", async () => {
  const { scope, ctx } = await fresh();
  await createToken(ctx, { signIn: { auth: "off" }, name: "preview", permissions: ["khipu.read"] }, { dryRun: true });
  assert.equal((await listTokens(ctx, undefined)).length, 0);
  assert.equal((await scope.store.audit.list(10)).length, 0);

  const out = await createToken(ctx, { signIn: { auth: "off" }, name: "real", permissions: ["khipu.read"] });
  const rows = await scope.store.audit.list(10);
  assert.deepEqual(rows.map((r) => [r.actor, r.operation, r.target]), [["SESSION", "createToken", `token:${out.id}`]]);
  assert.ok(!JSON.stringify(rows).includes(out.secret));
});

test("EACH TOKEN'S CHANGES ARE ITS OWN AUDIT ROWS, NEWEST FIRST, AND NO OTHER TOKEN'S", async () => {
  const { scope, ctx } = await fresh();
  const a = await createToken(ctx, { signIn: { auth: "off" }, name: "a", permissions: ["khipu.read"] });
  const b = await createToken(ctx, { signIn: { auth: "off" }, name: "b", permissions: ["khipu.read"] });
  const as = (id: string): Actor => ({ kind: "PAT", id, permissions: ["khipu.accounts.write"] });
  await createAccount({ scope, actor: as(a.id) }, { name: "one", kind: "cash", currency: "EUR" });
  await createAccount({ scope, actor: as(a.id) }, { name: "two", kind: "cash", currency: "EUR" });
  await createAccount({ scope, actor: as(b.id) }, { name: "three", kind: "cash", currency: "EUR" });

  const changes = await listTokenChanges(ctx, undefined);
  assert.deepEqual(changes[a.id].map((c) => c.operation), ["createAccount", "createAccount"]);
  assert.equal(changes[b.id].length, 1);
  assert.match(changes[a.id][0].target ?? "", /^account:/);
  assert.ok(changes[a.id][0].recordedAt >= changes[a.id][1].recordedAt);
  assert.ok(!JSON.stringify(changes).includes("SESSION"), "the session's own minting is not a token's change");
});

test("TOKEN CHANGES ARE SESSION-ONLY LIKE THE REST OF THE TOKEN OPERATIONS", async () => {
  const { scope } = await fresh();
  await assert.rejects(listTokenChanges({ scope, actor: forged("PAT") }, undefined), PermissionDenied);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { createDispatcher } from "@/api/dispatch";
import { createAuthenticate, type Auth0Verifier } from "@/api/authenticate";
import { handlers } from "@/api/handlers";
import { loadSpec } from "@/api/spec";
import { globalScope, scopeFor } from "@/lib/scope";
import { sessionContext, type Permission } from "@/services/operation";
import { createToken, hashToken, TOKEN_PREFIX } from "@/services/tokens";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   `GET /token` (khipu-private#270): the calling token describes ITSELF. What is proved: a PAT
   answers with its name, Permissions and expiry; an Auth0 token with its scope
   claim and `exp` and no name; the secret, hash, prefix and every other token are
   absent; two users' tokens never see each other's; and no Permission beyond a
   valid credential is needed (the narrowest token still reads itself).
--------------------------------------------------------------------------- */

const nowS = () => Math.floor(Date.now() / 1000);

async function user() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `tok-${scope.userId}@example.invalid` });
  return scope;
}
const mint = (scope: ReturnType<typeof scopeFor>, name: string, permissions: Permission[], expiresInDays?: number) =>
  createToken(sessionContext(scope), { signIn: { auth: "off" }, name, permissions, expiresInDays });
const bearer = (s: string) => ({ authorization: `Bearer ${s}` });

type Wire = { kind: string; name?: string; permissions: string[]; expires_at: string };

test("A PAT DESCRIBES ITSELF: NAME, PERMISSIONS, EXPIRY, KIND", async () => {
  const scope = await user();
  const t = await mint(scope, "agent laptop", ["khipu.accounts.read", "khipu.rules.write"], 30);
  const r = await callApi("GET", "/api/token", { headers: bearer(t.secret) });
  assert.equal(r.status, 200);
  const body = r.body as Wire;
  assert.equal(body.kind, "PAT");
  assert.equal(body.name, "agent laptop");
  assert.deepEqual([...body.permissions].sort(), ["khipu.accounts.read", "khipu.rules.write"]);
  assert.equal(new Date(body.expires_at).getTime() / 1000, t.expiresAt);
});

test("THE NARROWEST TOKEN CAN READ ITSELF, AND THE REPLY HOLDS NO SECRET", async () => {
  const scope = await user();
  const t = await mint(scope, "narrow", ["khipu.subscriptions.read"]);
  const r = await callApi("GET", "/api/token", { headers: bearer(t.secret) });
  assert.equal(r.status, 200);
  const text = JSON.stringify(r.body);
  assert.ok(!text.includes(t.secret), "the secret is not echoed");
  assert.ok(!text.includes(t.prefix), "not even its display prefix");
  assert.deepEqual(Object.keys(r.body as object).sort(), ["expires_at", "kind", "name", "permissions"]);
});

test("TWO USERS: EACH TOKEN SEES ONLY ITSELF, EVEN WITH THE SAME NAME", async () => {
  const a = await user();
  const b = await user();
  const ta = await mint(a, "shared name", ["khipu.read"]);
  await mint(a, "alice second token", ["khipu.profile.write"]);
  const tb = await mint(b, "shared name", ["khipu.budgets.read"]);
  const ra = (await callApi("GET", "/api/token", { headers: bearer(ta.secret) })).body as Wire;
  const rb = (await callApi("GET", "/api/token", { headers: bearer(tb.secret) })).body as Wire;
  assert.deepEqual(ra.permissions, ["khipu.read"]);
  assert.deepEqual(rb.permissions, ["khipu.budgets.read"]);
});

test("A 403 NAMES THE MISSING PERMISSION IN A FIELD, NOT ONLY IN PROSE", async () => {
  const scope = await user();
  const t = await mint(scope, "subscriptions only", ["khipu.subscriptions.read"]);
  const r = await callApi("GET", "/api/accounts", { headers: bearer(t.secret) });
  assert.equal(r.status, 403);
  const p = r.body as { required_permission?: string; detail?: string };
  assert.equal(p.required_permission, "khipu.accounts.read");
  assert.ok(p.detail?.includes("khipu.accounts.read"), "detail is kept");
});

/* A RETIRED PERMISSION (#173: `khipu.goals.*` went with Goals; #177: `khipu.tax.*` with Tax). A token minted before
   the retirement still carries the string; it stays valid, and the string grants
   nothing. Written to the store directly, because `createToken` now refuses it. */
test("A TOKEN HOLDING A RETIRED PERMISSION STILL AUTHENTICATES, AND THE PERMISSION GRANTS NOTHING", async () => {
  const scope = await user();
  // The shape a minted secret has: the prefix and 32 random bytes, base64url.
  const secret = TOKEN_PREFIX + randomBytes(32).toString("base64url");
  const createdAt = nowS();
  await scope.store.tokens.create({
    name: "from before #173", permissions: ["khipu.goals.read", "khipu.tax.read", "khipu.subscriptions.read"],
    prefix: secret.slice(0, 12), tokenHash: hashToken(secret), createdAt, expiresAt: createdAt + 86_400,
  });
  assert.equal((await callApi("GET", "/api/token", { headers: bearer(secret) })).status, 200);
  assert.equal((await callApi("GET", "/api/subscriptions", { headers: bearer(secret) })).status, 200);
  assert.equal((await callApi("GET", "/api/net-worth", { headers: bearer(secret) })).status, 403);
  assert.equal((await callApi("GET", "/api/goals", { headers: bearer(secret) })).status, 404);
  assert.equal((await callApi("GET", "/api/tax/years", { headers: bearer(secret) })).status, 404);
});

/* AND THE SAME FOR `khipu.ai.*`, retired by #180 with Khipu's own model calls. The
   token here held the AI family beside a budgets read, the shape an agent was handed
   to propose a plan: it still signs in and still reads budgets, the AI Permission
   opens nothing (no budget write through it), and the AI routes are gone. */
test("A TOKEN HOLDING khipu.ai.* STILL AUTHENTICATES, AND THE RETIRED PERMISSION GRANTS NOTHING", async () => {
  const scope = await user();
  const secret = TOKEN_PREFIX + randomBytes(32).toString("base64url");
  const createdAt = nowS();
  await scope.store.tokens.create({
    name: "from before #180", permissions: ["khipu.ai.read", "khipu.ai.write", "khipu.budgets.read", "khipu.transactions.read"],
    prefix: secret.slice(0, 12), tokenHash: hashToken(secret), createdAt, expiresAt: createdAt + 86_400,
  });
  const as = { headers: bearer(secret) };
  assert.equal((await callApi("GET", "/api/token", as)).status, 200);
  assert.equal((await callApi("GET", "/api/budgets", as)).status, 200);
  const food = (await scope.store.categories.create({ name: "Food", slug: "food", bucket: "variable" })).id;
  assert.equal((await callApi("POST", "/api/budget-suggestion-acceptances", {
    ...as, json: { picks: [{ category_id: food, monthly: 5 }] },
  })).status, 403, "the retired AI Permission is a back door to budgets");
  assert.equal((await callApi("GET", "/api/ai-model-selection", as)).status, 404);
  // And no new token can be minted with it: the Permission is not offered any more.
  await assert.rejects(mint(scope, "new", ["khipu.ai.write" as Permission]));
});

test("NO CREDENTIAL IS A 401", async () => {
  assert.equal((await callApi("GET", "/api/token")).status, 401);
});

/* ------------------------------- Auth0 token ------------------------------ */

const ISSUER = "https://tenant.example.invalid/";
const AUDIENCE = "https://api.khipu.test";
const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
const verifier: Auth0Verifier = {
  issuer: ISSUER, audience: AUDIENCE,
  keys: createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" }] }),
};
const via = createDispatcher({ spec: loadSpec(), handlers, authenticate: createAuthenticate({ auth0: () => verifier }) });

test("AN AUTH0 TOKEN DESCRIBES ITSELF: SCOPE CLAIM AND EXPIRY, NO NAME", async () => {
  const sub = `auth0|${randomUUID()}`;
  await globalScope().shared.identities.create({ email: `a0-${randomUUID()}@example.invalid`, auth0Sub: sub });
  const exp = nowS() + 600;
  const jwt = await new SignJWT({ scope: "openid khipu.accounts.read khipu.rules.write", azp: "client-abc" })
    .setProtectedHeader({ alg: "RS256", kid: "k1", typ: "at+jwt" })
    .setSubject(sub).setIssuer(ISSUER).setAudience(AUDIENCE).setIssuedAt(nowS() - 10)
    .setExpirationTime(exp).sign(privateKey);
  const r = await callApi("GET", "/api/token", { headers: bearer(jwt), via: (req) => via(req) });
  assert.equal(r.status, 200);
  const body = r.body as Wire;
  assert.equal(body.kind, "AUTH0_TOKEN");
  assert.equal(body.name, undefined);
  assert.deepEqual([...body.permissions].sort(), ["khipu.accounts.read", "khipu.rules.write"]);
  assert.equal(new Date(body.expires_at).getTime() / 1000, exp);
});

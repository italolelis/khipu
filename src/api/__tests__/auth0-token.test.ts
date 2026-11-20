import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK, type CryptoKey } from "jose";
import { createDispatcher } from "@/api/dispatch";
import { createAuthenticate, type Auth0Verifier } from "@/api/authenticate";
import { auth0Config } from "@/api/auth0-token";
import { handlers } from "@/api/handlers";
import { loadSpec } from "@/api/spec";
import { globalScope, scopeFor } from "@/lib/scope";
import { createAccount } from "@/services/accounts";
import { PermissionDenied } from "@/services/operation";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   AUTH0 ACCESS TOKENS AT THE API SEAM (khipu-private#259). No network: a key pair is
   generated here and the JWKS is a local set built from its public half. What
   is proved: a token for the Khipu audience is its user with exactly its
   scopes, and every other token is the same 401. Each refusal below was
   mutation-tested by removing the check it names.
--------------------------------------------------------------------------- */

const ISSUER = "https://tenant.example.invalid/";
const AUDIENCE = "https://api.khipu.test";
const PROBLEM = "https://khipu.money/problems/unauthenticated";
const nowS = () => Math.floor(Date.now() / 1000);

type Keys = { privateKey: CryptoKey; jwk: JWK };
async function keys(kid: string): Promise<Keys> {
  const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
  return { privateKey, jwk: { ...(await exportJWK(publicKey)), kid, alg: "RS256", use: "sig" } };
}

const signing = await keys("k1");
const verifier: Auth0Verifier = {
  issuer: ISSUER,
  audience: AUDIENCE,
  keys: createLocalJWKSet({ keys: [signing.jwk] }),
};
const dispatcher = (v: Auth0Verifier | null) =>
  createDispatcher({ spec: loadSpec(), handlers, authenticate: createAuthenticate({ auth0: () => v }) });
const via = dispatcher(verifier);

type Claims = { sub: string; scope?: string; gty?: string; iss?: string; aud?: string; exp?: number | null };
async function sign(c: Claims, o: { key?: Keys; kid?: string; alg?: string } = {}) {
  const jwt = new SignJWT({
    ...(c.scope !== undefined ? { scope: c.scope } : {}),
    ...(c.gty ? { gty: c.gty } : {}),
    azp: "client-abc",
  })
    .setProtectedHeader({ alg: o.alg ?? "RS256", kid: o.kid ?? "k1", typ: "at+jwt" })
    .setSubject(c.sub)
    .setIssuer(c.iss ?? ISSUER)
    .setAudience(c.aud ?? AUDIENCE)
    .setIssuedAt(nowS() - 100);
  if (c.exp !== null) jwt.setExpirationTime(c.exp ?? nowS() + 600);
  return jwt.sign((o.key ?? signing).privateKey);
}

async function userWithSub(accounts: string[]) {
  const sub = `auth0|${randomUUID()}`;
  const identity = await globalScope().shared.identities.create({
    email: `a0-${randomUUID()}@example.invalid`, auth0Sub: sub,
  });
  const scope = scopeFor(identity.id);
  for (const name of accounts) {
    await scope.store.accounts.create({
      sourceKey: `manual-${name}-${scope.userId}`, name, institution: null, kind: "checking", currency: "EUR",
    });
  }
  return { sub, scope };
}

const get = (t: string, v: ReturnType<typeof dispatcher> = via) =>
  callApi("GET", "/api/accounts", { headers: { authorization: `Bearer ${t}` }, via: v });

function assertRefused(r: Awaited<ReturnType<typeof get>>) {
  assert.equal(r.status, 401);
  assert.equal((r.body as { type: string }).type, PROBLEM);
  assert.match(r.headers.get("www-authenticate") ?? "", /^Bearer/);
}

test("A VALID TOKEN IS ITS USER, AND ONLY THAT USER'S DATA", async () => {
  const alice = await userWithSub(["Alice main"]);
  await userWithSub(["Bob main"]);
  const r = await get(await sign({ sub: alice.sub, scope: "khipu.accounts.read" }));
  assert.equal(r.status, 200);
  assert.deepEqual((r.body as { items: { name: string }[] }).items.map((a) => a.name), ["Alice main"]);
});

test("THE SCOPE CLAIM IS THE ONLY PERMISSION SET", async () => {
  const u = await userWithSub(["A"]);
  assert.equal((await get(await sign({ sub: u.sub, scope: "openid profile khipu.goals.read" }))).status, 403);
  assert.equal((await get(await sign({ sub: u.sub, scope: "khipu.everything admin" }))).status, 403);
  assert.equal((await get(await sign({ sub: u.sub }))).status, 403);
  assert.equal((await get(await sign({ sub: u.sub, scope: "openid khipu.read" }))).status, 200);
});

test("WRONG AUDIENCE, WRONG ISSUER AND EXPIRED ARE THE SAME 401", async () => {
  const u = await userWithSub([]);
  const base = { sub: u.sub, scope: "khipu.read" };
  assertRefused(await get(await sign({ ...base, aud: "https://other.example" })));
  assertRefused(await get(await sign({ ...base, iss: "https://evil.example.invalid/" })));
  assertRefused(await get(await sign({ ...base, exp: nowS() - 60 })));
  assert.equal((await get(await sign(base))).status, 200);
});

test("A TOKEN MINTED THROUGH THE CUSTOM DOMAIN IS THE SAME TENANT'S, AND NO THIRD NAME IS (khipu-private#323)", async () => {
  const env = {
    AUTH0_DOMAIN: "tenant.example.invalid", AUTH0_CUSTOM_DOMAIN: "login.example.invalid",
    AUTH0_CLIENT_ID: "id", AUTH0_CLIENT_SECRET: "s", AUTH0_API_AUDIENCE: AUDIENCE,
  };
  const issuer = auth0Config(env)?.issuer;
  assert.deepEqual(issuer, [ISSUER, "https://login.example.invalid/"]);
  assert.deepEqual(auth0Config({ ...env, AUTH0_CUSTOM_DOMAIN: undefined })?.issuer, [ISSUER]);

  const both = dispatcher({ ...verifier, issuer: issuer! });
  const u = await userWithSub([]);
  assert.equal((await get(await sign({ sub: u.sub, scope: "khipu.read", iss: "https://login.example.invalid/" }), both)).status, 200);
  assert.equal((await get(await sign({ sub: u.sub, scope: "khipu.read" }), both)).status, 200);
  assertRefused(await get(await sign({ sub: u.sub, scope: "khipu.read", iss: "https://elsewhere.example.invalid/" }), both));
});

test("A TOKEN WITH NO EXPIRY IS REFUSED", async () => {
  const u = await userWithSub([]);
  assertRefused(await get(await sign({ sub: u.sub, scope: "khipu.read", exp: null })));
});

test("CLIENT CREDENTIALS ARE REFUSED, BY GRANT TYPE AND BY SUBJECT SHAPE", async () => {
  const u = await userWithSub([]);
  assertRefused(await get(await sign({ sub: u.sub, scope: "khipu.read", gty: "client-credentials" })));
  /* The `@clients` subject is refused on its SHAPE: here it resolves to a real user, so
     only the shape check stands between it and a 200. */
  const machine = `${randomUUID()}@clients`;
  await globalScope().shared.identities.create({ email: `m-${randomUUID()}@example.invalid`, auth0Sub: machine });
  assertRefused(await get(await sign({ sub: machine, scope: "khipu.read" })));
  assert.equal((await get(await sign({ sub: u.sub, scope: "khipu.read", gty: "authorization_code" }))).status, 200);
});

test("ONLY RS256: ANOTHER RSA ALGORITHM ON A KEY THAT PERMITS IT IS REFUSED", async () => {
  /* A JWK with no `alg` does not constrain the algorithm, so only the pin does. */
  const { publicKey, privateKey } = await generateKeyPair("RS512", { extractable: true });
  const open: Keys = { privateKey, jwk: { ...(await exportJWK(publicKey)), kid: "open", use: "sig" } };
  /* And a symmetric key in the set, which a library would happily verify HS256 with. */
  const oct = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64url");
  const v = dispatcher({
    issuer: ISSUER, audience: AUDIENCE,
    keys: createLocalJWKSet({ keys: [open.jwk, { kty: "oct", k: oct, kid: "sym", use: "sig" }] }),
  });
  const u = await userWithSub([]);
  const hs = await new SignJWT({ scope: "khipu.read" })
    .setProtectedHeader({ alg: "HS256", kid: "sym" })
    .setSubject(u.sub).setIssuer(ISSUER).setAudience(AUDIENCE).setExpirationTime(nowS() + 600)
    .sign(Buffer.from(oct, "base64url"));
  assertRefused(await get(hs, v));
  assertRefused(await get(
    await sign({ sub: u.sub, scope: "khipu.read" }, { key: open, kid: "open", alg: "RS512" }), v,
  ));
});

test("ONLY THE KNOWN PERMISSIONS IN THE SCOPE CLAIM BECOME THE ACTOR'S", async () => {
  const u = await userWithSub([]);
  const token = await sign({ sub: u.sub, scope: "openid khipu.accounts.read khipu.bogus.write khipu.accounts.read" });
  const ctx = await createAuthenticate({ auth0: () => verifier })(
    new Request("http://khipu.test/api/accounts", { headers: { authorization: `Bearer ${token}` } }),
    {} as never,
  );
  assert.equal(ctx.actor.kind, "AUTH0_TOKEN");
  assert.deepEqual(
    { ...ctx.actor, expiresAt: typeof (ctx.actor as { expiresAt?: number }).expiresAt },
    { kind: "AUTH0_TOKEN", clientId: "client-abc", permissions: ["khipu.accounts.read"], expiresAt: "number" },
  );
});

test("ONLY RS256: HS256, NONE AND A FOREIGN KEY ARE REFUSED", async () => {
  const u = await userWithSub([]);
  const secret = new TextEncoder().encode(String(signing.jwk.n));
  const hs = await new SignJWT({ scope: "khipu.read" })
    .setProtectedHeader({ alg: "HS256", kid: "k1" })
    .setSubject(u.sub).setIssuer(ISSUER).setAudience(AUDIENCE).setExpirationTime(nowS() + 600)
    .sign(secret);
  assertRefused(await get(hs));
  const none = [
    Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url"),
    Buffer.from(JSON.stringify({
      sub: u.sub, iss: ISSUER, aud: AUDIENCE, scope: "khipu.read", exp: nowS() + 600,
    })).toString("base64url"),
    "",
  ].join(".");
  assertRefused(await get(none));
  const claims = { sub: u.sub, scope: "khipu.read" };
  assertRefused(await get(await sign(claims, { key: await keys("k1") })));
  assertRefused(await get(await sign(claims, { kid: "unknown-kid" })));
});

test("A SUBJECT WITH NO USER IS REFUSED AND NO USER IS CREATED", async () => {
  const sub = `auth0|${randomUUID()}`;
  assertRefused(await get(await sign({ sub, scope: "khipu.read" })));
  assert.equal(await globalScope().shared.identities.bySub(sub), undefined);
});

test("DISABLED WITHOUT AUTH0: ANY JWT IS A 401", async () => {
  const u = await userWithSub([]);
  assertRefused(await get(await sign({ sub: u.sub, scope: "khipu.read" }), dispatcher(null)));
});

test("MALFORMED BEARERS ARE THE SAME 401", async () => {
  for (const t of ["abc", "a.b", "a.b.c", "a.b.c.d", "khipu_pat_short"]) assertRefused(await get(t));
});

test("A ROTATED KEY VERIFIES ONCE THE JWKS SERVES IT", async () => {
  const u = await userWithSub([]);
  const next = await keys("k2");
  let served: JWK[] = [signing.jwk];
  const v = dispatcher({
    issuer: ISSUER, audience: AUDIENCE, keys: (h, t) => createLocalJWKSet({ keys: served })(h, t),
  });
  const token = await sign({ sub: u.sub, scope: "khipu.read" }, { key: next, kid: "k2" });
  assertRefused(await get(token, v));
  served = [signing.jwk, next.jwk];
  assert.equal((await get(token, v)).status, 200);
});

test("A WRITE IS AUDITED AS AUTH0_TOKEN, NAMING THE CLIENT AND NOT THE SUBJECT", async () => {
  const u = await userWithSub([]);
  const authenticate = createAuthenticate({ auth0: () => verifier });
  const token = await sign({ sub: u.sub, scope: "khipu.accounts.write" });
  const ctx = await authenticate(
    new Request("http://khipu.test/api/accounts", { headers: { authorization: `Bearer ${token}` } }),
    {} as never,
  );
  assert.equal(ctx.actor.kind, "AUTH0_TOKEN");
  await createAccount(ctx, { name: "Made by token", kind: "checking", currency: "EUR" });
  const row = (await u.scope.store.audit.list(10)).find((r) => r.actor === "AUTH0_TOKEN");
  assert.ok(row, "an AUTH0_TOKEN audit row exists");
  assert.equal(row.actorId, "client-abc");
  assert.ok(!JSON.stringify(row).includes(u.sub));
  await assert.rejects(
    createAccount(
      { ...ctx, actor: { kind: "AUTH0_TOKEN", clientId: null, permissions: ["khipu.accounts.read"] } },
      { name: "x", kind: "checking", currency: "EUR" },
    ),
    PermissionDenied,
  );
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { createDispatcher, type AnyHandler } from "@/api/dispatch";
import { loadSpec, type OpenApiDocument } from "@/api/spec";
import { globalScope, scopeFor } from "@/lib/scope";
import { listTokens, createToken, hashToken, revokeToken, TOKEN_PREFIX } from "@/services/tokens";
import { createAccount } from "@/services/accounts";
import { PermissionDenied, sessionContext, type Permission } from "@/services/operation";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   AUTHENTICATION AT THE API SEAM (khipu-private#240). Every test goes through `callApi`, so
   each response is also checked against the spec. What is proved: a token is
   its owner and nobody else, every dead credential is the same 401, a cookie is
   no credential, a Permission narrows, and a token cannot reach a sessionOnly
   Operation. The mutations that matter (drop the expiry check, drop the revoked
   check, take the scope from a header) each fail a test here.
--------------------------------------------------------------------------- */

const PROBLEMS = "https://khipu.money/problems/";
const DAY = 86_400;
const now = () => Math.floor(Date.now() / 1000);

async function user(accounts: string[]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `api-${scope.userId}@example.invalid` });
  const ids: string[] = [];
  for (const name of accounts) {
    const a = await scope.store.accounts.create({
      sourceKey: `manual-${name}-${scope.userId}`, name, institution: null, kind: "checking", currency: "EUR",
    });
    ids.push(a.id);
  }
  return { scope, ids };
}

async function mint(scope: ReturnType<typeof scopeFor>, permissions: Permission[]) {
  return createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "t", permissions });
}

const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });

/** A token row inserted directly, so it can be born expired. */
async function mintRaw(scope: ReturnType<typeof scopeFor>, expiresAt: number) {
  const secret = TOKEN_PREFIX + randomUUID().replace(/-/g, "").padEnd(43, "x").slice(0, 43);
  await scope.store.tokens.create({
    name: "raw", permissions: ["khipu.read"], prefix: secret.slice(0, 14),
    tokenHash: hashToken(secret), createdAt: now() - 400 * DAY, expiresAt,
  });
  return secret;
}

function assertUnauthenticated(r: Awaited<ReturnType<typeof callApi>>) {
  assert.equal(r.status, 401);
  assert.equal(r.headers.get("content-type"), "application/problem+json");
  assert.equal((r.body as { type: string }).type, `${PROBLEMS}unauthenticated`);
  assert.match(r.headers.get("www-authenticate") ?? "", /^Bearer/);
}

test("A TOKEN READS ITS OWNER'S ACCOUNTS, IN SNAKE_CASE", async () => {
  const alice = await user(["Alice main", "Alice savings"]);
  const t = await mint(alice.scope, ["khipu.accounts.read"]);
  const r = await callApi("GET", "/api/accounts", { headers: bearer(t.secret) });
  assert.equal(r.status, 200);
  const body = r.body as { items: Record<string, unknown>[]; base_currency: string };
  assert.deepEqual(body.items.map((a) => a.name).sort(), ["Alice main", "Alice savings"]);
  assert.ok("institution_label" in body.items[0] && "transaction_count" in body.items[0]);
  assert.ok(!("institutionLabel" in body.items[0]));
});

test("khipu.read COVERS khipu.accounts.read", async () => {
  const alice = await user(["A"]);
  const t = await mint(alice.scope, ["khipu.read"]);
  assert.equal((await callApi("GET", "/api/accounts", { headers: bearer(t.secret) })).status, 200);
});

test("MISSING, MALFORMED AND UNKNOWN CREDENTIALS ARE THE SAME 401", async () => {
  const bad: Record<string, string>[] = [
    {},
    { authorization: "" },
    { authorization: "Bearer" },
    { authorization: "Bearer nonsense" },
    { authorization: "Basic khipu_pat_" + "a".repeat(43) },
    { authorization: `Bearer ${TOKEN_PREFIX}${"a".repeat(42)}` },
    { authorization: `Bearer ${TOKEN_PREFIX}${"a".repeat(44)}` },
    { authorization: `Bearer ${TOKEN_PREFIX}${"a".repeat(43)}` }, // well formed, no such token
  ];
  const details = new Set<unknown>();
  for (const headers of bad) {
    const r = await callApi("GET", "/api/accounts", { headers });
    assertUnauthenticated(r);
    details.add((r.body as { detail?: string }).detail);
  }
  assert.equal(details.size, 1, "no hint which failure it was");
});

test("AN EXPIRED TOKEN IS THE SAME 401", async () => {
  const alice = await user(["A"]);
  const secret = await mintRaw(alice.scope, now() - 10);
  const live = await mintRaw(alice.scope, now() + DAY);
  assert.equal((await callApi("GET", "/api/accounts", { headers: bearer(live) })).status, 200);
  assertUnauthenticated(await callApi("GET", "/api/accounts", { headers: bearer(secret) }));
});

test("A REVOKED TOKEN IS THE SAME 401, AT ONCE", async () => {
  const alice = await user(["A"]);
  const t = await mint(alice.scope, ["khipu.read"]);
  assert.equal((await callApi("GET", "/api/accounts", { headers: bearer(t.secret) })).status, 200);
  await revokeToken(sessionContext(alice.scope), { id: t.id });
  assertUnauthenticated(await callApi("GET", "/api/accounts", { headers: bearer(t.secret) }));
});

test("A COOKIE ALONE IS 401, AND A COOKIE NEVER REPLACES OR OVERRIDES A TOKEN", async () => {
  const alice = await user(["A"]);
  const t = await mint(alice.scope, ["khipu.read"]);
  assertUnauthenticated(await callApi("GET", "/api/accounts", {
    headers: { cookie: "appSession=whatever; session=1" },
  }));
  assertUnauthenticated(await callApi("GET", "/api/accounts", {
    headers: { cookie: "appSession=whatever", authorization: "Bearer nonsense" },
  }));
  assert.equal((await callApi("GET", "/api/accounts", {
    headers: { ...bearer(t.secret), cookie: "appSession=whatever" },
  })).status, 200);
});

test("A TOKEN WITHOUT THE PERMISSION IS 403, NAMING IT", async () => {
  const alice = await user(["A"]);
  const t = await mint(alice.scope, ["khipu.transactions.read", "khipu.accounts.write"]);
  for (const path of ["/api/accounts", `/api/accounts/${alice.ids[0]}`]) {
    const r = await callApi("GET", path, { headers: bearer(t.secret) });
    assert.equal(r.status, 403);
    assert.equal((r.body as { type: string }).type, `${PROBLEMS}forbidden`);
    assert.match((r.body as { detail: string }).detail, /khipu\.accounts\.read/);
  }
});

test("TWO USERS: A TOKEN NEVER SEES THE OTHER USER'S ACCOUNTS, BY LIST OR BY ID", async () => {
  const big = await user(["Big 1", "Big 2", "Big 3"]);
  const small = await user(["Small 1"]);
  const smallToken = await mint(small.scope, ["khipu.read"]);
  const bigToken = await mint(big.scope, ["khipu.read"]);

  const list = await callApi("GET", "/api/accounts", { headers: bearer(smallToken.secret) });
  const items = (list.body as { items: { id: string; name: string }[] }).items;
  assert.deepEqual(items.map((a) => a.name), ["Small 1"]);
  assert.ok(!JSON.stringify(list.body).includes("Big"));

  const own = await callApi("GET", `/api/accounts/${small.ids[0]}`, { headers: bearer(smallToken.secret) });
  assert.equal(own.status, 200);

  /* By id: 404, not 403 (a 403 would confirm the id exists), and the same body as an id that never did. */
  const theirs = await callApi("GET", `/api/accounts/${big.ids[0]}`, { headers: bearer(smallToken.secret) });
  const nobody = await callApi("GET", `/api/accounts/${randomUUID()}`, { headers: bearer(smallToken.secret) });
  assert.equal(theirs.status, 404);
  assert.equal(nobody.status, 404);
  assert.equal((theirs.body as { detail: string }).detail, (nobody.body as { detail: string }).detail);

  assert.equal((await callApi("GET", `/api/accounts/${big.ids[0]}`, { headers: bearer(bigToken.secret) })).status, 200);
});

test("NO HEADER, PARAMETER OR BODY SELECTS A USER", async () => {
  const big = await user(["Big 1", "Big 2"]);
  const small = await user(["Small 1"]);
  const t = await mint(small.scope, ["khipu.read"]);
  const lures = {
    ...bearer(t.secret),
    "x-user-id": big.scope.userId, "x-khipu-user": big.scope.userId, "x-forwarded-user": big.scope.userId,
    "x-on-behalf-of": big.scope.userId, "user-id": big.scope.userId, "x-user": big.scope.userId,
  };
  const r = await callApi("GET", `/api/accounts?user_id=${big.scope.userId}&userId=${big.scope.userId}`, { headers: lures });
  /* Unknown query parameters are tolerated or refused by the contract; either way the data is never Big's. */
  if (r.status === 200) {
    assert.deepEqual((r.body as { items: { name: string }[] }).items.map((a) => a.name), ["Small 1"]);
  }
  const plain = await callApi("GET", "/api/accounts", { headers: lures });
  assert.equal(plain.status, 200);
  assert.deepEqual((plain.body as { items: { name: string }[] }).items.map((a) => a.name), ["Small 1"]);
});

test("USING A TOKEN STAMPS ITS LAST USE, ONCE A MINUTE AT MOST", async () => {
  const alice = await user(["A"]);
  const t = await mint(alice.scope, ["khipu.read"]);
  const lastUsed = async () => (await listTokens(sessionContext(alice.scope), undefined))[0].lastUsedAt;
  assert.equal(await lastUsed(), null);
  await callApi("GET", "/api/accounts", { headers: bearer(t.secret) });
  const first = await lastUsed();
  assert.ok(first !== null && Math.abs(first - now()) < 5);

  /* A burst: put a sentinel where the stamp lives; a second call inside the minute must not overwrite it. */
  await globalScope().shared.tokenAuth.touch(t.id, 1_700_000_000);
  await callApi("GET", "/api/accounts", { headers: bearer(t.secret) });
  assert.equal(await lastUsed(), 1_700_000_000, "the burst did not write again");
});

test("AUDIT ROWS WRITTEN UNDER A TOKEN CARRY ITS ID, AND A READ-ONLY TOKEN CANNOT WRITE", async () => {
  const alice = await user([]);
  const t = await mint(alice.scope, ["khipu.accounts.write"]);
  const actor = { kind: "PAT" as const, id: t.id, permissions: ["khipu.accounts.write"] as Permission[] };
  await createAccount({ scope: alice.scope, actor }, { name: "by agent", kind: "checking", currency: "EUR" });
  const [row] = await alice.scope.store.audit.list(1);
  assert.deepEqual([row.actor, row.actorId, row.operation], ["PAT", t.id, "createAccount"]);

  const readOnly = { kind: "PAT" as const, id: t.id, permissions: ["khipu.read"] as Permission[] };
  await assert.rejects(
    createAccount({ scope: alice.scope, actor: readOnly }, { name: "nope", kind: "checking", currency: "EUR" }),
    PermissionDenied,
  );
});

test("A sessionOnly OPERATION REFUSES A TOKEN HOLDING EVERY PERMISSION, THROUGH THE REAL AUTHENTICATION", async () => {
  const alice = await user([]);
  const t = await mint(alice.scope, ["khipu.read", "khipu.profile.read", "khipu.profile.write"]);
  const real = loadSpec();
  const pretend: OpenApiDocument = {
    ...real,
    paths: {
      ...real.paths,
      "/tokens": {
        get: {
          operationId: "listTokens",
          security: [{ bearerAuth: ["khipu.profile.read"] }],
          responses: {
            "200": { description: "x", content: { "application/json": { schema: { type: "object" } } } },
            default: { $ref: "#/components/responses/Problem" },
          },
        },
      },
    },
  };
  const handlers: Record<string, AnyHandler> = {
    listTokens: async ({ ctx }) => ({ status: 200, body: await listTokens(ctx, undefined) }),
  };
  const via = createDispatcher({ spec: pretend, handlers });
  const r = await callApi("GET", "/api/tokens", { headers: bearer(t.secret), via, spec: pretend });
  assert.equal(r.status, 403);
  assert.match((r.body as { detail: string }).detail, /signed-in session/);
});

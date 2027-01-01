import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { appRequest, codeGrant, confirmation, outcomeOf, passed, press, tokenRequest, type Tokens } from "./app-sign-in";

/* ---------------------------------------------------------------------------
   A NATIVE APP AND A KHIPU WITH NO SIGN-IN (ADR-0045 § Single-user mode): no
   sign-in, the same one confirmation, on the names this Khipu answers to and no other.

   The shared test store holds many users, and this mode is defined by there being one, so "the
   sole user" is answered by a stub; everything after that question is real.
--------------------------------------------------------------------------- */

for (const name of Object.keys(process.env)) if (/^(AUTH0|OIDC)_/.test(name)) delete process.env[name];
const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
const real = await import("@/lib/scope");
const scope = real.scopeFor(randomUUID());
await scope.store.users.ensure({});
after(() => real.globalScope().shared.identities.remove(scope.userId));
mock.module("@/lib/scope", { [EXPORTS_KEY]: {
  ...real,
  globalScope: () => {
    const { shared } = real.globalScope();
    const identities = new Proxy(shared.identities, {
      get: (target, key) => (key === "ensureSole" ? async () => ({ id: scope.userId }) : Reflect.get(target, key)),
    });
    return { shared: new Proxy(shared, { get: (target, key) => (key === "identities" ? identities : Reflect.get(target, key)) }) };
  },
} } as unknown as Parameters<typeof mock.module>[1]);

const { proxy } = await import("@/proxy");
const { GET: authorize, POST: confirm } = await import("@/app/oauth/authorize/route");
const { POST: token } = await import("@/app/oauth/token/route");
const { callApi } = await import("@/api/__tests__/harness");

const ORIGIN = "http://localhost:3000";
const at = (origin: string, path: string) =>
  new NextRequest(`${origin}${path}`, { headers: { host: new URL(origin).host } });

test("NO SIGN-IN, ONE CONFIRMATION, and tokens the API takes", async () => {
  const app = appRequest();
  const request = at(ORIGIN, app.path);
  assert.ok(passed(await proxy(request)));
  const path = await confirmation(await authorize(request));
  assert.equal((await scope.store.appSessions.list()).length, 0, "looking at the page let nobody in");
  const pressed = press(ORIGIN, path);
  assert.ok(passed(await proxy(pressed)));
  const code = outcomeOf(await confirm(pressed), app.state).get("code")!;

  const exchange = tokenRequest(ORIGIN, codeGrant(code, app.verifier));
  assert.ok(passed(await proxy(exchange)));
  const tokens = await (await token(exchange)).json() as Tokens;
  const r = await callApi("GET", "/api/profile", { headers: { authorization: `Bearer ${tokens.access_token}` } });
  assert.equal(r.status, 200);
  assert.equal((await scope.store.appSessions.list())[0]!.signInMode, "single-user");
});

test("ANOTHER SITE CANNOT PRESS THE BUTTON: with no sign-in there is no cookie to miss either", async () => {
  const path = await confirmation(await authorize(at(ORIGIN, appRequest().path)));
  for (const origin of ["https://evil.test", "http://localhost:4000", "null", ""]) {
    const res = await confirm(press(ORIGIN, path, { origin }));
    assert.equal(res.status, 403, origin);
    assert.equal(res.headers.get("location"), null);
  }
});

test("BEHIND A PROXY THE NAME THE BROWSER USED IS THE ONE COMPARED", async () => {
  const app = appRequest();
  const path = await confirmation(await authorize(at(ORIGIN, app.path)));
  const res = await confirm(press(ORIGIN, path, { origin: "https://khipu.test", "x-forwarded-host": "khipu.test" }));
  assert.ok(outcomeOf(res, app.state).get("code"));
});

test("A DEVICE'S NAME IS TEXT ON THE PAGE, never markup", async () => {
  const path = appRequest().path.replace("device_name=Phone", `device_name=${encodeURIComponent('<img src=x onerror="a">&')}`);
  const html = await (await authorize(at(ORIGIN, path))).text();
  assert.ok(html.includes("Sign in on &lt;img src=x onerror=&quot;a&quot;&gt;&amp;?"));
  assert.ok(!html.includes("<img"));
});

test("A REBOUND NAME REACHES NEITHER ROUTE", async () => {
  const evil = "http://attacker.example:3000";
  assert.equal((await proxy(at(evil, appRequest().path))).status, 421);
  assert.equal((await proxy(tokenRequest(evil, codeGrant("x", "v".repeat(43))))).status, 421);
  assert.equal((await proxy(tokenRequest(ORIGIN, codeGrant("x", "v".repeat(43)), { origin: evil }))).status, 421);
});

test("A BANK'S ANSWER TO THE APP IS FORWARDED HERE TOO, on this Khipu's own names", async () => {
  const state = randomUUID();
  const { createHash } = await import("node:crypto");
  await scope.store.aggregator.issueConsentState(
    createHash("sha256").update(state).digest("hex"), "bunq", Math.floor(Date.now() / 1000), true);
  const path = `/banks/callback?state=${state}&code=c`;
  assert.equal(outcomeOf(await proxy(at(ORIGIN, path)), state).get("code"), "c");
  assert.equal((await proxy(at("http://attacker.example:3000", path))).status, 421);
  assert.ok(passed(await proxy(at(ORIGIN, "/banks/callback?state=nobody-issued-this&code=c"))), "the route answers the rest");
});

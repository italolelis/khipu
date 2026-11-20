import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { NextRequest } from "next/server";
import { SignJWT } from "jose";

/* ---------------------------------------------------------------------------
   ADDING A PASSKEY ASKS FOR A RECENT SIGN-IN, AT THE ONLY DOORS IT HAS (khipu-private#327).

   A passkey is enrolled through the SDK's own routes, not an Operation, so the
   Service's check cannot see it. The proxy refuses both enrolment steps when the
   sign-in is not recent, refuses the SDK's account-API proxies outright (review
   added a passkey through `/me/*` with the first version of this in place), and
   lets signing in with a passkey through: that is how someone signs in again.
   Same mock-before-import discipline as `proxy-sign-in.test.ts`.
--------------------------------------------------------------------------- */

const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
const now = () => Math.floor(Date.now() / 1000);
const idToken = async (authTime?: number) =>
  new SignJWT({ sub: "auth0|a", ...(authTime === undefined ? {} : { auth_time: authTime }) })
    .setProtectedHeader({ alg: "HS256" }).sign(new TextEncoder().encode("x".repeat(32)));

let session: unknown = null;
let middlewareRuns = 0;

mock.module("@/lib/auth0", {
  ...({ [EXPORTS_KEY]: {
    authEnabled: true,
    auth0: {
      middleware: async () => { middlewareRuns++; return new Response(null, { headers: { "x-auth0": "ran" } }); },
      getSession: async () => session,
    },
  } } as Parameters<typeof mock.module>[1]),
});

const { proxy } = await import("@/proxy");
const post = (path: string) => proxy(new NextRequest(`http://khipu.test${path}`, { method: "POST" }));
const get = (path: string) => proxy(new NextRequest(`http://khipu.test${path}`));
const ENROL = "/auth/passkey/enrollment-challenge";
const VERIFY = "/auth/passkey/enrollment-verify";
const stale = async () => ({ user: { sub: "auth0|a" }, tokenSet: { idToken: await idToken(now() - 3600) }, internal: { createdAt: now() - 3600 } });

test("A STALE SIGN-IN IS REFUSED BEFORE THE SDK IS ASKED FOR EITHER ENROLMENT STEP", async () => {
  const cases = [
    { name: "old auth_time", s: await stale() },
    { name: "no auth_time, an old session", s: { user: { sub: "auth0|a" }, tokenSet: { idToken: await idToken() }, internal: { createdAt: now() - 3600 } } },
    { name: "no proof at all", s: { user: { sub: "auth0|a" }, tokenSet: { idToken: await idToken() } } },
  ];
  for (const { name, s } of cases) {
    for (const path of [ENROL, VERIFY, `${ENROL}/`]) {
      session = s;
      middlewareRuns = 0;
      const res = await post(path);
      assert.equal(res.status, 403, `${name} at ${path}`);
      assert.equal(((await res.json()) as { error: string }).error, "reauth_required");
      assert.equal(middlewareRuns, 0, "the SDK was never asked");
    }
  }
});

test("A CODE SIGN-IN A MOMENT AGO IS RECENT, with no auth_time: the passkey offered at sign-up is not refused", async () => {
  session = { user: { sub: "email|a" }, tokenSet: { idToken: await idToken() }, internal: { createdAt: now() - 20 } };
  middlewareRuns = 0;
  await post(ENROL);
  assert.equal(middlewareRuns, 1);
});

test("THE SDK'S ACCOUNT-API PROXIES ARE CLOSED FOR EVERY METHOD: they added a passkey round the check", async () => {
  session = await stale();
  for (const path of ["/me/v1/authentication-methods", "/me/", "/me", "/my-org/members", "/my-org"]) {
    for (const send of [post, get]) {
      middlewareRuns = 0;
      const res = await send(path);
      assert.equal(res.status, 404, path);
      assert.equal(middlewareRuns, 0, `${path} reached the SDK`);
    }
  }
  /* Only those segments: a page whose name starts the same is not touched. */
  middlewareRuns = 0;
  await get("/menu");
  assert.equal(middlewareRuns, 1);
});

test("A RECENT SIGN-IN GOES THROUGH TO THE SDK", async () => {
  session = { user: { sub: "auth0|a" }, tokenSet: { idToken: await idToken(now() - 30) } };
  middlewareRuns = 0;
  const res = await post(ENROL);
  assert.equal(middlewareRuns, 1);
  assert.equal(res.headers.get("x-auth0"), "ran");
});

test("NO SESSION IS THE SDK'S OWN 401, not a request to sign in again", async () => {
  session = null;
  middlewareRuns = 0;
  await post(ENROL);
  assert.equal(middlewareRuns, 1);
});

test("SIGNING IN WITH A PASSKEY IS NEVER ASKED: it is how someone signs in again", async () => {
  session = await stale();
  for (const route of ["/auth/passkey/challenge", "/auth/passkey/get-token"]) {
    middlewareRuns = 0;
    const res = await post(route);
    assert.notEqual(res.status, 403, route);
    assert.equal(middlewareRuns, 1, route);
  }
  /* And the same path is matched exactly, not as a prefix. */
  middlewareRuns = 0;
  await post(`${ENROL}-x`);
  assert.equal(middlewareRuns, 1);
});

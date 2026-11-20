import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { NextRequest } from "next/server";

/* ---------------------------------------------------------------------------
   /login AND /signup ARE READABLE WITH NO SESSION, AND THE SDK'S ROUTES STILL
   GO THROUGH ITS MIDDLEWARE. khipu-private#306.

   The code steps post to `/auth/passwordless/start` and `/verify`, which the
   Auth0 middleware answers; exempting the pages must not exempt those. Same
   mock-before-import discipline as `proxy-privacy.test.ts`.
--------------------------------------------------------------------------- */

const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";

let middlewareRuns = 0;
let sessionLookups = 0;
const redirectsToLogin = (res: Response) =>
  res.status >= 300 && res.status < 400 && (res.headers.get("location") ?? "").startsWith("http://khipu.test/login");

mock.module("@/lib/auth0", {
  ...({ [EXPORTS_KEY]: {
    authEnabled: true,
    auth0: {
      middleware: async () => { middlewareRuns++; return new Response(null, { headers: { "x-auth0": "ran" } }); },
      getSession: async () => { sessionLookups++; return null; },
    },
  } } as Parameters<typeof mock.module>[1]),
});

const { proxy } = await import("@/proxy");
const visit = (path: string) => proxy(new NextRequest(`http://khipu.test${path}`));

test("THE CONTROL: a page with no session still redirects to sign-in", async () => {
  assert.ok(redirectsToLogin(await visit("/accounts")));
});

for (const page of ["/login", "/signup"]) {
  test(`${page} passes with no session and never asks for one`, async () => {
    sessionLookups = 0;
    const res = await visit(page);
    assert.ok(!redirectsToLogin(res), `${page} was redirected to sign-in`);
    assert.equal(sessionLookups, 0);
  });

  test(`${page} with a return path is the same page`, async () => {
    assert.ok(!redirectsToLogin(await visit(`${page}?returnTo=%2Fgoals`)));
  });

  for (const near of [`${page}/x`, `${page}s`, `${page}-help`, `/accounts${page}`]) {
    test(`${near} is NOT the sign-in page: the exemption is one literal path`, async () => {
      assert.ok(redirectsToLogin(await visit(near)), `${near} should still need a session`);
    });
  }
}

for (const route of ["/auth/passwordless/start", "/auth/passwordless/verify", "/auth/login", "/auth/callback"]) {
  test(`${route} still goes through the SDK's middleware`, async () => {
    middlewareRuns = 0;
    const res = await visit(route);
    assert.equal(middlewareRuns, 1, `${route} bypassed the Auth0 middleware`);
    assert.equal(res.headers.get("x-auth0"), "ran");
  });
}

/* ---------------------------------------------------------------------------
   ANONYMOUS VISITORS GO TO KHIPU'S /login, WITH WHERE THEY WERE GOING. khipu-private#306.
--------------------------------------------------------------------------- */

const where = (res: Response) => new URL(res.headers.get("location") ?? "", "http://khipu.test");

test("an anonymous visitor is sent to /login, not Auth0's /auth/login, carrying the path asked for", async () => {
  const to = where(await visit("/goals?view=plan"));
  assert.equal(to.pathname, "/login");
  assert.equal(to.searchParams.get("returnTo"), "/goals?view=plan");
});

test("returnTo can never leave the site: a '//host' path is dropped", async () => {
  const to = where(await visit("//evil.example/x"));
  assert.equal(to.pathname, "/login");
  assert.equal(to.searchParams.get("returnTo"), "/");
  assert.equal(to.origin, "http://khipu.test");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";

/* ---------------------------------------------------------------------------
   THE SECURITY TAB'S REDIRECT IS AN HTTP REDIRECT, NOT A LATE CLIENT ONE.

   Where Khipu holds no credentials (no sign-in configured, here: this test sets no
   Auth0 or OIDC variable) `/account/security` has nothing to draw and sends the
   reader to Profile. The page used to do it, from under `loading.tsx`, after the
   shell had been flushed: the browser got a client navigation after
   `DOMContentLoaded`, and the smoke suite intermittently saw its document replaced
   mid-question. The proxy answers with a 307 before any page byte exists.
--------------------------------------------------------------------------- */

delete process.env.AUTH0_DOMAIN;
delete process.env.OIDC_ISSUER;

const { proxy } = await import("@/proxy");
const visit = (path: string) => proxy(new NextRequest(`http://khipu.test${path}`));

test("WITHOUT A SIGN-IN, /account/security IS A 307 TO /account FROM THE PROXY", async () => {
  const res = await visit("/account/security");
  assert.equal(res.status, 307);
  assert.equal(res.headers.get("location"), "http://khipu.test/account");
});

test("ITS NEIGHBOURS ARE NOT TOUCHED: /account and /account/tokens pass through", async () => {
  for (const path of ["/account", "/account/tokens", "/account/security/x"]) {
    const res = await visit(path);
    assert.ok(res.status < 300 || res.status >= 400, `${path} was redirected`);
  }
});

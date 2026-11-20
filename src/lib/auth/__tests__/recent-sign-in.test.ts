import assert from "node:assert/strict";
import { test } from "node:test";
import { SignJWT } from "jose";
import {
  REAUTH_DONE, REAUTH_WINDOW_SECONDS, SIGN_IN_AGAIN, authTimeOf, isRecent, reauthUrl, returnNotice, signedInAtOf,
} from "@/lib/auth/recent-sign-in";
import { assertRecentSignIn, SignInAgain } from "@/services/recent-sign-in";
import { OperationRefused, PermissionDenied, type Ctx } from "@/services/operation";

/* ---------------------------------------------------------------------------
   ASK FOR A RECENT SIGN-IN BEFORE A CHANGE THAT DECIDES WHO GETS IN (khipu-private#327).

   OWASP ASVS 5.0.0 7.5.1 (L2): "full re-authentication before allowing
   modifications to sensitive account attributes". The proof is the ID token's
   `auth_time` when it has one — Auth0 sends it after any `max_age`, and every
   redirect sends one — and otherwise the session's creation, which only a code or a
   passkey on Khipu's own page can bring about. No proof at all is "not recent",
   never "recent enough".
--------------------------------------------------------------------------- */

const NOW = 1_800_000_000;
const token = async (claims: Record<string, unknown>) =>
  new SignJWT(claims).setProtectedHeader({ alg: "HS256" }).sign(new TextEncoder().encode("x".repeat(32)));

test("auth_time is read from the ID token, and its absence is null, not zero", async () => {
  assert.equal(authTimeOf(await token({ sub: "a", auth_time: NOW - 60 })), NOW - 60);
  assert.equal(authTimeOf(await token({ sub: "a" })), null);
  assert.equal(authTimeOf(await token({ sub: "a", auth_time: "yesterday" })), null);
  assert.equal(authTimeOf(undefined), null);
  assert.equal(authTimeOf("not a token"), null);
});

test("THE PROOF IS auth_time WHEN THERE IS ONE, AND THE SESSION'S OWN BIRTH OTHERWISE", async () => {
  /* auth_time wins even when the session is newer: a session minted silently from an
     old single sign-on is new, and its auth_time is what says it is not. */
  assert.equal(signedInAtOf({ tokenSet: { idToken: await token({ sub: "a", auth_time: NOW - 7200 }) }, internal: { createdAt: NOW } }), NOW - 7200);
  /* A code or passkey sign-in: no auth_time documented, and the session's creation is the proof. */
  assert.equal(signedInAtOf({ tokenSet: { idToken: await token({ sub: "a" }) }, internal: { createdAt: NOW - 30 } }), NOW - 30);
  assert.equal(signedInAtOf({ tokenSet: {}, internal: {} }), null);
  assert.equal(signedInAtOf(null), null);
});

test("recent means within the window, measured from the sign-in itself", () => {
  assert.equal(isRecent(NOW - 60, NOW), true);
  assert.equal(isRecent(NOW - REAUTH_WINDOW_SECONDS, NOW), true, "the edge is inside");
  assert.equal(isRecent(NOW - REAUTH_WINDOW_SECONDS - 1, NOW), false);
  assert.equal(isRecent(null, NOW), false, "no proof is not recent");
  assert.equal(isRecent(NOW + 600, NOW), false, "a sign-in in the future is a clock or a forgery, not a proof");
});

test("signing in again forces the sign-in screen and comes back to the account page", () => {
  const url = new URL(reauthUrl(), "http://khipu.test");
  assert.equal(url.pathname, "/auth/login");
  assert.equal(url.searchParams.get("prompt"), "login");
  assert.equal(url.searchParams.get("max_age"), "0", "max_age=0 is what makes Auth0 send auth_time, and resists a tampered prompt");
  assert.equal(url.searchParams.get("returnTo"), "/account?reauth=done");
});

test("the words say the window the code enforces, because they are made from it", () => {
  const minutes = `${REAUTH_WINDOW_SECONDS / 60} minutes`;
  assert.ok(SIGN_IN_AGAIN.includes(minutes));
  assert.ok(REAUTH_DONE.includes(minutes));
  assert.match(REAUTH_DONE, /email.*sign in.*access tokens/, "it covers every change that asks, not only sign-in methods");
});

test("the return notice is said only when the session says it is true, not when the URL does", () => {
  assert.equal(returnNotice("done", { auth: "on", signedInAt: NOW - 30 }, NOW), REAUTH_DONE);
  assert.equal(returnNotice("done", { auth: "on", signedInAt: NOW - 3600 }, NOW), null, "reloaded an hour later");
  assert.equal(returnNotice("done", { auth: "on", signedInAt: null }, NOW), null, "a crafted link");
  assert.equal(returnNotice("done", { auth: "off" }, NOW), null);
  assert.equal(returnNotice(undefined, { auth: "on", signedInAt: NOW }, NOW), null);
  assert.equal(returnNotice("yes", { auth: "on", signedInAt: NOW }, NOW), null);
});

/* ------------------------------- the Service -------------------------------- */

const ctx = (kind: "SESSION" | "SYSTEM"): Ctx => ({ actor: { kind } } as unknown as Ctx);

test("a session whose sign-in is stale is refused with SignInAgain, which is a refusal the reader can act on", () => {
  assert.throws(
    () => assertRecentSignIn(ctx("SESSION"), { auth: "on", signedInAt: NOW - REAUTH_WINDOW_SECONDS - 1 }, NOW),
    (e) => e instanceof SignInAgain && e instanceof OperationRefused && /sign in again/i.test(e.message),
  );
  assert.throws(() => assertRecentSignIn(ctx("SESSION"), { auth: "on", signedInAt: null }, NOW), SignInAgain);
});

test("a recent session passes", () => {
  assert.doesNotThrow(() => assertRecentSignIn(ctx("SESSION"), { auth: "on", signedInAt: NOW - 30 }, NOW));
});

test("an instance without sign-in has nothing to sign in again to, so nothing is asked", () => {
  /* The only way such an instance can mint a token at all (ADR-0010). */
  assert.doesNotThrow(() => assertRecentSignIn(ctx("SESSION"), { auth: "off" }, NOW));
});

test("a SYSTEM Actor is a script acting for the operator, with no sign-in to be recent", () => {
  assert.doesNotThrow(() => assertRecentSignIn(ctx("SYSTEM"), { auth: "on", signedInAt: null }, NOW));
});

test("ANY OTHER ACTOR IS REFUSED, NOT WAVED THROUGH: the check is default-deny", () => {
  for (const kind of ["PAT", "AUTH0_TOKEN"]) {
    assert.throws(() => assertRecentSignIn({ actor: { kind } } as unknown as Ctx, { auth: "off" }, NOW), PermissionDenied, kind);
  }
});

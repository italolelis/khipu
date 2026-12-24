import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

/* ---------------------------------------------------------------------------
   AN ENDED AUTH0 SESSION IS SIGNED OUT AT THE DOOR (ADR-0040).

   The SDK's cookie is the whole session; there is no server record to strike. So
   the proxy, which every page, server action and `/internal` poll passes through,
   compares the cookie's `createdAt` with the user's cutoff and sends an older one
   to `/auth/logout`, where the SDK clears it. Without this the page's own check
   (`current.ts`) would refuse it as an error rather than a sign-out, and a poll
   would answer 500 every few seconds for as long as the tab stayed open.

   The SDK is replaced, the store is the real test store. Same mock-before-import
   discipline as `proxy-sign-in.test.ts`.
--------------------------------------------------------------------------- */

const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
const now = () => Math.floor(Date.now() / 1000);

let session: unknown = null;
let middlewareStatus = 200;
mock.module("@/lib/auth0", {
  ...({ [EXPORTS_KEY]: {
    authEnabled: true,
    auth0: {
      middleware: async () => new Response(null, { status: middlewareStatus, headers: { "x-auth0": "ran" } }),
      getSession: async () => session,
    },
  } } as Parameters<typeof mock.module>[1]),
});

const { proxy } = await import("@/proxy");
const { globalScope, scopeFor } = await import("@/lib/scope");
const { shared } = globalScope();
const made: string[] = [];
after(async () => { for (const id of made) await shared.identities.remove(id); });

async function owner() {
  const sub = `auth0|${randomUUID()}`;
  const created = await shared.identities.create({ email: `${randomUUID()}@example.invalid` });
  made.push(created.id);
  await shared.identities.attach(created.id, { sub, email: null, emailVerified: true });
  return { sub, id: created.id };
}

const signedIn = (sub: string, createdAt: number) => ({ user: { sub }, internal: { createdAt } });
const get = (path: string, init?: { method?: string }) => proxy(new NextRequest(`http://khipu.test${path}`, init));
const signedOut = (res: Response) =>
  res.status >= 300 && res.status < 400 && new URL(res.headers.get("location") ?? "", "http://khipu.test").pathname === "/auth/logout";

test("A SESSION FROM BEFORE THE CUTOFF IS SENT TO SIGN OUT, on a page, a poll and a server action alike", async () => {
  const o = await owner();
  session = signedIn(o.sub, now() - 60);
  assert.equal(signedOut(await get("/transactions")), false, "the control: before anything is ended it passes");

  await scopeFor(o.id).store.users.endSessions(now());

  assert.ok(signedOut(await get("/transactions")), "a page");
  assert.ok(signedOut(await get("/internal/jobs")), "a background poll");
  assert.ok(signedOut(await get("/transactions", { method: "POST" })), "a server action");
});

test("A SESSION SIGNED IN AFTER THE CUTOFF PASSES, so the owner carries on by signing in again", async () => {
  const o = await owner();
  await scopeFor(o.id).store.users.endSessions(now() - 60);
  session = signedIn(o.sub, now());
  const res = await get("/transactions");
  assert.equal(signedOut(res), false);
  assert.equal(res.headers.get("x-auth0"), "ran");
});

test("THE SIGN-OUT ROUTE ITSELF IS NEVER SENT TO SIGN OUT: it is how the cookie gets cleared", async () => {
  const o = await owner();
  await scopeFor(o.id).store.users.endSessions(now());
  session = signedIn(o.sub, now() - 60);
  const res = await get("/auth/logout");
  assert.equal(res.headers.get("x-auth0"), "ran", "the SDK answered it");
});

/* A REMOVED SIGN-IN (ADR-0040) has a live session whose subject now belongs to nobody, so
   the proxy has no cutoff to judge it by. The page's own resolution refuses the join, and
   says so as a sign-out for the layout to act on, never as an error. */
test("A REMOVED SIGN-IN THAT SIGNS IN AGAIN REACHES THE LAYOUT AS SIGNED OUT, NOT AS AN ERROR", async () => {
  const o = await owner();
  const email = `${randomUUID()}@example.invalid`;
  const google = `google-oauth2|${randomUUID()}`;
  await shared.identities.attach(o.id, { sub: `auth0|${randomUUID()}`, email, emailVerified: true });
  await shared.identities.attach(o.id, { sub: google, email, emailVerified: true });
  assert.equal(await shared.identities.detach(o.id, google), "removed");

  session = { user: { sub: google, email, email_verified: true }, internal: { createdAt: now() } };
  const { currentScopeOrWaiting } = await import("@/lib/auth/current");
  assert.deepEqual(await currentScopeOrWaiting(), { signedOut: "removed" });
});

/* X-2189e3ed8c: A PASSKEY ENROLLED THROUGH THE SDK'S ROUTES IS IN THE AUDIT LOG, whoever drove
   them. The only writer of that row used to be a server action the account page called after
   its own enrolment, so a borrowed session posting to the routes directly left no trace, and
   any session could write a false "added" row. The proxy is where the enrolment passes. */
const VERIFY = "/auth/passkey/enrollment-verify";
const added = async (id: string) =>
  (await scopeFor(id).store.audit.list(20)).filter((r) => r.target === "account:sign-in-method-added").length;

test("A PASSKEY THE SDK ENROLS WRITES ITS AUDIT ROW SERVER-SIDE; A REFUSED ONE WRITES NOTHING", async () => {
  const o = await owner();
  session = signedIn(o.sub, now());
  middlewareStatus = 200;
  await get(VERIFY, { method: "POST" });
  assert.equal(await added(o.id), 1, "the enrolment is in the log with no page involved");

  middlewareStatus = 400;
  await get(VERIFY, { method: "POST" });
  assert.equal(await added(o.id), 1, "a failed verification records nothing");
  middlewareStatus = 200;
  await get("/auth/passkey/enrollment-challenge", { method: "POST" });
  assert.equal(await added(o.id), 1, "the challenge alone is not an enrolment");
});

/* S1 (review of the audit branch): THE ENDED-SESSION CHECK USED TO RUN ONLY OUTSIDE `/auth/`, so an
   ended cookie could still drive the SDK's own routes. The passkey enrolment pair let it through
   for a session that had signed in a moment ago (the recent-sign-in check passes), and the audit
   row was then written for the ended session. The routes an ended session MUST still reach are
   the ones that get out or start over: sign out, sign in, the callback, and the code and passkey
   sign-in steps, none of which act on the session already held. */
test("AN ENDED SESSION CANNOT REACH THE SDK'S ROUTES THAT ACT ON A SESSION, passkey enrolment among them", async () => {
  const o = await owner();
  await scopeFor(o.id).store.users.endSessions(now());
  session = signedIn(o.sub, now() - 60);
  middlewareStatus = 200;
  const before = await added(o.id);
  for (const path of [
    "/auth/passkey/enrollment-challenge", VERIFY, "/auth/mfa/associate", "/auth/mfa/authenticators", "/auth/profile",
  ]) {
    const res = await get(path, { method: "POST" });
    assert.ok(signedOut(res), `${path} must sign the ended session out`);
    assert.equal(res.headers.get("x-auth0"), null, `${path} must not reach the SDK`);
  }
  assert.equal(await added(o.id), before, "and no enrolment row is written for the ended session");
});

test("AN ENDED SESSION CAN STILL SIGN OUT AND SIGN IN AGAIN", async () => {
  const o = await owner();
  await scopeFor(o.id).store.users.endSessions(now());
  session = signedIn(o.sub, now() - 60);
  for (const [path, method] of [
    ["/auth/logout", "GET"], ["/auth/login", "GET"], ["/auth/callback", "GET"],
    ["/auth/passwordless/start", "POST"], ["/auth/passwordless/verify", "POST"],
    ["/auth/passkey/challenge", "POST"], ["/auth/passkey/get-token", "POST"], ["/auth/passkey/register", "POST"],
  ] as const) {
    const res = await get(path, { method });
    assert.equal(res.headers.get("x-auth0"), "ran", `${method} ${path} reaches the SDK`);
  }
});

test("A LIVE SESSION STILL ENROLS A PASSKEY (the control for the two above)", async () => {
  const o = await owner();
  await scopeFor(o.id).store.users.endSessions(now() - 60);
  session = signedIn(o.sub, now());
  const res = await get("/auth/passkey/enrollment-challenge", { method: "POST" });
  assert.equal(res.headers.get("x-auth0"), "ran");
});

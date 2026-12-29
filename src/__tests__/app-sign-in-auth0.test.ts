import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { appRequest, codeGrant, confirmation, outcomeOf, passed, press, tokenRequest, type Tokens } from "./app-sign-in";

/* A native app signing in where Auth0 is the provider (ADR-0045). The SDK is replaced, as in
   `proxy-ending-access.test.ts`; the store, the proxy and the routes are real. */

const ORIGIN = "http://khipu.test";
Object.assign(process.env, { AUTH0_DOMAIN: "tenant.example", AUTH0_CLIENT_ID: "id", AUTH0_CLIENT_SECRET: "secret" });
const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
type Session = { user: { sub: string; email: string; email_verified: boolean }; internal: { createdAt: number } };
let session: Session | null = null;
mock.module("@/lib/auth0", { [EXPORTS_KEY]: {
  authEnabled: true,
  auth0: {
    middleware: async () => new Response(null, { headers: { "x-middleware-next": "1" } }),
    getSession: async () => session,
  },
} } as unknown as Parameters<typeof mock.module>[1]);

const { proxy } = await import("@/proxy");
const { GET: authorize, POST: confirm } = await import("@/app/oauth/authorize/route");
const { POST: token } = await import("@/app/oauth/token/route");
const { globalScope, scopeFor } = await import("@/lib/scope");
const { callApi } = await import("@/api/__tests__/harness");
const { shared } = globalScope();
const made: string[] = [];
after(async () => { for (const id of made) await shared.identities.remove(id); });

const now = () => Math.floor(Date.now() / 1000);
async function signedIn(secondsAgo: number) {
  const sub = `auth0|${randomUUID()}`;
  const email = `${randomUUID()}@example.invalid`;
  const { id } = await shared.identities.create({ email });
  made.push(id);
  await shared.identities.attach(id, { sub, email, emailVerified: true });
  session = { user: { sub, email, email_verified: true }, internal: { createdAt: now() - secondsAgo } };
  return id;
}
async function visit(path: string) {
  const request = new NextRequest(`${ORIGIN}${path}`);
  const res = await proxy(request);
  return passed(res) ? authorize(request) : res;
}

test("a visitor with no session meets Khipu's sign-in page, which brings the app's request back whole", async () => {
  session = null;
  const app = appRequest();
  const url = new URL((await visit(app.path)).headers.get("location")!);
  assert.equal(url.pathname, "/login");
  assert.equal(url.searchParams.get("returnTo"), app.path);
});

test("A RECENT SESSION GETS A CODE, and the App Session is as old as that session", async () => {
  const id = await signedIn(300);
  const app = appRequest();
  const code = outcomeOf(await confirm(press(ORIGIN, await confirmation(await visit(app.path)))), app.state).get("code")!;
  session = null; // the app's own request carries no cookie
  const request = tokenRequest(ORIGIN, codeGrant(code, app.verifier));
  assert.ok(passed(await proxy(request)));
  const tokens = await (await token(request)).json() as Tokens;
  const r = await callApi("GET", "/api/token", { headers: { authorization: `Bearer ${tokens.access_token}` } });
  assert.equal((r.body as { name: string }).name, "Phone");

  const [row] = await scopeFor(id).store.appSessions.list();
  assert.equal(row!.signInMode, "auth0");
  assert.ok(Math.abs(row!.signedInAt - (now() - 300)) <= 2, "it copied the session's age, not the time of the exchange");
});

test("A PAGE LEFT OPEN UNTIL THE SIGN-IN IS OLD asks for it again, and gives no code", async () => {
  await signedIn(300);
  const path = await confirmation(await visit(appRequest().path));
  session!.internal.createdAt -= 3600;
  const again = new URL((await confirm(press(ORIGIN, path))).headers.get("location")!, ORIGIN);
  assert.equal(again.pathname, "/auth/login");
  assert.equal(again.searchParams.get("prompt"), "login");
});

test("A STALE ONE IS SENT TO SIGN IN AGAIN, forced, and only once", async () => {
  await signedIn(3600);
  const app = appRequest();
  const again = new URL((await visit(app.path)).headers.get("location")!, ORIGIN);
  assert.equal(again.pathname, "/auth/login");
  assert.equal(again.searchParams.get("prompt"), "login");
  assert.equal(again.searchParams.get("max_age"), "0");
  const back = await visit(again.searchParams.get("returnTo")!);
  assert.equal(outcomeOf(back, app.state).get("error"), "access_denied");
});

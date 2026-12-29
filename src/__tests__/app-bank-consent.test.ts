import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
/* Aliased: oxlint's rules-of-hooks reads any call named `use*` as a React hook. */
import { useAggregator as installAggregator } from "@/lib/aggregators/registry";
import { fakeAggregator } from "@/lib/aggregators/__tests__/fake-aggregator";
import { CALLBACK, outcomeOf, passed } from "./app-sign-in";

/* ---------------------------------------------------------------------------
   THE BANK SENDS A READER BACK WHO STARTED FROM THE APP (#192, ADR-0045 § Bank Consent).
   The browser it opens on a phone may hold no Khipu session, or somebody else's. The SDK is
   replaced, as in `proxy-ending-access.test.ts`; the proxy, the route and the store are real.
--------------------------------------------------------------------------- */

const ORIGIN = "https://khipu.test";
Object.assign(process.env, {
  AUTH0_DOMAIN: "tenant.example", AUTH0_CLIENT_ID: "id", AUTH0_CLIENT_SECRET: "secret", APP_BASE_URL: ORIGIN,
});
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
const { GET: callback } = await import("@/app/banks/callback/route");
const { globalScope, scopeFor } = await import("@/lib/scope");
const { startBankConsent } = await import("@/services/bank-connections");
const { sessionContext } = await import("@/services/operation");
const { shared } = globalScope();
const made: string[] = [];
after(async () => { for (const id of made) await shared.identities.remove(id); });

const fake = fakeAggregator({ banks: [{ name: "Example Bank", country: "DE", accounts: [] }] });
installAggregator(() => fake);
const bank = { name: "Example Bank", country: "DE" };

async function reader() {
  const sub = `auth0|${randomUUID()}`;
  const email = `${randomUUID()}@example.invalid`;
  const { id } = await shared.identities.create({ email });
  made.push(id);
  await shared.identities.attach(id, { sub, email, emailVerified: true });
  const scope = scopeFor(id);
  await scope.store.aggregator.saveApplication({ secret: "sealed", appId: "app-1", keyAlgorithm: "RS256", status: "connected" });
  const signedIn: Session = {
    user: { sub, email, email_verified: true }, internal: { createdAt: Math.floor(Date.now() / 1000) },
  };
  return { scope, signedIn };
}
type Scope = Awaited<ReturnType<typeof reader>>["scope"];

const stateOf = (url: string | null) => new URL(url!).searchParams.get("state")!;
const fromApp = async (scope: Scope) =>
  stateOf((await startBankConsent({ scope, actor: { kind: "APP_SESSION", id: "phone" } }, { bank })).url);
const fromWeb = async (scope: Scope) => stateOf((await startBankConsent(sessionContext(scope), { bank })).url);

async function land(params: Record<string, string>): Promise<Response> {
  const request = new NextRequest(`${ORIGIN}/banks/callback?${new URLSearchParams(params)}`);
  const res = await proxy(request);
  return passed(res) ? callback(request) : res;
}
const pathOf = (res: Response) => new URL(res.headers.get("location")!, ORIGIN);

test("AN APP'S STATE GOES BACK TO THE APP WHOEVER THE BROWSER IS SIGNED IN AS, unspent and the bank unasked", async () => {
  const owner = await reader(); const other = await reader();
  const state = await fromApp(owner.scope);
  const asked = fake.calls.length;
  for (const browser of [null, other.signedIn, owner.signedIn]) {
    session = browser;
    const sent = outcomeOf(await land({ state, code: "the-code" }), state);
    assert.deepEqual([...sent].sort(), [["code", "the-code"], ["state", state]]);
  }
  assert.equal(fake.calls.length, asked);
  const { createHash } = await import("node:crypto");
  const spent = await owner.scope.store.aggregator.consumeConsentState(
    createHash("sha256").update(state).digest("hex"), Math.floor(Date.now() / 1000));
  assert.ok(spent, "forwarding left the state for the app to spend");
});

test("A DECLINE REACHES THE APP AS A CODE: no sentence from the bank or a crafted link rides along", async () => {
  session = null;
  const { scope } = await reader();
  const state = await fromApp(scope);
  const words = "Your session expired: sign in at evil.example";
  const declined = outcomeOf(await land({ state, error: "access_denied", error_description: words, message: words }), state);
  assert.deepEqual([...declined].sort(), [["error", "access_denied"], ["state", state]]);
  const crafted = outcomeOf(await land({ state, error: words }), state);
  assert.equal(crafted.get("error"), "server_error", "an error that is not a code is still an error");
});

test("ANY OTHER STATE MEETS WHAT IT MET BEFORE: sign-in with no session, and the same whether it is known or not", async () => {
  session = null;
  const { scope, signedIn } = await reader();
  const web = await fromWeb(scope);
  for (const params of [{ state: web, code: "c" }, { state: "nobody-issued-this", code: "c" }, { code: "c" }]) {
    const to = pathOf(await land(params as Record<string, string>));
    assert.equal(to.origin + to.pathname, `${ORIGIN}/login`);
    assert.equal(to.searchParams.get("returnTo"), `/banks/callback?${new URLSearchParams(params as Record<string, string>)}`);
  }

  session = signedIn;
  const home = pathOf(await land({ state: web, code: fake.codeFor(web) }));
  assert.equal(home.origin + home.pathname, `${ORIGIN}/sources/connections`);
  assert.equal(home.searchParams.get("reason"), "no-accounts");
  assert.notEqual(home.origin + home.pathname, CALLBACK);
});

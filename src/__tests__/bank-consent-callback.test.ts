import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { scopeFor, type Scope } from "@/lib/scope";
/* Aliased: oxlint's rules-of-hooks reads any call named `use*` as a React hook. */
import { useAggregator as installAggregator } from "@/lib/aggregators/registry";
import { fakeAggregator } from "@/lib/aggregators/__tests__/fake-aggregator";
import { CONSENT_CALLBACK_PATH } from "@/lib/aggregators/redirect";

/* ---------------------------------------------------------------------------
   THE CONSENT CALLBACK, AS THE BANK REACHES IT (spec #73 § Testing Decisions:
   "one test that a bad, reused or expired state is refused"). A thin driving
   adapter: the session is the one stub, the Aggregator is the in-process fake,
   and what is asserted is where the reader is sent and what the store holds.
--------------------------------------------------------------------------- */

const BASE = "https://khipu.example.invalid";
process.env.APP_BASE_URL = BASE;

const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
const asExports = (exports: object) => ({ [EXPORTS_KEY]: exports } as unknown as Parameters<typeof mock.module>[1]);

let scope: Scope;
mock.module("@/lib/auth/current", asExports({ currentScope: async () => scope }));

const { GET } = await import("@/app/banks/callback/route");
const { startBankConsent } = await import("@/services/bank-connections");
const { sessionContext } = await import("@/services/operation");

const fake = fakeAggregator({
  banks: [{ name: "Example Bank", country: "DE", accounts: [{ iban: "DE00000000000000000001", balance: 1, rows: [] }] }],
});
installAggregator(() => fake);

async function user(): Promise<Scope> {
  const s = scopeFor(randomUUID());
  await s.store.users.ensure({ email: `cb-${s.userId}@example.invalid` });
  await s.store.aggregator.saveApplication({ secret: "sealed", appId: "app-1", keyAlgorithm: "RS256", status: "connected" });
  return s;
}

const call = (params: Record<string, string>) => {
  const url = new URL(CONSENT_CALLBACK_PATH, BASE);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return GET(new NextRequest(url, { headers: { "user-agent": "test-browser", "x-forwarded-for": "192.0.2.7" } }));
};

function landing(res: Response): URL {
  assert.ok(res.status >= 300 && res.status < 400, `a redirect, not ${res.status}`);
  const to = new URL(res.headers.get("location")!);
  assert.equal(to.origin + to.pathname, `${BASE}/sources/connections`, "always back to Sources' Connections tab");
  return to;
}

async function started(): Promise<string> {
  const out = await startBankConsent(sessionContext(scope), { bank: { name: "Example Bank", country: "DE" } });
  return new URL(out.url!).searchParams.get("state")!;
}

test("THE CALLBACK LIVES AT THE PATH THE REDIRECT URL NAMES", async () => {
  const { existsSync } = await import("node:fs");
  assert.ok(existsSync(`src/app${CONSENT_CALLBACK_PATH}/route.ts`));
});

test("A GOOD STATE CONNECTS THE BANK AND SENDS THE READER BACK TO CONNECTIONS", async () => {
  scope = await user();
  const state = await started();
  const to = landing(await call({ state, code: fake.codeFor(state) }));
  assert.equal(to.searchParams.get("bank"), "connected");
  assert.equal(to.searchParams.get("reason"), "connected");
  assert.equal(to.searchParams.has("message"), false, "the redirect carries a code, never a sentence");
  const sourceId = to.searchParams.get("source")!;
  assert.ok(await scope.store.aggregator.consent(sourceId));
  /* The first pull is the reader's own: their headers went with it. */
  const fetches = fake.calls.filter((c) => c.op === "fetch");
  for (let i = 0; i < 200 && !fetches.length; i++) {
    await new Promise((r) => setTimeout(r, 10));
    fetches.push(...fake.calls.filter((c) => c.op === "fetch"));
  }
  assert.equal(fetches[0]?.psu?.["Psu-Ip-Address"], "192.0.2.7");
});

test("A BAD, REUSED OR EXPIRED STATE IS REFUSED, AND NOTHING IS STORED", async () => {
  scope = await user();

  const bad = landing(await call({ state: "not-a-state-anyone-issued", code: "c" }));
  assert.equal(bad.searchParams.get("bank"), "refused");
  assert.equal(bad.searchParams.get("reason"), "state-invalid");

  const missing = landing(await call({ code: "c" }));
  assert.equal(missing.searchParams.get("bank"), "refused");

  const state = await started();
  assert.equal(landing(await call({ state, code: fake.codeFor(state) })).searchParams.get("bank"), "connected");
  const reused = landing(await call({ state, code: fake.codeFor(state) }));
  assert.equal(reused.searchParams.get("bank"), "refused", "a replayed state is refused");

  const old = "a-state-issued-long-ago";
  await scope.store.aggregator.issueConsentState(
    createHash("sha256").update(old).digest("hex"), "enablebanking:DE:other-bank-00000000",
    Math.floor(Date.now() / 1000) - 31 * 60,
  );
  const expired = landing(await call({ state: old, code: "c" }));
  assert.equal(expired.searchParams.get("bank"), "refused", "an expired state is refused");
  assert.equal(await scope.store.connections.find("enablebanking:DE:other-bank-00000000", "aggregator"), undefined);
});

test("DECLINING AT THE BANK RETURNS TO CONNECTIONS SAYING SO", async () => {
  scope = await user();
  const state = await started();
  const to = landing(await call({ state, error: "access_denied", error_description: "User cancelled" }));
  assert.equal(to.searchParams.get("bank"), "refused");
  assert.equal(to.searchParams.get("reason"), "consent-refused");
  /* The bank's own words (`error_description`) are not carried to Connections either. */
  assert.doesNotMatch(to.toString(), /cancelled/i);
});

test("WHAT THE BANK OR A CRAFTED LINK SAYS IS NEVER PUT ON THE REDIRECT, IN ANY FORM", async () => {
  scope = await user();
  const payload = "Your session expired: sign in again at evil.example";
  const state = await started();
  const declined = landing(await call({ state, error: payload, error_description: payload, message: payload, reason: payload }));
  assert.doesNotMatch(declined.toString(), /evil|expired|sign/i);
  assert.deepEqual([...declined.searchParams.keys()].sort(), ["bank", "reason"]);
  /* A state nobody issued, with the same text in every parameter the callback reads. */
  const bad = landing(await call({ state: payload, code: payload, error_description: payload, message: payload }));
  assert.doesNotMatch(bad.toString(), /evil|expired|sign/i);
  assert.equal(bad.searchParams.get("reason"), "state-invalid");
});

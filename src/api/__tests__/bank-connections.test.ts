import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
/* Aliased: oxlint's rules-of-hooks reads any call named `use*` as a React hook. */
import { useAggregator as installAggregator } from "@/lib/aggregators/registry";
import { fakeAggregator } from "@/lib/aggregators/__tests__/fake-aggregator";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import { completeBankConsent, startBankConsent } from "@/services/bank-connections";
import { createDispatcher } from "@/api/dispatch";
import { handlers as apiHandlers } from "@/api/handlers";
import { loadSpec } from "@/api/spec";
import { callApi } from "./harness";
import { phone } from "./phone";

/* ---------------------------------------------------------------------------
   BANKS CONNECTED THROUGH THE AGGREGATOR, OVER HTTP (#82), through `callApi` so
   every response is checked against the spec. The vendor is the in-process fake:
   NO TEST HERE REACHES THE NETWORK.

   Pinned: the bank list, a bank's row with its renew-by date and what it sends,
   a permission given from the app (#192: ADR-0045), `EXPIRED` on the wire, that a sync started here carries the
   request's `Psu-*` headers (#193: the reader is present), disconnecting, and that one reader's
   token sees none of another's banks.
--------------------------------------------------------------------------- */

process.env.APP_BASE_URL = "https://khipu.example.invalid";

const fake = fakeAggregator({
  banks: [{
    name: "Example Bank", country: "DE",
    accounts: [{ iban: "DE00000000000000000001", name: "Current", balance: null, thin: true, rows: [{ date: "2026-11-02", amount: -5, ref: "a" }] }],
  }],
});
installAggregator(() => fake);

async function owner(permissions: Permission[] = ["khipu.sources.read", "khipu.sources.write"]) {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `bank-conn-${scope.userId}@example.invalid` });
  await scope.store.aggregator.saveApplication({ secret: "sealed", appId: "app-1", keyAlgorithm: "RS256", status: "connected" });
  const t = await createToken(sessionContext(scope), { signIn: { auth: "off" }, name: "agent", permissions });
  return { scope, headers: { authorization: `Bearer ${t.secret}` } };
}

async function settle(scope: ReturnType<typeof scopeFor>, id: string) {
  for (let i = 0; i < 400; i++) {
    const j = await scope.store.jobs.find(Number(id));
    if (j && j.status !== "running") return j;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("the job never finished");
}

/** Connected from Settings, as the owner's session does it. */
async function connected(scope: ReturnType<typeof scopeFor>): Promise<string> {
  const ctx = sessionContext(scope);
  const started = await startBankConsent(ctx, { bank: { name: "Example Bank", country: "DE" } });
  const state = new URL(started.url!).searchParams.get("state")!;
  const out = await completeBankConsent(ctx, { state, code: fake.codeFor(state) });
  if (out.job) await settle(scope, out.job.id);
  return out.sourceId;
}

type Row = Record<string, unknown> & { sends: Record<string, unknown> | null };

test("THE BANK LIST, FOR A COUNTRY", async () => {
  const { headers } = await owner();
  const r = await callApi("GET", "/api/banks?country=DE", { headers });
  assert.equal(r.status, 200);
  const body = r.body as { country: string; items: Array<{ name: string; source_id: string; max_consent_days: number }> };
  assert.equal(body.country, "DE");
  assert.deepEqual(body.items.map((b) => [b.name, b.max_consent_days]), [["Example Bank", 180]]);
  assert.match(body.items[0]!.source_id, /^enablebanking:DE:example-bank-/);
});

test("A BANK'S ROW: RENEW-BY, WHAT IT SENDS, AND HOW TO CONNECT", async () => {
  const { scope, headers } = await owner();
  const sourceId = await connected(scope);
  const r = await callApi("GET", "/api/bank-connections", { headers });
  assert.equal(r.status, 200);
  const body = r.body as { connect: { available: boolean; redirect_url: string }; items: Row[] };
  assert.deepEqual([body.connect.available, body.connect.redirect_url], [true, "https://khipu.example.invalid/banks/callback"]);
  const [row] = body.items;
  assert.equal(row?.source_id, sourceId);
  assert.equal(row?.bank_name, "Example Bank");
  assert.equal(row?.state, "CONNECTED");
  assert.equal(row?.consent_status, "ACTIVE");
  assert.ok(row?.renew_by);
  const sends = row?.sends;
  assert.ok(sends, "what the bank sends, after the first fetch");
  assert.deepEqual((sends.gaps as Array<{ field: string }>).map((g) => g.field), ["DESCRIPTION", "COUNTERPARTY_NAME", "COUNTERPARTY_IBAN"]);
  assert.deepEqual((sends.withheld as Array<{ account: string }>).map((w) => w.account), ["Current"]);
});

test("A SYNC STARTED THROUGH THE API COUNTS AS THE READER BEING PRESENT", async () => {
  const { scope, headers } = await owner();
  const sourceId = await connected(scope);
  const from = (ip: string) => ({ ...headers, "x-forwarded-for": `${ip}, 10.0.0.1`, "user-agent": "Khipu iOS" });
  const psu = { "Psu-Ip-Address": "192.0.2.7", "Psu-User-Agent": "Khipu iOS" };
  for (const json of [{ source_id: sourceId }, { all: true }]) {
    const before = fake.calls.filter((c) => c.op === "fetch").length;
    const sync = await callApi("POST", "/api/syncs", { headers: from("192.0.2.7"), json });
    assert.equal(sync.status, 202);
    await settle(scope, (sync.body as { items: Array<{ id: string }> }).items[0]!.id);
    const fetches = fake.calls.filter((c) => c.op === "fetch");
    assert.equal(fetches.length, before + 1);
    assert.deepEqual(fetches.at(-1)?.psu, psu);
  }
});

test("A RETRY FROM ANOTHER NETWORK UNDER THE SAME IDEMPOTENCY-KEY IS A REPLAY", async () => {
  const { scope, headers } = await owner();
  const sourceId = await connected(scope);
  const send = (ip: string) => callApi("POST", "/api/syncs", {
    headers: { ...headers, "x-forwarded-for": ip, "idempotency-key": "retry-1" }, json: { source_id: sourceId },
  });
  const first = await send("192.0.2.7");
  const id = (first.body as { items: Array<{ id: string }> }).items[0]!.id;
  await settle(scope, id);
  const again = await send("198.51.100.4");
  assert.equal(again.status, 202);
  assert.equal((again.body as { items: Array<{ id: string }> }).items[0]!.id, id);
});

test("AN ENDED PERMISSION IS EXPIRED ON THE WIRE", async () => {
  const { scope, headers } = await owner();
  const sourceId = await connected(scope);
  const sync = await callApi("POST", "/api/syncs", { headers, json: { source_id: sourceId } });
  assert.equal(sync.status, 202);
  await settle(scope, (sync.body as { items: Array<{ id: string }> }).items[0]!.id);
  fake.revoke((await scope.store.aggregator.consent(sourceId))!.sessionId);
  const again = await callApi("POST", "/api/syncs", { headers, json: { source_id: sourceId } });
  await settle(scope, (again.body as { items: Array<{ id: string }> }).items[0]!.id);
  const row = ((await callApi("GET", "/api/bank-connections", { headers })).body as { items: Row[] }).items[0];
  assert.deepEqual([row?.state, row?.consent_status], ["EXPIRED", "REVOKED"]);
});

test("DISCONNECTING ENDS THE SESSION; A SECOND TIME IS 404; A READ-ONLY TOKEN CANNOT", async () => {
  const { scope, headers } = await owner();
  const sourceId = await connected(scope);
  const reader = await owner(["khipu.sources.read"]);
  const path = `/api/bank-connections/${encodeURIComponent(sourceId)}`;
  assert.equal((await callApi("DELETE", path, { headers: reader.headers })).status, 403);

  const dry = await callApi("DELETE", `${path}?dry_run=true`, { headers });
  assert.equal(dry.status, 200);
  assert.ok(await scope.store.connections.find(sourceId, "aggregator"), "a dry run removes nothing");

  const gone = await callApi("DELETE", path, { headers });
  assert.equal(gone.status, 200);
  assert.equal((gone.body as { deleted: { effects: { sessions_ended: number } } }).deleted.effects.sessions_ended, 1);
  assert.equal((await callApi("DELETE", path, { headers })).status, 404);
});

test("ONE READER'S TOKEN SEES NONE OF ANOTHER'S BANKS", async () => {
  const a = await owner();
  await connected(a.scope);
  const b = await owner();
  const r = await callApi("GET", "/api/bank-connections", { headers: b.headers });
  assert.deepEqual((r.body as { items: unknown[] }).items, []);
});

/* --- #192: a permission given from the native app --- */

const EXAMPLE = { bank_name: "Example Bank", country: "DE" };
type Started = { authorization_url: string | null; source_id: string; valid_until: string; expires_at: string; dry_run?: boolean };
type Completed = { source_id: string; bank_name: string; outcome: string; note: string; job?: { id: string } };
type Problem = { type: string; detail: string; required_permission?: string };
const STATE_INVALID = "https://khipu.money/problems/bank-consent-state-invalid";

const start = (headers: Record<string, string>, json: object = EXAMPLE, query = "") =>
  callApi("POST", `/api/bank-consents${query}`, { headers, json });
const complete = (headers: Record<string, string>, json: object) =>
  callApi("POST", "/api/bank-consents/completions", { headers, json });

async function stateFrom(headers: Record<string, string>): Promise<string> {
  const r = await start(headers);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return new URL((r.body as Started).authorization_url!).searchParams.get("state")!;
}
/** The problem a dead state gets: one type, whatever killed it. */
async function assertStateRefused(r: { status: number; body: unknown }) {
  assert.deepEqual([r.status, (r.body as Problem).type], [422, STATE_INVALID]);
}

test("AN APP CONNECTS A BANK: the reader is present, the whole history is pulled, and the device is audited", async () => {
  const { scope } = await owner();
  const app = await phone(scope);
  const state = await stateFrom(app.headers);
  const before = fake.calls.filter((c) => c.op === "fetch").length;

  const r = await complete(
    { ...app.headers, "x-forwarded-for": "192.0.2.7", "user-agent": "Khipu iOS" }, { state, code: fake.codeFor(state) },
  );
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const body = r.body as Completed;
  assert.deepEqual([body.bank_name, body.outcome], ["Example Bank", "CONNECTED"]);
  await settle(scope, body.job!.id);

  const fetches = fake.calls.filter((c) => c.op === "fetch").slice(before);
  assert.equal(fetches.length, 1);
  assert.equal(fetches[0]!.since, undefined, "the whole history, not a window");
  assert.deepEqual(fetches[0]!.psu, { "Psu-Ip-Address": "192.0.2.7", "Psu-User-Agent": "Khipu iOS" });
  const audited = (await scope.store.audit.list(20)).filter((a) => a.actor === "APP_SESSION");
  assert.ok(audited.some((a) => a.operation === "recordBankConsent" && a.actorId === app.id));
});

test("AN APP RENEWS A BANK FROM ITS ROW, on the same Connection and the same accounts", async () => {
  const { scope } = await owner();
  const sourceId = await connected(scope);
  const app = await phone(scope);
  const accounts = (await scope.store.accounts.list()).length;
  const old = (await scope.store.aggregator.consent(sourceId))!.sessionId;

  const [row] = ((await callApi("GET", "/api/bank-connections", { headers: app.headers })).body as { items: Row[] }).items;
  const renewal = await start(app.headers, { bank_name: row!.bank_name, country: row!.country });
  assert.equal((renewal.body as Started).source_id, sourceId);
  const state = new URL((renewal.body as Started).authorization_url!).searchParams.get("state")!;
  const done = (await complete(app.headers, { state, code: fake.codeFor(state) })).body as Completed;
  await settle(scope, done.job!.id);

  assert.equal(done.source_id, sourceId);
  assert.notEqual((await scope.store.aggregator.consent(sourceId))!.sessionId, old);
  assert.equal((await scope.store.accounts.list()).length, accounts, "renewing makes no account");
});

test("A STATE IS ONE READER'S AND WORKS ONCE: another's, a reused and an expired one are one refusal", async () => {
  const a = await owner(); const b = await owner();
  const mine = await phone(a.scope); const theirs = await phone(b.scope);
  const state = await stateFrom(mine.headers);
  const answer = { state, code: fake.codeFor(state) };

  await assertStateRefused(await complete(theirs.headers, answer));
  assert.equal((await b.scope.store.connections.listAll()).length, 0);
  const first = await complete(mine.headers, answer);
  assert.equal(first.status, 200, "another reader's attempt did not spend it");
  await settle(a.scope, (first.body as Completed).job!.id);
  await assertStateRefused(await complete(mine.headers, answer));

  const old = "a-state-issued-long-ago";
  await a.scope.store.aggregator.issueConsentState(
    createHash("sha256").update(old).digest("hex"), "bunq", Math.floor(Date.now() / 1000) - 31 * 60, true,
  );
  await assertStateRefused(await complete(mine.headers, { state: old, code: "c" }));
});

test("DECLINING AT THE BANK IS A REFUSAL OF ANOTHER KIND, and it spends the state", async () => {
  const { scope } = await owner();
  const app = await phone(scope);
  const state = await stateFrom(app.headers);
  const r = await complete(app.headers, { state, error: "access_denied" });
  assert.deepEqual([r.status, (r.body as Problem).type], [422, "https://khipu.money/problems/refused"]);
  await assertStateRefused(await complete(app.headers, { state, code: fake.codeFor(state) }));
});

test("A PERMISSION THAT STARTED NO PULL ANSWERS WITHOUT A JOB, not with a null one (#205)", async () => {
  const { scope } = await owner();
  const app = await phone(scope);
  const state = await stateFrom(app.headers);
  fake.failNext("completeConsent", "no-accounts");
  const r = await complete(app.headers, { state, code: fake.codeFor(state) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((r.body as Completed).outcome, "NO_ACCOUNTS");
  assert.equal("job" in (r.body as Completed), false);
});

test("HOW LONG TO ASK FOR IS THE APP'S TO SAY, up to the bank's maximum; a dry run asks nothing", async () => {
  const { scope } = await owner();
  const { headers } = await phone(scope);
  const until = new Date((Math.floor(Date.now() / 1000) + 30 * 86_400) * 1000).toISOString();
  const kept = (await start(headers, { ...EXAMPLE, valid_until: until })).body as Started;
  assert.equal(kept.valid_until, until);

  const asked = fake.calls.filter((c) => c.op === "startConsent").length;
  const dry = await start(headers, EXAMPLE, "?dry_run=true");
  assert.deepEqual([(dry.body as Started).authorization_url, (dry.body as Started).dry_run], [null, true]);
  assert.equal(fake.calls.filter((c) => c.op === "startConsent").length, asked);

  assert.equal((await start(headers, { bank_name: "No Such Bank", country: "DE" })).status, 404);
});

test("A PAT OR AN AUTH0 TOKEN WITH EVERY PERMISSION CAN DO NEITHER, and the state survives the attempt", async () => {
  const permissions: Permission[] = ["khipu.read", "khipu.sources.read", "khipu.sources.write"];
  const { scope, headers } = await owner(permissions);
  const app = await phone(scope);
  const state = await stateFrom(app.headers);
  const auth0 = createDispatcher({
    spec: loadSpec(), handlers: apiHandlers,
    authenticate: async () => ({ scope, actor: { kind: "AUTH0_TOKEN", clientId: "c", permissions } }),
  });
  const calls = fake.calls.length;
  for (const via of [undefined, auth0]) {
    for (const [path, json] of [
      ["/api/bank-consents", EXAMPLE], ["/api/bank-consents/completions", { state, code: fake.codeFor(state) }],
    ] as const) {
      const r = await callApi("POST", path, { headers, json, via });
      assert.equal(r.status, 403, path);
      assert.equal((r.body as Problem).required_permission, undefined, "no Permission would change it");
    }
  }
  assert.equal(fake.calls.length, calls, "the bank was never asked");
  const done = await complete(app.headers, { state, code: fake.codeFor(state) });
  assert.equal(done.status, 200);
  await settle(scope, (done.body as Completed).job!.id);
});

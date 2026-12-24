import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
/* Aliased: oxlint's rules-of-hooks reads any call named `use*` as a React hook. */
import { useAggregator as installAggregator } from "@/lib/aggregators/registry";
import { fakeAggregator } from "@/lib/aggregators/__tests__/fake-aggregator";
import { createToken } from "@/services/tokens";
import { sessionContext, type Permission } from "@/services/operation";
import { completeBankConsent, startBankConsent } from "@/services/bank-connections";
import { callApi } from "./harness";

/* ---------------------------------------------------------------------------
   BANKS CONNECTED THROUGH THE AGGREGATOR, OVER HTTP (#82), through `callApi` so
   every response is checked against the spec. The vendor is the in-process fake:
   NO TEST HERE REACHES THE NETWORK.

   Pinned: the bank list, a bank's row with its renew-by date and what it sends,
   `EXPIRED` on the wire, that a token's sync of a bank sends no PSU headers (a
   token is not the reader at the bank), disconnecting, and that one reader's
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

test("AN ENDED PERMISSION IS EXPIRED ON THE WIRE, AND A TOKEN'S SYNC IS A BACKGROUND ONE", async () => {
  const { scope, headers } = await owner();
  const sourceId = await connected(scope);
  const sync = await callApi("POST", "/api/syncs", { headers, json: { source_id: sourceId } });
  assert.equal(sync.status, 202);
  await settle(scope, (sync.body as { items: Array<{ id: string }> }).items[0]!.id);
  assert.equal(fake.calls.filter((c) => c.op === "fetch").at(-1)?.psu, undefined, "no PSU headers from a token");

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

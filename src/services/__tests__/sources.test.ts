import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor, type Scope } from "@/lib/scope";
import { ADAPTERS } from "@/lib/sources/registry";
import { saveCredentials, setStatus } from "@/lib/sources/credentials";
import type { FetchResult, SourceAdapter } from "@/lib/sources/types";
import {
  OperationNotFound, OperationRefused, PermissionDenied, sessionContext, systemContext,
  type Actor, type Permission,
} from "@/services/operation";
import {
  connectSource, disconnectSource, listConnections, requestSync, requestSyncAll,
  testConnection, sinceFor,
} from "@/services/sources";
import { JobBusy } from "@/services/jobs";
import { considerPriceRefresh } from "@/services/prices";

/* ---------------------------------------------------------------------------
   SOURCES, AS A SERVICE (khipu-private#248). NO TEST HERE REACHES A BANK: the only API
   adapters are stubs pushed into the registry, whose `test` and `fetch` are
   closures this file controls. A stub that is held open is what makes "a second
   sync while one runs" something a test can stand inside.
--------------------------------------------------------------------------- */

type Stub = { adapter: SourceAdapter; fetches: string[]; tested: number; hold(): void; release(): void; failWith?: string };

const empty: FetchResult = { accounts: [], transactions: [], holdings: [], warnings: [] };

function stub(opts: { testOk?: boolean } = {}): Stub {
  const id = `stub-${randomUUID().slice(0, 8)}`;
  let held = false;
  const s: Stub = {
    fetches: [], tested: 0,
    hold: () => { held = true; },
    release: () => { held = false; },
    adapter: {
      id, name: `Stub ${id}`, kind: "api", category: "bank",
      capabilities: {} as SourceAdapter["capabilities"],
      description: "A stub", setupHint: "",
      credentialFields: [{ key: "apiKey", label: "Key", type: "secret", required: true }],
      test: async () => {
        s.tested++;
        return opts.testOk === false ? { ok: false, error: "bad key" } : { ok: true, detail: "Stub account" };
      },
      fetch: async (_c, o) => {
        s.fetches.push(o.since ?? "all");
        while (held) await new Promise((r) => setTimeout(r, 5));
        if (s.failWith) throw new Error(s.failWith);
        return empty;
      },
    },
  };
  ADAPTERS.push(s.adapter);
  return s;
}

async function user(): Promise<Scope> {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `s-${scope.userId}@example.invalid` });
  return scope;
}

async function connected(scope: Scope, s: Stub, status = "connected") {
  await saveCredentials(scope, s.adapter.id, { apiKey: "secret-key-1234" });
  await setStatus(scope, s.adapter.id, status, "ok", true);
}

const token = (permissions: Permission[]): Actor => ({ kind: "PAT", id: "t1", permissions });

async function settle(scope: Scope, id: string) {
  for (let i = 0; i < 400; i++) {
    const j = await scope.store.jobs.find(Number(id));
    if (j && j.status !== "running") return j;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("the job never finished");
}

test("LISTING NAMES EACH CONNECTION'S STATE AND NEVER CARRIES A SECRET", async () => {
  const scope = await user();
  const a = stub(); const b = stub(); const c = stub();
  await connected(scope, a, "configured");
  await connected(scope, b, "connected");
  await connected(scope, c, "error");
  const list = await listConnections(sessionContext(scope), undefined);
  const byId = new Map(list.map((x) => [x.sourceId, x]));
  assert.equal(byId.get(a.adapter.id)?.state, "configured");
  assert.equal(byId.get(b.adapter.id)?.state, "connected");
  assert.equal(byId.get(c.adapter.id)?.state, "error");
  assert.equal(byId.get(b.adapter.id)?.sourceName, b.adapter.name);
  assert.ok(!JSON.stringify(list).includes("secret-key-1234"));
  assert.ok(!JSON.stringify(list).toLowerCase().includes("secret\":"));
});

test("A CONNECTION THAT IS NOT AN API SOURCE IS NOT LISTED", async () => {
  /* It was the OpenRouter key until #180 deleted it; the filter stays for any stored
     row whose id no adapter registers. */
  const scope = await user();
  await saveCredentials(scope, "not-a-source", { apiKey: "sk-or-1" });
  assert.deepEqual(await listConnections(sessionContext(scope), undefined), []);
});

test("A USER SEES ONLY THEIR OWN CONNECTIONS", async () => {
  const a = await user(); const b = await user();
  const s = stub();
  await connected(a, s);
  assert.equal((await listConnections(sessionContext(b), undefined)).length, 0);
  assert.equal((await listConnections(sessionContext(a), undefined)).length, 1);
});

test("TESTING A CONNECTION RECORDS THE VERDICT, AUDITED, AND A DRY RUN RECORDS NOTHING", async () => {
  const scope = await user();
  const bad = stub({ testOk: false });
  await connected(scope, bad, "connected");

  const dry = await testConnection(sessionContext(scope), { sourceId: bad.adapter.id }, { dryRun: true });
  assert.equal(dry.ok, false);
  assert.equal((await scope.store.connections.find(bad.adapter.id))?.status, "connected");
  assert.equal((await scope.store.audit.list(10)).filter((r) => r.operation === "recordConnectionTest").length, 0);

  const real = await testConnection(sessionContext(scope), { sourceId: bad.adapter.id });
  assert.deepEqual([real.ok, real.detail], [false, "bad key"]);
  assert.equal(real.connection.state, "error");
  assert.equal((await scope.store.audit.list(10)).filter((r) => r.operation === "recordConnectionTest").length, 1);
});

test("TESTING AN UNCONFIGURED OR UNKNOWN SOURCE IS NOT FOUND", async () => {
  const scope = await user();
  const s = stub();
  await assert.rejects(testConnection(sessionContext(scope), { sourceId: s.adapter.id }), OperationNotFound);
  await assert.rejects(testConnection(sessionContext(scope), { sourceId: "nope" }), OperationNotFound);
});

test("A SYNC IS A JOB, A SECOND ONE WHILE IT RUNS IS REFUSED, AND IT ENDS DONE", async () => {
  const scope = await user();
  const s = stub(); s.hold();
  await connected(scope, s);
  const ctx = sessionContext(scope);

  const job = await requestSync(ctx, { sourceId: s.adapter.id });
  assert.equal(job.status, "running");
  assert.equal(job.kind, "sync");
  assert.equal(job.target, s.adapter.id);
  await assert.rejects(requestSync(ctx, { sourceId: s.adapter.id }), JobBusy);

  s.release();
  const done = await settle(scope, job.id);
  assert.equal(done.status, "done", done.message ?? "");
  assert.equal(s.fetches.length, 1, "the refused request pulled nothing");
  assert.equal((await scope.store.connections.find(s.adapter.id))?.status, "connected");
});

test("A FAILED PULL MARKS THE CONNECTION AS AN ERROR AND THE JOB AS FAILED", async () => {
  const scope = await user();
  const s = stub(); s.failWith = "401 from the bank";
  await connected(scope, s);
  const job = await requestSync(sessionContext(scope), { sourceId: s.adapter.id });
  const done = await settle(scope, job.id);
  assert.equal(done.status, "failed");
  assert.equal(done.message, "401 from the bank");
  const row = await scope.store.connections.find(s.adapter.id);
  assert.deepEqual([row?.status, row?.statusDetail], ["error", "401 from the bank"]);
});

test("A SYNC DRY RUN CLAIMS AND ROLLS BACK: NO PULL, NO JOB, NO AUDIT ROW", async () => {
  const scope = await user();
  const s = stub();
  await connected(scope, s);
  const job = await requestSync(sessionContext(scope), { sourceId: s.adapter.id }, { dryRun: true });
  assert.equal(job.status, "running");
  assert.deepEqual(await scope.store.jobs.listRecent(10), []);
  assert.equal(s.fetches.length, 0);
  assert.equal((await scope.store.audit.list(10)).filter((r) => r.operation === "requestSync").length, 0);
});

test("A SYNC OF A SOURCE THAT IS NOT CONNECTED IS REFUSED BEFORE ANY JOB EXISTS", async () => {
  const scope = await user();
  const s = stub();
  await assert.rejects(requestSync(sessionContext(scope), { sourceId: s.adapter.id }), OperationRefused);
  await assert.rejects(requestSync(sessionContext(scope), { sourceId: "nope" }), OperationNotFound);
  assert.deepEqual(await scope.store.jobs.listRecent(10), []);
});

test("RANGES BECOME DATES THE WAY THE SETTINGS BUTTON ALWAYS DID", () => {
  assert.equal(sinceFor("all"), undefined);
  assert.equal(sinceFor("ytd"), `${new Date().getFullYear()}-01-01`);
  assert.match(sinceFor("recent")!, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(sinceFor("year")! < sinceFor("recent")!);
});

test("THE RANGE REACHES THE ADAPTER, AND A RANGE THAT IS NOT ONE IS REFUSED", async () => {
  const scope = await user();
  const s = stub();
  await connected(scope, s);
  const ctx = sessionContext(scope);
  const all = await requestSync(ctx, { sourceId: s.adapter.id, range: "all" });
  await settle(scope, all.id);
  assert.deepEqual(s.fetches, ["all"]);
  await assert.rejects(
    requestSync(ctx, { sourceId: s.adapter.id, range: "yesterday" as never }), OperationRefused,
  );
});

test("SYNC ALL STARTS ONE JOB PER CONNECTED SOURCE AND SKIPS ONE ALREADY RUNNING", async () => {
  const scope = await user();
  const a = stub(); const b = stub(); const idle = stub();
  await connected(scope, a); await connected(scope, b); await connected(scope, idle, "configured");
  a.hold();
  const ctx = sessionContext(scope);

  const first = await requestSyncAll(ctx, {});
  assert.deepEqual(first.jobs.map((j) => j.target).sort(), [a.adapter.id, b.adapter.id].sort());
  assert.deepEqual(first.skipped, []);
  assert.equal(idle.fetches.length, 0, "an untested connection is not pulled");
  await settle(scope, first.jobs.find((j) => j.target === b.adapter.id)!.id);

  const second = await requestSyncAll(ctx, {});
  assert.equal(second.jobs.map((j) => j.target).includes(b.adapter.id), true, "b finished, so it may run again");
  assert.deepEqual(second.skipped, [a.adapter.id]);

  a.release();
  for (const j of [...first.jobs, ...second.jobs]) await settle(scope, j.id);
});

test("SYNC ALL WITH NOTHING CONNECTED IS REFUSED, AND WITH EVERYTHING RUNNING IS BUSY", async () => {
  const scope = await user();
  const ctx = sessionContext(scope);
  await assert.rejects(requestSyncAll(ctx, {}), OperationRefused);
  const s = stub(); s.hold();
  await connected(scope, s);
  const started = await requestSyncAll(ctx, {});
  await assert.rejects(requestSyncAll(ctx, {}), JobBusy);
  s.release();
  await settle(scope, started.jobs[0].id);
});

test("SYNC ALL DRY RUN STARTS NOTHING", async () => {
  const scope = await user();
  const s = stub();
  await connected(scope, s);
  const out = await requestSyncAll(sessionContext(scope), {}, { dryRun: true });
  assert.equal(out.jobs.length, 1);
  assert.deepEqual(await scope.store.jobs.listRecent(10), []);
  assert.equal(s.fetches.length, 0);
});

test("DISCONNECTING REMOVES THE CONNECTION, KEEPS THE DATA, AND IS AUDITED; A DRY RUN IS NOT", async () => {
  const scope = await user();
  const s = stub();
  await connected(scope, s);
  const ctx = sessionContext(scope);
  await disconnectSource(ctx, { sourceId: s.adapter.id }, { dryRun: true });
  assert.ok(await scope.store.connections.find(s.adapter.id));
  await disconnectSource(ctx, { sourceId: s.adapter.id });
  assert.equal(await scope.store.connections.find(s.adapter.id), undefined);
  const rows = (await scope.store.audit.list(10)).filter((r) => r.operation === "disconnectSource");
  assert.deepEqual(rows.map((r) => r.target), [`connection:${s.adapter.id}`]);
  await assert.rejects(disconnectSource(ctx, { sourceId: s.adapter.id }), OperationNotFound);
});

test("STORING CREDENTIALS REFUSES EVERY TOKEN, EVEN ONE HOLDING EVERY PERMISSION", async () => {
  const scope = await user();
  const s = stub();
  const all = token(["khipu.read", "khipu.sources.read", "khipu.sources.write", "khipu.jobs.write"]);
  await assert.rejects(
    connectSource({ scope, actor: all }, { sourceId: s.adapter.id, credentials: { apiKey: "k" } }),
    PermissionDenied,
  );
  assert.equal(await scope.store.connections.find(s.adapter.id), undefined);
  assert.equal(s.tested, 0, "the bank was never contacted on a token's behalf");
  assert.equal(connectSource.sessionOnly, true);
});

test("CONNECTING TESTS FIRST, STORES ONLY A GOOD CREDENTIAL, AND NEVER LEAKS IT", async () => {
  const scope = await user();
  const good = stub(); const bad = stub({ testOk: false });
  const ctx = sessionContext(scope);

  await assert.rejects(
    connectSource(ctx, { sourceId: bad.adapter.id, credentials: { apiKey: "wrong" } }),
    (e: Error) => e instanceof OperationRefused && e.message === "Could not connect: bad key",
  );
  assert.equal(await scope.store.connections.find(bad.adapter.id), undefined, "a credential known to be bad is not kept");

  const ok = await connectSource(ctx, { sourceId: good.adapter.id, credentials: { apiKey: "secret-key-1234" } });
  assert.deepEqual([ok.sourceId, ok.detail, ok.connection.state], [good.adapter.id, "Stub account", "connected"]);
  const row = await scope.store.connections.find(good.adapter.id);
  assert.equal(row?.status, "connected");
  assert.ok(row?.secret && !row.secret.includes("secret-key-1234"), "stored sealed");
  const audit = JSON.stringify(await scope.store.audit.list(10));
  assert.ok(!audit.includes("secret-key-1234"));
});

test("CONNECTING WITHOUT A REQUIRED FIELD IS REFUSED NAMING THE FIELD", async () => {
  const scope = await user();
  const s = stub();
  await assert.rejects(
    connectSource(sessionContext(scope), { sourceId: s.adapter.id, credentials: {} }),
    (e: Error) => e instanceof OperationRefused && e.message === "Key is required.",
  );
});

test("WHAT A PAGE LOAD ASKS FOR NEVER STARTS A SOURCE SYNC (ADR-0017)", async () => {
  /* The page-load trigger is `considerPriceRefresh`, the only one left. A
     Connection that has never synced was the stalest thing in the app and used
     to be pulled by it; now it is left alone until the reader presses Sync. */
  const scope = await user();
  const s = stub();
  await connected(scope, s);
  const ctx = systemContext(scope);

  await considerPriceRefresh(ctx, { now: new Date().toISOString() });
  await considerPriceRefresh(ctx, { now: new Date().toISOString() });
  await new Promise((r) => setTimeout(r, 20));

  assert.deepEqual(s.fetches, [], "the bank was never contacted");
  assert.equal(
    (await scope.store.jobs.listRecent(10)).filter((j) => j.kind === "sync").length, 0,
    "no sync job was claimed",
  );

  /* And the reader's own act still syncs. */
  const job = await requestSync(sessionContext(scope), { sourceId: s.adapter.id });
  await settle(scope, String(job.id));
  assert.equal(s.fetches.length, 1);
});

test("A TOKEN WITHOUT khipu.sources.write CANNOT SYNC, AND ONE WITH IT CAN", async () => {
  const scope = await user();
  const s = stub();
  await connected(scope, s);
  const reader = { scope, actor: token(["khipu.sources.read"]) };
  await assert.rejects(requestSync(reader, { sourceId: s.adapter.id }), PermissionDenied);
  await assert.rejects(requestSyncAll(reader, {}), PermissionDenied);
  await assert.rejects(disconnectSource(reader, { sourceId: s.adapter.id }), PermissionDenied);
  await assert.rejects(testConnection(reader, { sourceId: s.adapter.id }), PermissionDenied);
  assert.equal((await listConnections(reader, undefined)).length, 1);
  const writer = { scope, actor: token(["khipu.sources.write"]) };
  await assert.rejects(listConnections(writer, undefined), PermissionDenied);
  const job = await requestSync(writer, { sourceId: s.adapter.id });
  await settle(scope, job.id);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import {
  countsAsSession, covers, defineOperation, IDEMPOTENCY_TTL_SECONDS, IdempotencyKeyReused, isWebOrSystem, OperationRefused,
  PermissionDenied, sessionContext, systemContext, type Actor, type Ctx, type RunOptions, type RunReport,
} from "@/services/operation";

/* ---------------------------------------------------------------------------
   THE WRAPPER'S CONTRACT, through its public face: declare an Operation, call
   it, look at the store and the audit log. Nothing here reaches into the
   wrapper — what is asserted is what an adapter, and later an agent, can see.

   Runs on both adapters (`npm run test:pg`): the dry run is a real write rolled
   back, and rolling back is the one thing the two drivers do differently.
--------------------------------------------------------------------------- */

async function freshScope() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `op-${scope.userId}@example.invalid` });
  return scope;
}

const addAccount = defineOperation({
  name: "testAddAccount",
  permission: "khipu.accounts.write",
  kind: "write",
  target: (_input: { name: string }, out: { id: string }) => `account:${out.id}`,
  run: async (ctx: Ctx, input: { name: string }) => {
    const a = await ctx.scope.store.accounts.create({ name: input.name, sourceKey: `manual-${input.name}` });
    return { id: a.id };
  },
});

const failingAdd = defineOperation({
  name: "testFailingAdd",
  permission: "khipu.accounts.write",
  kind: "write",
  run: async (ctx: Ctx, input: { name: string }) => {
    await ctx.scope.store.accounts.create({ name: input.name, sourceKey: `manual-${input.name}` });
    throw new OperationRefused("changed my mind");
  },
});

const countAccounts = defineOperation({
  name: "testCountAccounts",
  permission: "khipu.accounts.read",
  kind: "read",
  run: async (ctx: Ctx, _input: void) => (await ctx.scope.store.accounts.list()).length,
});

const sessionOnlyOp = defineOperation({
  name: "testSessionOnly",
  permission: "khipu.accounts.write",
  kind: "write",
  sessionOnly: true,
  run: async () => "ran",
});

/** A token Actor does not exist yet; this is what an unknown kind looks like to the wrapper. */
const forged = (kind: string) => ({ kind, permissions: ["khipu.read", "khipu.accounts.write"] }) as unknown as Actor;

test("A WRITE APPENDS EXACTLY ONE AUDIT ROW, NAMING THE ACTOR, THE OPERATION AND THE TARGET", async () => {
  const scope = await freshScope();
  const { id } = await addAccount(sessionContext(scope), { name: "wallet" });
  const rows = await scope.store.audit.list(10);
  assert.equal(rows.length, 1);
  assert.deepEqual(
    [rows[0].actor, rows[0].actorId, rows[0].operation, rows[0].target],
    ["SESSION", null, "testAddAccount", `account:${id}`],
  );
  assert.ok(rows[0].recordedAt > 1_700_000_000, "the row carries a real unix time");
});

test("A SYSTEM CALLER IS AUDITED AS SYSTEM", async () => {
  const scope = await freshScope();
  await addAccount(systemContext(scope), { name: "w" });
  assert.equal((await scope.store.audit.list(1))[0].actor, "SYSTEM");
});

test("A DRY RUN RETURNS THE REAL RESULT, LEAVES THE STORE UNCHANGED AND WRITES NO AUDIT ROW", async () => {
  const scope = await freshScope();
  const out = await addAccount(sessionContext(scope), { name: "ghost" }, { dryRun: true });
  assert.ok(out.id, "the dry run returns what the real call would, id included");
  assert.equal((await scope.store.accounts.list()).length, 0);
  assert.equal((await scope.store.audit.list(10)).length, 0);
});

test("A REFUSAL ROLLS BACK THE WRITE AND LEAVES NO AUDIT ROW", async () => {
  const scope = await freshScope();
  await assert.rejects(failingAdd(sessionContext(scope), { name: "x" }), OperationRefused);
  assert.equal((await scope.store.accounts.list()).length, 0);
  assert.equal((await scope.store.audit.list(10)).length, 0);
});

test("A READ WRITES NOTHING, AND A DRY RUN OF A READ IS REFUSED", async () => {
  const scope = await freshScope();
  assert.equal(await countAccounts(sessionContext(scope), undefined), 0);
  assert.equal((await scope.store.audit.list(10)).length, 0);
  await assert.rejects(countAccounts(sessionContext(scope), undefined, { dryRun: true }), /dry run/i);
});

test("AN ACTOR KIND THE WRAPPER DOES NOT KNOW HOLDS NOTHING, so it fails closed even claiming everything", async () => {
  const scope = await freshScope();
  const ctx = { scope, actor: forged("MYSTERY") };
  await assert.rejects(addAccount(ctx, { name: "nope" }), PermissionDenied);
  await assert.rejects(countAccounts(ctx, undefined), PermissionDenied);
  assert.equal((await scope.store.accounts.list()).length, 0);
});

test("`khipu.read` COVERS EVERY READ AND NO WRITE; A NAMED PERMISSION COVERS ONLY ITSELF", () => {
  assert.equal(covers(["khipu.read"], "khipu.accounts.read"), true);
  assert.equal(covers(["khipu.read"], "khipu.accounts.write"), false);
  assert.equal(covers(["khipu.accounts.read"], "khipu.accounts.write"), false);
  assert.equal(covers(["khipu.accounts.write"], "khipu.accounts.write"), true);
  assert.equal(covers(["khipu.rules.read"], "khipu.accounts.read"), false);
});

test("A sessionOnly OPERATION REFUSES ANYTHING BUT A SESSION OR THE APP ITSELF", async () => {
  const scope = await freshScope();
  await assert.rejects(sessionOnlyOp({ scope, actor: forged("PAT") }, undefined), PermissionDenied);
  assert.equal(await sessionOnlyOp(sessionContext(scope), undefined), "ran");
  assert.equal(await sessionOnlyOp(systemContext(scope), undefined), "ran");
});

test("AN APP SESSION COUNTS AS A SESSION FOR THE LISTED OPERATIONS AND NO OTHER", async () => {
  const scope = await freshScope();
  const app: Actor = { kind: "APP_SESSION", id: "phone" };
  await assert.rejects(sessionOnlyOp({ scope, actor: app }, undefined), PermissionDenied);
  const listed = defineOperation({
    name: "saveConnection", permission: "khipu.sources.write", kind: "write", sessionOnly: true, run: async () => "ran",
  });
  assert.equal(await listed({ scope, actor: app }, undefined), "ran");
  /* The same list, asked by the guards written by hand. */
  assert.equal(countsAsSession(app, "connectSource"), true);
  assert.equal(countsAsSession(app, "createToken"), false);
  for (const kind of ["PAT", "AUTH0_TOKEN", "MYSTERY"]) {
    await assert.rejects(listed({ scope, actor: forged(kind) }, undefined), PermissionDenied);
    assert.equal(countsAsSession(forged(kind), "connectSource"), false, kind);
  }
  /* What stays web-only (ADR-0045): the app is refused, as every token is. */
  assert.deepEqual([{ kind: "SESSION" }, { kind: "SYSTEM" }, app, forged("PAT"), forged("AUTH0_TOKEN"), forged("MYSTERY")]
    .map((a) => isWebOrSystem(a as Actor)), [true, true, false, false, false, false]);
});

/* ------------------------------- idempotency ------------------------------ */

const keyed = (key: string, extra: Partial<RunOptions> = {}): RunOptions => ({ idempotencyKey: key, ...extra });

test("THE SAME KEY AND THE SAME INPUT REPLAYS THE FIRST RESULT WITHOUT WRITING AGAIN", async () => {
  const scope = await freshScope();
  const ctx = sessionContext(scope);
  const first = await addAccount(ctx, { name: "once" }, keyed("k1"));
  const report: RunReport = {};
  const second = await addAccount(ctx, { name: "once" }, { ...keyed("k1"), report });
  assert.deepEqual(second, first);
  assert.equal(report.replayed, true);
  assert.equal((await scope.store.accounts.list()).length, 1);
  assert.equal((await scope.store.audit.list(10)).length, 1, "a replay is not a second write");
});

test("THE SAME KEY WITH A DIFFERENT INPUT IS REFUSED, AND NOTHING IS WRITTEN", async () => {
  const scope = await freshScope();
  const ctx = sessionContext(scope);
  await addAccount(ctx, { name: "one" }, keyed("k1"));
  await assert.rejects(addAccount(ctx, { name: "two" }, keyed("k1")), IdempotencyKeyReused);
  assert.equal((await scope.store.accounts.list()).length, 1);
  assert.equal((await scope.store.audit.list(10)).length, 1);
});

test("A KEY BELONGS TO ITS USER AND ITS OPERATION", async () => {
  const alice = await freshScope();
  const bob = await freshScope();
  await addAccount(sessionContext(alice), { name: "a" }, keyed("shared"));
  await addAccount(sessionContext(bob), { name: "a" }, keyed("shared"));
  assert.equal((await bob.store.accounts.list()).length, 1, "Bob's write was not Alice's replay");
  /* The same key and input on another Operation is a different request, not a replay. */
  const other = defineOperation({
    name: "testOtherAdd", permission: "khipu.accounts.write", kind: "write",
    run: async (c: Ctx, i: { name: string }) => {
      await c.scope.store.accounts.create({ name: i.name, sourceKey: `manual-other-${i.name}` });
      return { id: "x" };
    },
  });
  await other(sessionContext(alice), { name: "a" }, keyed("shared"));
  assert.equal((await alice.store.accounts.list()).length, 2);
});

test("INPUT KEY ORDER DOES NOT MAKE A DIFFERENT FINGERPRINT", async () => {
  const scope = await freshScope();
  const ctx = sessionContext(scope);
  const op = defineOperation({
    name: "testTwoFields", permission: "khipu.accounts.write", kind: "write",
    run: async (c: Ctx, i: { a: number; b: number }) => {
      await c.scope.store.accounts.create({ name: `n${i.a}${i.b}`, sourceKey: `manual-${i.a}${i.b}` });
      return i.a + i.b;
    },
  });
  await op(ctx, { a: 1, b: 2 }, keyed("k"));
  await op(ctx, { b: 2, a: 1 }, keyed("k"));
  assert.equal((await scope.store.accounts.list()).length, 1);
});

test("A REFUSED WRITE STORES NO KEY, SO THE RETRY RUNS AGAIN", async () => {
  const scope = await freshScope();
  await assert.rejects(failingAdd(sessionContext(scope), { name: "x" }, keyed("k")), OperationRefused);
  await assert.rejects(failingAdd(sessionContext(scope), { name: "x" }, keyed("k")), OperationRefused);
  assert.equal((await scope.store.accounts.list()).length, 0);
});

test("A DRY RUN NEITHER READS NOR STORES A KEY", async () => {
  const scope = await freshScope();
  const ctx = sessionContext(scope);
  await addAccount(ctx, { name: "d" }, keyed("k", { dryRun: true }));
  assert.equal(await scope.store.idempotency.find("testAddAccount", "k"), undefined);
  await addAccount(ctx, { name: "d" }, keyed("k"));
  /* A real key now exists; a dry run with a different body must not be refused by it. */
  await assert.doesNotReject(addAccount(ctx, { name: "e" }, keyed("k", { dryRun: true })));
  assert.equal((await scope.store.accounts.list()).length, 1);
});

test("A KEY OLDER THAN THE RETENTION IS DEAD, AND EXPIRED KEYS ARE PRUNED ON THE NEXT KEYED WRITE", async () => {
  const scope = await freshScope();
  const ctx = sessionContext(scope);
  const old = Math.floor(Date.now() / 1000) - IDEMPOTENCY_TTL_SECONDS - 5;
  await scope.store.idempotency.record({
    operation: "testAddAccount", key: "stale", fingerprint: "0".repeat(64), response: "{}", createdAt: old,
  });
  await scope.store.idempotency.record({
    operation: "other", key: "stale2", fingerprint: "0".repeat(64), response: "{}", createdAt: old,
  });
  /* Different body than whatever fingerprint is stored: no refusal, because it expired. */
  await addAccount(ctx, { name: "fresh" }, keyed("stale"));
  assert.equal((await scope.store.accounts.list()).length, 1);
  assert.equal(await scope.store.idempotency.find("other", "stale2"), undefined, "pruned");
  assert.ok(await scope.store.idempotency.find("testAddAccount", "stale"), "re-recorded fresh");
});

test("A KEY ON A READ IS REFUSED", async () => {
  const scope = await freshScope();
  await assert.rejects(countAccounts(sessionContext(scope), undefined, keyed("k")), /read/);
});

test("A REPLAY STILL NEEDS THE PERMISSION", async () => {
  const scope = await freshScope();
  await addAccount(sessionContext(scope), { name: "p" }, keyed("k"));
  const reader = { kind: "PAT", id: "t", permissions: ["khipu.read"] } as const;
  await assert.rejects(addAccount({ scope, actor: reader }, { name: "p" }, keyed("k")), PermissionDenied);
});

test("A PERMISSION'S ACCESS MUST MATCH THE OPERATION'S KIND, at declaration", () => {
  assert.throws(() => defineOperation({
    name: "bad", permission: "khipu.accounts.read", kind: "write", run: async () => 1,
  }), /read Permission|write Permission/);
});

test("A DRY RUN CANNOT ROLL BACK A CONCURRENT WRITE FROM A BACKGROUND JOB (khipu-private#264)", async () => {
  /* The residual khipu-private#260's review found: `dry_run` is the real write inside a
     transaction, rolled back by throwing, and SQLite has one connection — so a
     running job's write that landed while that transaction was open was
     rolled back with it. khipu-private#175 made the connection exclusive for the length of
     a port transaction, so the job's write now WAITS for the dry run to finish
     and then commits on its own. This is the test that says so: a write issued
     from another request (a `.then` registered out here, i.e. another async
     context, which is what a job's `work` is) while the dry run is held open
     must survive it. Postgres never had the problem — separate clients. */
  const scope = await freshScope();
  let fire!: () => void;
  const trigger = new Promise<void>((resolve) => { fire = resolve; });
  const jobWrite = trigger.then(() =>
    scope.store.accounts.create({ name: "job-write", sourceKey: "manual-job-write" }));

  const slowAdd = defineOperation({
    name: "testSlowAdd",
    permission: "khipu.accounts.write",
    kind: "write",
    run: async (ctx: Ctx, input: { name: string }) => {
      await ctx.scope.store.accounts.create({ name: input.name, sourceKey: `manual-${input.name}` });
      fire();
      await new Promise((resolve) => setTimeout(resolve, 25));
      return { ok: true };
    },
  });

  await slowAdd(sessionContext(scope), { name: "ghost" }, { dryRun: true });
  await jobWrite;
  const names = (await scope.store.accounts.list()).map((a) => a.name);
  assert.ok(names.includes("job-write"), "the dry run rolled back a concurrent background write");
  assert.ok(!names.includes("ghost"), "the dry run committed");
});

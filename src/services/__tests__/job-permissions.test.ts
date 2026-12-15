import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   A TOKEN CAN ONLY SEE, AND ONLY CLEAR, A JOB WHOSE DATA ITS PERMISSIONS NAME
   (security audit F-8d7b5c8ab0, F-ef87fd4e2a, X-e32b06b322).

   A job row is where an AI proposal, a news finding or the held sort's patterns
   are stored, and `khipu.jobs.read` was the only thing between a token and all
   of it. Starting a job already demands companion Permissions (`guarded`);
   reading its result and deleting it must demand the same, or `jobs.*` is a
   back door around every resource Permission the token was kept off.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "ab".repeat(32);

const { scopeFor } = await import("@/lib/scope");
const { start, finish } = await import("@/lib/jobs");
const { PermissionDenied, sessionContext } = await import("@/services/operation");
const jobs = await import("@/services/jobs");
const { AI_JOB_KINDS } = await import("@/services/ai");
const { GOAL_SUGGESTION_JOB_KIND } = await import("@/services/goal-suggestions");
const { ADVICE_JOB_KIND } = await import("@/services/advice");
const { BUDGET_JOB_KIND } = await import("@/services/budgets");
const { EQUITY_JOB_KINDS } = await import("@/services/equity");
const { TERMS_JOB_KIND } = await import("@/services/subscriptions");
const { TAX_CLASSIFICATION_JOB_KIND } = await import("@/services/tax-classification");
const { WORK_EXPENSE_JOB_KIND } = await import("@/services/work-expense-proposals");
const { PRICE_JOB_KIND } = await import("@/lib/prices/refresh-job");
import type { Actor, Ctx, Permission } from "@/services/operation";
import type { Scope } from "@/lib/scope";

const tokenCtx = (scope: Scope, permissions: Permission[]): Ctx =>
  ({ scope, actor: { kind: "PAT", id: "tok", permissions } as Actor });

async function user(): Promise<Scope> {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `jobs-${scope.userId}@example.invalid` });
  return scope;
}

/** A finished job of `kind`, carrying a result a narrow token must not read. */
async function finishedJob(scope: Scope, kind: string): Promise<string> {
  const job = await start(scope, kind, null, "working");
  await finish(scope, job.id, "done", "3 things found: SECRET-MERCHANT", { held: [{ pattern: "SECRET-MERCHANT" }] });
  return String(job.id);
}

const KINDS = [
  AI_JOB_KINDS.rules, AI_JOB_KINDS.categories, AI_JOB_KINDS.structure, AI_JOB_KINDS.sorted,
  GOAL_SUGGESTION_JOB_KIND, ADVICE_JOB_KIND, BUDGET_JOB_KIND, EQUITY_JOB_KINDS.news, TERMS_JOB_KIND,
  TAX_CLASSIFICATION_JOB_KIND, WORK_EXPENSE_JOB_KIND, PRICE_JOB_KIND, "property-valuation", "sync",
];

test("EVERY JOB KIND THE SERVICES START HAS AN ENTRY, AND AN UNKNOWN KIND NEEDS EVERY READ", () => {
  for (const k of KINDS) assert.ok(k in jobs.JOB_KIND_ACCESS, `${k} has no entry in JOB_KIND_ACCESS`);
  assert.deepEqual(jobs.accessFor("a-kind-nobody-declared").read, ["khipu.read"]);
});

test("A TOKEN WITH ONLY jobs.read CANNOT READ THE RESULT OF A JOB WHOSE DATA IT MAY NOT READ", async () => {
  const scope = await user();
  const narrow = tokenCtx(scope, ["khipu.jobs.read"]);
  for (const kind of KINDS) {
    const id = await finishedJob(scope, kind);
    await assert.rejects(jobs.getJobResult(narrow, { id }), PermissionDenied, `${kind} result`);
  }
});

test("THE HELD SORT'S PATTERNS NEED THE READS THE SORT WAS MADE FROM", async () => {
  const scope = await user();
  const id = await finishedJob(scope, AI_JOB_KINDS.sorted);
  const some = tokenCtx(scope, ["khipu.jobs.read", "khipu.transactions.read"]);
  await assert.rejects(jobs.getJobResult(some, { id }), PermissionDenied);
  const all = tokenCtx(scope, ["khipu.jobs.read", "khipu.transactions.read", "khipu.categories.read", "khipu.rules.read"]);
  const out = await jobs.getJobResult(all, { id });
  assert.equal(out.kind, AI_JOB_KINDS.sorted);
  /* khipu.read covers every .read, as everywhere else. */
  assert.equal((await jobs.getJobResult(tokenCtx(scope, ["khipu.jobs.read", "khipu.read"]), { id })).kind, AI_JOB_KINDS.sorted);
  assert.equal((await jobs.getJobResult(sessionContext(scope), { id })).kind, AI_JOB_KINDS.sorted);
});

test("THE JOB'S MESSAGE IS WITHHELD TOO, WHILE ITS STATUS STAYS READABLE FOR POLLING", async () => {
  const scope = await user();
  const id = await finishedJob(scope, AI_JOB_KINDS.categories);
  const narrow = tokenCtx(scope, ["khipu.jobs.read"]);
  const one = await jobs.getJob(narrow, { id });
  assert.equal(one.status, "done");
  assert.equal(one.message, null);
  const listed = (await jobs.listJobs(narrow, {})).find((j) => j.id === id)!;
  assert.equal(listed.message, null);
  const feed = (await jobs.getJobFeed(narrow, undefined)).find((j) => String(j.id) === id)!;
  assert.equal(feed.message, null);
  const full = tokenCtx(scope, ["khipu.jobs.read", "khipu.transactions.read", "khipu.categories.read"]);
  assert.match((await jobs.getJob(full, { id })).message ?? "", /SECRET-MERCHANT/);
});

test("A TOKEN WITH ONLY jobs.write CANNOT DISMISS A JOB, AND THE HELD SORT NEEDS rules.write", async () => {
  const scope = await user();
  const writer = tokenCtx(scope, ["khipu.jobs.write"]);
  for (const kind of [AI_JOB_KINDS.sorted, AI_JOB_KINDS.rules, GOAL_SUGGESTION_JOB_KIND]) {
    const id = await finishedJob(scope, kind);
    await assert.rejects(jobs.dismissJob(writer, { id }), PermissionDenied, kind);
    assert.ok(await scope.store.jobs.find(Number(id)), `${kind} survived`);
  }
  const held = await finishedJob(scope, AI_JOB_KINDS.sorted);
  const readsOnly = tokenCtx(scope, ["khipu.jobs.write", "khipu.read"]);
  await assert.rejects(jobs.dismissJob(readsOnly, { id: held }), PermissionDenied);
  const owner = tokenCtx(scope, ["khipu.jobs.write", "khipu.read", "khipu.rules.write"]);
  assert.deepEqual(await jobs.dismissJob(owner, { id: held }), { id: held });
  assert.equal(await scope.store.jobs.find(Number(held)), undefined);
  const rules = await finishedJob(scope, AI_JOB_KINDS.rules);
  const holder = tokenCtx(scope, ["khipu.jobs.write", "khipu.transactions.read", "khipu.categories.read"]);
  assert.deepEqual(await jobs.dismissJob(holder, { id: rules }), { id: rules });
});

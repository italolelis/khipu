import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   A TOKEN CAN ONLY SEE, AND ONLY CLEAR, A JOB WHOSE DATA ITS PERMISSIONS NAME
   (security audit F-8d7b5c8ab0, F-ef87fd4e2a, X-e32b06b322).

   A job row is where an AI proposal or a news finding is stored, and `khipu.jobs.read` was the only thing between a token and all
   of it. Starting a job already demands companion Permissions (`guarded`);
   reading its result and deleting it must demand the same, or `jobs.*` is a
   back door around every resource Permission the token was kept off.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "ab".repeat(32);

const { scopeFor } = await import("@/lib/scope");
const { start, finish } = await import("@/lib/jobs");
const { PermissionDenied } = await import("@/services/operation");
const jobs = await import("@/services/jobs");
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
  GOAL_SUGGESTION_JOB_KIND, ADVICE_JOB_KIND, BUDGET_JOB_KIND, EQUITY_JOB_KINDS.news, TERMS_JOB_KIND,
  TAX_CLASSIFICATION_JOB_KIND, WORK_EXPENSE_JOB_KIND, PRICE_JOB_KIND, "property-valuation", "sync",
];

test("EVERY JOB KIND THE SERVICES START HAS AN ENTRY, AND AN UNKNOWN KIND NEEDS EVERY READ", () => {
  for (const k of KINDS) assert.ok(k in jobs.JOB_KIND_ACCESS, `${k} has no entry in JOB_KIND_ACCESS`);
  assert.deepEqual(jobs.accessFor("a-kind-nobody-declared").read, ["khipu.read"]);
});

test("A ROW LEFT BY A REMOVED CATEGORISATION JOB (#178) NEEDS EVERY READ, AND CLOSES TO A NARROW TOKEN", async () => {
  /* The suggestion and sort kinds no longer start, but their rows can outlive the
     upgrade in the jobs feed. Their entries went with them, so the fallback holds:
     every read at once, which a narrow token does not have. */
  for (const kind of ["ai-rules", "ai-categories", "ai-structure", "ai-sort"]) {
    assert.ok(!(kind in jobs.JOB_KIND_ACCESS), `${kind} still has an entry`);
    assert.deepEqual(jobs.accessFor(kind).read, ["khipu.read"]);
  }
  const scope = await user();
  const id = await finishedJob(scope, "ai-sort");
  const tx = tokenCtx(scope, ["khipu.jobs.read", "khipu.transactions.read", "khipu.categories.read", "khipu.rules.read"]);
  await assert.rejects(jobs.getJobResult(tx, { id }), PermissionDenied);
  assert.equal((await jobs.getJobResult(tokenCtx(scope, ["khipu.jobs.read", "khipu.read"]), { id })).kind, "ai-sort");
});

test("A TOKEN WITH ONLY jobs.read CANNOT READ THE RESULT OF A JOB WHOSE DATA IT MAY NOT READ", async () => {
  const scope = await user();
  const narrow = tokenCtx(scope, ["khipu.jobs.read"]);
  for (const kind of KINDS) {
    const id = await finishedJob(scope, kind);
    await assert.rejects(jobs.getJobResult(narrow, { id }), PermissionDenied, `${kind} result`);
  }
});

test("THE JOB'S MESSAGE IS WITHHELD TOO, WHILE ITS STATUS STAYS READABLE FOR POLLING", async () => {
  const scope = await user();
  const id = await finishedJob(scope, PRICE_JOB_KIND);
  const narrow = tokenCtx(scope, ["khipu.jobs.read"]);
  const one = await jobs.getJob(narrow, { id });
  assert.equal(one.status, "done");
  assert.equal(one.message, null);
  const listed = (await jobs.listJobs(narrow, {})).find((j) => j.id === id)!;
  assert.equal(listed.message, null);
  const feed = (await jobs.getJobFeed(narrow, undefined)).find((j) => String(j.id) === id)!;
  assert.equal(feed.message, null);
  const full = tokenCtx(scope, ["khipu.jobs.read", "khipu.portfolio.read"]);
  assert.match((await jobs.getJob(full, { id })).message ?? "", /SECRET-MERCHANT/);
});

test("A TOKEN WITH ONLY jobs.write CANNOT DISMISS A JOB; ONE THAT MAY READ ITS DATA CAN", async () => {
  const scope = await user();
  const writer = tokenCtx(scope, ["khipu.jobs.write"]);
  for (const kind of [PRICE_JOB_KIND, GOAL_SUGGESTION_JOB_KIND]) {
    const id = await finishedJob(scope, kind);
    await assert.rejects(jobs.dismissJob(writer, { id }), PermissionDenied, kind);
    assert.ok(await scope.store.jobs.find(Number(id)), `${kind} survived`);
  }
  const prices = await finishedJob(scope, PRICE_JOB_KIND);
  const holder = tokenCtx(scope, ["khipu.jobs.write", "khipu.portfolio.read"]);
  assert.deepEqual(await jobs.dismissJob(holder, { id: prices }), { id: prices });
  assert.equal(await scope.store.jobs.find(Number(prices)), undefined);
});

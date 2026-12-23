import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   `get_wrapped` and `wrap_year` (#152), thin over `/wrapped/{year}`. What is proved:
   a year not yet wrapped is refused with the API's own problem; `wrap_year` starts a
   job that `wait_for_job` follows to `done`; `get_wrapped` then returns the frozen
   facts and a summary that names the rate; a second wrap is refused.
--------------------------------------------------------------------------- */

mock.module("@/lib/clock", {
  namedExports: { today: () => "2026-12-23", nowSeconds: () => Math.floor(Date.now() / 1000) },
});

const { scopeFor } = await import("@/lib/scope");
const { startMcp, textOf } = await import("./harness");

async function owner() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `mcp-wr-${scope.userId}@example.invalid` });
  const account = await scope.store.accounts.create({
    name: "Current", sourceKey: `ing-${scope.userId}`, institution: "ing", kind: "checking", currency: "EUR",
  });
  const salary = (await scope.store.categories.create({ name: "Salary", slug: "salary", bucket: "income" })).id;
  await scope.store.transactions.create({
    accountId: account.id, date: "2026-03-02", amount: 2000, currency: "EUR", description: "pay", externalId: "p1", categoryId: salary,
  });
  return scope;
}

test("WRAP, WAIT, READ: THE YEAR COMES BACK FROZEN, AND A SECOND WRAP IS REFUSED", async () => {
  const mcp = await startMcp({
    permissions: ["khipu.wrapped.read", "khipu.wrapped.write", "khipu.jobs.read"], scope: await owner(),
  });
  try {
    const before = await mcp.callTool("get_wrapped", { year: 2026 });
    assert.equal(before.isError, true);
    assert.match(textOf(before), /not wrapped/i);

    const started = await mcp.callTool("wrap_year", { year: 2026 });
    assert.notEqual(started.isError, true, textOf(started));
    const id = (started.structuredContent as { job: { id: string } }).job.id;
    const waited = await mcp.callTool("wait_for_job", { id, max_seconds: 10 });
    assert.equal((waited.structuredContent as { job: { status: string } }).job.status, "done", textOf(waited));

    const r = await mcp.callTool("get_wrapped", { year: 2026 });
    assert.notEqual(r.isError, true, textOf(r));
    const w = r.structuredContent as { year: number; money: { money_in: { amount: number } } };
    assert.equal(w.year, 2026);
    assert.equal(w.money.money_in.amount, 2000);
    assert.match(textOf(r), /1 transactions from 1 Sources/);

    const again = await mcp.callTool("wrap_year", { year: 2026 });
    assert.equal(again.isError, true);
    assert.match(textOf(again), /409/);
  } finally { await mcp.close(); }
});

/* --- #154 --- */
test("GET_WRAPPED NAMES THE TOP CATEGORY AND THE BIGGEST AND QUIETEST MONTH IN ITS SUMMARY", async () => {
  const scope = await owner();
  const [account] = await scope.store.accounts.list();
  const rent = (await scope.store.categories.create({ name: "Rent", slug: "rent", bucket: "fixed" })).id;
  let n = 0;
  for (const [date, amount] of [["2026-01-03", -900], ["2026-02-03", -1200], ["2026-12-03", -10]] as const) {
    await scope.store.transactions.create({
      accountId: account!.id, date, amount, currency: "EUR", description: "rent", externalId: `r${n++}`, categoryId: rent,
    });
  }
  const mcp = await startMcp({ permissions: ["khipu.wrapped.read", "khipu.wrapped.write", "khipu.jobs.read"], scope });
  try {
    const started = await mcp.callTool("wrap_year", { year: 2026 });
    const id = (started.structuredContent as { job: { id: string } }).job.id;
    await mcp.callTool("wait_for_job", { id, max_seconds: 10 });
    const r = await mcp.callTool("get_wrapped", { year: 2026 });
    assert.notEqual(r.isError, true, textOf(r));
    assert.match(textOf(r), /top Category Rent \(100% of spending\)/);
    assert.match(textOf(r), /most spent in 2026-02, least in 2026-03/, "March has income and no spending; December is partial");
  } finally { await mcp.close(); }
});
/* --- end #154 --- */

/* --- #157 --- */
test("THE SUMMARY COUNTS COUNTRIES AND SAYS 'AT LEAST' WHEN A SOURCE CANNOT RECORD ONE", async () => {
  const scope = await owner();
  const bunq = await scope.store.accounts.create({
    name: "bunq", sourceKey: `bunq-${scope.userId}`, institution: "bunq", kind: "checking", currency: "EUR",
  });
  const ing = (await scope.store.accounts.list()).find((a) => a.institution === "ing")!;
  await scope.store.transactions.create({
    accountId: bunq.id, date: "2026-07-03", amount: -12, currency: "EUR", description: "cafe", externalId: "b1", country: "ES", route: "api",
  });
  await scope.store.transactions.create({
    accountId: ing.id, date: "2026-07-04", amount: -30, currency: "EUR", description: "shop", externalId: "i1",
  });
  const mcp = await startMcp({ permissions: ["khipu.wrapped.read", "khipu.wrapped.write", "khipu.jobs.read"], scope });
  try {
    const started = await mcp.callTool("wrap_year", { year: 2026 });
    const id = (started.structuredContent as { job: { id: string } }).job.id;
    await mcp.callTool("wait_for_job", { id, max_seconds: 10 });
    const r = await mcp.callTool("get_wrapped", { year: 2026 });
    assert.notEqual(r.isError, true, textOf(r));
    const w = r.structuredContent as { travel?: { countries: { count: number; at_least: boolean } } };
    assert.deepEqual(w.travel?.countries, { count: 1, at_least: true });
    assert.match(textOf(r), /paid in at least 1 country/);
  } finally { await mcp.close(); }
});
/* --- end #157 --- */

/* --- #158 --- */
test("THE SUMMARY NAMES THE PERSONALITY, OR THE EGG AND WHAT IT IS MISSING", async () => {
  /* One month of rows: the savings rate (0%) and the invested share are known, the
     month-to-month change is not, so the year is the Egg, missing SPEND_CHANGE. */
  const mcp = await startMcp({
    permissions: ["khipu.wrapped.read", "khipu.wrapped.write", "khipu.jobs.read"], scope: await owner(),
  });
  try {
    const started = await mcp.callTool("wrap_year", { year: 2026 });
    const id = (started.structuredContent as { job: { id: string } }).job.id;
    await mcp.callTool("wait_for_job", { id, max_seconds: 10 });
    const r = await mcp.callTool("get_wrapped", { year: 2026 });
    const w = r.structuredContent as { personality?: { animal: string | null; missing: string[] } };
    assert.equal(w.personality?.animal ?? null, null);
    assert.deepEqual(w.personality?.missing, ["SPEND_CHANGE"]);
    assert.match(textOf(r), /personality: the Egg, missing SPEND_CHANGE/);
  } finally { await mcp.close(); }
});
/* --- end #158 --- */

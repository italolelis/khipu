import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor, type Scope } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   WHAT A SERVER ACTION HANDS BACK AS A VALUE IS NOT REDACTED BY NEXT. A thrown
   error is replaced with a digest in production; a `{ ok: false, message }` is
   sent as written, so a driver error's table and constraint names, or a model
   provider's error body, reached the browser through three action files that
   returned `e.message` for ANY Error (F-637e9bfd0b, X-7ae24ababc).

   Two things are asserted at each action: an unexpected Error becomes the generic
   sentence, and a refusal the Service wrote for the reader still arrives intact.
--------------------------------------------------------------------------- */

const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";
const asExports = (exports: object) => ({ [EXPORTS_KEY]: exports } as unknown as Parameters<typeof mock.module>[1]);

const INTERNAL = 'duplicate key value violates unique constraint "budgets_user_id_category_id_key" (host db.internal:5432)';
let failWith: Error = new Error(INTERNAL);

let scope: Scope;
mock.module("@/lib/auth/current", asExports({ currentScope: async () => scope }));
mock.module("next/cache", asExports({ revalidatePath: () => {} }));

const boom = async () => { throw failWith; };
mock.module("@/services/budgets", asExports({
  acceptBudgets: boom, clearBudget: boom, getBudgets: boom, requestBudgetPlan: boom, setBudget: boom, suggestBudgets: boom,
}));
mock.module("@/services/property", asExports({
  createProperty: boom, updateProperty: boom, addCost: boom, updateCost: boom, requestValuationResearch: boom,
  createLoan: boom, updateLoan: boom, getLoanSchedule: boom,
}));
mock.module("@/services/imports", asExports({ stageImport: boom, commitStagedImport: boom }));

const { OperationRefused, OperationNotFound, readerMessage, UNEXPECTED_MESSAGE } = await import("@/services/operation");
const { JobBusy } = await import("@/services/jobs");
const budgetActions = await import("@/app/categories/budget-actions");
const propertyActions = await import("@/app/property/actions");
const loanActions = await import("@/app/property/loan-actions");
const importActions = await import("@/app/import/actions");

scope = scopeFor(randomUUID());
mock.method(console, "error", () => {}); // the withheld error is logged on purpose

const csv = () => {
  const fd = new FormData();
  fd.set("file", new File(["a,b\n1,2\n"], "x.csv"));
  fd.set("sourceId", "s");
  return fd;
};

const unexpected = () => { failWith = new Error(INTERNAL); };
const refused = (msg: string) => { failWith = new OperationRefused(msg); };

test("readerMessage KEEPS A REFUSAL'S SENTENCE AND REPLACES EVERYTHING ELSE", () => {
  assert.equal(readerMessage(new OperationRefused("Pick a category first.")), "Pick a category first.");
  assert.equal(readerMessage(new OperationNotFound("No such budget.")), "No such budget.");
  assert.equal(readerMessage(new JobBusy("A run is already in flight.")), "A run is already in flight.");
  for (const e of [new Error(INTERNAL), new TypeError("x is undefined"), "a string", null, undefined]) {
    assert.equal(readerMessage(e), UNEXPECTED_MESSAGE);
    assert.ok(!readerMessage(e).includes("constraint"));
  }
  assert.equal(readerMessage(new Error(INTERNAL), "The lookup failed."), "The lookup failed.");
});

test("BUDGET ACTIONS: AN UNEXPECTED ERROR IS GENERIC, A REFUSAL IS KEPT", async () => {
  unexpected();
  for (const r of [
    await budgetActions.saveBudget("c", 10),
    await budgetActions.saveBudget("c", null),
    await budgetActions.acceptBudgets([{ categoryId: "c", monthly: 1 }]),
    await budgetActions.aiProposeBudgets(),
  ]) {
    assert.equal(r.ok, false);
    assert.equal((r as { message: string }).message, UNEXPECTED_MESSAGE);
  }
  refused("That category is not a spending category.");
  const r = await budgetActions.saveBudget("c", 10);
  assert.deepEqual(r, { ok: false, message: "That category is not a spending category." });
});

test("PROPERTY ACTIONS: AN UNEXPECTED ERROR IS GENERIC, A REFUSAL IS KEPT", async () => {
  unexpected();
  const results = [
    await propertyActions.saveProperty(null, {} as never),
    await propertyActions.saveProperty(1, {} as never),
    await propertyActions.saveCost(null, {} as never),
    await propertyActions.researchPropertyValue(1, false),
    await loanActions.saveLoan(null, {} as never),
    await loanActions.saveLoan(1, {} as never),
    await loanActions.fetchLoanSchedule(1),
  ];
  for (const r of results) {
    const message = "error" in r ? r.error : (r as { message: string }).message;
    assert.ok(message && !message.includes("constraint") && !message.includes("db.internal"), message);
  }
  refused("The contract date is not a real date (use YYYY-MM-DD).");
  assert.deepEqual(await propertyActions.saveProperty(null, {} as never), {
    ok: false, message: "The contract date is not a real date (use YYYY-MM-DD).",
  });
});

test("IMPORT ACTIONS: AN UNEXPECTED ERROR IS GENERIC, A REFUSAL IS KEPT", async () => {
  unexpected();
  const staged = await importActions.stageStatement(csv());
  assert.deepEqual(staged, { ok: false, message: UNEXPECTED_MESSAGE });
  assert.deepEqual(await importActions.commitStatement("id"), { ok: false, message: UNEXPECTED_MESSAGE });
  refused("That file is not a statement this source can read.");
  assert.deepEqual(await importActions.stageStatement(csv()), {
    ok: false, message: "That file is not a statement this source can read.",
  });
  assert.deepEqual(await importActions.commitStatement("id"), {
    ok: false, message: "That file is not a statement this source can read.",
  });
});

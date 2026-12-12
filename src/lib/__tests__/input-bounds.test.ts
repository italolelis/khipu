import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { createEmployer, createGrant, listGrants } from "@/lib/equity-records";
import { deriveTranches, vestingOf } from "@/lib/equity";
import { saveGoal } from "@/lib/goals/records";
import { planGoals } from "@/lib/goals/plan";
import { addLoan, createProperty, listProperties, updateLoan } from "@/lib/property";
import { schedule } from "@/lib/property/schedule";

/* ---------------------------------------------------------------------------
   A value somebody sets must not decide how long a later READ runs.

   Every test here is an attack that used to work: one write that stored a number
   (a month count, a date) which a loop on every later read then walked, month by
   month, on the one event loop all users share. Each has two halves, because a
   bound on the write alone leaves whatever is already in the database:

     1. the write is REFUSED, with a sentence naming the field;
     2. a row that got in before the bound existed is read as "no schedule", not
        walked and not thrown.

   THE TIME ASSERTIONS ARE LOOSE ON PURPOSE. A bound that works finishes in
   milliseconds; the loops these replace ran for seconds to minutes. A generous
   ceiling separates the two without making the test a benchmark.
--------------------------------------------------------------------------- */

const USER = "05b00d50-0000-4000-8000-000000000001";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "bounds@example.invalid" });

const FAST_MS = 1_000;
async function within<T>(what: string, f: () => T | Promise<T>): Promise<T> {
  const t0 = performance.now();
  const out = await f();
  const ms = performance.now() - t0;
  assert.ok(ms < FAST_MS, `${what} took ${Math.round(ms)}ms`);
  return out;
}

/* ------------------------------- vesting terms ------------------------------ */

const acme = await createEmployer(scope, { name: "Bounds GmbH" });
const GRANT = {
  employerId: acme, kind: "vsop" as const, units: 100, grantedOn: "2024-04-01", currency: "EUR",
};
const TERMS = { start: "2024-04-01", cliffMonths: 12, totalMonths: 48, intervalMonths: 1 };

test("a vesting period of two billion months is refused, naming the field", async () => {
  await assert.rejects(
    createGrant(scope, { ...GRANT, vesting: { ...TERMS, totalMonths: 2_000_000_000 } }),
    /vesting period/,
  );
});

test("a vesting period past fifty years is refused; fifty years itself is not", async () => {
  await assert.rejects(createGrant(scope, { ...GRANT, vesting: { ...TERMS, totalMonths: 601 } }), /vesting period/);
  await createGrant(scope, { ...GRANT, vesting: { ...TERMS, totalMonths: 600 } });
});

test("a vesting period already stored past the bound reads as no schedule, quickly", async () => {
  const id = await createGrant(scope, { ...GRANT, vesting: TERMS });
  await scope.store.grants.update(id, { vestingMonths: 2_000_000_000 });
  const grant = (await listGrants(scope)).find((g) => g.id === id)!;

  const read = await within("vestingOf", () => vestingOf(grant, "2026-01-01"));
  assert.ok(read === null || read.tranches.length === 0, "no schedule is derived from it");
  assert.deepEqual(
    await within("deriveTranches", () =>
      deriveTranches(100, { start: "2024-04-01", cliffMonths: 0, totalMonths: 2_000_000_000, intervalMonths: 1 })),
    [],
  );
});

/* -------------------------------- goal date --------------------------------- */

const GOAL = { name: "Roof", target: 10_000, fundedBy: [] as string[] };

test("a goal date in year 9999 is refused", async () => {
  const r = await saveGoal(scope, null, { ...GOAL, targetDate: "9999-12-31" });
  assert.equal(r.ok, false);
  assert.match(!r.ok ? r.message : "", /target date/);
});

test("a goal date that is not on the calendar is refused", async () => {
  const r = await saveGoal(scope, null, { ...GOAL, targetDate: "2030-02-31" });
  assert.equal(r.ok, false);
});

test("a goal date before 1900 is refused; an ordinary one is not", async () => {
  assert.equal((await saveGoal(scope, null, { ...GOAL, targetDate: "1800-01-01" })).ok, false);
  assert.equal((await saveGoal(scope, null, { ...GOAL, targetDate: "2031-06-30" })).ok, true);
});

test("a goal date already stored as year 9999 plans in milliseconds and does not throw", async () => {
  const plan = await within("planGoals", () => planGoals(
    [{
      id: "g", name: "Old", target: 10_000, targetDate: "9999-12-31",
      funding: [{ id: "a", name: "Cash", currency: "EUR", balance: 0, baseBalance: 0 }],
    }],
    "2026-01-01",
  ));
  assert.ok(plan);
});

/* --------------------------------- loan term -------------------------------- */

const LOAN = {
  propertyId: null,
  name: "Bounds loan", principal: 100_000, annualRate: 3, method: "annuity" as const,
  termMonths: 360, firstPaymentOn: "2024-01-01",
};

test("a loan term of two billion months is refused on create and on update", async () => {
  await assert.rejects(addLoan(scope, { ...LOAN, termMonths: 2_000_000_000 }), /term/);
  const id = await addLoan(scope, LOAN);
  await assert.rejects(updateLoan(scope, id, { termMonths: 2_000_000_000 }), /term/);
});

test("a loan term past fifty years is refused; fifty years itself is not", async () => {
  await assert.rejects(addLoan(scope, { ...LOAN, termMonths: 601 }), /term/);
  await addLoan(scope, { ...LOAN, termMonths: 600 });
});

test("interest-only months beyond the term are refused", async () => {
  await assert.rejects(addLoan(scope, { ...LOAN, termMonths: 120, interestOnlyMonths: 121 }), /interest-only/);
});

test("a stored loan term past the bound is read without walking it", async () => {
  const p = await createProperty(scope, {
    name: "Overlong", countryCode: "DE", purchasePrice: 400_000, contractDate: "2020-01-15", currency: "EUR",
  });
  const id = await addLoan(scope, { ...LOAN, propertyId: p });
  await scope.store.loans.update(id, { termMonths: 3_000_000 });

  const props = await within("listProperties", () => listProperties(scope));
  const loan = props.find((x) => x.id === p)!.loans.find((l) => l.id === id)!;
  assert.ok(loan, "the loan is still listed");

  assert.deepEqual(
    await within("schedule", () => schedule({
      principal: 100_000, annualRate: 3, method: "annuity", termMonths: 3_000_000,
      firstPaymentOn: "2024-01-01",
    })),
    [],
  );
});

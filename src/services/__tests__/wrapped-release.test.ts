import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   WRAPPED'S RELEASE (#161): which years a reader can open, and the one notice
   that says a year is ready.

   THE CLOCK IS THE APP'S (`@/lib/clock`), mocked to a mutable day, so "before the
   Wrapped cutoff" and "the day after" are the same reader on two days rather than
   two fixtures that could disagree about anything else. The cutoff is the default
   (12-22): a year opens on 23 December.
--------------------------------------------------------------------------- */

let TODAY = "2026-12-22";
mock.module("@/lib/clock", {
  namedExports: { today: () => TODAY, nowSeconds: () => Math.floor(Date.now() / 1000) },
});

const { scopeFor } = await import("@/lib/scope");
const { sessionContext } = await import("@/services/operation");
const { getWrappedYears, dismissWrappedNotice } = await import("@/services/wrapped");

async function reader() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `rel-${scope.userId}@example.invalid` });
  return { scope, ctx: sessionContext(scope) };
}

/** A frozen year, as the Wrap job would leave it; what is inside does not matter here. */
async function wrapped(scope: ReturnType<typeof scopeFor>, year: number) {
  await scope.store.wrapped.insert({
    year, cutoff: "12-22", generatedAt: 1, factsVersion: 1, designVersion: String(year),
    benchmarks: {}, inputsHash: "x", facts: {}, syncFailures: [],
  });
}

test("ON THE WRAPPED CUTOFF ITSELF there is no year to list and no notice", async () => {
  TODAY = "2026-12-22";
  const { ctx } = await reader();
  assert.deepEqual(await getWrappedYears(ctx, undefined), { years: [], notice: null });
});

test("FROM THE DAY AFTER, the year is listed as wrappable and the notice names it", async () => {
  TODAY = "2026-12-23";
  const { ctx } = await reader();
  assert.deepEqual(await getWrappedYears(ctx, undefined), {
    years: [{ year: 2026, wrapped: false }], notice: 2026,
  });
});

test("A DISMISSED NOTICE STAYS DISMISSED, on later days too, and the listing stays", async () => {
  TODAY = "2026-12-23";
  const { ctx } = await reader();
  await dismissWrappedNotice(ctx, { year: 2026 });
  assert.equal((await getWrappedYears(ctx, undefined)).notice, null);
  TODAY = "2027-01-04";
  const later = await getWrappedYears(ctx, undefined);
  assert.equal(later.notice, null, "a new year's day does not bring back a notice already dismissed");
  assert.deepEqual(later.years, [{ year: 2026, wrapped: false }], "a year never closes; it is still listed in January");
});

test("A WRAPPED YEAR IS LISTED AS WRAPPED, and its notice goes: it is no longer ready to wrap", async () => {
  TODAY = "2026-12-24";
  const { scope, ctx } = await reader();
  await wrapped(scope, 2026);
  assert.deepEqual(await getWrappedYears(ctx, undefined), {
    years: [{ year: 2026, wrapped: true }], notice: null,
  });
});

test("THE NEXT YEAR BRINGS ITS OWN NOTICE: a dismissal is for the year it named", async () => {
  TODAY = "2026-12-23";
  const { scope, ctx } = await reader();
  await dismissWrappedNotice(ctx, { year: 2026 });
  await wrapped(scope, 2026);
  TODAY = "2027-12-22";
  assert.deepEqual(await getWrappedYears(ctx, undefined), {
    years: [{ year: 2026, wrapped: true }], notice: null,
  }, "2027 has not opened on its cutoff");
  TODAY = "2027-12-23";
  assert.deepEqual(await getWrappedYears(ctx, undefined), {
    years: [{ year: 2027, wrapped: false }, { year: 2026, wrapped: true }], notice: 2027,
  }, "newest first");
});

test("ONE READER'S DISMISSAL IS NOT ANOTHER'S", async () => {
  TODAY = "2026-12-23";
  const a = await reader();
  const b = await reader();
  await dismissWrappedNotice(a.ctx, { year: 2026 });
  assert.equal((await getWrappedYears(b.ctx, undefined)).notice, 2026);
});

test("A YEAR THAT IS NOT OPEN CANNOT BE DISMISSED: there is no notice for it to hide", async () => {
  TODAY = "2026-12-22";
  const { ctx } = await reader();
  await assert.rejects(() => dismissWrappedNotice(ctx, { year: 2026 }), /no Wrapped 2026 yet/);
});

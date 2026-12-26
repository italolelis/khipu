import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";

/* ---------------------------------------------------------------------------
   THE FINANCIAL PROFILE'S THREE CARDS, THROUGH `callApi` (khipu-private#436, ADR-0033).

   Each card saves a merge patch of ITS OWN members through `updateProfile`, and the
   claim worth a test is the negative one: saving one card leaves every member of the
   other two exactly as they were. The patches are the ones the cards build
   (`lib/profile-cards.ts`), sent over HTTP so the spec checks the response too.

   THE RETIREMENT DATE IS ABOUT YOU'S since Goals and its Retirement reading left core
   (#173): it is a profile field, and Settings is where it stays editable. The other
   four retirement assumptions are asserted absent from every patch: nothing in
   Settings edits them, and a card holds a copy as old as the page.
--------------------------------------------------------------------------- */
process.env.KHIPU_KEY = "ef".repeat(32);

const { callApi } = await import("./harness");
const { scopeFor } = await import("@/lib/scope");
const { createToken } = await import("@/services/tokens");
const { sessionContext } = await import("@/services/operation");
const { aboutYouPatch, targetsPatch, thresholdsPatch, numberFromInput } =await import("@/lib/profile-cards");
import type { ProfilePatch } from "@/lib/profile";

const MERGE = "application/merge-patch+json";
const RETIREMENT = ["expectedRealReturn", "retirementMonthlyFunding",
  "targetRetirementIncome", "withdrawalRate"];

async function owner() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `pc-${scope.userId}@example.invalid` });
  const t = await createToken(sessionContext(scope), {
    signIn: { auth: "off" }, name: "agent", permissions: ["khipu.profile.read", "khipu.profile.write"],
  });
  return { headers: { authorization: `Bearer ${t.secret}` } };
}

/* The wire's own spelling, written out here and not imported: a test that borrowed the
   handler's converter would agree with it by construction. */
const snake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const upper = (v: unknown) => (typeof v === "string" ? v.toUpperCase().replace(/-/g, "_") : v);
function toWire(p: ProfilePatch): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) {
    if (k === "preferences") {
      out.preferences = Object.fromEntries(Object.entries(v as object).map(([pk, pv]) =>
        [snake(pk), pk === "riskTolerance" ? upper(pv) : pv]));
    } else if (k === "taxAnswers") out.tax_answers = v;
    else if (k === "marginalRateSource") out.marginal_rate_source = upper(v);
    else out[snake(k)] = v;
  }
  return out;
}

const send = (headers: Record<string, string>, p: ProfilePatch) =>
  callApi("PATCH", "/api/profile", { headers, raw: { body: JSON.stringify(toWire(p)), contentType: MERGE } });
const read = async (headers: Record<string, string>) =>
  (await callApi("GET", "/api/profile", { headers })).body as Record<string, unknown> & {
    preferences: Record<string, unknown>;
  };

/** Every member the three cards own, so "only its own" can be compared whole. */
const members = (p: Awaited<ReturnType<typeof read>>) => ({
  about: [p.residence, p.tax_answers, p.tax_notes, p.occupation, p.marginal_rate_source,
    p.preferences.dependants, p.preferences.net_monthly_income, p.preferences.risk_tolerance,
    p.preferences.horizon_years, p.preferences.retirement_date],
  targets: [p.preferences.target_savings_rate, p.preferences.emergency_months],
  flags: [p.preferences.high_interest_rate, p.preferences.idle_cash_rate,
    p.preferences.cash_benchmark_rate, p.preferences.concentration_warn],
});

const ok = <T extends { ok: boolean }>(r: T) => {
  assert.ok(r.ok, "the patch builder refused a valid card");
  return (r as unknown as { patch: ProfilePatch }).patch;
};

test("SAVING THE TARGETS CARD MOVES THE TARGETS AND NOTHING ELSE", async () => {
  const { headers } = await owner();
  await send(headers, { residence: "DE", taxNotes: "keep me", preferences: { dependants: 2, idleCashRate: 1.7 } });
  const before = members(await read(headers));

  const patch = ok(targetsPatch({ targetSavingsRate: 33, emergencyMonths: 9 }));
  assert.equal((await send(headers, patch)).status, 200);
  const after = members(await read(headers));

  assert.deepEqual(after.targets, [33, 9]);
  assert.deepEqual(after.about, before.about);
  assert.deepEqual(after.flags, before.flags);
});

test("SAVING THE THRESHOLDS CARD MOVES THE THRESHOLDS AND NOTHING ELSE", async () => {
  const { headers } = await owner();
  await send(headers, { residence: "DE", preferences: { targetSavingsRate: 31, dependants: 1 } });
  const before = members(await read(headers));

  const patch = ok(thresholdsPatch({
    highInterestRate: 9, idleCashRate: 0.5, cashBenchmarkRate: 3, concentrationWarn: 40,
  }));
  assert.equal((await send(headers, patch)).status, 200);
  const after = members(await read(headers));

  assert.deepEqual(after.flags, [9, 0.5, 3, 40]);
  assert.deepEqual(after.about, before.about);
  assert.deepEqual(after.targets, before.targets);
});

test("SAVING ABOUT YOU MOVES ITS MEMBERS, THE RETIREMENT DATE INCLUDED, AND LEAVES EVERYTHING ELSE", async () => {
  const { headers } = await owner();
  await send(headers, { preferences: {
    targetSavingsRate: 31, highInterestRate: 8, retirementDate: "2055-06-30", withdrawalRate: 3.5,
  } });
  const before = await read(headers);

  const patch = ok(aboutYouPatch({
    residence: "DE", answers: { jointAssessment: true }, manualRate: false, marginalRate: "",
    taxNotes: "second income abroad", occupation: "Nurse", dependants: 2, netMonthlyIncome: 4200,
    riskTolerance: "aggressive", horizonYears: 12, horizonDerived: false, retirementDate: "2050-01-31",
  }));
  assert.equal((await send(headers, patch)).status, 200);
  const after = await read(headers);

  assert.deepEqual(members(after).about,
    ["DE", { jointAssessment: true }, "second income abroad", "Nurse", "DERIVED", 2, 4200, "AGGRESSIVE", 12, "2050-01-31"]);
  assert.deepEqual(members(after).targets, members(before).targets);
  assert.deepEqual(members(after).flags, members(before).flags);
  assert.equal(after.preferences.withdrawal_rate, 3.5, "the other retirement assumptions survive");

});

test("A CARD'S PATCH NEVER NAMES A RETIREMENT ASSUMPTION OTHER THAN THE DATE", () => {
  const about = ok(aboutYouPatch({
    residence: "DE", answers: {}, manualRate: true, marginalRate: "30", taxNotes: "", occupation: "",
    dependants: 0, netMonthlyIncome: 0, riskTolerance: "moderate", horizonYears: 15, horizonDerived: false,
    retirementDate: "",
  }));
  assert.equal(about.preferences?.retirementDate, "", "a blank date is sent as none, so clearing it works");
  for (const p of [about, ok(targetsPatch({ targetSavingsRate: 20, emergencyMonths: 6 })),
    ok(thresholdsPatch({ highInterestRate: 7, idleCashRate: 1, cashBenchmarkRate: 2.5, concentrationWarn: 25 }))]) {
    for (const k of RETIREMENT) assert.ok(!(k in (p.preferences ?? {})), `${k} must not be sent from Settings`);
  }
});

test("A VALUE THAT IS NOT A NUMBER IS REFUSED BY ITS OWN CARD, AND ANOTHER CARD STILL SAVES", async () => {
  const bad = targetsPatch({ targetSavingsRate: Number.NaN, emergencyMonths: 6 });
  assert.equal(bad.ok, false);
  assert.match((bad as { message: string }).message, /savings rate/i);

  const { headers } = await owner();
  const fine = ok(thresholdsPatch({ highInterestRate: 8, idleCashRate: 1, cashBenchmarkRate: 2.5, concentrationWarn: 30 }));
  assert.equal((await send(headers, fine)).status, 200, "an invalid Targets card does not block Thresholds");
  assert.deepEqual(members(await read(headers)).flags, [8, 1, 2.5, 30]);
});

test("A MANUAL RATE OUTSIDE 0 TO 100 IS REFUSED BEFORE IT IS SENT", () => {
  const r = aboutYouPatch({
    residence: "XX", answers: {}, manualRate: true, marginalRate: "130", taxNotes: "", occupation: "",
    dependants: 0, netMonthlyIncome: 0, riskTolerance: "moderate", horizonYears: 15, horizonDerived: false,
    retirementDate: "",
  });
  assert.equal(r.ok, false);
});

const patchRaw = (headers: Record<string, string>, body: unknown) =>
  callApi("PATCH", "/api/profile", { headers, raw: { body: JSON.stringify(body), contentType: MERGE } });

test("A RETIREMENT DATE IS A REAL CALENDAR DAY OR EMPTY; ANYTHING ELSE IS REFUSED AND NOT STORED", async () => {
  const { headers } = await owner();
  assert.equal((await patchRaw(headers, { preferences: { retirement_date: "2055-06-30" } })).status, 200);
  assert.equal((await patchRaw(headers, { preferences: { retirement_date: "2026-02-30" } })).status, 422,
    "matches the shape, is not a day");
  assert.equal((await patchRaw(headers, { preferences: { retirement_date: "soon" } })).status, 400,
    "the spec's pattern catches a wrong shape first");
  assert.equal((await read(headers)).preferences.retirement_date, "2055-06-30");
  assert.equal((await patchRaw(headers, { preferences: { retirement_date: "" } })).status, 200);
  assert.equal((await read(headers)).preferences.retirement_date, "");
});

test("THE OTHER RETIREMENT NUMBERS ARE REFUSED OUT OF RANGE: 422, NOTHING STORED", async () => {
  const { headers } = await owner();
  for (const bad of [
    { expected_real_return: -100 }, { retirement_monthly_funding: -1 },
    { target_retirement_income: -1 }, { withdrawal_rate: 0 }, { withdrawal_rate: 101 },
  ]) {
    assert.equal((await patchRaw(headers, { preferences: bad })).status, 422, JSON.stringify(bad));
  }
  assert.equal((await patchRaw(headers, { preferences: { expected_real_return: 0, withdrawal_rate: 4 } })).status, 200);
});

const ABOUT = {
  residence: "XX", answers: {}, taxNotes: "", occupation: "", dependants: 0, netMonthlyIncome: 0,
  riskTolerance: "moderate", horizonYears: 15, horizonDerived: false, retirementDate: "",
} as const;

test("A TYPED MANUAL RATE OF 0 IS SAVED AS 0, AN EMPTY BOX AS NO RATE, TEXT IS REFUSED", () => {
  assert.equal(ok(aboutYouPatch({ ...ABOUT, manualRate: true, marginalRate: "0" })).marginalRate, 0);
  assert.equal(ok(aboutYouPatch({ ...ABOUT, manualRate: true, marginalRate: "" })).marginalRate, null);
  const bad = aboutYouPatch({ ...ABOUT, manualRate: true, marginalRate: "abc" });
  assert.equal(bad.ok, false);
  assert.match(bad.ok ? "" : bad.message, /must be a number/);
});

test("ABOUT YOU SENDS A TYPED RETIREMENT DATE, AND REFUSES ONE THAT IS NOT A DAY BEFORE SENDING IT", () => {
  assert.equal(ok(aboutYouPatch({ ...ABOUT, manualRate: false, marginalRate: "", retirementDate: " 2051-03-31 " }))
    .preferences?.retirementDate, "2051-03-31");
  const bad = aboutYouPatch({ ...ABOUT, manualRate: false, marginalRate: "", retirementDate: "2051-02-30" });
  assert.equal(bad.ok, false);
  assert.match(bad.ok ? "" : bad.message, /retirement date/i);
});

test("A CLEARED NUMBER FIELD READS AS NOT A NUMBER AND IS REFUSED, NOT SAVED AS 0", () => {
  assert.ok(Number.isNaN(numberFromInput("")));
  assert.equal(numberFromInput("4.5"), 4.5);
  const bad = targetsPatch({ targetSavingsRate: numberFromInput(""), emergencyMonths: 6 });
  assert.equal(bad.ok, false);
  assert.match(bad.ok ? "" : bad.message, /Target savings rate must be a number/);
});

/* ---------------------------------------------------------------------------
   OCCUPATION (#57, ADR-0037): saved from About you, beside residence, and read back.
--------------------------------------------------------------------------- */

test("THE CARD SENDS A TRIMMED OCCUPATION, AND A BLANK BOX CLEARS IT", () => {
  assert.equal(ok(aboutYouPatch({ ...ABOUT, manualRate: false, marginalRate: "", occupation: "  Teacher " })).occupation,
    "Teacher");
  const cleared = ok(aboutYouPatch({ ...ABOUT, manualRate: false, marginalRate: "", occupation: "   " }));
  assert.equal(cleared.occupation, null, "null, not an empty string: only null clears over the wire");
});

test("AN OCCUPATION IS SET, CHANGED AND CLEARED OVER THE API, AND SURVIVES ANOTHER CARD'S SAVE", async () => {
  const { headers } = await owner();
  assert.equal((await read(headers)).occupation, null);

  assert.equal((await send(headers, { occupation: "Software engineer" })).status, 200);
  assert.equal((await read(headers)).occupation, "Software engineer");
  assert.equal((await send(headers, { occupation: "Nurse" })).status, 200);
  assert.equal((await read(headers)).occupation, "Nurse");

  assert.equal((await send(headers, ok(targetsPatch({ targetSavingsRate: 25, emergencyMonths: 6 })))).status, 200);
  assert.equal((await read(headers)).occupation, "Nurse", "the Targets card does not touch it");

  assert.equal((await send(headers, { occupation: null })).status, 200);
  assert.equal((await read(headers)).occupation, null);
});

test("AN OCCUPATION OVER THE LIMIT IS REFUSED OVER THE API AND NOT STORED", async () => {
  const { headers } = await owner();
  await send(headers, { occupation: "Pilot" });
  assert.equal((await send(headers, { occupation: "x".repeat(121) })).status, 400, "the spec's maxLength");
  assert.equal((await read(headers)).occupation, "Pilot");
});

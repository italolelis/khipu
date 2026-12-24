import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { saveProfile } from "@/lib/profile";
import { yearOccupation } from "@/lib/tax/occupation";
import { OperationNotFound, OperationRefused, sessionContext } from "@/services/operation";
import { getProfile, updateProfile } from "@/services/profile";
import { createAccount } from "@/services/accounts";
import { createManualTransaction } from "@/services/transactions";
import { getTaxPack, setTaxResidence, updateTaxFiling, updateTaxOccupation } from "@/services/tax";

/* ---------------------------------------------------------------------------
   THE YEAR'S OCCUPATION, THROUGH THE TAX OPERATIONS (#61, spec #55, ADR-0037).

   The profile holds what the reader does for a living today; a Tax year holds
   what they CONFIRMED for that year, and the two are allowed to differ. What is
   asserted is what a reader sees: the profile's value offered until they confirm,
   a year's own value that leaves the profile alone, a confirmation that no later
   profile edit moves, and a Filed year that keeps the occupation it was prepared
   under. Invented values only.
--------------------------------------------------------------------------- */

const YEAR = 2024;

async function reader(occupation: string | null = "Software engineer") {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `occ-${scope.userId}@example.invalid` });
  await saveProfile(scope, { residence: "DE", occupation });
  const ctx = sessionContext(scope);
  await setTaxResidence(ctx, { year: YEAR, country: "DE", changedResidence: false });
  const acct = await createAccount(ctx, { name: "Current", kind: "cash", currency: "EUR" });
  await createManualTransaction(ctx, { accountId: acct.id, date: `${YEAR}-06-01`, amount: -10, description: "Bread" });
  return { scope, ctx };
}

async function packOf(ctx: ReturnType<typeof sessionContext>, year = YEAR) {
  const p = await getTaxPack(ctx, { year });
  assert.equal(p.kind, "PACK");
  if (p.kind !== "PACK") throw new Error("unreachable");
  return p;
}

test("A YEAR NOBODY HAS CONFIRMED OFFERS THE PROFILE'S OCCUPATION AND IS NOT CONFIRMED", async () => {
  const { ctx } = await reader("Software engineer");
  const p = await packOf(ctx);
  assert.deepEqual(p.occupation, { confirmed: null, profile: "Software engineer" });
});

test("A READER WHO HAS SAID NOTHING IS OFFERED NOTHING, NOT A GUESS", async () => {
  const { ctx } = await reader(null);
  assert.deepEqual((await packOf(ctx)).occupation, { confirmed: null, profile: null });
});

test("CONFIRMING STORES THE VALUE ON THE YEAR, AND A LATER PROFILE EDIT DOES NOT MOVE IT", async () => {
  const { ctx } = await reader("Software engineer");
  const out = await updateTaxOccupation(ctx, { year: YEAR, occupation: "Software engineer" });
  assert.deepEqual(out, { year: YEAR, occupation: "Software engineer" });
  await updateProfile(ctx, { occupation: "Nurse" });
  assert.deepEqual((await packOf(ctx)).occupation, { confirmed: "Software engineer", profile: "Nurse" });
});

test("A VALUE FOR THIS YEAR ALONE LEAVES THE PROFILE UNCHANGED", async () => {
  const { ctx } = await reader("Software engineer");
  await updateTaxOccupation(ctx, { year: YEAR, occupation: "  Teacher " });
  assert.equal((await getProfile(ctx, undefined)).occupation, "Software engineer");
  assert.equal((await packOf(ctx)).occupation.confirmed, "Teacher", "trimmed, and the year's own");
});

test("EACH YEAR CONFIRMS ITS OWN", async () => {
  const { ctx } = await reader();
  await setTaxResidence(ctx, { year: YEAR - 1, country: "DE", changedResidence: false });
  await updateTaxOccupation(ctx, { year: YEAR, occupation: "Teacher" });
  await updateTaxOccupation(ctx, { year: YEAR - 1, occupation: "Student" });
  assert.equal((await packOf(ctx, YEAR)).occupation.confirmed, "Teacher");
  assert.equal((await packOf(ctx, YEAR - 1)).occupation.confirmed, "Student");
});

test("A BLANK VALUE TAKES THE CONFIRMATION BACK, AND THE YEAR IS UNCONFIRMED AGAIN", async () => {
  const { ctx } = await reader();
  await updateTaxOccupation(ctx, { year: YEAR, occupation: "Teacher" });
  const out = await updateTaxOccupation(ctx, { year: YEAR, occupation: "   " });
  assert.deepEqual(out, { year: YEAR, occupation: null });
  assert.equal((await packOf(ctx)).occupation.confirmed, null);
  await updateTaxOccupation(ctx, { year: YEAR, occupation: "Teacher" });
  assert.equal((await updateTaxOccupation(ctx, { year: YEAR, occupation: null })).occupation, null);
});

test("A TOO LONG OCCUPATION, A YEAR WITH NO PACK AND A YEAR NOT BEGUN ARE REFUSED", async () => {
  const { ctx } = await reader();
  await assert.rejects(updateTaxOccupation(ctx, { year: YEAR, occupation: "x".repeat(121) }), OperationRefused);
  await assert.rejects(updateTaxOccupation(ctx, { year: 2010, occupation: "Teacher" }), OperationRefused, "no residence recorded, so no pack");
  await assert.rejects(updateTaxOccupation(ctx, { year: 2999, occupation: "Teacher" }), OperationNotFound);
});

test("A FILED YEAR KEEPS THE OCCUPATION IT WAS PREPARED UNDER, WHATEVER IS CONFIRMED OR EDITED AFTER", async () => {
  const { ctx } = await reader("Software engineer");
  await updateTaxOccupation(ctx, { year: YEAR, occupation: "Software engineer" });
  await updateTaxFiling(ctx, { year: YEAR, filed: true });
  await updateProfile(ctx, { occupation: "Nurse" });
  await updateTaxOccupation(ctx, { year: YEAR, occupation: "Teacher" });
  const p = await packOf(ctx);
  assert.equal(p.state, "FILED");
  assert.equal(p.filing?.occupation, "Software engineer", "the snapshot, not today's");
  assert.equal(p.occupation.confirmed, "Teacher", "what is confirmed now is shown beside it");
});

test("A YEAR FILED WITH NO OCCUPATION CONFIRMED SAYS SO, AND DOES NOT BORROW THE PROFILE'S", async () => {
  const { ctx } = await reader("Software engineer");
  await updateTaxFiling(ctx, { year: YEAR, filed: true });
  assert.equal((await packOf(ctx)).filing?.occupation, null);
});

test("FILING AGAIN RE-BASELINES THE OCCUPATION, AS IT DOES THE FIGURES", async () => {
  const { ctx } = await reader();
  await updateTaxOccupation(ctx, { year: YEAR, occupation: "Teacher" });
  await updateTaxFiling(ctx, { year: YEAR, filed: true });
  await updateTaxOccupation(ctx, { year: YEAR, occupation: "Lecturer" });
  await updateTaxFiling(ctx, { year: YEAR, filed: true });
  assert.equal((await packOf(ctx)).filing?.occupation, "Lecturer");
});

test("A READER OF THE YEAR'S OCCUPATION, FOR THE PROPOSAL RUN, TELLS CONFIRMED FROM NOT", async () => {
  const { scope, ctx } = await reader("Software engineer");
  assert.deepEqual(await yearOccupation(scope, YEAR), { kind: "unconfirmed", profile: "Software engineer" });
  await updateTaxOccupation(ctx, { year: YEAR, occupation: "Teacher" });
  assert.deepEqual(await yearOccupation(scope, YEAR), { kind: "confirmed", value: "Teacher" });
});

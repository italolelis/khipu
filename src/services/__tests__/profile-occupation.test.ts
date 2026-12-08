import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { OperationRefused, sessionContext } from "@/services/operation";
import { getProfile, updateProfile } from "@/services/profile";

/* ---------------------------------------------------------------------------
   OCCUPATION IS AN ABOUT-YOU FACT (ADR-0037, #57): free text beside residence, which
   the Work expense proposal later reads. It is written through the same Operation as
   the rest of the profile, so these hold the three things a reader does with it (set,
   change, clear) and the two things that must not happen: another member's patch
   wiping it, and a blank box being stored as a real occupation.
--------------------------------------------------------------------------- */

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `occ-${scope.userId}@example.invalid` });
  return sessionContext(scope);
}

test("A READER WHO NEVER SET AN OCCUPATION HAS NONE", async () => {
  assert.equal((await getProfile(await fresh(), undefined)).occupation, null);
});

test("AN OCCUPATION IS SET, CHANGED AND CLEARED", async () => {
  const ctx = await fresh();
  assert.equal((await updateProfile(ctx, { occupation: "Software engineer" })).profile.occupation,
    "Software engineer");
  assert.equal((await updateProfile(ctx, { occupation: "Nurse" })).profile.occupation, "Nurse");
  const cleared = await updateProfile(ctx, { occupation: null });
  assert.equal(cleared.profile.occupation, null);
  assert.equal((await getProfile(ctx, undefined)).occupation, null, "cleared in storage, not only in the reply");
});

test("A PATCH THAT DOES NOT NAME THE OCCUPATION LEAVES IT, AND AN OCCUPATION PATCH LEAVES THE REST", async () => {
  const ctx = await fresh();
  await updateProfile(ctx, { residence: "DE", taxNotes: "kept", occupation: "Teacher" });
  const other = await updateProfile(ctx, { currency: "USD" });
  assert.equal(other.profile.occupation, "Teacher");

  const only = await updateProfile(ctx, { occupation: "Electrician" });
  assert.equal(only.profile.residence, "DE");
  assert.equal(only.profile.taxNotes, "kept");
  assert.equal(only.profile.currency, "USD");
});

test("WHITESPACE IS TRIMMED AND A BLANK OCCUPATION IS NO OCCUPATION", async () => {
  const ctx = await fresh();
  assert.equal((await updateProfile(ctx, { occupation: "  Carpenter  " })).profile.occupation, "Carpenter");
  assert.equal((await updateProfile(ctx, { occupation: "   " })).profile.occupation, null);
});

test("AN OCCUPATION BEYOND A SENSIBLE LENGTH IS REFUSED, AND NOT STORED", async () => {
  const ctx = await fresh();
  await updateProfile(ctx, { occupation: "Pilot" });
  await assert.rejects(updateProfile(ctx, { occupation: "x".repeat(121) }), OperationRefused);
  assert.equal((await getProfile(ctx, undefined)).occupation, "Pilot");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { sessionContext } from "@/services/operation";
import { updateProfile } from "@/services/profile";

/* ---------------------------------------------------------------------------
   The Preferences tab's currency picker writes ONE key through `updateProfile`
   (khipu-private#433). It has never seen the Financial profile form, so the write is safe
   only if `{ currency }` merges over what is stored: this saves a residence, a
   preference and a tax note first, and asserts the currency change leaves them.
--------------------------------------------------------------------------- */

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `cur-${scope.userId}@example.invalid` });
  return sessionContext(scope);
}

test("A CURRENCY-ONLY PATCH CHANGES THE CURRENCY AND NOTHING ELSE", async () => {
  const ctx = await fresh();
  await updateProfile(ctx, {
    residence: "DE", taxNotes: "kept", preferences: { dateFormat: "dmy-dot", aiEnabled: false },
  });

  const { profile } = await updateProfile(ctx, { currency: "USD" });
  assert.equal(profile.currency, "USD");
  assert.equal(profile.residence, "DE");
  assert.equal(profile.taxNotes, "kept");
  assert.equal(profile.preferences.dateFormat, "dmy-dot");
  assert.equal(profile.preferences.aiEnabled, false);
});

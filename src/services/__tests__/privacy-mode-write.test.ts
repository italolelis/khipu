import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { sessionContext } from "@/services/operation";
import { updateProfile } from "@/services/profile";

/* ---------------------------------------------------------------------------
   The app bar's eye writes ONE key through `updateProfile` (khipu-private#376).

   `setPrivacyMode` in `app/profile/actions.ts` sends `{ preferences: { privacyMode } }`
   and nothing else, from a button that has never seen the other switches. That is
   safe only if a one-key patch merges over what is stored, so this writes the other
   preferences first and asserts the eye leaves them alone, in both directions.
--------------------------------------------------------------------------- */

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `pv-${scope.userId}@example.invalid` });
  return sessionContext(scope);
}

test("A ONE-KEY PRIVACY PATCH PERSISTS AND LEAVES THE OTHER PREFERENCES ALONE", async () => {
  const ctx = await fresh();
  await updateProfile(ctx, { preferences: { fetchLogos: false, compactNumbers: true, dateFormat: "dmy-dot" } });

  const on = await updateProfile(ctx, { preferences: { privacyMode: true } });
  assert.equal(on.profile.preferences.privacyMode, true);
  assert.equal(on.profile.preferences.fetchLogos, false);
  assert.equal(on.profile.preferences.compactNumbers, true);
  assert.equal(on.profile.preferences.dateFormat, "dmy-dot");

  const off = await updateProfile(ctx, { preferences: { privacyMode: false } });
  assert.equal(off.profile.preferences.privacyMode, false);
  assert.equal(off.profile.preferences.fetchLogos, false);
  assert.equal(off.profile.preferences.dateFormat, "dmy-dot");
});

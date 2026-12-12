import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { OperationRefused, sessionContext } from "@/services/operation";
import { createSubscription, updateSubscription } from "@/services/subscriptions";

/* ---------------------------------------------------------------------------
   A cancellation link set by hand is held to the rule the researched one is.

   `docs/roadmap.md` says a cancellation link is only offered when it is on the
   provider's own domain, and `validateTerms` enforced that for the AI path
   alone. The edit path (an API token, an agent, the form) stored whatever it was
   given, and the dialog renders it behind the provider's logo and the word
   "cancel". Each test is a link that used to be stored and no longer is.
--------------------------------------------------------------------------- */

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `cancel-${scope.userId}@example.invalid` });
  return { scope, ctx: sessionContext(scope) };
}

const GYM = { name: "Gym", amount: 30, cycle: "monthly" as const, domain: "gym.example" };

test("a cancel link must be https and on the subscription's own website", async () => {
  const { ctx } = await fresh();
  const made = await createSubscription(ctx, { input: GYM });

  for (const url of [
    "https://evil.example/cancel", "http://gym.example/cancel", "javascript:alert(1)",
    "https://gym.example.evil.example/", "//gym.example/x", "gym.example/cancel",
  ]) {
    await assert.rejects(
      updateSubscription(ctx, { id: made.id, patch: { cancelUrl: url } }),
      (e: unknown) => e instanceof OperationRefused && /cancel/i.test(e.message),
      url,
    );
  }
  const ok = await updateSubscription(ctx, { id: made.id, patch: { cancelUrl: "https://www.gym.example/account/cancel" } });
  assert.equal(ok.subscription.cancelUrl, "https://www.gym.example/account/cancel");

  const cleared = await updateSubscription(ctx, { id: made.id, patch: { cancelUrl: null } });
  assert.equal(cleared.subscription.cancelUrl, null);
});

test("a cancel link on creation is held to the same rule, and needs a recorded website", async () => {
  const { ctx } = await fresh();
  await assert.rejects(
    createSubscription(ctx, { input: { ...GYM, cancelUrl: "https://evil.example/" } }),
    OperationRefused,
  );
  await assert.rejects(
    createSubscription(ctx, { input: { name: "No site", amount: 5, cycle: "monthly", cancelUrl: "https://x.example/" } }),
    /website|domain/i,
  );
  await createSubscription(ctx, { input: { ...GYM, cancelUrl: "https://gym.example/cancel" } });
});

test("a link too long to be a link is refused", async () => {
  const { ctx } = await fresh();
  const made = await createSubscription(ctx, { input: GYM });
  await assert.rejects(
    updateSubscription(ctx, { id: made.id, patch: { cancelUrl: `https://gym.example/${"a".repeat(2_000)}` } }),
    /2000/,
  );
});


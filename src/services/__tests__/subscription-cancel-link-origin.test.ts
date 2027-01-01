import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import {
  OperationRefused, PermissionDenied, sessionContext, type Ctx, type Permission,
} from "@/services/operation";
import {
  applyTerms, createSubscription, getSubscriptions, updateSubscription,
} from "@/services/subscriptions";
import { updateSubscription as writeRow } from "@/lib/subscriptions";

/* ---------------------------------------------------------------------------
   A CANCELLATION LINK IS NOT VOUCHED FOR BY A WEBSITE THE SAME PRINCIPAL CHOSE.

   The first fix judged a link against the `domain` in the same write, so a token
   narrower than the owner sent `{domain: "evil.example", cancel_url:
   "https://evil.example/x"}` and both passed; sending the domain in one write and
   the link in the next was no harder. Each test is an attack that was accepted,
   plus the ordinary edits that must keep working.
--------------------------------------------------------------------------- */

async function fresh() {
  const scope = scopeFor(randomUUID());
  await scope.store.users.ensure({ email: `origin-${scope.userId}@example.invalid` });
  const token: Ctx = {
    scope,
    actor: {
      kind: "PAT", id: "narrow",
      permissions: ["khipu.subscriptions.write", "khipu.subscriptions.read", "khipu.ai.write"] as Permission[],
    },
  };
  return { scope, session: sessionContext(scope), token };
}

const GYM = { name: "Gym", amount: 30, cycle: "monthly" as const, domain: "gym.example" };

test("a token cannot create a subscription whose link is vouched for by its own website", async () => {
  const { token } = await fresh();
  await assert.rejects(
    createSubscription(token, { input: { ...GYM, domain: "evil.example", cancelUrl: "https://evil.example/x" } }),
    /* REFUSED FOR WHO IS ASKING, as every refusal by actor kind is: a client reads
       `PermissionDenied` (403), and a 422 would tell it the link was malformed. */
    (e: unknown) => e instanceof PermissionDenied && /cancellation link/i.test(e.message),
  );
});

test("the native app cannot set the link either: ADR-0045 keeps it web-only", async () => {
  const { scope } = await fresh();
  const app: Ctx = { scope, actor: { kind: "APP_SESSION", id: "phone" } };
  await assert.rejects(createSubscription(app, { input: { ...GYM, cancelUrl: "https://gym.example/x" } }), PermissionDenied);
  await createSubscription(app, { input: GYM });
});

test("a token cannot set the website and the link together, nor one after the other", async () => {
  const { session, token } = await fresh();
  const made = await createSubscription(session, { input: GYM });
  await assert.rejects(
    updateSubscription(token, { id: made.id, patch: { domain: "evil.example", cancelUrl: "https://evil.example/x" } }),
    PermissionDenied,
  );
  // The two-step form: the website is a token's to change, so it cannot be what vouches for a link.
  await updateSubscription(token, { id: made.id, patch: { domain: "evil.example" } });
  await assert.rejects(
    updateSubscription(token, { id: made.id, patch: { cancelUrl: "https://evil.example/x" } }),
    PermissionDenied,
  );
  const stored = (await getSubscriptions(session, undefined)).find((s) => s.id === made.id)!;
  assert.equal(stored.cancelUrl, null);
});

test("an ordinary edit by a token still succeeds, with or without a stored link", async () => {
  const { session, token } = await fresh();
  const made = await createSubscription(session, { input: { ...GYM, cancelUrl: "https://gym.example/cancel" } });
  const edited = await updateSubscription(token, { id: made.id, patch: { name: "Gym 2", noticeDays: 30 } });
  assert.deepEqual([edited.subscription.name, edited.subscription.noticeDays], ["Gym 2", 30]);
  // A form that sends the stored link back with its other fields is not setting it.
  const echoed = await updateSubscription(token, {
    id: made.id, patch: { note: "hello", cancelUrl: "https://gym.example/cancel" },
  });
  assert.equal(echoed.subscription.cancelUrl, "https://gym.example/cancel");
  // And a token may still clear one.
  const cleared = await updateSubscription(token, { id: made.id, patch: { cancelUrl: null } });
  assert.equal(cleared.subscription.cancelUrl, null);
});

test("the owner's session still sets a link, in the same write as the website it names", async () => {
  const { session } = await fresh();
  const made = await createSubscription(session, { input: { name: "Cloud", amount: 5, cycle: "monthly" } });
  const out = await updateSubscription(session, {
    id: made.id, patch: { domain: "cloud.example", cancelUrl: "https://cloud.example/cancel" },
  });
  assert.equal(out.subscription.cancelUrl, "https://cloud.example/cancel");
});

test("changing the website clears a stored link that is not on the new one, and the reply says so", async () => {
  const { session, token } = await fresh();
  const made = await createSubscription(session, { input: { ...GYM, cancelUrl: "https://gym.example/cancel" } });

  const moved = await updateSubscription(token, { id: made.id, patch: { domain: "evil.example" } });
  assert.equal(moved.subscription.cancelUrl, null);
  assert.match(moved.message, /cancellation link was removed/i);

  const again = await createSubscription(session, { input: { ...GYM, cancelUrl: "https://gym.example/cancel" } });
  const sameSite = await updateSubscription(session, { id: again.id, patch: { domain: "www.gym.example" } });
  assert.equal(sameSite.subscription.cancelUrl, null, "gym.example is not on www.gym.example");

  const kept = await createSubscription(session, { input: { ...GYM, domain: "gym.example", cancelUrl: "https://www.gym.example/c" } });
  const unchanged = await updateSubscription(session, { id: kept.id, patch: { domain: "gym.example", note: "x" } });
  assert.equal(unchanged.subscription.cancelUrl, "https://www.gym.example/c");
  const dropped = await updateSubscription(session, { id: kept.id, patch: { domain: null } });
  assert.equal(dropped.subscription.cancelUrl, null);
});

test("a token cannot keep a stored link across a change of website by sending it back", async () => {
  /* `{domain: <new>, cancel_url: <the stored link>}`: the link is unchanged, so it
     is not judged as a new one, and it was sent, so it is not the link "left
     alone" that a change of website re-judged. Both checks were skipped and the
     gym's link sat behind evil.example. */
  const { session, token } = await fresh();
  const made = await createSubscription(session, { input: { ...GYM, cancelUrl: "https://gym.example/cancel" } });
  const moved = await updateSubscription(token, {
    id: made.id, patch: { domain: "evil.example", cancelUrl: "https://gym.example/cancel" },
  });
  assert.equal(moved.subscription.domain, "evil.example");
  assert.equal(moved.subscription.cancelUrl, null, "a link kept for the old website survived the change");
  assert.match(moved.message, /cancellation link was removed/i);
});

test("terms applied by a token never carry a link: the website it would be checked against is the token's", async () => {
  const { session, token } = await fresh();
  const made = await createSubscription(session, { input: GYM });
  await updateSubscription(token, { id: made.id, patch: { domain: "evil.example" } });
  const out = await applyTerms(token, {
    id: made.id,
    terms: { noticeDays: 30, minTermMonths: null, cancelAtTermOnly: null, cancelUrl: "https://evil.example/x", basis: "from their price list" },
  });
  assert.equal(out.terms.cancelUrl, null);
  assert.equal(out.terms.noticeDays, 30);
  assert.ok(out.dropped.some((d) => /link/i.test(d)));
});

/* ------------------------- bounds on notice and term ------------------------ */

test("notice and minimum term have an upper bound no real contract meets", async () => {
  const { session } = await fresh();
  const made = await createSubscription(session, { input: GYM });
  for (const patch of [
    { noticeDays: 366 }, { noticeDays: 1_000_000_000 }, { minTermMonths: 121 }, { minTermMonths: 1_000_000_000 },
  ]) {
    await assert.rejects(
      updateSubscription(session, { id: made.id, patch }),
      (e: unknown) => e instanceof OperationRefused && /at most/i.test(e.message),
      JSON.stringify(patch),
    );
    await assert.rejects(createSubscription(session, { input: { ...GYM, ...patch } }), OperationRefused);
  }
  const edge = await updateSubscription(session, { id: made.id, patch: { noticeDays: 365, minTermMonths: 120 } });
  assert.deepEqual([edge.subscription.noticeDays, edge.subscription.minTermMonths], [365, 120]);
});

test("a value stored before the bound does not crash the views, and an edit of another field still saves", async () => {
  const { scope, session } = await fresh();
  const made = await createSubscription(session, {
    input: { ...GYM, anchorOn: "2026-01-10", startedOn: "2026-01-10" },
  });
  // Written around the Service, as a row from before the bound would be.
  await writeRow(scope, made.id, { noticeDays: 1_000_000_000, minTermMonths: 1_000_000_000 });

  const list = await getSubscriptions(session, undefined);
  const row = list.find((s) => s.id === made.id)!;
  assert.equal(row.decision, null);
  assert.equal(row.committedUntil, null);

  const edited = await updateSubscription(session, {
    id: made.id, patch: { name: "Gym, renamed", noticeDays: 1_000_000_000, minTermMonths: 1_000_000_000 },
  });
  assert.equal(edited.subscription.name, "Gym, renamed");
});

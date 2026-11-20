import assert from "node:assert/strict";
import { test } from "node:test";
import { commitmentSignal } from "@/lib/signals";
import type { Insight, InsightKind } from "@/lib/subscriptions/insights";

/* ---------------------------------------------------------------------------
   Folding the commitments engine into the cross-domain ranking.

   THERE WERE TWO RANKED-ADVICE ENGINES AND THEY COULD NOT SEE EACH OTHER.
   `subscriptions/insights.ts` has produced findings with a money figure since
   Subscriptions was built, and they reached exactly one page — so "€152 a year
   you could cancel" was invisible to the view reporting a €40 allowance gap.

   WHAT THIS FILE GUARDS IS NOT THAT THE FOLD HAPPENED. It is which side of the
   report each kind lands on, which is the only part that can be got quietly
   wrong: `signals.ts` opens by refusing to fake comparability, and the fastest
   way to break that is to read `impact > 0` as "this is a yearly saving". Three
   kinds carry a per-year figure by construction and three do not, and the
   difference is invisible in the number itself.
--------------------------------------------------------------------------- */

const insight = (over: Partial<Insight> = {}): Insight => ({
  kind: "price-rose",
  subscriptionId: 7, ids: [7],
  title: "Netflix went up 12%",
  detail: "From 15.99 to 17.99 on 2026-03-01.",
  impact: 24, currency: "EUR", daysLeft: null, tone: "warn",
  ...over,
});

test("A PER-YEAR FIGURE IS MONEY ON THE TABLE, and carries the value that ranks it", () => {
  for (const kind of ["price-rose", "annual-cheaper", "trial-ending"] as InsightKind[]) {
    const s = commitmentSignal(insight({ kind, impact: 24 }));
    assert.equal(s.annualValue, 24, `${kind} lost its annual value`);
    assert.equal(s.severity, undefined, `${kind} carries a severity as well as a value`);
    assert.equal(s.domain, "commitments");
    assert.match(s.basedOn.join(" "), /a year/, `${kind} does not say the figure is annual`);
  }
});

test("A FIGURE THAT IS NOT A YEARLY ONE IS NEVER GIVEN AN ANNUAL VALUE", () => {
  /* `notice-due` carries `costOfMissing` — one lock-in term, which may be two
     years. Dividing it by the term to make it comparable would be exactly the
     invented comparability `signals.ts` refuses by name, and it would sort a
     one-off commitment above a recurring yield of the same size. */
  const notice = commitmentSignal(insight({
    kind: "notice-due", impact: 296, daysLeft: 40,
  }));
  assert.equal(notice.annualValue, undefined,
    "a lock-in cost was filed as a yearly saving");
  assert.ok(notice.severity, "a finding with no annual value must carry a severity to rank by");
  assert.match(notice.basedOn.join(" "), /at stake/,
    "the figure is presented as a yearly saving rather than as an exposure");

  /* And `stopped` carries what the service costs, but the finding is "your
     payment may have failed" — not money you are about to save. */
  const stopped = commitmentSignal(insight({ kind: "stopped", impact: 120, daysLeft: null }));
  assert.equal(stopped.annualValue, undefined);
});

test("A GAP IN THE DATA HAS NO VALUE AND SAYS WHAT IT COUNTED", () => {
  const s = commitmentSignal(insight({
    kind: "terms-unknown", subscriptionId: null, ids: [1, 2, 3], impact: 0, daysLeft: null,
  }));

  assert.equal(s.annualValue, undefined);
  assert.deepEqual(s.basedOn, ["3 commitments"]);
  assert.match(s.id, /^commitment-terms-unknown-1-2-3$/,
    "a finding about a set needs an id built from the set, or two of them collide");
});

test("THE DEADLINE BECOMES SEVERITY, so an expiring decision outranks a distant one", () => {
  /* The subscriptions module's own argument: a saving that expires on Thursday
     is worth more attention than a larger one that will still be there next
     month. Mapping onto the severity scale already in use puts the urgent ones
     at the top of `worthAttention` without giving this report a third ordering
     rule. */
  const at = (daysLeft: number | null) =>
    commitmentSignal(insight({ kind: "notice-due", impact: 100, daysLeft })).severity;

  assert.equal(at(3), "critical");
  assert.equal(at(14), "critical");
  assert.equal(at(15), "high");
  assert.equal(at(30), "high");
  assert.equal(at(45), "medium");
  assert.equal(at(null), "medium", "a finding with no deadline still has to rank somewhere");
});

test("EVERY ROW POINTS AT THE PAGE THAT CAN ACT ON IT", () => {
  assert.equal(commitmentSignal(insight()).href, "/subscriptions");
});

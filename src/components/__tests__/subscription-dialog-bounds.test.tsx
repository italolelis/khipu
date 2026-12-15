import assert from "node:assert/strict";
import { test } from "node:test";
import { mockNavigation, render } from "@/views/__tests__/render";
import type { Subscription } from "@/lib/subscriptions";

mockNavigation("/subscriptions");

const { SubscriptionDialog } = await import("@/components/subscriptions/SubscriptionDialog");

/* ---------------------------------------------------------------------------
   A stored notice no contract has does not take the edit dialog down.

   The Service bounds notice and term now (`MAX_NOTICE_DAYS`), and the list reads
   a row stored before the bound as "no deadline". The dialog did its own
   arithmetic: `addDays(nextCharge, -noticeDays)` over a billion days is a date
   `toISOString` throws on, so opening that one row's dialog crashed the page,
   which is also the only place the value can be corrected.
--------------------------------------------------------------------------- */

const stored = (noticeDays: number): Subscription => ({
  id: 1, userId: "u1", name: "Gym", matchKey: "gym|EUR",
  kind: "contract", status: "active",
  categoryId: null, accountId: null,
  amount: 30, currency: "EUR", cycle: "monthly",
  anchorOn: "2026-11-04", startedOn: null, endedOn: null,
  noticeDays, minTermMonths: null, cancelAtTermOnly: false, rollover: "monthly",
  trialEndsOn: null, trialAmount: null,
  annualPrice: null, cancelUrl: null, reference: null, providerContact: null,
  domain: null, termsSource: "you", termsNote: null, note: null,
  createdAt: 1_760_000_000, updatedAt: 1_760_000_000,
  observed: {
    charges: 1, first: "2026-10-04", last: "2026-10-04",
    lifetimePaid: 30, priceRose: null, overdueDays: 0,
  },
  effectiveAmount: 30, decision: null, committedUntil: null,
  perYear: 360, perMonth: 30,
});

const dialog = (existing: Subscription) => render(
  <SubscriptionDialog
    existing={existing} categories={[]} accounts={[]} currencies={[{ code: "EUR", name: "Euro", convertible: true, inUse: true }]}
    onClose={() => {}} onSaved={() => {}}
  />,
);

test("A STORED OUT-OF-RANGE NOTICE OPENS THE DIALOG WITH NO DEADLINE, AND THE VALUE STAYS EDITABLE", () => {
  const html = dialog(stored(1_000_000_000));
  assert.doesNotMatch(html, /last day to stop it/i, "a deadline was invented from a notice no contract has");
  assert.match(html, /value="1000000000"/, "the stored value is not in the form to be corrected");
});

test("AN ORDINARY NOTICE STILL SHOWS ITS DEADLINE", () => {
  /* Next charge 2026-12-04, thirty days' notice: the last day is 2026-11-04. */
  const html = dialog(stored(30));
  assert.match(html, /last day to stop it[\s\S]*?2026-11-04/i);
});

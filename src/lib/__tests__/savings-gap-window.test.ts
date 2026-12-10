import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { scopeFor } from "@/lib/scope";
import { computeSignals } from "@/lib/signals";
import { baselineFor } from "@/lib/baseline-read";
import { spanOf } from "@/lib/overview-period";

/* ---------------------------------------------------------------------------
   THE SAVINGS-RATE FINDING NAMES THE MONTHS IT IS A RATE OF.

   Found in testing: Insights stated a savings rate against its target while the
   Overview stated an invested share a few clicks away, and neither said which
   months it meant. The finding is a typical month of the last closed months
   (`lib/baseline.ts`); the Overview's tiles are a window the reader picked. Two
   honest figures disagreeing reads as one wrong one until each names its window.
   Invented figures.
--------------------------------------------------------------------------- */

const scope = scopeFor(randomUUID());
await scope.store.users.ensure({ email: `gap-window-${scope.userId}@example.invalid` });
const bank = (await scope.store.accounts.create({
  sourceKey: `gap-window-${scope.userId}`, name: "Current", institution: "bunq", kind: "checking", currency: "EUR",
})).id;

/* Five months ending last month, each with a salary and groceries and nothing
   invested: a rate of 0 against the default target, so the finding fires. */
const now = new Date();
let seq = 0;
for (let back = 5; back >= 1; back--) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
  const ym = d.toISOString().slice(0, 7);
  await scope.store.transactions.create({
    accountId: bank, date: `${ym}-03`, amount: 3_000, currency: "EUR", description: "Salary",
    counterparty: "Example Employer", externalId: `gw-${seq++}`,
  });
  await scope.store.transactions.create({
    accountId: bank, date: `${ym}-14`, amount: -900, currency: "EUR", description: "Groceries",
    counterparty: "Example Grocer", externalId: `gw-${seq++}`,
  });
}

test("THE SAVINGS-GAP FINDING NAMES THE MONTHS ITS TYPICAL MONTH IS OF", async () => {
  const report = await computeSignals(scope);
  const gap = [...report.worthMoney, ...report.worthAttention].find((s) => s.id === "savings-gap");
  assert.ok(gap, "a month with a salary and nothing invested must raise the finding");
  const months = (await baselineFor(scope)).baseline.months;
  assert.ok(months.length > 0);
  const window = spanOf(months);
  assert.ok(gap!.detail.includes(window), `${gap!.detail} should name ${window}`);
  assert.ok(gap!.basedOn.some((b) => b.includes(window)), "the figure's own basis names it too");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { createEmployer, createGrant } from "@/lib/equity-records";
import { addMonths } from "@/lib/holding-period";
import { computeSignals } from "@/lib/signals";

/* ---------------------------------------------------------------------------
   Employer equity findings, as `computeSignals` actually delivers them.

   `equity-signal.test.ts` hands the judgement literals; this file proves the
   WIRING: that the Grants and the employer's price are read through the store
   and reach the report on the side of it that carries no money. The two things
   that would go wrong silently are a finding ranked into "on the table" and a
   finding about somebody else's Grant, so both are asserted.

   THE CLOCK IS THE REAL ONE, as in `buildSignals`, so the dates are built from
   today rather than written down: the first of a month between one and two
   months ahead is a cliff that can never clamp to a shorter month.
--------------------------------------------------------------------------- */

const today = new Date().toISOString().slice(0, 10);
const cliffDay = addMonths(`${today.slice(0, 7)}-01`, 2);
const staleDay = addMonths(today, -13);

const alice = scopeFor("e9017640-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
const bob = scopeFor("e9017640-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
await alice.store.users.ensure({ email: "equity-signal-alice@example.invalid" });
await bob.store.users.ensure({ email: "equity-signal-bob@example.invalid" });

const employerId = await createEmployer(alice, {
  name: "Acme GmbH",
  price: { sharePrice: 5, currency: "EUR", on: staleDay, source: "round" },
});
const grantId = await createGrant(alice, {
  employerId, kind: "vsop", units: 480, grantedOn: addMonths(cliffDay, -12), currency: "EUR",
  vesting: { start: addMonths(cliffDay, -12), cliffMonths: 12, totalMonths: 48, intervalMonths: 3 },
});

test("the cliff and the stale price reach the report as attention, never as money", async () => {
  const report = await computeSignals(alice);
  const mine = report.worthAttention.filter((s) => s.domain === "equity");

  assert.deepEqual(mine.map((s) => [s.id, s.severity]), [
    [`equity-cliff-${grantId}`, "medium"],
    [`equity-stale-price-${grantId}`, "low"],
  ]);
  assert.match(mine[0]!.detail, /120 Units/);
  assert.match(mine[1]!.detail, new RegExp(staleDay));
  assert.equal(report.worthMoney.filter((s) => s.domain === "equity").length, 0);
  assert.equal(report.totalOnTheTable, 0, "equity moved the headline total");
});

test("another reader's Grants raise nothing", async () => {
  const report = await computeSignals(bob);
  assert.deepEqual(
    [...report.worthMoney, ...report.worthAttention].filter((s) => s.domain === "equity"), []);
});

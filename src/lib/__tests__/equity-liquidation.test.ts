import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { saveProfile } from "@/lib/profile";
import { getFinanceData } from "@/db/queries";
import { netWorth } from "@/lib/selectors";
import { mergedPeriods } from "@/db/rollup";
import {
  addLiquidation, createEmployer, createGrant, deleteLiquidation, listGrants, updateGrant,
} from "@/lib/equity-records";
import { equityPresentation } from "@/lib/equity-present";
import { vestingOf } from "@/lib/equity";

/* ---------------------------------------------------------------------------
   The anti-double-count rule, and the one figure this section can fully defend.

   A TENDER THAT PAID €50,000 INTO A BANK ACCOUNT IS ALREADY IN NET WORTH AS CASH.
   Reporting it again as an equity asset would count one euro twice — and the
   version of that mistake nobody notices is the quiet one: the deposit also sits
   in ordinary spending as an unexplained inflow, so a month's figures move too.

   SO THE LINK IS THE FEATURE. Through the claimer khipu-private#47 generalised, not a second
   mechanism: the deposit leaves ordinary spending exactly as a transfer duty
   does, and the realised total traces to money that demonstrably arrived. That is
   what no competitor reports, because Secfi and Gaia are built for the company
   rather than the holder.

   THESE RUN AGAINST THE REAL VIEW, not a reimplementation of it. The claim is
   derived in SQL, and a test that asserted the same rule in TypeScript would pass
   while the view said something else — which is the whole reason
   `property-claims.test.ts` reads the view too.

   EVERY FIXTURE GOES THROUGH `Scope`, WHICH IS WHAT LETS THIS FILE RUN ON BOTH
   ADAPTERS. It used to build its user, account, category and transactions with
   the SQLite query builder off `@/db` — and read the view back with a literal
   `scope.db.$client.prepare(...)` — so `npm run test:pg` could not get past the
   first line and `scripts/pg-pending.txt` listed it for exactly that reason.
   Not one assertion below changed meaning; only where the rows come from and,
   in one test, which port method reads the claim back.

   THE VIEW'S OWN PRECEDENCE IS STILL READ FROM THE VIEW, JUST THROUGH A NAMED
   PORT METHOD RATHER THAN A RAW QUERY. `Store` has no "what claimed this one
   transaction, whichever kind" read — the closest ports are
   `liquidations.findByTransaction` (this table only, so it can say "the grant
   claims it" but never "and nothing else does") and `reports.claimCounts(kind)`
   (the view itself, filtered to one kind and to money OUT). The property-vs-grant
   precedence test below is the one place that distinction matters, and it uses
   `claimCounts` for exactly that reason — see its own comment.
--------------------------------------------------------------------------- */

const USER = "e9017600-8888-4888-8888-888888888888";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "liquidation@example.invalid" });
await saveProfile(scope, { currency: "EUR" });

const account = (await scope.store.accounts.create({
  sourceKey: "lq-ing", name: "Girokonto", institution: "ing", kind: "checking",
})).id;

let seq = 0;
/**
 * A deposit that arrived. UNFILED, so the income floor is what would let it into the
 * rollup: a credit filed under a spending Category is a refund and nets against that
 * Category instead of counting as income (`rollup-refunds.test.ts`), which would make
 * the claim invisible here.
 */
async function deposit(amount: number, date = "2026-03-10") {
  return (await scope.store.transactions.create({
    accountId: account, date, amount, currency: "EUR",
    description: "Tender proceeds", counterparty: "Acme GmbH",
    externalId: `lq-${seq++}`,
  })).id;
}

const employer = (await createEmployer(scope, { name: "Acme GmbH" }));
const FULLY_VESTED = {
  start: "2020-01-01", cliffMonths: 0, totalMonths: 12, intervalMonths: 12,
};

async function grantOf(units: number) {
  return (await createGrant(scope, {
    employerId: employer, kind: "vsop", units, grantedOn: "2020-01-01",
    currency: "EUR", strike: 1, vesting: FULLY_VESTED,
  }));
}

const only = async (id: number) => (await listGrants(scope)).find((g) => g.id === id)!;

/**
 * Whether a Liquidation claims this transaction, and which grant — through the
 * `liquidations` port rather than the `transaction_allocations` view directly.
 *
 * THIS ANSWERS "DOES A GRANT'S OWN RECORD CLAIM IT", NOT "WHAT DOES THE VIEW
 * SAY". Every test that uses this one never puts a property cost on the same
 * transaction, so the two questions have the same answer here — the property-
 * vs-grant precedence test below is the one place they could differ, and it
 * reads `claimCounts` instead for that reason.
 */
async function grantClaiming(transactionId: number) {
  return (await scope.store.liquidations.findByTransaction(transactionId))?.grantId;
}

/* ------------------------------- the claimer ------------------------------- */

test("A LINKED PAYOUT IS CLAIMED BY ITS GRANT, through the kind khipu-private#47 made room for", async () => {
  const grant = (await grantOf(1_000));
  const tx = await deposit(9_000);
  assert.equal(await grantClaiming(tx), undefined, "unclaimed before the link");

  (await addLiquidation(scope, {
    grantId: grant, units: 1_000, amount: 9_000, currency: "EUR",
    receivedOn: "2026-03-10", transactionId: tx,
  }));

  assert.equal(await grantClaiming(tx), grant,
    "the deposit is claimed by the grant, not by nothing");
});

test("A CLAIMED PAYOUT LEAVES ORDINARY SPENDING, exactly as a property cost does", async () => {
  /* THE FAILURE THIS PREVENTS IS SILENT AND IT MOVES A MONTH'S FIGURES. A €40,000
     deposit that nothing has filed makes that month's income report a windfall the reader did not earn there — and the
     rollup is the same query that a transfer duty was quietly inflating before
     the property claim existed. */
  const grant = (await grantOf(4_000));
  /* A SALARY IN THE SAME MONTH, so the month survives the claim and the
     assertion is about the PAYOUT leaving rather than the month vanishing. The
     first version put only the deposit there, and after the claim the period
     disappeared entirely — which is correct behaviour and proves nothing about
     what the reader sees on a real month. */
  await deposit(3_000, "2026-04-05");
  const tx = await deposit(40_000, "2026-04-14");

  const month = async () => (await mergedPeriods(scope)).find((p) => p.id === "2026-04");
  assert.equal((await month())?.netIncome, 43_000, "the deposit reached the rollup as income");

  (await addLiquidation(scope, {
    grantId: grant, units: 4_000, amount: 40_000, currency: "EUR",
    receivedOn: "2026-04-14", transactionId: tx,
  }));

  assert.equal((await month())?.netIncome, 3_000,
    "the payout is still counted as a month's earnings — the claim changed nothing");
});

test("deleting the liquidation releases the deposit, because the claim is derived", async () => {
  const grant = (await grantOf(500));
  const tx = await deposit(5_000, "2026-05-02");
  const id = (await addLiquidation(scope, {
    grantId: grant, units: 500, amount: 5_000, currency: "EUR",
    receivedOn: "2026-05-02", transactionId: tx,
  }));
  assert.equal(await grantClaiming(tx), grant);

  (await deleteLiquidation(scope, id));
  assert.equal(await grantClaiming(tx), undefined,
    "released with no second write to forget");
});

test("a property's claim still wins where both could answer, and stays deterministic", async () => {
  /* NOTHING SHOULD EVER MATCH BOTH — a property cost is money out and a payout is
     money in — but the view has to be deterministic if one ever does, because a
     kind saying "property" beside a grant's id would send every consumer to the
     wrong row without a word.

     READ THROUGH `claimCounts`, WHICH IS THE VIEW ITSELF, ASKED ONE KIND AT A
     TIME. `liquidations.findByTransaction` cannot settle this: the grant's own
     row is written regardless of which kind the view resolves to, so it would
     report "claimed by this grant" even when the property has actually won the
     tie. `claimCounts(kind)` only counts a transaction under a kind when the
     VIEW's own `claimed_by_kind` says so, which is precisely the precedence
     under test — and it is restricted to negative amounts, which this deposit
     is, being modelled here as a cost rather than a payout arriving. */
  const property = (await scope.store.properties.create({
    name: "A flat", countryCode: "DE", currency: "EUR", purchasePrice: 100_000,
  })).id;

  const grant = (await grantOf(100));
  const tx = await deposit(-1_000, "2026-06-01");
  await scope.store.properties.addCost({
    propertyId: property, kind: "other", amount: 1_000,
    paidOn: "2026-06-01", transactionId: tx,
  });
  (await addLiquidation(scope, {
    grantId: grant, units: 100, amount: 1_000, currency: "EUR",
    receivedOn: "2026-06-01", transactionId: tx,
  }));

  const propertyCounts = await scope.store.reports.claimCounts("property");
  const grantCounts = await scope.store.reports.claimCounts("grant");
  assert.equal(propertyCounts.find((c) => c.claimantId === property)?.transactions, 1,
    "the property's claim did not reach the view");
  assert.equal(grantCounts.find((c) => c.claimantId === grant), undefined,
    "the kind and the id must come from the same claimer — the grant must not also show as a claimant");
});

test("one deposit cannot settle two liquidations", async () => {
  /* THE VIEW WOULD PICK WHICHEVER GRANT SORTED FIRST and count the money once,
     against the wrong one, silently. */
  const a = (await grantOf(100));
  const b = (await grantOf(100));
  const tx = await deposit(1_000, "2026-07-01");
  (await addLiquidation(scope, {
    grantId: a, units: 100, amount: 1_000, currency: "EUR",
    receivedOn: "2026-07-01", transactionId: tx,
  }));
  await assert.rejects(async () => (await addLiquidation(scope, {
    grantId: b, units: 100, amount: 1_000, currency: "EUR",
    receivedOn: "2026-07-01", transactionId: tx,
  })), /already linked/);
});

test("one reader cannot link another's transaction, or touch their liquidation", async () => {
  const other = scopeFor("e9017600-9999-4999-8999-999999999999");
  await other.store.users.ensure({ email: "lq-other@example.invalid" });
  const theirEmployer = (await createEmployer(other, { name: "Theirs Ltd" }));
  const theirGrant = (await createGrant(other, {
    employerId: theirEmployer, kind: "rsu", units: 10,
    grantedOn: "2024-01-01", currency: "EUR",
  }));
  const theirLq = (await addLiquidation(other, {
    grantId: theirGrant, units: 10, amount: 100, currency: "EUR", receivedOn: "2026-01-01",
  }));

  const mine = (await grantOf(10));
  const myTx = await deposit(100, "2026-08-01");
  await assert.rejects(async () => (await addLiquidation(other, {
    grantId: theirGrant, units: 1, amount: 1, currency: "EUR",
    receivedOn: "2026-08-01", transactionId: myTx,
  })), /No such transaction/);
  await assert.rejects(async () => (await deleteLiquidation(scope, theirLq)), /No such liquidation/);
  assert.ok((await only(mine)), "and mine is untouched");
});

/* ------------------------------- what it paid ------------------------------ */

test("AN UNLINKED LIQUIDATION IS ALLOWED, because the deposit may predate the import", async () => {
  /* REFUSING IT WOULD MAKE THE HONEST ANSWER UNRECORDABLE, which is how a record
     acquires a hole nobody can see. The screen says which payouts are traced. */
  const grant = (await grantOf(200));
  const id = (await addLiquidation(scope, {
    grantId: grant, units: 200, amount: 2_000, currency: "EUR",
    receivedOn: "2019-05-01",
  }));
  assert.ok(id);
  assert.equal((await only(grant)).liquidations[0]!.transactionId, null);
});

test("the realised total counts what arrived, and says how much of it is traced", async () => {
  const before = (await equityPresentation(scope, "2026-12-31")).realised;

  const grant = (await grantOf(300));
  const tx = await deposit(3_000, "2026-09-01");
  (await addLiquidation(scope, {
    grantId: grant, units: 150, amount: 3_000, currency: "EUR",
    receivedOn: "2026-09-01", transactionId: tx,
  }));
  (await addLiquidation(scope, {
    grantId: grant, units: 150, amount: 1_500, currency: "EUR",
    receivedOn: "2026-10-01",
  }));

  const after = (await equityPresentation(scope, "2026-12-31")).realised;
  assert.equal(after.total! - before.total!, 4_500);
  assert.equal(after.count - before.count, 2);
  assert.equal(after.traced - before.traced, 1, "one of the two traces to a deposit");
});

test("A PAYOUT IN ANOTHER CURRENCY CONVERTS AT THE DATE IT ARRIVED", async () => {
  /* PER PAYOUT, NOT PER GRANT. Two payouts three years apart are two different
     euros, and converting them together would smear currency movement into what
     equity paid — on the one figure here that is supposed to be a fact. */
  await scope.shared.fx.record([
    { quote: "XTS", date: "2026-01-01", rate: 2 },
    { quote: "XTS", date: "2026-11-01", rate: 5 },
  ]);

  const grant = (await grantOf(400));
  const before = (await equityPresentation(scope, "2026-12-31")).realised.total!;
  (await addLiquidation(scope, {
    grantId: grant, units: 200, amount: 1_000, currency: "XTS", receivedOn: "2026-01-02",
  }));
  (await addLiquidation(scope, {
    grantId: grant, units: 200, amount: 1_000, currency: "XTS", receivedOn: "2026-11-02",
  }));

  // 1,000 at 2 per EUR is 500; 1,000 at 5 per EUR is 200. Together 700.
  const after = (await equityPresentation(scope, "2026-12-31")).realised.total!;
  assert.equal(Math.round(after - before), 700,
    "converted at each payout's own date; one rate for both would have given 1,000 or 400");
});

test("a payout with no rate on its day is named, never dropped from the total", async () => {
  const grant = (await grantOf(50));
  (await addLiquidation(scope, {
    grantId: grant, units: 50, amount: 900, currency: "XQZ", receivedOn: "2026-02-02",
  }));
  const r = (await equityPresentation(scope, "2026-12-31")).realised;
  assert.ok(r.unconvertible.some((u) => u.currency === "XQZ" && u.amount === 900));
});

/* -------------------------------- the states ------------------------------- */

test("partial liquidation reduces what is held and leaves the remainder live", async () => {
  const grant = (await grantOf(1_000));
  (await addLiquidation(scope, {
    grantId: grant, units: 400, amount: 4_000, currency: "EUR", receivedOn: "2026-01-15",
  }));
  (await updateGrant(scope, grant, { state: "partially-liquidated" }));

  const g = (await only(grant));
  const v = vestingOf(g, "2026-12-31");
  assert.equal(g.state, "partially-liquidated");
  assert.equal(v.vested, 1_000, "the schedule vested all of them");
  assert.equal(v.held, 600, "and 600 are still the reader's to be paid for");
});

test("a state is set by hand, and a fourth word is refused", async () => {
  const grant = (await grantOf(10));
  for (const state of ["liquidated", "cancelled", "expired", "live"] as const) {
    (await updateGrant(scope, grant, { state }));
    assert.equal((await only(grant)).state, state);
  }
  // @ts-expect-error — the point is what happens when a form sends one anyway.
  await assert.rejects(async () => (await updateGrant(scope, grant, { state: "forfeited" })), /A grant is/);
});

test("the outcome and its cause are separate fields", async () => {
  const grant = (await grantOf(10));
  (await updateGrant(scope, grant, { state: "cancelled", stateReason: "bad leaver" }));
  const g = (await only(grant));
  assert.equal(g.state, "cancelled", "the outcome");
  assert.equal(g.stateReason, "bad leaver", "the cause, which is not a state");
});

test("a cancelled grant contributes nothing and stays in the list", async () => {
  const grant = (await grantOf(5_000));
  (await updateGrant(scope, grant, { state: "cancelled", stateReason: "plan wound up" }));

  const p = (await equityPresentation(scope, "2026-12-31"));
  const row = p.rows.find((r) => r.grant.id === grant)!;
  assert.ok(row, "a nought is part of the history, not a gap in it");
  assert.equal(row.scenario.value, 0);
  assert.equal(row.scenario.endedWithNothing, true);
});

/* -------------------------------- the promise ------------------------------ */

test("RECORDING A LIQUIDATION DOES NOT CHANGE NET WORTH", async () => {
  /* THE MONEY IS ALREADY THERE AS CASH. That is the whole argument for the link:
     the deposit is in the bank balance the app already counts, so an Equity
     section adding it again would report one euro twice. Asserted over the whole
     shape, not the total — a payout leaking in as an investment while something
     else cancelled it out would keep `net` identical and still be the bug. */
  const before = netWorth(await getFinanceData(scope));

  const grant = (await grantOf(10_000));
  const tx = await deposit(250_000, "2026-11-20");
  (await addLiquidation(scope, {
    grantId: grant, units: 10_000, amount: 250_000, currency: "EUR",
    receivedOn: "2026-11-20", transactionId: tx,
  }));
  (await updateGrant(scope, grant, { state: "liquidated" }));

  assert.deepEqual(netWorth(await getFinanceData(scope)), before,
    "a quarter-million payout moved the figure this app promises");
});

/* ---------------------------------------------------------------------------
   THE DEPOSIT SAYS WHAT ARRIVED, SO NOBODY HAS TO TYPE IT.

   The owner's words: "I don't want to tell you how much I received, you need to
   tell me. Also, potentially even link to transactions where the money arrived."

   Asking somebody to retype a figure sitting in a transaction they have just
   selected is asking for a number that can disagree with the row it is supposed
   to match — and the whole premise of the link is that the payout and the deposit
   are the same money. A payout whose net says 43,000 against a deposit of 43,331
   is two answers to one question, and nothing on the screen would say which.
--------------------------------------------------------------------------- */

test("A LINKED DEPOSIT SUPPLIES THE NET, and the reader types nothing", async () => {
  const grant = (await grantOf(120));
  const tx = await deposit(43_331.76, "2026-04-02");
  (await addLiquidation(scope, {
    grantId: grant, units: 36, currency: "EUR",
    receivedOn: "2026-04-02", transactionId: tx,
    // No `amount`. This is the case the whole change exists for.
  }));

  const [l] = (await listGrants(scope)).find((g) => g.id === grant)!.liquidations;
  assert.equal(l!.amount, 43_331.76, "taken from the transaction, not from the form");
});

test("…and a typed net still wins, because one payout may arrive in two transfers", async () => {
  /* The reader is then the only one who knows how it split. What is refused is
     making them type what is already known, not letting them correct it. */
  const grant = (await grantOf(120));
  const tx = await deposit(20_000, "2026-04-03");
  (await addLiquidation(scope, {
    grantId: grant, units: 36, amount: 43_331.76, currency: "EUR",
    receivedOn: "2026-04-03", transactionId: tx,
  }));
  const [l] = (await listGrants(scope)).find((g) => g.id === grant)!.liquidations;
  assert.equal(l!.amount, 43_331.76);
});

test("THE GROSS AND THE NET ARE BOTH KEPT, and the gap is neither of them", async () => {
  /* What arrives is after income tax and social security. khipu-private#46 forbids this app
     computing a tax figure, and it does not: the gap is a subtraction of two
     numbers the reader supplied, reported so the difference between a letter and
     a bank statement is visible rather than puzzling. */
  const grant = (await grantOf(120));
  (await addLiquidation(scope, {
    grantId: grant, units: 36, amount: 38_000, gross: 72_135.36,
    currency: "EUR", receivedOn: "2026-05-01",
  }));
  const [l] = (await listGrants(scope)).find((g) => g.id === grant)!.liquidations;
  assert.equal(l!.gross, 72_135.36);
  assert.equal(l!.amount, 38_000);

  const p = (await equityPresentation(scope, "2026-12-31"));
  assert.ok((p.withheldTax ?? 0) >= 34_135.36, "the gap is reported, apart from both");
});

test("AN OWED PAYOUT IS COUNTED AT ITS GROSS, because that is all it has", async () => {
  /* What will land is after tax, and this app has no rate for that and will not
     invent one. The screen says the word rather than showing a figure the reader
     will not receive. */
  const grant = (await grantOf(120));
  const before = (await equityPresentation(scope, "2026-12-31"));
  (await addLiquidation(scope, {
    grantId: grant, units: 36, gross: 101_107.44, currency: "EUR", dueOn: "2027-06-01",
  }));
  const after = (await equityPresentation(scope, "2026-12-31"));

  assert.equal((after.owed.total ?? 0) - (before.owed.total ?? 0), 101_107.44);
  assert.equal(after.realised.total, before.realised.total,
    "and it is nowhere near what has actually been paid");
});

test("a deposit cannot settle money that has not arrived", async () => {
  /* Linking one would take a transaction out of ordinary spending to pay for
     something that has not happened, and the claim would sit there silently. */
  const grant = (await grantOf(120));
  const tx = await deposit(5_000, "2026-06-01");
  (await addLiquidation(scope, {
    grantId: grant, units: 12, gross: 9_000, currency: "EUR",
    dueOn: "2027-01-01", transactionId: tx,
  }));
  const l = (await listGrants(scope)).find((g) => g.id === grant)!.liquidations
    .find((x) => x.dueOn === "2027-01-01")!;
  assert.equal(l.transactionId, null, "the link was dropped, not honoured");
  assert.equal(l.amount, null, "and no net was invented from it");
});

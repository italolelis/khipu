import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor } from "@/lib/scope";
import { getFinanceData } from "@/db/queries";
import { netWorth } from "@/lib/selectors";
import { vestingOf } from "@/lib/equity";
import {
  addTranche, createEmployer, createGrant, deleteEmployer, deleteGrant, deleteTranche,
  employerRemoval, listEmployers, listGrants, listTranches, updateEmployer, updateGrant,
} from "@/lib/equity-records";

/* ---------------------------------------------------------------------------
   Getting a Grant into the file, and what it does not touch.

   THE FORM IS THE FEATURE'S SURVIVAL CONDITION, which this project has now paid
   for twice: the first subscription terms form had eighteen fields and nobody
   finished it, so the deadline feature had nothing to compute from. A plan
   document has twenty-odd terms worth knowing. Five of them have to be true
   before any of the rest can attach to anything — an employer, an instrument, a
   count of Units, a date and a currency — so five are asked for and the rest
   arrive later, or from khipu-private#52's document prefill.

   So most of these are about what is NOT required, and about the handful of
   things refused outright because a wrong one is worse than an absent one: a
   unit count that is not a number, a date that is not a date, and an instrument
   kind somebody typed.

   AND THE ONE THAT IS NOT ABOUT FORMS AT ALL. Net worth must not move. That is
   the foundation of the whole section rather than a side effect worth checking:
   a VSOP in a private company has no defensible price, net worth is the one
   figure this app promises, and khipu-private#46 was designed around keeping the two apart.
   It is asserted here because "we did not wire it up" is not a guarantee — the
   next person to add a read path would have nothing telling them not to.

   Everything is asserted through `listGrants`, the read model the screens use.
   A figure that is right in the row and wrong on the way out is still wrong.
--------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   EVERY FIXTURE AND EVERY READ-BACK GOES THROUGH `Scope`, WHICH IS WHAT LETS
   THIS FILE RUN ON BOTH ADAPTERS. It built its rows with the SQLite query
   builder off `@/db`, so `npm run test:pg` could not get past the first line,
   and `scripts/pg-pending.txt` listed it for that reason. ADR-0004: "The
   suite's value is that flipping one environment variable re-runs every
   existing assertion against a different database." Not one assertion below is
   changed; only where the rows come from.
--------------------------------------------------------------------------- */

const USER = "e9017400-3333-4333-8333-333333333333";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "equity@example.invalid" });

/** BY ID, never by index — the test database is shared with every other file. */
const only = async (id: number) => (await listGrants(scope)).find((g) => g.id === id)!;

const acme = (await createEmployer(scope, { name: "Acme GmbH" }));

const FIVE = {
  employerId: acme,
  kind: "vsop" as const,
  units: 10_000,
  grantedOn: "2024-04-01",
  currency: "EUR",
};

test("five fields are enough to record a grant", async () => {
  const id = (await createGrant(scope, FIVE));
  const g = (await only(id));

  assert.equal(g.employer, "Acme GmbH");
  assert.equal(g.kind, "vsop");
  assert.equal(g.units, 10_000);
  assert.equal(g.grantedOn, "2024-04-01");
  assert.equal(g.currency, "EUR");
});

test("a strike is optional, and absent rather than invented as a zero", async () => {
  /* A ZERO STRIKE IS NOT THE SAME CLAIM AS NO STRIKE. Zero says every cent of the
     share price is the holder's; absent says the plan did not state one. They
     produce the same Scenario arithmetic in khipu-private#50 and they are different facts, and
     the one the app made up is the one nobody could check. */
  const id = (await createGrant(scope, { ...FIVE, units: 500 }));
  assert.equal((await only(id)).strike, null);
});

test("an RSU is recordable with no strike, because an RSU has none", async () => {
  const id = (await createGrant(scope, { ...FIVE, kind: "rsu", units: 250 }));
  const g = (await only(id));
  assert.equal(g.kind, "rsu");
  assert.equal(g.strike, null);
});

test("several grants sit under one employer", async () => {
  const before = (await listGrants(scope)).filter((g) => g.employerId === acme).length;
  (await createGrant(scope, { ...FIVE, units: 1, grantedOn: "2025-01-01" }));
  (await createGrant(scope, { ...FIVE, units: 2, grantedOn: "2026-01-01" }));

  const after = (await listGrants(scope)).filter((g) => g.employerId === acme);
  assert.equal(after.length, before + 2);
  // One employer, however many grants — the count the hero reports.
  assert.equal(new Set(after.map((g) => g.employer)).size, 1);
});

test("grants sit under several employers, and each carries its own name", async () => {
  const beta = (await createEmployer(scope, { name: "Beta AG" }));
  const a = (await createGrant(scope, { ...FIVE, units: 11 }));
  const b = (await createGrant(scope, { ...FIVE, employerId: beta, units: 22 }));

  assert.equal((await only(a)).employer, "Acme GmbH");
  assert.equal((await only(b)).employer, "Beta AG");
});

test("a grant is refused for an employer that is not the reader's", async () => {
  /* Indistinguishable from an employer that does not exist, on the same terms as
     `owned` in lib/property: an id from a form is a handle to any row in the
     table until something checks it. */
  const other = scopeFor("e9017400-4444-4444-8444-444444444444");
  await other.store.users.ensure({ email: "equity-other@example.invalid" });
  const theirs = (await createEmployer(other, { name: "Somebody else's employer" }));

  await assert.rejects(async () => (await createGrant(scope, { ...FIVE, employerId: theirs })), /No such employer/);
});

test("a unit count has to be a positive number, and the refusal says so", async () => {
  await assert.rejects(async () => (await createGrant(scope, { ...FIVE, units: Number.NaN })), /units/i);
  await assert.rejects(async () => (await createGrant(scope, { ...FIVE, units: 0 })), /units/i);
  await assert.rejects(async () => (await createGrant(scope, { ...FIVE, units: -100 })), /units/i);
});

test("a grant date has to be a real date, not merely date-shaped", async () => {
  await assert.rejects(async () => (await createGrant(scope, { ...FIVE, grantedOn: "2026-02-31" })), /real date/);
  await assert.rejects(async () => (await createGrant(scope, { ...FIVE, grantedOn: "01/04/2024" })), /real date/);
  await assert.rejects(async () => (await createGrant(scope, { ...FIVE, grantedOn: "" })), /real date/);
});

test("an instrument kind is one of three, and a fourth is refused", async () => {
  await assert.rejects(
    // @ts-expect-error — the point is what happens when a form sends one anyway.
    async () => (await createGrant(scope, { ...FIVE, kind: "option" })),
    /VSOP, ESOP or RSU/,
  );
});

test("a negative strike is refused; a zero one is a real plan and is kept", async () => {
  await assert.rejects(async () => (await createGrant(scope, { ...FIVE, strike: -1 })), /strike/i);
  const id = (await createGrant(scope, { ...FIVE, units: 5, strike: 0 }));
  assert.equal((await only(id)).strike, 0, "a nil-cost plan is a plan, not a missing figure");
});

test("an employer needs a name", async () => {
  await assert.rejects(async () => (await createEmployer(scope, { name: "   " })), /name/i);
});

test("the same employer cannot be recorded twice, because the hero counts rows", async () => {
  /* THE COUNT IS ONLY HONEST IF THE ROWS ARE. "Acme GmbH" entered a second time
     would report two employers to somebody who has worked at one, and split their
     grants across a name and its typo — which is the exact failure the employer
     table exists to prevent, so intending it was not enough. */
  (await createEmployer(scope, { name: "Twice Ltd" }));
  await assert.rejects(async () => (await createEmployer(scope, { name: "Twice Ltd" })), /already on file/);
  // And trimming is not a way round it.
  await assert.rejects(async () => (await createEmployer(scope, { name: "  Twice Ltd  " })), /already on file/);
});

test("renaming an employer onto an existing name is the same collision", async () => {
  const a = (await createEmployer(scope, { name: "Rename Source AG" }));
  (await createEmployer(scope, { name: "Rename Target AG" }));
  await assert.rejects(async () => (await updateEmployer(scope, a, { name: "Rename Target AG" })), /already on file/);
  // Renaming to its own name is not a clash.
  (await updateEmployer(scope, a, { name: "Rename Source AG", where: "Berlin" }));
  assert.equal((await listEmployers(scope)).find((e) => e.id === a)?.where, "Berlin");
});

test("A STRIKE THAT WILL NOT PARSE IS REFUSED, never filed as 'no strike'", async () => {
  /* THE MORE GENEROUS OF TWO DIFFERENT CLAIMS, invented by the app. The form
     hands over NaN rather than guessing, because `parseAmount` resolves "0,125"
     in favour of grouping and reads it as 125 — a thousandfold error on the
     figure khipu-private#50 subtracts from a share price. Turning an unreadable one into null
     would file it as "the plan states none", which nobody could check afterwards
     and which makes the grant look better than it is. */
  await assert.rejects(
    async () => (await createGrant(scope, { ...FIVE, strike: Number.NaN })),
    /not a number/,
  );
  await assert.rejects(async () => (await updateGrant(scope, (await createGrant(scope, { ...FIVE, units: 3 })),
    { strike: Number.NaN })), /not a number/);
});

test("a grant can be edited, and only what was given changes", async () => {
  const id = (await createGrant(scope, { ...FIVE, units: 100, strike: 2, note: "first tranche" }));
  (await updateGrant(scope, id, { units: 150 }));

  const g = (await only(id));
  assert.equal(g.units, 150);
  assert.equal(g.strike, 2, "untouched");
  assert.equal(g.note, "first tranche", "untouched");
});

test("editing is validated on the same terms as creating", async () => {
  /* A form that can edit its way past a check the create path enforces is a check
     that does not exist. */
  const id = (await createGrant(scope, { ...FIVE, units: 100 }));
  await assert.rejects(async () => (await updateGrant(scope, id, { units: -5 })), /units/i);
  assert.equal((await only(id)).units, 100, "and nothing was written");
});

test("a grant can be deleted, and it is the only thing that goes", async () => {
  const id = (await createGrant(scope, { ...FIVE, units: 77 }));
  assert.ok((await only(id)));
  (await deleteGrant(scope, id));
  assert.equal((await listGrants(scope)).find((g) => g.id === id), undefined);
});

test("deleting an employer says how many grants go with it, before it goes", async () => {
  /* THE COUNT IS AVAILABLE BEFORE THE DELETE, which is the whole requirement:
     "deleting says what goes with it" is a sentence the dialog has to be able to
     write, and it cannot write it from a function that has already done the
     deleting. */
  const gone = (await createEmployer(scope, { name: "Wound-up Ltd" }));
  (await createGrant(scope, { ...FIVE, employerId: gone, units: 1 }));
  (await createGrant(scope, { ...FIVE, employerId: gone, units: 2 }));

  assert.deepEqual((await employerRemoval(scope, gone)), { name: "Wound-up Ltd", grants: 2 });

  (await deleteEmployer(scope, gone));
  assert.equal((await listEmployers(scope)).find((e) => e.id === gone), undefined);
  assert.equal((await listGrants(scope)).filter((g) => g.employerId === gone).length, 0,
    "the grants went with it, as the sentence said they would");
});

test("an employer with no grants says so rather than reporting a blank", async () => {
  const quiet = (await createEmployer(scope, { name: "Nothing Yet GmbH" }));
  assert.deepEqual((await employerRemoval(scope, quiet)), { name: "Nothing Yet GmbH", grants: 0 });
});

test("one reader cannot read, edit or delete another's grants", async () => {
  const other = scopeFor("e9017400-5555-4555-8555-555555555555");
  await other.store.users.ensure({ email: "equity-five@example.invalid" });
  const theirEmployer = (await createEmployer(other, { name: "Theirs" }));
  const theirGrant = (await createGrant(other, {
    employerId: theirEmployer, kind: "rsu", units: 9, grantedOn: "2025-06-01", currency: "USD",
  }));

  assert.equal((await listGrants(scope)).find((g) => g.id === theirGrant), undefined);
  await assert.rejects(async () => (await updateGrant(scope, theirGrant, { units: 1 })), /No such grant/);
  await assert.rejects(async () => (await deleteGrant(scope, theirGrant)), /No such grant/);
  assert.equal((await listGrants(other)).find((g) => g.id === theirGrant)?.units, 9, "still theirs");
});

/* ------------------------------ vesting terms ------------------------------ */

const TERMS = { start: "2024-04-01", cliffMonths: 12, totalMonths: 48, intervalMonths: 1 };

test("vesting terms are recorded on the grant and read back as terms", async () => {
  const id = (await createGrant(scope, { ...FIVE, units: 4_800, vesting: TERMS }));
  assert.deepEqual((await only(id)).vesting, TERMS);
});

test("a grant with no terms reads back as no schedule, not as a default one", async () => {
  /* DEFAULTING WOULD INVENT A VESTING SCHEDULE, which is a claim about somebody's
     contract that nothing in the app could support. */
  assert.equal((await only((await createGrant(scope, { ...FIVE, units: 10 })))).vesting, null);
});

test("a partial set of terms is no terms at all", async () => {
  /* ALL FOUR OR NONE. A start date with no period describes nothing; filling the
     rest in from a default is the fabrication. The column set allows a partial
     row, so the read model is where the rule is enforced. */
  const id = (await createGrant(scope, { ...FIVE, units: 12, vesting: TERMS }));
  /* THE PARTIAL ROW IS PLANTED THROUGH THE REPOSITORY, which is the only way to
     reach it: `updateGrant` above this refuses a partial set of terms outright,
     and the whole point of the test is that the COLUMNS allow what the read
     model must not. `grants.update` is the write with no policy on it. */
  await scope.store.grants.update(id, { vestingMonths: null });
  assert.equal((await only(id)).vesting, null, "three of four is not a schedule");
});

test("terms that cannot describe a schedule are refused, each by name", async () => {
  const bad: Array<[Partial<typeof TERMS>, RegExp]> = [
    [{ start: "2024-02-31" }, /real date/],
    [{ totalMonths: 0 }, /vesting period/],
    [{ cliffMonths: -1 }, /cliff/],
    [{ cliffMonths: 60 }, /cliff cannot fall after/],
    [{ intervalMonths: 0 }, /interval/],
    [{ totalMonths: 4.5 }, /whole number of months/],
  ];
  for (const [over, message] of bad) {
    await assert.rejects(
      async () => (await createGrant(scope, { ...FIVE, units: 1, vesting: { ...TERMS, ...over } })),
      message,
      `${JSON.stringify(over)} was accepted`,
    );
  }
});

test("terms can be cleared, which is how a grant moves to hand-typed tranches", async () => {
  const id = (await createGrant(scope, { ...FIVE, units: 100, vesting: TERMS }));
  (await updateGrant(scope, id, { vesting: null }));
  assert.equal((await only(id)).vesting, null);
  // And with the terms gone the other schedule becomes possible.
  (await addTranche(scope, { grantId: id, vestsOn: "2026-01-01", units: 100 }));
  assert.equal((await only(id)).stated.length, 1);
});

test("A RECORDED GRANT VESTS THE WAY THE PURE MODULE SAYS, end to end", async () => {
  /* THE SEAM BETWEEN THE TWO HALVES, which neither side's tests cross. The
     vesting arithmetic is proved against literal Grants and the store is proved
     against rows; what nothing checked is that the shape the store hands over is
     the shape the arithmetic expects. A `termsOf` that mapped `totalMonths` to
     the cliff column would leave both suites green and every schedule wrong. */
  const id = (await createGrant(scope, {
    ...FIVE, units: 4_800,
    vesting: { start: "2024-04-01", cliffMonths: 12, totalMonths: 48, intervalMonths: 1 },
  }));

  const before = vestingOf((await only(id)), "2025-03-31");
  assert.equal(before.vested, 0, "nothing before the cliff");
  assert.equal(before.cliff, "2025-04-01");

  const after = vestingOf((await only(id)), "2025-04-01");
  assert.equal(after.vested, 1_200, "the whole cliff tranche on the day it falls");
  assert.equal(after.unvested, 3_600);
  assert.equal(after.source, "derived");
});

test("a hand-typed schedule reaches the arithmetic as the stated one", async () => {
  const id = (await createGrant(scope, { ...FIVE, units: 300 }));
  (await addTranche(scope, { grantId: id, vestsOn: "2025-01-01", units: 100 }));
  (await addTranche(scope, { grantId: id, vestsOn: "2027-01-01", units: 200 }));

  const v = vestingOf((await only(id)), "2026-01-01");
  assert.equal(v.source, "stated");
  assert.equal(v.vested, 100);
  assert.equal(v.next?.vestsOn, "2027-01-01");
});

/* --------------------------------- tranches -------------------------------- */

test("tranches can be typed by hand, and come back in date order", async () => {
  const id = (await createGrant(scope, { ...FIVE, units: 900 }));
  (await addTranche(scope, { grantId: id, vestsOn: "2027-01-01", units: 400 }));
  (await addTranche(scope, { grantId: id, vestsOn: "2026-01-01", units: 500 }));

  assert.deepEqual((await only(id)).stated, [
    { vestsOn: "2026-01-01", units: 500 },
    { vestsOn: "2027-01-01", units: 400 },
  ]);
});

test("A GRANT HAS TERMS OR TYPED TRANCHES, NEVER BOTH — and the refusal says the way out", async () => {
  /* TWO SCHEDULES ON ONE GRANT IS TWO ANSWERS to "what have I vested", and the
     failure is silent: the reading picks whichever it was written to prefer and
     nothing on screen says the other exists. Refused from both directions,
     because a form can arrive at the collision either way round. */
  const derived = (await createGrant(scope, { ...FIVE, units: 480, vesting: TERMS }));
  await assert.rejects(
    async () => (await addTranche(scope, { grantId: derived, vestsOn: "2026-01-01", units: 10 })),
    /Clear them before typing tranches/,
  );

  const typed = (await createGrant(scope, { ...FIVE, units: 480 }));
  (await addTranche(scope, { grantId: typed, vestsOn: "2026-01-01", units: 480 }));
  await assert.rejects(async () => (await updateGrant(scope, typed, { vesting: TERMS })), /Remove them before/);
  assert.equal((await only(typed)).vesting, null, "and nothing was written");
});

test("TWO TRANCHES ON ONE DATE ARE ONE TRANCHE, and the second is refused", async () => {
  /* THE DATE IS THE IDENTITY, which is what makes this a correctness rule rather
     than tidiness. The read model the screens hold is the pure `{ vestsOn, units }`
     — shared with derived schedules, which have no rows and so no ids — so
     removing a typed tranche resolves it by date. With two rows on one date the
     delete took whichever came first, silently removing the wrong one, and React
     drew both under one key.

     It is also what a Tranche IS: the portion that vests TOGETHER. Two portions
     landing on the same day are one tranche of their sum. */
  const id = (await createGrant(scope, { ...FIVE, units: 300 }));
  (await addTranche(scope, { grantId: id, vestsOn: "2026-03-01", units: 100 }));

  await assert.rejects(
    async () => (await addTranche(scope, { grantId: id, vestsOn: "2026-03-01", units: 200 })),
    /already vests on that date/,
  );
  assert.equal((await only(id)).stated.length, 1, "and nothing was written");

  // A different date is fine, and a different grant on the same date is fine.
  (await addTranche(scope, { grantId: id, vestsOn: "2026-04-01", units: 200 }));
  const other = (await createGrant(scope, { ...FIVE, units: 10 }));
  (await addTranche(scope, { grantId: other, vestsOn: "2026-03-01", units: 10 }));
  assert.equal((await only(id)).stated.length, 2);
});

test("a tranche needs a real date and a positive count", async () => {
  const id = (await createGrant(scope, { ...FIVE, units: 50 }));
  await assert.rejects(async () => (await addTranche(scope, { grantId: id, vestsOn: "2026-02-31", units: 5 })), /real date/);
  await assert.rejects(async () => (await addTranche(scope, { grantId: id, vestsOn: "2026-01-01", units: 0 })), /positive/);
  await assert.rejects(async () => (await addTranche(scope, { grantId: id, vestsOn: "2026-01-01", units: -5 })), /positive/);
});

test("a tranche can be removed, and the grant survives it", async () => {
  const id = (await createGrant(scope, { ...FIVE, units: 50 }));
  const t = (await addTranche(scope, { grantId: id, vestsOn: "2026-01-01", units: 50 }));
  assert.deepEqual((await only(id)).stated, [{ vestsOn: "2026-01-01", units: 50 }]);

  (await deleteTranche(scope, t));
  assert.deepEqual((await only(id)).stated, []);
  assert.ok((await only(id)), "removing the schedule does not remove the award");
});

test("deleting a grant takes its tranches with it", async () => {
  const id = (await createGrant(scope, { ...FIVE, units: 50 }));
  (await addTranche(scope, { grantId: id, vestsOn: "2026-01-01", units: 50 }));
  (await deleteGrant(scope, id));
  assert.equal(
    (await scope.store.tranches.list(id)).length, 0,
    "an orphan tranche would be a schedule for an award that no longer exists",
  );
});

test("one reader cannot touch another's tranches", async () => {
  const other = scopeFor("e9017400-6666-4666-8666-666666666666");
  await other.store.users.ensure({ email: "equity-six@example.invalid" });
  const theirEmployer = (await createEmployer(other, { name: "Tranche Theirs" }));
  const theirGrant = (await createGrant(other, {
    employerId: theirEmployer, kind: "rsu", units: 9, grantedOn: "2025-06-01", currency: "EUR",
  }));
  const theirTranche = (await addTranche(other, { grantId: theirGrant, vestsOn: "2026-01-01", units: 9 }));

  await assert.rejects(async () => (await listTranches(scope, theirGrant)), /No such grant/);
  await assert.rejects(async () => (await deleteTranche(scope, theirTranche)), /No such tranche/);
  await assert.rejects(
    async () => (await addTranche(scope, { grantId: theirGrant, vestsOn: "2026-01-01", units: 1 })),
    /No such grant/,
  );
});

test("RECORDING A GRANT DOES NOT MOVE NET WORTH, and that is the design", async () => {
  /* THE FOUNDATION OF THE SECTION, asserted rather than assumed. A VSOP in a
     private company has no market, no quote and no feed — a company-stated
     valuation is its own estimate at a past date — and net worth is the one
     figure this app promises. §2.8 of the ROADMAP was killed for a WEAKER version
     of this problem: an asset class inferred from an instrument's name, not a
     price invented outright.

     Asserted over the whole shape, not just the total. A grant leaking in as an
     investment while a loan-shaped mistake cancelled it out would keep `net`
     identical and still be the bug. */
  const before = netWorth(await getFinanceData(scope));

  const employer = (await createEmployer(scope, { name: "Net Worth Test AG" }));
  (await createGrant(scope, {
    employerId: employer, kind: "vsop", units: 1_000_000,
    grantedOn: "2026-01-01", currency: "EUR", strike: 0.01,
  }));

  assert.deepEqual(netWorth(await getFinanceData(scope)), before,
    "a million units moved a figure they must never be part of");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { getTableColumns } from "drizzle-orm";
import * as sqlite from "@/db/schema";
import * as postgres from "@/db/schema.pg";
import { scopeFor } from "@/lib/scope";
import { saveProfile } from "@/lib/profile";
import { createEmployer, createGrant, listEmployers, updateEmployer } from "@/lib/equity-records";
import { equityPresentation } from "@/lib/equity-present";
import type { AssumptionInput } from "@/lib/equity";
import { getFinanceData } from "@/db/queries";
import { netWorth } from "@/lib/selectors";

/* ---------------------------------------------------------------------------
   The assumption, where it is kept, and the rate it is converted at.

   THE PRICE IS ON THE EMPLOYER, not the grant, because a share price is a fact
   about a COMPANY. Four grants from one employer share one price, and storing it
   four times is four chances for them to disagree with no rule for which wins.

   NOTHING COMPUTED IS STORED, and the schema case below is the enforcement. The
   assumption is an input the reader supplied; the Scenario value is derived on
   read, because a conditional figure that survives in a database outlives the
   sentence that qualified it — and the failure mode of this whole section is a
   reader who stops seeing the condition.

   AND THE CONVERSION HAPPENS AT THE ASSUMPTION'S DATE. That is the non-negotiable
   in AGENTS.md, and it bites harder here than anywhere: the figure is already a
   guess about a company, and converting it at today's rate would fold a fact
   about a Tuesday into it with only one of the two printed beside it.
--------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   EVERY FIXTURE GOES THROUGH `Scope`, WHICH IS WHAT LETS THIS FILE RUN ON BOTH
   ADAPTERS. It built its user row and its FX rates with the SQLite query
   builder off `@/db`, so `npm run test:pg` could not get past the first line,
   and `scripts/pg-pending.txt` listed it for that reason. ADR-0004: "The
   suite's value is that flipping one environment variable re-runs every
   existing assertion against a different database." Not one assertion below is
   changed; only where the rows come from.

   THE FX RATE GOES THROUGH `shared`, NOT THROUGH `store`, and the distinction
   is the one `src/domain/global.ts` argues: `fx_rates` carries no `user_id`, so
   there is no identity to scope it by and a `Scope` would be a lie about it.
   `record` upserts on `(quote, date)`, which is the same `onConflictDoNothing`
   the statement it replaces relied on — a rate already planted by another file
   is left alone.
--------------------------------------------------------------------------- */

const USER = "e9017500-7777-4777-8777-777777777777";
const scope = scopeFor(USER);
await scope.store.users.ensure({ email: "price@example.invalid" });
(await saveProfile(scope, { currency: "EUR" }));

const only = async (id: number) => (await listEmployers(scope)).find((e) => e.id === id)!;

const DATED = { on: "2026-01-05", source: "round" as const };

test("a share price is recorded with its date and its source", async () => {
  const id = (await createEmployer(scope, {
    name: "Priced GmbH",
    price: { sharePrice: 12.5, currency: "EUR", ...DATED },
  }));

  const e = (await only(id));
  assert.equal(e.price.sharePrice, 12.5);
  assert.equal(e.price.on, "2026-01-05");
  assert.equal(e.price.source, "round");
  assert.equal(e.assumption?.sharePrice, 12.5);
  assert.equal(e.assumption?.currency, "EUR");
});

test("a valuation and a share count are stored as entered, and become a price", async () => {
  /* WHAT THE READER TYPED IS SHOWN BACK. Storing only the derived price would
     mean a reader who entered "€400m over 40m shares" opens the form to find
     "€10" — their own figures gone, and no way to check the division. */
  const id = (await createEmployer(scope, {
    name: "Valued AG",
    price: { valuation: 400_000_000, fullyDilutedShares: 40_000_000, currency: "EUR", ...DATED },
  }));

  const e = (await only(id));
  assert.equal(e.price.valuation, 400_000_000);
  assert.equal(e.price.fullyDilutedShares, 40_000_000);
  assert.equal(e.price.sharePrice, null, "the price was derived, not stored as one");
  assert.equal(e.assumption?.sharePrice, 10);
  assert.equal(e.assumption?.fullyDilutedShares, 40_000_000);
});

test("half a price is refused, and each refusal names the field", () => {
  const bad: Array<[AssumptionInput, RegExp]> = [
    [{ ...DATED }, /price per share, or a valuation/],
    [{ valuation: 400, currency: "EUR", ...DATED }, /fully-diluted share count/],
    [{ valuation: -1, fullyDilutedShares: 10, currency: "EUR", ...DATED }, /valuation/],
    // 2026-02-31 is date-SHAPED and not a date. `Date.parse` rolls it to 3 March.
    [{ sharePrice: 10, currency: "EUR", on: "2026-02-31", source: "round" }, /date you put it on file/],
    [{ sharePrice: 10, currency: "EUR", on: "", source: "round" }, /date you put it on file/],
    [{ sharePrice: 10, currency: "EUR", on: "2026-01-05" }, /where the price came from/],
    [{ sharePrice: -3, currency: "EUR", ...DATED }, /share price/],
  ];
  bad.forEach(async ([price, message], i) => {
    /* A DISTINCT NAME PER CASE, and a counter rather than a random one: the
       employer name is unique per reader, so two refusals sharing a name would
       pass for the wrong reason the day one of them stopped throwing. */
    await assert.rejects(
      async () => (await createEmployer(scope, { name: `Refused ${i}`, price })),
      message,
      `${JSON.stringify(price)} was accepted`,
    );
  });
});

test("a price can be taken off file, because a stale guess is worse than none", async () => {
  /* EVERY SCENARIO FIGURE ON THE SCREEN RESTS ON IT. A reader who no longer
     stands behind a price needs to be able to remove it and get the withheld
     hero back, rather than being stuck looking at a number they do not believe. */
  const id = (await createEmployer(scope, {
    name: "Cleared Ltd", price: { sharePrice: 5, currency: "EUR", ...DATED },
  }));
  assert.ok((await only(id)).assumption);

  (await updateEmployer(scope, id, { price: null }));
  assert.equal((await only(id)).assumption, null);
  assert.equal((await only(id)).price.sharePrice, null);
  assert.equal((await only(id)).price.on, null, "the date goes with it, not just the figure");
});

test("editing an employer's name leaves its price alone", async () => {
  const id = (await createEmployer(scope, {
    name: "Renamed AG", price: { sharePrice: 7, currency: "EUR", ...DATED },
  }));
  (await updateEmployer(scope, id, { name: "Renamed Again AG" }));
  assert.equal((await only(id)).assumption?.sharePrice, 7);
});

test("A HURDLE IS RECORDED ON THE GRANT, and a negative one is refused", async () => {
  const employer = (await createEmployer(scope, { name: "Hurdled GmbH" }));
  const id = (await createGrant(scope, {
    employerId: employer, kind: "vsop", units: 100,
    grantedOn: "2024-01-01", currency: "EUR", strike: 1, hurdle: 20,
  }));
  const g = (await equityPresentation(scope, "2026-01-01")).grants.find((x) => x.id === id)!;
  assert.equal(g.hurdle, 20);

  await assert.rejects(async () => (await createGrant(scope, {
    employerId: employer, kind: "vsop", units: 1,
    grantedOn: "2024-01-01", currency: "EUR", hurdle: -1,
  })), /hurdle cannot be negative/);
});

test("A FOREIGN GRANT CONVERTS AT THE ASSUMPTION'S DATE, never today's", async () => {
  /* THE RATES ARE PLANTED SO THE TWO DATES DISAGREE BY A LOT. A conversion at the
     wrong date is invisible in a plausible number — the only way to catch it is
     to make the right answer and the wrong answer far apart and assert which one
     came out.

     XTS, WHICH IS ISO 4217's CODE RESERVED FOR TESTING, and not USD. `fx_rates`
     is the one table in this schema with no `user_id` — it is a fact about the
     world rather than about a reader — so planting a rate here is visible to
     every other test file in the run. Writing USD at 2.0 turned three unrelated
     conversion tests red, in files that had no idea this one existed. */
  await scope.shared.fx.record([
    { quote: "XTS", date: "2026-01-05", rate: 2 },
    { quote: "XTS", date: "2026-06-01", rate: 4 },
  ]);

  const employer = (await createEmployer(scope, {
    name: "Foreign Inc",
    // Priced in XTS, on the date the 2:1 rate applies.
    price: { sharePrice: 10, currency: "XTS", on: "2026-01-05", source: "round" },
  }));
  (await createGrant(scope, {
    employerId: employer, kind: "rsu", units: 1_000, grantedOn: "2024-01-01",
    currency: "XTS",
    vesting: { start: "2024-01-01", cliffMonths: 0, totalMonths: 12, intervalMonths: 12 },
  }));

  // Fully vested by 2026: 1,000 × 10 = 10,000 XTS. At 2 per EUR that is €5,000.
  const p = (await equityPresentation(scope, "2026-06-01"));
  const row = p.rows.find((r) => r.grant.employer === "Foreign Inc")!;

  assert.equal(row.scenario.value, 10_000, "the scenario stays in the grant's currency");
  assert.equal(row.scenario.currency, "XTS");
  assert.equal(row.baseValue, 5_000,
    "converted at 2026-01-05's rate; today's would have given 2,500");
});

test("a figure that cannot be converted is NAMED, never dropped from the total", async () => {
  /* A TOTAL THAT SILENTLY EXCLUDES A GRANT IS WRONG BY EXACTLY THAT GRANT, and
     looks completely normal. Property learnt this and says so on its own screen. */
  const employer = (await createEmployer(scope, {
    name: "Unrateable SA",
    price: { sharePrice: 10, currency: "XQZ", on: "2026-01-05", source: "estimate" },
  }));
  (await createGrant(scope, {
    employerId: employer, kind: "rsu", units: 50, grantedOn: "2024-01-01", currency: "XQZ",
    vesting: { start: "2024-01-01", cliffMonths: 0, totalMonths: 12, intervalMonths: 12 },
  }));

  const p = (await equityPresentation(scope, "2026-06-01"));
  const named = p.unconvertible.find((u) => u.employer === "Unrateable SA");
  assert.ok(named, "the grant vanished from the screen rather than being named");
  assert.equal(named!.value, 500);
  assert.equal(named!.currency, "XQZ");
});

test("A SCENARIO ON FILE STILL DOES NOT MOVE NET WORTH", async () => {
  /* THE PROMISE khipu-private#46 IS BUILT ON, re-asserted now that the section finally has a
     euro figure of its own. Before this ticket nothing here could have leaked
     into net worth because nothing here WAS money; that is no longer true, so
     the guard matters more than it did. */
  const before = netWorth(await getFinanceData(scope));

  const employer = (await createEmployer(scope, {
    name: "Enormous GmbH",
    price: { sharePrice: 1_000, currency: "EUR", ...DATED },
  }));
  (await createGrant(scope, {
    employerId: employer, kind: "rsu", units: 1_000_000, grantedOn: "2024-01-01",
    currency: "EUR",
    vesting: { start: "2024-01-01", cliffMonths: 0, totalMonths: 12, intervalMonths: 12 },
  }));

  const p = (await equityPresentation(scope, "2026-06-01"));
  assert.ok((p.total ?? 0) >= 1_000_000_000, "the scenario really is a billion euros");
  assert.deepEqual(netWorth(await getFinanceData(scope)), before,
    "a billion-euro scenario moved the figure this app promises");
});

test("THE SCHEMA HAS NOWHERE TO PUT A SCENARIO FIGURE, and that is permanent", () => {
  /* NOT A STYLE RULE. A conditional number stored is a conditional number that
     outlives the sentence qualifying it — the reader comes back in a year, the
     assumption is eighteen months old, and a column called `scenario_value`
     reads exactly like `market_value` two tables over.

     ASSERTED AGAINST BOTH SCHEMA DECLARATIONS SINCE khipu-private#145, WHERE IT USED TO READ
     SQLITE'S LIVE `PRAGMA table_info`. Its own note argued for the live list
     "because the column that matters is the one SQLite actually has" — and the
     live list is now the one thing this cannot read on both adapters, since
     `PRAGMA` does not exist on Postgres and the port has no column-listing read
     to add one to. Two checks close the gap the note was worried about, and
     neither existed when it was written: `npm run migrations:check` applies the
     migration chain to an empty database and diffs the result against
     `schema.ts`, so the declaration and the live database cannot drift; and
     `npm run schema:parity` holds the two declarations to each other.

     WHICH MAKES THIS STRICTLY STRONGER, because a `scenario_value` added to the
     POSTGRES schema and not to SQLite's would have passed the version it
     replaces cleanly — on the adapter production actually uses. */
  const columns = (table: "grants" | "employers" | "tranches") => [
    ...Object.keys(getTableColumns(sqlite[table])),
    ...Object.keys(getTableColumns(postgres[table])),
  ];

  /* THE DRIZZLE FIELD NAME AND THE COLUMN NAME BOTH, because they differ: the
     field is `sharePrice` and the column is `share_price`, and a reader adding
     `scenarioValue` would be adding `scenario_value`. Testing one spelling is
     testing half the ways it can arrive. */
  const spellings = (table: "grants" | "employers" | "tranches") =>
    Object.entries({ ...getTableColumns(sqlite[table]), ...getTableColumns(postgres[table]) })
      .flatMap(([field, column]) => [field, column.name]);

  for (const table of ["grants", "employers", "tranches"] as const) {
    for (const name of spellings(table)) {
      assert.ok(
        !/scenario|payout|worth|market_?value/i.test(name),
        `${table}.${name} looks like a stored conditional figure`,
      );
    }
  }

  /* AND THE INPUTS ARE THERE, so this cannot pass by the tables having vanished.
     A guard that would survive its subject being deleted guards nothing — and
     on BOTH dialects, so it cannot pass by one declaration having emptied. */
  assert.ok(columns("employers").includes("sharePrice"));
  assert.ok(columns("employers").includes("priceOn"));
  assert.ok(columns("grants").includes("hurdle"));
});

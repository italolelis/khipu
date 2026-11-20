import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { globalScope, scopeFor } from "@/lib/scope";
import { MIN_CLOSES_TO_PLOT } from "@/lib/prices/benchmark";

/* ---------------------------------------------------------------------------
   THE BENCHMARK PICKER ANSWERED A CALLER WITH NO SESSION.

   `benchmarkOptions` was the one export in `app/prices/actions.ts` that never
   resolved a scope. What it returns is small — which of four hard-coded
   euro-quoted ETFs already hold enough stored closes to plot — and the reason
   to close it is not the value of that fact. It is that "every server action
   in this file resolves a scope first" is either true of the whole file or it
   is a claim the next reader has to re-check export by export.

   THE SIGNED-OUT CASE IS WHY THIS FILE MOCKS `@/lib/auth0`, and not the thing
   under test. The unit suite carries no Auth0 configuration, so
   `currentScope()` takes the sole-user branch and there is no such thing as a
   caller without a session — the refusal exists only in the hosted mode.
   Mocking the client makes the mode a parameter of the fixture while
   `currentScope()` itself stays real, because the assertion is about WHICH
   failure comes out of it. A stubbed refusal would prove only that the stub
   was called.

   AND THE REFUSAL IS COMPARED AGAINST ANOTHER ACTION IN THE SAME FILE rather
   than spelled out here. "Refuses" is easy to satisfy with a new error nobody
   handles; what the caller needs is the failure it already handles, so the
   assertion is `securitiesView`'s own failure, whatever that is today.

   khipu-private#146 LEFT THIS FILE IN `scripts/pg-pending.txt`, AND khipu-private#149 MOVED EVERYTHING
   THE FIXTURE CAN REACH THROUGH THE PORT. `benchmark.ts` itself was already on
   it — the reader's choice comes off `scope.store.settings` and the close
   counts off `scope.shared.prices`, with the `count(*)::int` that keeps
   `priceDays` a number rather than a string. Seeding the two boundary symbols
   now goes through the same `shared.prices.record`, and reading them back
   for the assertions below goes through `shared.prices.closes` — the exact
   query `benchmark.ts` itself runs, so the boundary this file asserts is the
   boundary the picker uses, on either adapter. The two readers' rows in
   `app_settings` are found through `shared.identities.bySub` and
   `scope.store.settings.get`, both of which khipu-private#149 and khipu-private#144 respectively put on
   the port.

   THE CLEAR BECAME A PRECONDITION, WHICH IS THE HONEST VERSION OF IT. This
   fixture needs one symbol at exactly `MIN_CLOSES_TO_PLOT` closes and another
   one short, and it used to guarantee that by DELETING both symbols' rows
   first — a raw `db.delete(prices)`, because the port has no delete for a
   shared price series and deliberately never will. `src/domain/market.ts`
   exposes reads and upserts because that is what the price sync does; removing
   a series is not something this app ever does, and `store-parity.test.ts`
   argues that "a method that exists only for a test is a method somebody
   eventually calls in anger". A delete on a table every tenant shares is
   precisely the method that should be hard to reach.

   So the fixture ASSERTS the empty table instead of creating it. That is not a
   weaker check, it is a different and better one: a clear would have silently
   absorbed a sibling file planting `IWDA.AS`, leaving the boundary case decided
   by whichever file ran first and this test green either way. A precondition
   names the collision in the output of the run that caused it. The suite builds
   `.tmp/test.db` from the migration chain once per run and each file runs in
   its own process, so "nothing has planted these two symbols yet" is a property
   of the suite rather than a hope.

   WHAT COVERS `prices.closes()` ON POSTGRES MEANWHILE: `store-parity.test.ts`
   asserts it against a per-run symbol, including that the figure is a `number`
   and a whole one — which is the `::int` this boundary comparison depends on
   and the only part of it that could differ per adapter.
--------------------------------------------------------------------------- */

type Session = { user?: { sub?: string; email?: string; email_verified?: boolean } } | null;

/** What `auth0.getSession()` will answer for the next call. */
let session: Session = null;

/* THE KEY IS CHOSEN FROM THE RUNTIME. Node renamed this option from
   `namedExports` to `exports` in 23, and passing the new name to 22 is neither
   an error nor a warning — it is ignored, so the mock installs with no named
   exports and the module under test dies on import. Same reasoning, and the
   same Node skew between the runners, as `src/views/__tests__/render.ts`. The
   cast is because `@types/node` declares only the older name. */
const EXPORTS_KEY = Number(process.versions.node.split(".")[0]) >= 23 ? "exports" : "namedExports";

mock.module("@/lib/auth0", {
  ...({ [EXPORTS_KEY]: {
    authEnabled: true,
    auth0: { getSession: async () => session },
  } } as Parameters<typeof mock.module>[1]),
});

/* IMPORTED AFTER THE MOCK IS INSTALLED, AND THEREFORE DYNAMICALLY. Any static
   import that reaches `@/lib/auth0` — directly, or through
   `@/lib/auth/current` for the error type below — is hoisted above the
   `mock.module` call, so the real client loads first and the mock never takes.
   It fails quietly in the worst direction: `authEnabled` is then false, the
   sole-user branch answers every call, and a test asserting a refusal reports
   that the action refuses nothing. */
const { NotAuthenticatedError } = await import("@/lib/auth/current");
const { benchmarkOptions, securitiesView } = await import("@/app/prices/actions");

/**
 * Enough stored closes to plot, and one short of enough.
 *
 * THE THRESHOLD IS IMPORTED, NOT RESTATED. It was a bare 100 here mirroring a
 * bare 100 in `benchmark.ts`, which fails in the direction that reads as
 * success: raise the implementation's threshold and this file keeps passing
 * while the picker offers benchmarks that no longer qualify. Seeding one row
 * either side of the real constant means the boundary this asserts is the
 * boundary the picker uses, whatever it becomes.
 *
 * `prices` is shared market data and carries no `user_id`, so the fixture is
 * global — which is why the precondition below exists: the unit suite runs every
 * file against one throwaway database, and an inherited row would decide the
 * boundary case instead of the fixture.
 *
 * BOTH SYMBOLS HAVE TO BE REAL CANDIDATES, which is what stops this using a
 * per-run unique symbol the way `store-parity.test.ts` does. `benchmarkOptions`
 * offers from a fixed list and the assertions below are about which of that list
 * survives the history filter, so a made-up ticker would never be offered and
 * the test would pass without testing anything.
 */
const PLOTTABLE = "EUNL.DE";
const THIN = "IWDA.AS";

/** Real consecutive dates. `prices` is keyed on (symbol, date), so they differ,
    and a computed `2024-01-101` would only ever have been counted. */
const day = (i: number) => new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10);

const { shared } = globalScope();

/* THE PRECONDITION, NOT A CLEAR. See the header: asserting the table is empty
   for these two symbols catches a sibling file planting one of them, where a
   delete would have swallowed it and left the boundary case decided elsewhere. */
for (const symbol of [PLOTTABLE, THIN]) {
  const held = await shared.prices.closes(symbol);
  assert.equal(held, 0,
    `${symbol} already has ${held} closes before this fixture runs — another test `
    + `file is planting it, and the boundary this file asserts is no longer its own`);
}

await shared.prices.record(
  PLOTTABLE,
  Array.from({ length: MIN_CLOSES_TO_PLOT }, (_, i) => ({ date: day(i), close: 100 + i })),
  "EUR",
);
await shared.prices.record(
  THIN,
  Array.from({ length: MIN_CLOSES_TO_PLOT - 1 }, (_, i) => ({ date: day(i), close: 80 + i })),
  "EUR",
);

/** How many closes we hold for a symbol — the exact question the picker asks,
    through the same method it asks it with. */
const storedCloses = (symbol: string) => shared.prices.closes(symbol);

test("an unauthenticated caller is refused, not answered", async () => {
  session = null;
  await assert.rejects(
    () => benchmarkOptions(),
    NotAuthenticatedError,
    "benchmarkOptions answered a caller with no session",
  );
});

test("the refusal is the one the other actions in the file already produce", async () => {
  session = null;
  const fromNeighbour = await securitiesView().then(() => null, (e: unknown) => e as Error);
  const fromPicker = await benchmarkOptions().then(() => null, (e: unknown) => e as Error);

  assert.ok(fromNeighbour, "securitiesView stopped refusing — this test's baseline is gone");
  assert.ok(fromPicker, "benchmarkOptions answered a caller with no session");
  assert.equal(fromPicker.constructor.name, fromNeighbour.constructor.name);
  assert.equal(fromPicker.message, fromNeighbour.message);
});

test("a signed-in reader still gets the benchmarks there is history to plot", async () => {
  session = { user: { sub: "auth0|benchmark-picker", email: "picker@example.invalid", email_verified: true } };
  const offered = await benchmarkOptions();
  const symbols = offered.map((b) => b.symbol);

  assert.ok(symbols.includes(PLOTTABLE), `${PLOTTABLE} has ${MIN_CLOSES_TO_PLOT} closes and was not offered`);
  assert.ok(!symbols.includes(THIN), `${THIN} has too little history to plot and was offered`);
  // The claim the picker makes, asserted as a property rather than as a list:
  // every symbol it offers is one the database can actually draw.
  for (const b of offered) {
    const closes = await storedCloses(b.symbol);
    assert.ok(closes >= MIN_CLOSES_TO_PLOT, `${b.symbol} was offered on ${closes} closes`);
    assert.ok(b.label, `${b.symbol} was offered with no label to show`);
  }
});

test("the picker reads shared market data, not the reader's rows", async () => {
  /* WHY A SCOPE AT ALL, when the answer is the same for everyone: the fix must
     not quietly become a per-user benchmark list. The candidate list is a
     constant and the history is global, so two signed-in readers get the same
     answer — and the scope is there to prove a session existed, not to filter. */
  const subs = ["auth0|benchmark-picker-a", "auth0|benchmark-picker-b"];
  session = { user: { sub: subs[0], email: `${subs[0]}@example.invalid`, email_verified: true } };
  const a = await benchmarkOptions();
  session = { user: { sub: subs[1], email: `${subs[1]}@example.invalid`, email_verified: true } };
  const b = await benchmarkOptions();
  assert.deepEqual(a, b);

  /* AND IT LEFT NO PER-USER SETTING BEHIND, asked of THESE readers rather than
     of the table. `app_settings` is shared with every other file in the suite,
     which all run against one throwaway database — a global "nobody has one"
     check here would pass only because this file happened to run before the
     one that seeds a benchmark preference of its own, which is a green that
     means nothing and a red that names somebody else's row.

     THE READERS ARE FOUND BY THEIR AUTH0 SUBJECT, THROUGH THE IDENTITY PORT —
     `shared.identities.bySub` is khipu-private#149's own read, the one `userIdForAuth0Sub`
     uses to resolve a session into a scope. Once an id is known, whether IT has
     a stored preference is an ordinary scoped read: `scope.store.settings.get`
     answers for the scope it was built for and nothing else, which is the
     honest way to ask "not THIS reader" rather than reaching for a cross-user
     row nobody's scope could have produced. */
  const readers = (await Promise.all(subs.map((sub) => shared.identities.bySub(sub))))
    .filter((identity): identity is NonNullable<typeof identity> => identity !== undefined);
  assert.ok(readers.length > 0, "neither signed-in reader was recorded — the fixture did not sign in");

  const preferences = await Promise.all(
    readers.map((reader) => scopeFor(reader.id).store.settings.get("portfolio.benchmark")),
  );
  assert.deepEqual(
    preferences, readers.map(() => undefined),
    "reading the picker wrote a benchmark preference for the reader",
  );
});

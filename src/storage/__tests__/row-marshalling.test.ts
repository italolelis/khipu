import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { adapter } from "@/storage";
import { scopeFor } from "@/lib/scope";

/* ---------------------------------------------------------------------------
   WHAT THE DRIVERS HAND BACK, COLUMN BY COLUMN, AGAINST A COMMITTED ANSWER.

   The acceptance criterion is that "adapters return rows that structurally
   satisfy the interfaces, with no mapping layer", and type marshalling is how
   that breaks silently. khipu-private#140 already found this exact class of bug one layer
   over: `pg` returns a `bigint` to JavaScript as a STRING, so a fully-migrated
   database compared `"1" === 1`, read as never having been migrated, and sent
   the applier DOWN the chain. Nothing about that failure looked like a type
   problem.

   `row-shapes.test.ts` CANNOT SEE IT, and that is why this file exists
   separately. That one asserts the two SCHEMA DECLARATIONS against the port at
   compile time, which is total and free — but a declaration says `integer` and
   the compiler believes it. What arrives over the wire is the driver's
   business: `pg` decides per OID, `better-sqlite3` decides per storage class,
   and neither consults a Drizzle declaration. Only a row that made a round trip
   can answer.

   THE EXPECTED SIGNATURE IS COMMITTED HERE, WHICH IS WHAT MAKES THIS A
   CROSS-ADAPTER CHECK RATHER THAN TWO UNRELATED ONES. `npm run test:unit` runs
   this against SQLite and `npm run test:pg` runs the same assertions against
   Postgres, both against the same literal below — so if both commands pass, the
   two adapters agree, transitively and field by field. A divergence fails on
   whichever adapter diverged and names the field and both types.

   THE ALTERNATIVE WAS DRIVING BOTH ADAPTERS IN ONE PROCESS AND COMPARING
   PAIRWISE, WHICH CANNOT WORK HERE. The SQLite adapter reads the connection
   `@/db` owns, and under `DATABASE_ADAPTER=postgres` that module hands back a
   `db` that refuses every query — deliberately, since no Postgres driver for
   Node is synchronous. So a pairwise test would have to spawn a child process
   for the other adapter, which is a golden comparison with extra machinery and
   one more thing to go wrong. A committed literal is also the version a reader
   can inspect in a diff, and `test:unit` can run it in CI with no server.

   `typeof` AND NOT VALUE EQUALITY, because that is the failure mode. `"1" == 1`
   is true, `1 === "1"` is false, and a figure that arrives as a string will
   render on a page perfectly and then sort as text, sum as concatenation, or
   compare unequal to the number it is. Every assertion below is about the type;
   `store-parity.test.ts` is where the figures are.

   EXHAUSTIVE, NOT REPRESENTATIVE. Every field of every row type the port
   returns, checked for presence, for absence of anything undeclared, and for
   its type. A spot-check of "the interesting columns" is how the next
   interesting column arrives unchecked.
--------------------------------------------------------------------------- */

/**
 * A field's permitted runtime types. An array means the column is nullable and
 * both were observed.
 *
 * `"null"` IS SPELLED OUT RATHER THAN LEFT TO `typeof`, which answers "object"
 * for null and would let a `{}` or a `Date` through where a null belongs.
 */
type Expected = Record<string, string | string[]>;

/**
 * The scope's user row.
 *
 * `createdAt` IS THE EPOCH-INTEGER TIMESTAMP, and it is the one to watch.
 * ADR-0004 refuses to make these columns `timestamptz` because "every reader of
 * these columns does integer arithmetic on them — `src/lib/jobs.ts` compares
 * `beat_at` against `Date.now() / 1000`". A `Date` arriving here instead of a
 * number would not throw anywhere; it would make every such comparison quietly
 * false, which is a sync that never runs and a job that never expires.
 */
const USER: Expected = {
  id: "string",
  auth0Sub: ["string", "null"],
  email: ["string", "null"],
  name: ["string", "null"],
  wrappedDek: ["string", "null"],
  createdAt: "number",
  lastSeenAt: ["number", "null"],
  /* ADR-0040: seconds, null until the reader ends their other credentials. */
  sessionsValidAfter: ["number", "null"],
};

/**
 * An account.
 *
 * `interestRate` is `real` against `double precision` — the money type
 * ADR-0004 kept as a float precisely so both adapters return a number, having
 * rejected `numeric` because `pg` returns THAT as a string. `active` is
 * `integer(…, { mode: "boolean" })` against a real `boolean`, one of the four
 * kinds of difference `schema.pg.ts` permits, and a 0 or 1 arriving here
 * instead of a boolean is truthy for both values.
 */
const ACCOUNT: Expected = {
  id: "string",
  userId: "string",
  sourceKey: ["string", "null"],
  name: "string",
  institution: ["string", "null"],
  kind: "string",
  currency: "string",
  interestRate: ["number", "null"],
  externalId: ["string", "null"],
  active: "boolean",
  note: ["string", "null"],
  /* --- #47 --- a boolean on both sides, and a share that is a float, never a string */
  joint: "boolean",
  ownershipShare: ["number", "null"],
  /* --- end #47 --- */
};

/**
 * A transaction.
 *
 * `id` IS THE SEQUENCE-BACKED INTEGER PRIMARY KEY — `integer primaryKey
 * autoIncrement` against `serial`, which is the second of the four permitted
 * differences and the one that made the `bigint`-as-a-string bug possible in
 * the first place. `serial` is `int4`, so `pg` returns a number; a later change
 * to `bigserial` would return a string and break every `id === id` comparison
 * in the app, which is precisely the failure khipu-private#140 hit in `schema_migrations`.
 */
const TRANSACTION: Expected = {
  id: "number",
  userId: "string",
  accountId: "string",
  date: "string",
  amount: "number",
  currency: "string",
  description: "string",
  counterparty: ["string", "null"],
  externalId: "string",
  categoryId: ["string", "null"],
  isInternal: "boolean",
  internalReason: ["string", "null"],
  transferPeerAccountId: ["string", "null"],
  securityId: ["string", "null"],
  quantity: ["number", "null"],
  pricePerShare: ["number", "null"],
  movement: ["string", "null"],
  ruleId: ["number", "null"],
  manualCategory: "boolean",
  isManual: "boolean",
  subscriptionId: ["number", "null"],
  subscriptionLocked: "boolean",
  note: ["string", "null"],
  importedAt: "number",
  /* --- #47 --- */
  taxOf: ["string", "null"],
  taxCountry: ["string", "null"],
  paidOn: ["string", "null"],
  /* --- end #47 --- */
  country: ["string", "null"], // #150: ISO 3166-1 alpha-2, where the Source stated it
  originalAmount: ["number", "null"], // #151: what a foreign payment charged
  originalCurrency: ["string", "null"], // #151: ISO 4217, its currency
  route: ["string", "null"], // #84: which Route delivered it
};

/**
 * A reporting row.
 *
 * BOTH NUMBERS HERE ARE AGGREGATES AND BOTH NEEDED WORK ON POSTGRES.
 * `count(*)` is `bigint`, which `pg` returns as a string, so every count in
 * `src/storage/postgres/sql/` carries `::int` — in the query rather than in a
 * mapper, because a mapper fixes one query and not the next one. `sum` over
 * `double precision` returns `double precision` and needs no cast, which is
 * true only because money stayed a float.
 */
const ACCOUNT_TOTAL: Expected = {
  accountId: "string",
  name: "string",
  currency: "string",
  transactions: "number",
  total: "number",
};

const COUNTS: Expected = {
  transactions: "number",
  periods: "number",
  accounts: "number",
  rules: "number",
};

/** `typeof`, except that null is its own answer. See `Expected`. */
function runtimeType(value: unknown): string {
  return value === null ? "null" : typeof value;
}

/**
 * Every field present, nothing extra, every type as declared.
 *
 * THE "NOTHING EXTRA" HALF IS NOT TIDINESS. A column added to both schemas and
 * forgotten in the port comes back on the row and is invisible to every caller;
 * `row-shapes.test.ts` catches that at compile time and this catches the case
 * where an adapter selects something the declaration does not carry — a `SELECT
 * *` picking up a column, or an alias in a `.sql` file that nothing reads.
 */
function assertShape(row: Record<string, unknown>, expected: Expected, what: string): void {
  const declared = Object.keys(expected).sort();
  const actual = Object.keys(row).sort();

  assert.deepEqual(
    actual,
    declared,
    `${what} on the ${adapter} adapter has different fields than the port declares`,
  );

  const wrong: string[] = [];
  for (const [field, permitted] of Object.entries(expected)) {
    const got = runtimeType(row[field]);
    const allowed = Array.isArray(permitted) ? permitted : [permitted];
    if (!allowed.includes(got)) {
      wrong.push(`${field}: expected ${allowed.join(" or ")}, got ${got} (${String(row[field])})`);
    }
  }

  assert.deepEqual(
    wrong,
    [],
    `${what} came back from the ${adapter} adapter with the wrong runtime types:\n  `
    + wrong.join("\n  ")
    + "\n\nThis is the criterion 'adapters return rows that structurally satisfy the"
    + "\ninterfaces, with no mapping layer'. Fix it in the schema or in the .sql file"
    + "\n— a conversion in the adapter is the mapping layer the port exists without.",
  );
}

/* -------------------------------------------------------------------------- */

const OWNER = randomUUID();
const owner = scopeFor(OWNER);

test(`every column the port returns is marshalled the same way — ${adapter}`, async () => {
  const user = await owner.store.users.ensure({ name: "Marshalling", email: "m@example.test" });
  assertShape(user, USER, "a users row");

  /* EVERY NULLABLE COLUMN IS NULL ON THIS ONE AND POPULATED ON THE NEXT, which
     is the point of having two. A nullable column only ever tested with a value
     leaves the null path — the one where `pg` and `better-sqlite3` could
     disagree about whether absent means `null` or `undefined` — unasserted, and
     `undefined` where `null` belongs is a field that vanishes from
     `JSON.stringify` and reads as a missing figure rather than an absent one. */
  const sparse = await owner.store.accounts.create({ name: "Only a name" });
  assertShape(sparse, ACCOUNT, "an account with every nullable column null");
  assert.equal(sparse.note, null, "an unset text column must be null, not undefined");
  assert.equal(sparse.interestRate, null, "an unset float column must be null, not 0");

  const full = await owner.store.accounts.create({
    name: "Everything set",
    institution: "A bank",
    sourceKey: `src-${randomUUID()}`,
    kind: "savings",
    currency: "CHF",
    interestRate: 0.1 + 0.2,
    externalId: "CH00TEST",
    active: false,
    note: "a note",
  });
  assertShape(full, ACCOUNT, "an account with every column populated");
  assert.equal(full.active, false, "a false boolean must survive as false, not as 0");
  assert.equal(
    full.interestRate,
    0.1 + 0.2,
    "a float must round-trip bit for bit — ADR-0004 keeps money a float so that a "
    + "figure moving during the migration means a migration bug and nothing else",
  );

  const bare = await owner.store.transactions.create({
    accountId: full.id,
    date: "2026-02-01",
    amount: -1.5,
    description: "Bare",
    externalId: `bare-${randomUUID()}`,
  });
  assertShape(bare, TRANSACTION, "a transaction with every nullable column null");
  assert.equal(bare.quantity, null);
  assert.equal(bare.isInternal, false, "a defaulted boolean must be false, not 0");

  const rich = await owner.store.transactions.create({
    accountId: full.id,
    date: "2026-02-02",
    amount: 1234.56,
    description: "Rich",
    externalId: `rich-${randomUUID()}`,
    counterparty: "Someone",
    currency: "USD",
    isInternal: true,
    quantity: 2.5,
    pricePerShare: 493.824,
    manualCategory: true,
    isManual: true,
    subscriptionLocked: true,
    note: "a note",
    importedAt: 1_770_000_000,
  });
  assertShape(rich, TRANSACTION, "a transaction with every column populated");
  assert.equal(rich.importedAt, 1_770_000_000, "an epoch integer must stay an integer of seconds");
  assert.equal(rich.isInternal, true);

  /* AND THE UPSERT'S ROW TOO, which is the one place the Postgres adapter names
     every column by hand — its `RETURNING` clause has to, because `xmax = 0`
     rides along in it. A column added to the schema and forgotten THERE comes
     back missing from an upsert and present from everything else, which is the
     kind of asymmetry only an exhaustive check finds. */
  const upserted = await owner.store.transactions.upsert({
    accountId: full.id,
    date: "2026-02-03",
    amount: -9.99,
    description: "Upserted",
    externalId: `up-${randomUUID()}`,
  });
  assertShape(upserted.transaction, TRANSACTION, "an upserted transaction");
  assert.equal(typeof upserted.inserted, "boolean", "`inserted` must be a boolean on both");

  assertShape(await owner.store.reports.counts(), COUNTS, "the reporting counters");

  const totals = await owner.store.reports.accountTotals();
  assert.ok(totals.length >= 2, "both accounts should be in the report");
  for (const row of totals) assertShape(row, ACCOUNT_TOTAL, "an account-totals row");
});

after(async () => {
  // Both stores are shared across the whole run, so rows left here are rows the
  // next file counts. The transactions go with their account, by the cascade
  // both schemas declare on `transactions.account_id`.
  for (const account of await owner.store.accounts.list()) {
    await owner.store.accounts.remove(account.id);
  }
});

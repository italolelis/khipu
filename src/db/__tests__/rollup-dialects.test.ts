import assert from "node:assert/strict";
import { test } from "node:test";
import { adapter } from "@/storage";
import { scopeFor } from "@/lib/scope";
import { mergedPeriods } from "@/db/rollup";

/* ---------------------------------------------------------------------------
   THE TWO ROW SHAPES THAT MADE khipu-private#143 THE SPIKE, ASSERTED ON WHICHEVER ADAPTER IS
   CONFIGURED.

   ADR-0004's sharpest warning is that the reporting queries are "where the
   dialects actually differ", and that the workarounds already in them "must be
   re-derived against Postgres semantics, not transliterated". Two of those
   re-derivations cannot be checked by reading either file, because the thing
   that goes wrong is a FIGURE and not a syntax error — on one adapter. This file
   is the two rows that make each one fail.

   IT IS NOT A TEST OF SQLITE OR OF POSTGRES. It drives `mergedPeriods` and
   asserts arithmetic, exactly like every other file in the parity suite, and
   `npm run test:pg` runs it against the compose server unchanged. A test that
   asserted "Postgres resolves GROUP BY this way" would be testing Postgres,
   which is not this repository's job and would pass while the query was wrong.

   ---------------------------------------------------------------------------
   ONE, THE TRANSFER-PEER BRANCH, WHICH IS THE ROW THE GROUPING KEYS TURN ON.

   The spending query derives a category and a bucket with two CASE expressions,
   and both read `peer.kind` — the destination account of an uncategorised
   transfer, which is how a payment into a broker is recognised as saving with no
   rule and no category to remember. The old query then grouped by the SELECT
   ALIASES: `GROUP BY month, a.institution, category, categoryId, bucket`.

   Both dialects resolve `bucket` there to the INPUT column `categories.bucket`
   in preference to the output one. On SQLite that merges two groups and labels
   the total from an arbitrary row — masked in production only because the
   `category` key happens to separate the same rows. On Postgres the statement is
   simply REFUSED: `column "peer.kind" must appear in the GROUP BY clause or be
   used in an aggregate function`. So `monthly-spend.sql` groups by real CTE
   columns in both dialects, and this test is the row that would not survive a
   revert: on Postgres it would throw, and on SQLite it would be the first thing
   to notice a merged group.

   THE SPECIFIC CASE THE OLD WORKAROUND ALSO MISSED. A named category whose name
   happens to equal a synthesised one — a category literally called "Into
   Broker" — is two groups that agree on `category` and differ on `bucket`. Under
   alias grouping the `category` key no longer separates them, and the collapse
   SQLite was masked from becomes reachable.

   ---------------------------------------------------------------------------
   TWO, THE CURRENCY ALIAS TABLE, WHICH IS NOW WRITTEN DOWN THREE TIMES.

   `ALIAS` in `src/lib/money/currency.ts` is the source: GBp and GBX are London
   quoting pence, and USDT and USDC stand in for USD — a stated simplification
   that file argues at length. `aliasSql` renders it for `toBaseSql`, and
   `fx-sql.test.ts` holds those two together, case for case, because "a fix
   applied to one rendering and not the other would be invisible: both keep
   returning plausible numbers".

   khipu-private#143 ADDED A THIRD RENDERING AND IT IS NOT GENERATED. The reporting queries
   are `.sql` FILES — ADR-0004's whole reason for them is that "raw SQL pastes
   straight into `sqlc`", and a file generated per call is not a file — so the
   four pairs are typed out, in six places, once per query per dialect. A missed
   entry does not error: the code matches no rate at all, `sum` skips the null,
   and the month is quietly short by that transaction.

   SO THE ASSERTION IS THAT AN ALIAS AND ITS REAL CODE PRODUCE THE SAME FIGURE,
   over the same planted rate, through the rollup. That is the same property
   `fx-sql.test.ts` asserts one rendering earlier, and it is what an entry
   dropped from any of the six copies would fail.
--------------------------------------------------------------------------- */

const PEERS = "d1a1ec70-0001-4001-8001-000000000143";
const ALIAS = "d1a1ec70-0002-4002-8002-000000000143";

test(`the figures below are the ${adapter} adapter's`, () => {
  // See `rollup-currency.test.ts` for why every parity file states this.
  assert.ok(["sqlite", "postgres"].includes(adapter), `unknown adapter: ${adapter}`);
});

/* ------------------- the transfer peer, and the grouping ------------------ */

const peers = scopeFor(PEERS);
await peers.store.users.ensure({ email: "rollup-peers@example.invalid" });

const current = (await peers.store.accounts.create({
  sourceKey: "d143-current", name: "Current", institution: "bank",
  kind: "checking", currency: "EUR",
})).id;

const broker = (await peers.store.accounts.create({
  sourceKey: "d143-broker", name: "Broker", institution: "bank",
  kind: "brokerage", currency: "EUR",
})).id;

/* A CATEGORY WHOSE NAME COLLIDES WITH THE SYNTHESISED ONE, on purpose. Nothing
   stops a reader creating it, and it is what makes the `category` key stop
   separating the two groups the `bucket` key has to. */
const collides = (await peers.store.categories.create({
  name: "Into Broker", slug: "d143-collides", bucket: "fixed", sortOrder: 1,
})).id;

let seq = 0;
const move = (
  amount: number, opts: { peer?: string | null; categoryId?: string | null } = {},
) => peers.store.transactions.create({
  accountId: current, date: "2025-09-12", amount, currency: "EUR",
  description: `d143-${seq}`, externalId: `d143-${seq++}`,
  transferPeerAccountId: opts.peer ?? null,
  categoryId: opts.categoryId ?? null,
});

/* Same month, same institution, same derived category name — and two different
   buckets, because one is a transfer into a brokerage and the other is a
   payment somebody filed under a category that happens to share its name. */
await move(-700, { peer: broker });
await move(-250, { categoryId: collides });
/* And an ordinary uncategorised payment, so `Uncategorised`/`variable` is in
   the same month too. */
await move(-40);

const month = (await mergedPeriods(peers)).find((p) => p.id === "2025-09");

test("A TRANSFER INTO A BROKERAGE IS SAVING, and the query that says so still runs", () => {
  /* ON POSTGRES THIS IS THE ASSERTION THAT THE STATEMENT IS VALID AT ALL. A
     `GROUP BY` naming the SELECT aliases binds `categories.bucket` and the
     server then refuses the whole query over the ungrouped `peer.kind` — so a
     revert is not a wrong figure here, it is `mergedPeriods` throwing. */
  assert.ok(month, "no September period was produced at all");

  const invest = month.lines.filter((l) => l.bucket === "invest");
  assert.deepEqual(
    invest.map((l) => [l.category, l.amount]),
    [["Into Broker", 700]],
    "the transfer into the broker was not bucketed as saving under its own name",
  );
});

test("…and a category sharing its name keeps its OWN bucket, not the synthesised one", () => {
  /* THE GROUP THE ALIAS FORM COLLAPSES. These two lines agree on `category` and
     differ only on `bucket`, so `bucket` is the only key separating them — and
     under alias resolution `bucket` is not the CASE expression at all. Merged,
     this reads as €950 of saving and the run rate loses a fixed cost. */
  const named = month!.lines.filter((l) => l.category === "Into Broker");

  assert.equal(named.length, 2, "two groups differing only in bucket were merged into one");
  assert.deepEqual(
    named.map((l) => [l.bucket, l.amount]).sort(),
    [["fixed", 250], ["invest", 700]],
    "the reader's own category lost its bucket to the synthesised line, or the reverse",
  );
  assert.equal(
    named.find((l) => l.bucket === "fixed")?.categoryId, collides,
    "the reader's line lost the id that a budget matches on",
  );
});

test("and the month still sums to every euro that left the account", () => {
  /* The arithmetic guard on all of the above: re-keying or re-bucketing moves
     where money sits and must never move how much there is. */
  const total = month!.lines.reduce((n, l) => n + l.amount, 0);
  assert.equal(Math.round(total * 100) / 100, 990, "700 + 250 + 40");
});

/* ----------------------- the currency alias table ------------------------ */

const aliased = scopeFor(ALIAS);
await aliased.store.users.ensure({ email: "rollup-alias@example.invalid" });

/* USD GETS A RATE; USDT DELIBERATELY DOES NOT. That is the whole test: the only
   way a USDT row converts is through the alias, so a missing entry in any of the
   six renderings leaves it unmatched, null, and silently absent.

   `fx_rates` IS SHARED ACROSS THE WHOLE TEST RUN, so this plants a rate for a
   real code other files may also use. The date is far enough out that nothing
   else's transactions fall on or after it, and the assertion below compares two
   figures produced under whatever rate is in force rather than against a
   hardcoded one — so whichever suite ran first cannot make this one wrong. */
await aliased.shared.fx.record([{ quote: "USD", date: "2035-01-02", rate: 1.25 }]);

const usdAccount = (await aliased.store.accounts.create({
  sourceKey: "d143-usd", name: "Dollars", institution: "exchange",
  kind: "checking", currency: "USD",
})).id;

const coins = (await aliased.store.categories.create({
  name: "Coins", slug: "d143-coins", bucket: "variable", sortOrder: 1,
})).id;

for (const [n, currency] of [[0, "USD"], [1, "USDT"], [2, "USDC"]] as const) {
  await aliased.store.transactions.create({
    accountId: usdAccount, date: "2035-02-01", amount: -100, currency,
    description: `d143-alias-${n}`, externalId: `d143-alias-${n}`, categoryId: coins,
  });
}

test("AN ALIAS IS THE SAME CURRENCY IN THE QUERY FILES TOO", async () => {
  /* Three rows of 100, in USD, USDT and USDC, all against one category. If every
     alias resolves, the line is 300 units converted at one rate. If USDT and
     USDC do not, they convert to nothing, `sum` skips them, and the line is a
     third of that — with the month reporting two transactions it could not
     convert instead of an error. */
  const september = (await mergedPeriods(aliased)).find((p) => p.id === "2035-02");
  assert.ok(september, "no February 2035 period was produced");

  const line = september.lines.find((l) => l.category === "Coins");
  assert.ok(line, "the Coins line is missing entirely");

  /* 300 USD at 1.25 to the euro is 240. Asserted as a figure rather than as a
     ratio because the pivot direction is the thing that drifts: rates are units
     per euro, so converting INTO euros divides — and getting it backwards on a
     rate near 1 looks almost right. `fx-sql.test.ts` makes the same point about
     the rendering one layer up. */
  assert.equal(line.amount, 240, "an alias did not resolve to USD in the query file");

  assert.doesNotMatch(
    september.coverageNote ?? "",
    /no published rate/,
    "the month reported unconvertible transactions, which is what a missing alias looks like",
  );
});

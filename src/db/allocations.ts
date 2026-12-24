import { createHash } from "node:crypto";
import type DatabaseType from "better-sqlite3";
import type { Scope } from "@/lib/scope";
import { MAX_SPLIT_PARTS } from "@/lib/input-bounds";

/* ---------------------------------------------------------------------------
   Where a transaction's money went, once splitting exists.

   THE PROBLEM THIS SOLVES IS NOT STORAGE, IT IS FORGETTING. Adding a splits
   table is easy; the failure mode is the six places that already group by
   `transactions.category_id` and now quietly report the parent's single
   category, or the parent's full amount, or both. Nothing errors. The totals
   are just wrong, by exactly the amount that was split, and only on the rows a
   user cared enough about to split.

   So no caller decides. A SQL VIEW yields one row per allocation — the splits
   where a transaction has them, the transaction itself where it does not — and
   every category aggregation reads the view instead of the table. A query that
   forgets is a query that was never changed, and those are findable; a query
   that half-remembers is not.

   The view deliberately carries the parent's date, account and is_internal, so
   it is a drop-in for the `transactions t JOIN categories c` shape the
   aggregations already use. `amount` is the ALLOCATION's amount, which is the
   entire point.
--------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   v2 ADDED THE CLAIM. A Property takes a Transaction as its own by recording a
   cost, an instalment or a loan event against it, and the claim is that fact —
   derived here rather than stored, so deleting the cost releases the
   transaction with no second write to forget.

   It lives in the view for the reason the view exists at all. Two features have
   to agree: the spending run rate must stop averaging a transfer duty into a
   typical month, and the subscription detector must stop offering that same
   charge as a recurring commitment. That is three queries, and a rule spliced
   into three places is a rule that gets spliced into two of them next time.

   PER ALLOCATION, WHICH IS WHY `property_costs.split_id` EXISTS. A German
   notary invoice bills the purchase deed and the lender's charge on one piece
   of paper — one Transaction, two opposite purposes. A cost may therefore point
   at a single split, and only that allocation is claimed; a remainder that was
   never a property cost stays in ordinary spending, where it belongs.

   A cost with no `split_id` claims the whole transaction, and so do instalments
   and loan events, which have no split to point at. That is the honest reading:
   they say this payment was mine, not this part of it was.

   `security_id` came along at the same time, for the subscription eligibility
   query, which filters on it and is moving onto this view.

   MEASURED, AND DELIBERATELY NOT INDEXED. Three correlated subqueries per row
   at the time this was written — v4 added a fourth for the equity claimer, and
   the numbers below were not re-taken for it. What WAS measured, on a copy of the
   real database: the fourth subquery is free (54 ms against 55 ms for the
   per-property count query), because `liquidations_grant` answers it by index
   rather than by scan. The figures further down still describe the three.
   sounds expensive on a hot path, so it was timed on a copy of a large database
   — 10,000 transactions, a few hundred costs, instalments and loan events. The
   month-grouped rollup shape costs about 8 ms with the claim against about 1 ms
   without, and SQLite elides the subqueries entirely for any query that does
   not mention the column. Indexes on the four foreign keys were tried and made
   it SLOWER, about 12 ms: at a few hundred rows a scan beats a lookup. Eight
   milliseconds sits well inside the ~24 ms the rollup already costs, so there
   is nothing to buy here yet. Re-measure before adding an index rather than
   assuming one helps — that assumption was wrong the first time.

   v3 MADE THE CLAIMER A KIND AND AN ID, and the column that said
   `claimed_by_property_id` is gone rather than joined by a sibling.

   An equity Liquidation needs precisely this mechanism: a tender that paid into
   a bank account is already in net worth as cash, so it has to leave ordinary
   spending exactly once, exactly as a transfer duty does. It could not have it
   while the column named one claimer. Adding `claimed_by_grant_id` beside the
   first would have been the small change and the wrong one — a third claimer
   then means a third column and a third branch in each of the consumers, which
   is the growing `if (bank === …)` the architecture section exists to prevent.

   v4 ADDED THE SECOND KIND, WHICH IS WHAT v3 WAS FOR. `'grant'` joins
   `'property'`, and the whole change is one subquery and one `WHEN` — no consumer
   moved, because every one of them already asked "has anything claimed this"
   rather than "has a property". That is the prefactor paying for itself, and it
   is worth recording that it did: the argument for doing khipu-private#47 separately was
   exactly this, and it would have been easy to be wrong about.

   WHICH FORM DEPENDS ON THE QUESTION, and getting it the wrong way round is the
   one mistake this rename makes possible:

   - "Has anything claimed this?" is `claimed_by_kind IS NULL`, and it is what
     every spending consumer wants. The rollup, the category statistics,
     proposed budgets and both subscription queries exclude a claimed allocation
     because something else in the app already accounts for that euro — which is
     as true of an equity payout as of a transfer duty, and asking for
     `= 'property'` there would quietly let the next kind be counted twice.
   - "Which property claimed this?" is `claimed_by_kind = 'property'` with
     `claimed_by_id`, and only a property surface should ever ask it. The same
     shape with `'grant'` answers it for an equity payout. Reading the id WITHOUT
     the kind is the one thing that is always wrong: the ids come from different
     tables and nothing about a bare integer says which.
--------------------------------------------------------------------------- */

/**
 * Which Property has claimed this allocation, or null.
 *
 * `costMatch` differs between the two branches because only a split allocation
 * can be claimed by `split_id`.
 *
 * SPLIT-SCOPED COSTS WIN. Where a cost names this exact split and another names
 * the whole transaction, the specific one is the answer — the schema says
 * `split_id` is authoritative and `transaction_id` is only the parent kept for
 * provenance. Ordering on `split_id IS NULL` puts the specific row first; the
 * property id is the tie-break after that, so the view stays deterministic
 * whatever the row order on disk.
 */
const propertyClaim = (costMatch: string) => `COALESCE(
      (SELECT pc.property_id FROM property_costs pc
        WHERE pc.user_id = t.user_id AND (${costMatch})
        ORDER BY (pc.split_id IS NULL), pc.property_id LIMIT 1),
      (SELECT pi.property_id FROM property_instalments pi
        WHERE pi.user_id = t.user_id AND pi.transaction_id = t.id
        ORDER BY pi.property_id LIMIT 1),
      (SELECT l.property_id FROM loan_events le
         JOIN loans l ON l.id = le.loan_id AND l.user_id = le.user_id
        WHERE le.user_id = t.user_id AND le.transaction_id = t.id
          AND l.property_id IS NOT NULL
        ORDER BY l.property_id LIMIT 1)
    )`;

/**
 * Which Grant has claimed this allocation, or null.
 *
 * THE SECOND CLAIMER, AND khipu-private#47 EXISTS SO THIS IS FOUR LINES. A tender that paid
 * into a bank account is already in net worth as cash, so the deposit has to
 * leave ordinary spending exactly once — the same rule a transfer duty follows,
 * through the same mechanism rather than a second one bolted alongside.
 *
 * NO SPLIT SCOPING, unlike a property cost. A payout arrives as one deposit and a
 * grant claims the whole of it; there is no equivalent of the German notary
 * invoice billing two opposite purposes on one piece of paper. When there is, it
 * gets a `split_id` and this grows the same `ORDER BY` the cost query has.
 */
const grantClaim = `(SELECT lq.grant_id FROM liquidations lq
        WHERE lq.user_id = t.user_id AND lq.transaction_id = t.id
        ORDER BY lq.grant_id LIMIT 1)`;

/**
 * The only kind of thing that can claim an allocation today.
 *
 * A CONSTANT BECAUSE THE STRING IS MINTED IN ONE PLACE AND MATCHED IN OTHERS, and
 * a typo in the match is silent: `claimed_by_kind = 'propery'` returns no rows,
 * which reads on the screen as a property having claimed nothing rather than as
 * a bug. The comparison is against a value this file produces, so the two should
 * not be able to disagree.
 *
 * Interpolating it into SQL is safe and stays safe: it is a compile-time literal
 * with no caller, not a value from a request.
 *
 * Deliberately ONE constant rather than a registry of kinds. khipu-private#47 makes room for
 * a second; it does not add one, and a lookup table with a single entry would be
 * the speculative half of the change.
 */
export const PROPERTY_CLAIM = "property";

/**
 * The second kind, and the one khipu-private#47 cleared the way for.
 *
 * A GRANT RATHER THAN A LIQUIDATION, because the id has to name something a
 * reader can be sent to. `claimed_by_id` is a handle: for a property it is the
 * property, and for equity it is the grant whose payout this was — not the
 * payout row, which no screen navigates to.
 */
export const GRANT_CLAIM = "grant";

/**
 * What kind of thing claimed it — `PROPERTY_CLAIM`, or null for nothing.
 *
 * TWO EXPRESSIONS OVER THE SAME SUBQUERIES, AND THE DOUBLING IS REAL. SQLite has
 * no common-subexpression elimination across result columns, so a query that
 * needs both columns FOR EVERY ROW runs the three correlated subqueries twice.
 * Measured on a `VACUUM INTO` copy of a large database — 10,000 transactions, two
 * properties, fifty-odd costs and instalments — 20 runs each:
 *
 *     (v3's figures — v4 adds a fourth subquery to each column, measured free)
    select neither claim column          3.5 ms   <- unreferenced, so skipped
 *     select the kind                     48.8 ms
 *     select the id                       49.0 ms
 *     select BOTH, no filter              96.3 ms   <- it really does double
 *     WHERE kind = 'property', select id  44.7 ms   <- the cost of ONE
 *
 * The last line is why this is affordable, and it is worth being precise about
 * the mechanism, because the obvious explanation is wrong. `EXPLAIN QUERY PLAN`
 * says `CO-ROUTINE transaction_allocations`: SQLite does NOT flatten this view,
 * because the flattener refuses a compound (UNION ALL) subquery under an
 * aggregate parent. What saves it instead is that a restriction on the kind is
 * applied before the id is projected, so the id is evaluated only for rows that
 * survived — a handful.
 *
 * Which is exactly the shape the readers have. Every hot reader — the rollup,
 * the category statistics, proposed budgets, both subscription queries — names
 * only the kind and pays what the old single-column view charged. The one query
 * that names both, `listProperties` counting claimed payments per property,
 * restricts on the kind and projects the id, and measured 16.6 ms against the
 * old view's 16.6 ms.
 *
 * These absolutes run several times the figures in the note above, at a similar
 * ratio — a slower machine, not a regression. What is comparable is old against
 * new in one run on one machine, and that is the same number twice.
 *
 * A QUERY WANTING BOTH COLUMNS UNFILTERED WOULD PAY 96 ms, and none exists
 * today — eight subqueries rather than six since v4, on the same reasoning. If one is ever written, that is the moment to revisit — not to add an
 * index, which was tried for the version above and made it slower.
 *
 * The alternative was wrapping the body in a subselect so the claim is computed
 * once and split in the outer query. Rejected: whether the planner flattens that
 * away — reinstating the duplication — or materialises it — losing the column
 * skipping the hot paths depend on — is the planner's decision, and the plan
 * above is evidence it changes its mind based on the shape of the caller.
 */
const claimKind = (costMatch: string) => `CASE
      WHEN ${propertyClaim(costMatch)} IS NOT NULL THEN '${PROPERTY_CLAIM}'
      WHEN ${grantClaim} IS NOT NULL THEN '${GRANT_CLAIM}'
      ELSE NULL
    END`;

/**
 * Which thing claimed it, whatever kind that is.
 *
 * PROPERTY FIRST, AND THE ORDER MUST MATCH `claimKind`'s. Nothing should ever
 * match both — a property cost is money out and a payout is money in — but if one
 * ever did, a kind saying "property" beside an id belonging to a grant would send
 * every consumer to the wrong row, silently. The two expressions are written next
 * to each other for that reason.
 */
const claimId = (costMatch: string) =>
  `COALESCE(${propertyClaim(costMatch)}, ${grantClaim})`;

const SPLIT_MATCH = "pc.split_id = sp.id OR (pc.split_id IS NULL AND pc.transaction_id = t.id)";
const WHOLE_MATCH = "pc.transaction_id = t.id AND pc.split_id IS NULL";

const BODY = `
  SELECT
    sp.transaction_id      AS transaction_id,
    sp.id                  AS allocation_id,
    t.user_id              AS user_id,
    t.account_id           AS account_id,
    t.date                 AS date,
    sp.amount              AS amount,
    /* THE TRANSACTION'S CURRENCY, ON EVERY PART OF IT. A split divides one
       payment, so each part is denominated in whatever the payment was — and
       until this was here the rollup reading this view had no way to know a row
       was not in the reader's money, and summed it as though it were. */
    t.currency             AS currency,
    sp.category_id         AS category_id,
    t.is_internal          AS is_internal,
    t.transfer_peer_account_id AS transfer_peer_account_id,
    t.description          AS description,
    t.counterparty         AS counterparty,
    t.security_id          AS security_id,
    1                      AS is_split,
    ${claimKind(SPLIT_MATCH)}
                           AS claimed_by_kind,
    ${claimId(SPLIT_MATCH)}
                           AS claimed_by_id
  FROM transaction_splits sp
  JOIN transactions t ON t.id = sp.transaction_id AND t.user_id = sp.user_id
UNION ALL
  SELECT
    t.id, NULL, t.user_id, t.account_id, t.date, t.amount, t.currency, t.category_id,
    t.is_internal, t.transfer_peer_account_id, t.description, t.counterparty,
    t.security_id, 0,
    ${claimKind(WHOLE_MATCH)},
    ${claimId(WHOLE_MATCH)}
  FROM transactions t
  WHERE NOT EXISTS (
    SELECT 1 FROM transaction_splits sp
     WHERE sp.transaction_id = t.id AND sp.user_id = t.user_id
  )
`;

/**
 * The version marker, derived from the body rather than typed.
 *
 * A HAND-BUMPED VERSION NUMBER IS A THIRD THING TO REMEMBER, and forgetting it
 * fails in precisely the direction this whole change exists to fix: the body
 * changes, the marker does not, every existing database keeps a stale view, and
 * nothing says so. Hashing the body means the marker cannot disagree with what
 * it marks. Change one character of SQL and every database rebuilds.
 *
 * It lands as a comment inside the CREATE statement, which SQLite preserves
 * verbatim in `sqlite_master` — that is what makes a stale view recognisable.
 */
/**
 * EXPORTED so something outside can ask whether the live view is the current
 * one. `syncAllocationsView` compares against this on its own way in, which
 * answers the question only for a process that is already rebuilding; a drift
 * check has to be able to ask from the outside without writing anything.
 */
export const ALLOCATIONS_MARKER =
  `-- transaction_allocations ${createHash("sha256").update(BODY).digest("hex").slice(0, 12)}`;

const MARKER = ALLOCATIONS_MARKER;

const ALLOCATIONS_VIEW = `
CREATE VIEW transaction_allocations AS
  ${MARKER}${BODY}`;

/**
 * Every table the view reads.
 *
 * ALL OF THEM MUST EXIST FIRST, and that is not paranoia. SQLite does not
 * validate a view's body at creation: `CREATE VIEW` over a missing table
 * succeeds and fails later, when queried — and `drizzle-kit push` then HANGS on
 * introspection, because pulling the schema means reading every object
 * including the broken one. A try/catch cannot help; nothing throws.
 */
const REQUIRED_TABLES = [
  "transactions", "transaction_splits",
  "property_costs", "property_instalments", "loan_events", "loans",
  /* ADDED WITH THE SECOND CLAIMER. Missing it would be the exact failure this
     list exists for: `CREATE VIEW` over an absent table succeeds, fails only when
     queried, and makes `drizzle-kit push` HANG on introspection — which is how a
     schema change turns into an outage with no error to read. */
  "liquidations",
];

/**
 * Columns the body reads that a database may not have yet.
 *
 * THE TABLE CHECK ALONE IS NOT ENOUGH, and it took breaking the real database
 * to notice. Every table this view reads has existed since the property
 * migration, so the table guard passed — and the v2 body was created against a
 * `property_costs` that had no `split_id`, because the column migration had not
 * been run yet. SQLite validates a view's body no more strictly for columns
 * than for tables: it was created without complaint, and then every query
 * against it failed with "no such column", which is every page that reports
 * spending.
 *
 * Nothing was lost — a view holds no rows — but the app was down until the view
 * was put back. So the gate covers columns too, and a database that is not
 * ready keeps whatever view it already has: a previous version that still works
 * beats a current one that cannot be queried.
 *
 * ONE CAVEAT NOW THAT THE CLAIM HAS READERS. This comment used to say waiting
 * "costs nothing but the claim, which nothing reads" — no longer true: the rollup,
 * the category statistics, proposed budgets and the subscription eligibility query
 * all select `claimed_by_kind`. On a database still in the waiting state they would
 * fail with "no such column". The migration and this code ship together, so the
 * window does not exist in practice; it is not a guarantee, and anyone reordering
 * them should know that.
 *
 * THE RENAME TO A KIND AND AN ID DOES NOT WIDEN THAT WINDOW, because it needs no
 * migration at all: the body changed, so the derived marker changed, so every
 * database rebuilds the view on its next connection. A database is in the waiting
 * state here only if it never ran the `split_id` migration, which predates the
 * claim entirely.
 */
const REQUIRED_COLUMNS: Array<[table: string, column: string]> = [
  ["property_costs", "split_id"],
  /* ADDED WHEN THE BODY STARTED PROJECTING THE CURRENCY, so the rollup could stop
     summing Brazilian reais into a euro total. `transactions.currency` is NOT NULL
     with a default and predates every claim, so no real database can be missing
     it — this is here because the guard is a rule about the body and not a list
     of migrations anyone remembers. The property-claims fixture was missing it,
     which is how a column dependency added with no entry here announces itself. */
  ["transactions", "currency"],
];

type Sqlite = Pick<DatabaseType.Database, "prepare" | "exec">;

/**
 * Bring the view up to the current version, creating or rebuilding as needed.
 *
 * `drizzle-kit push` manages tables and not views, so this runs on demand
 * rather than living in a migration that would never be generated.
 *
 * IT CANNOT BE `CREATE VIEW IF NOT EXISTS` ANY MORE. That is idempotent in the
 * useless direction: on every database that already has v1 it succeeds, changes
 * nothing, and leaves a view without the claim — so the consumers would filter
 * on a column that is not there, or worse, silently keep reading the old shape.
 * The marker comment survives into `sqlite_master`, so a stale view is
 * recognisable and is replaced.
 *
 * Returns what it did, so callers can say so rather than guess.
 */
export function syncAllocationsView(sqlite: Sqlite): "created" | "rebuilt" | "current" | "waiting" {
  const present = new Set((sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as Array<{ name: string }>).map((r) => r.name));
  if (REQUIRED_TABLES.some((t) => !present.has(t))) return "waiting";

  for (const [table, column] of REQUIRED_COLUMNS) {
    const cols = (sqlite.prepare(`PRAGMA table_info("${table}")`)
      .all() as Array<{ name: string }>).map((c) => c.name);
    // Leave whatever view is already there. Replacing a working one with a body
    // this database cannot answer takes the app down; waiting costs nothing but
    // the claim, which nothing reads until the migration has run anyway.
    if (!cols.includes(column)) return "waiting";
  }

  /** Is the view on disk the one this module would write? */
  const current = () => Boolean(((sqlite
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'view' AND name = 'transaction_allocations'")
    .get() as { sql: string } | undefined)?.sql ?? "").includes(MARKER));

  const existing = sqlite
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'view' AND name = 'transaction_allocations'")
    .get() as { sql: string } | undefined;

  if (current()) return "current";

  /* ONE WRITER DOES THE WORK, AND A LOST RACE IS A SUCCESS.
   *
   * `next build` collects page data in parallel workers, each of which opens
   * this database and runs this function, so on a fresh one every worker races
   * to create the same view at the same instant. CI builds against an EMPTY
   * database on purpose, which is exactly when all of them need to write.
   *
   * AN EARLIER FIX CLOSED HALF OF IT. The drop and the create became one
   * transaction, so one worker could no longer drop the view another had just
   * made, and a create that lost to an IDENTICAL create stopped being reported.
   * What was left showed up as `SqliteError: database is locked`, aborting a
   * build as "Failed to collect page data" for whichever route lost, and it was
   * two separate holes:
   *
   *   THE READ ABOVE HAPPENED BEFORE THE QUEUE EXISTED. A worker that waited
   *   for the lock arrived still believing there was no view, and re-did the
   *   drop and the create the winner had already done — N write transactions
   *   where one was needed, each one more time everybody else spends waiting.
   *   So it is read again HERE, under the lock, where the answer cannot change
   *   underneath it.
   *
   *   AND THE LOSER GAVE UP AT THE WORST MOMENT. Waiting out `busy_timeout` and
   *   then looking for the view finds nothing, because the winner is still
   *   inside the transaction that creates it — so the one worker guaranteed to
   *   be about to get what it wanted was the one that threw. A busy lock is now
   *   a reason to wait again rather than to fail: `BEGIN IMMEDIATE` supplies its
   *   own timeout, so each attempt is another full wait with no sleeping.
   */
  for (let attempt = 1; ; attempt++) {
    try {
      /* FOUR CALLS, NOT ONE STRING. Putting `BEGIN` and `COMMIT` into the same
         `exec` glues `COMMIT` onto a view body that carries no trailing
         semicolon — `near "COMMIT": syntax error`, on every run.
         `.transaction()` would read better and is not on the narrow `Sqlite`
         type this module takes, which is not worth widening for one caller. */
      sqlite.exec("BEGIN IMMEDIATE");

      const underLock = current();
      if (underLock) { sqlite.exec("COMMIT"); return "current"; }

      sqlite.exec("DROP VIEW IF EXISTS transaction_allocations");
      sqlite.exec(ALLOCATIONS_VIEW);
      sqlite.exec("COMMIT");
      return existing ? "rebuilt" : "created";
    } catch (e) {
      try { sqlite.exec("ROLLBACK"); } catch { /* no transaction to roll back */ }

      // Somebody else wrote the view we were about to write. Nothing to do.
      if (current()) return "current";

      const busy = (e as { code?: string }).code === "SQLITE_BUSY";
      if (!busy || attempt >= LOCK_ATTEMPTS) {
        throw busy
          ? new Error(
            `transaction_allocations could not be built: the database stayed locked ` +
            `across ${LOCK_ATTEMPTS} attempts. Something is holding a write ` +
            `transaction open.`, { cause: e })
          : e;
      }
    }
  }
}

/**
 * How many times to wait out the lock before giving up.
 *
 * EACH ATTEMPT IS A FULL `busy_timeout`, because `BEGIN IMMEDIATE` does the
 * waiting itself — so this is a count of waits and not a spin. Three is chosen
 * against what it is waiting for: one other worker writing one view, which
 * takes milliseconds. Anything still locked after three full timeouts is not
 * contention, it is something holding a transaction open, and saying so beats
 * waiting longer.
 */
const LOCK_ATTEMPTS = 3;




export type Split = { categoryId: string | null; amount: number; note?: string | null };

export class SplitError extends Error {}

/**
 * Replace a transaction's splits, or clear them.
 *
 * THE SUM IS CHECKED, and rejected rather than adjusted. A split that does not
 * add up to the parent is money appearing or disappearing from every total
 * that reads the view — and it would do so silently, because both halves look
 * individually plausible. Rounding to the cent, because floats.
 *
 * Passing an empty array removes the splits, and the transaction goes back to
 * being its own single allocation. That is the undo.
 */
export async function setSplits(
  scope: Scope, transactionId: number, splits: Split[],
): Promise<void> {
  /* THE RULES BELOW STAY HERE AND THE WRITE GOES TO THE PORT, which is the split
     khipu-private#143 had to decide. Every check in this function is identical on both
     adapters — a sum in cents, a direction, a count — so implementing it inside
     the adapters would be writing it twice and letting the two disagree about
     what a valid split is. The three statements that APPLY it are dialect work
     and have to be one transaction, which only the adapter can promise; that is
     `store.splits.replace`.

     THE PARENT IS FETCHED THROUGH THE PORT AND ITS OWNERSHIP CHECKED BY THE SAME
     QUERY, exactly as before: a split against someone else's transaction must be
     indistinguishable from one against a transaction that does not exist. The
     adapter repeats the check inside the transaction, because between this read
     and that write is a window, and on Postgres the two are different round
     trips. Two checks rather than one is not redundancy here — this one produces
     the message a reader sees, and that one is what makes the write safe. */
  const parent = await scope.store.transactions.find(transactionId);
  if (!parent) throw new SplitError("No such transaction.");

  const cents = (n: number) => Math.round(n * 100);

  if (splits.length > MAX_SPLIT_PARTS) {
    /* THE OPERATION CHECKS THIS FIRST; REPEATED HERE because this is the function
       every writer of splits reaches, and the cap is what bounds the synchronous
       insert loop on SQLite. */
    throw new SplitError(`A transaction can be split into at most ${MAX_SPLIT_PARTS} parts.`);
  }
  if (splits.length) {
    if (splits.length < 2) {
      throw new SplitError("A split needs at least two parts. To undo one, remove them all.");
    }
    if (splits.some((x) => !Number.isFinite(x.amount) || cents(x.amount) === 0)) {
      throw new SplitError("Every part needs a non-zero amount.");
    }
    // Same direction as the parent throughout. A €1,400 payment split into
    // −1,500 and +100 sums correctly and means something nobody intended.
    const out = parent.amount < 0;
    if (splits.some((x) => (x.amount < 0) !== out)) {
      throw new SplitError(
        out ? "Every part of a payment must be money out."
            : "Every part of a receipt must be money in.",
      );
    }
    const total = splits.reduce((n, x) => n + cents(x.amount), 0);
    const want = cents(parent.amount);
    if (total !== want) {
      /* Compare MAGNITUDES, not the signed difference. On a payment both
         numbers are negative, so `parent - total` is negative precisely when
         money is still unallocated — the naive reading calls a short split
         "over" and an over-allocated one "unallocated", which is the exact
         opposite of the truth and would send the reader the wrong way. */
      const short = Math.abs(total) < Math.abs(want);
      const diff = Math.abs(Math.abs(want) - Math.abs(total)) / 100;
      throw new SplitError(
        `The parts add up to ${(total / 100).toFixed(2)}, but the transaction is ` +
        `${parent.amount.toFixed(2)} — ${diff.toFixed(2)} ` +
        `${short ? "unallocated" : "over"}.`,
      );
    }
  }

  /* ONE CALL, THREE WRITES, ONE TRANSACTION. Deleting the old parts, inserting
     the new ones and clearing the parent's own category have to land together:
     the delete alone leaves a transaction with NO allocations and its category
     already null, which drops it out of every category total silently — by
     exactly the amount somebody cared enough about to split.
     `src/domain/splits.ts` argues why that is one port method rather than three,
     and each adapter argues its own spelling of it. */
  await scope.store.splits.replace(transactionId, splits.map((x) => ({
    categoryId: x.categoryId,
    amount: x.amount,
    note: x.note ?? null,
  })));
}

/** A transaction's splits, oldest first. Empty when it is not split. */
export function getSplits(scope: Scope, transactionId: number) {
  return scope.store.splits.list(transactionId);
}

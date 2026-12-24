import { globalStore, storeFor } from "@/storage";
import type { GlobalStore, Store } from "@/domain/store";

/* ---------------------------------------------------------------------------
   Who is asking.

   Every function that touches user data takes a `Scope`. Not a module-level
   "current user", not an AsyncLocalStorage context — an explicit parameter.

   THE REASON IS THE FAILURE MODE. An ambient context means less churn and
   fails SILENTLY when someone forgets it: the query runs, returns another
   user's rows, and nothing anywhere says so. An explicit parameter makes the
   same mistake a compile error. For a boundary where the failure is "user A
   sees user B's bank transactions", the type checker should be the reviewer.

   The churn is the point, not a cost to be minimised.

   Global market data — prices, splits, fx_rates — deliberately takes no scope,
   because a EUR/USD rate is not anybody's private information. Those tables
   are shared and must stay shared, or every user pays to fetch the same
   history.
--------------------------------------------------------------------------- */

/**
 * The identity everything is keyed on — OUR id, not Auth0's.
 *
 * Deliberately not the Auth0 `sub`. Auth0 guarantees `sub` is unique within a
 * tenant and explicitly does not guarantee it is stable:
 *
 *   - account linking merges identities, and the secondary identity's `sub`
 *     stops being the one presented
 *   - moving a user from a password login to Google changes the provider
 *     prefix, and therefore the whole value
 *   - migrating tenants, or off Auth0 entirely, changes every `sub`
 *
 * As a foreign key on twenty tables that is a landmine. The `sub` lives in one
 * place — `users.auth0Sub`, unique and indexed — and is used only to look up
 * the surrogate id at the edge of a request. Everything inside the app is
 * keyed on this.
 */
export type UserId = string;

export type Scope = {
  userId: UserId;
  /**
   * The repository set, on whichever adapter the operator configured.
   *
   * THE ONLY WAY TO REACH A DATABASE, SINCE khipu-private#149. A `Scope` used to carry a
   * second field — `db`, a SQLite query builder — alongside this one, because
   * 275 synchronous call sites read it and no Postgres driver for Node is
   * synchronous, so the two could not be swapped in one commit. khipu-private#143 through
   * khipu-private#148 moved those call sites onto this port a module at a time; khipu-private#149 deleted
   * the field, and with it the last thing in the application that knew which
   * database it was talking to.
   *
   * WHAT THAT CHANGES IS WHERE THE BOUNDARY IS ENFORCED. While both existed, "go
   * through the port" was a convention a reviewer had to notice; the SQLite
   * driver is now reachable only from `src/storage/sqlite/`, behind a dynamic
   * `import()`, which is a property of the module graph that
   * `adapter-boundaries.test.ts` walks and a production install without the
   * driver proves.
   *
   * THE ADAPTER IS NOT LOADED WHEN THIS IS BUILT. `src/storage/index.ts` hands
   * back a facade that resolves its adapter with a dynamic `import()` on the
   * first method call — which is what keeps `scopeFor` below synchronous. An
   * `async scopeFor` would change the signature of all 212 functions that take
   * a `Scope`, in the one ticket whose whole premise is that no existing call
   * site changes behaviour. That file argues the causality: the port is
   * async-only first, and the dynamic import is affordable because of it.
   *
   * WHICH IS ALSO WHY IT IS ON THE SCOPE AND NOT IMPORTED. Everything the
   * comment below says about the connection applies twice over to the adapter:
   * a module holding its own repository set does not get the one the operator
   * configured, it gets whichever was compiled in, and no test pinned to a
   * single adapter can see that. `scope-audit.test.ts` is what makes it
   * unwritable rather than merely discouraged.
   */
  store: Store;
  /**
   * The shared-table repositories. Same set a `GlobalScope` carries.
   *
   * Here so that a scoped caller — which is most of them — can read a price or
   * an FX rate without building a second scope, and so that `Scope` keeps
   * widening to `GlobalScope`. See that type for the argument.
   */
  shared: GlobalStore;
  /**
   * The Member this scope was handed to through a Grant; absent on the reader's
   * own scope. ADR-0003's `grantedScope` is what will set it — it is not built
   * yet — and the scope's `userId` stays the Member being READ, so every query
   * and every isolation assertion is unchanged.
   *
   * WHY IT IS HERE AT ALL: a Precomputed result covers only the reader's own
   * data (ADR-0043 § 2). A Grant reading is always worked out on read and never
   * reaches that store, so revoking the Grant needs no cleanup — and the store
   * cannot tell the two readings apart unless the scope says which it is.
   */
  grantedTo?: UserId;
};

/**
 * The repositories that need no identity, and deliberately no identity.
 *
 * For the shared tables named above — prices, splits, fx_rates, securities,
 * the logo cache. They carry no `user_id`, so there is no identity to check
 * and a `Scope` would be a lie: inventing a user for a EUR/USD rate invites
 * the next reader to add `WHERE user_id = ?` to a table that has no such
 * column, or worse, to scope the table and make every user re-fetch the same
 * history.
 *
 * AND ONE MEMBER THAT IS NOT SHARED DATA AT ALL: `identities`, which answers
 * "who is this" before anybody is known. `src/domain/identity.ts` argues why it
 * belongs on the store with no identity rather than on the one built FOR an id.
 *
 * WHY A PARAMETER AT ALL, when there is nothing to leak. Because "which
 * database" is a question, and since ADR-0004 the answer is not a constant. A
 * module holding its own module-level repository set does not get the adapter
 * the operator configured; it gets whichever one was compiled in, silently, in
 * a way no test pinned to one adapter can catch. Passing it is what makes that
 * unwritable rather than merely discouraged — `scope-audit.test.ts` is the
 * check.
 *
 * It is also the honest signature. A function taking a `GlobalScope` is saying
 * it reads data that belongs to nobody, which is exactly the claim a reviewer
 * needs to check.
 */
export type GlobalScope = {
  /**
   * The shared-table repositories, on whichever adapter is configured.
   *
   * A PORT OF ITS OWN, AND NOT A FIELD ON `Store`. The repository set on
   * `Scope` is built FOR a user id, which is what makes every method on it take
   * none and therefore makes passing the wrong one unwritable — so a
   * shared-table repository cannot hang off it without inviting
   * `WHERE user_id = ?` on a table that has no such column.
   *
   * IT ARRIVED IN khipu-private#143 AND THIS COMMENT USED TO SAY khipu-private#147. The earlier note was
   * right that declaring a port before there is a caller to shape it is four
   * declarations nothing verifies — and the rollup's currency test turned out to
   * be that caller, because it cannot assert that R$10,000 reads as €2,000
   * without planting an FX rate first. `src/domain/global.ts` records the
   * reasoning and what is deliberately still missing from it.
   *
   * IT IS ON `Scope` AS WELL, AND THAT IS WHAT KEEPS THE WIDENING. `Scope`
   * widens to `GlobalScope` STRUCTURALLY — that is the whole mechanism, and it
   * is why `logoFor(scope)` type-checks — so a field that existed only here
   * would quietly break every one of those call sites. `db` is on both for
   * exactly the same reason. A scoped caller reading shared data is the common
   * case; the reverse remains a type error, which is the direction that matters.
   */
  shared: GlobalStore;
};

/**
 * Build a scope for a known user. The only way to make one.
 *
 * STILL SYNCHRONOUS, AND STILL OPENS NOTHING. `storeFor` returns a facade and
 * the adapter behind it loads on the first repository call — see the note on
 * `store` above for why that mattered enough to design around.
 */
export function scopeFor(userId: UserId): Scope {
  if (!userId) throw new Error("scopeFor called without a user id");
  return { userId, store: storeFor(userId), shared: globalStore() };
}

/**
 * Reach the shared tables. Takes no user because there is no user to take.
 *
 * A `Scope` widens to a `GlobalScope` structurally, so a request that already
 * has one can pass it straight through — `logoFor(scope)` type-checks, and
 * should, since a scoped caller reading shared data is the common case. The
 * reverse does not, which is the direction that matters.
 */
export function globalScope(): GlobalScope {
  return { shared: globalStore() };
}

/**
 * The scope for background work — a scheduled sync, a CLI script.
 *
 * Identical in shape to a request scope, and deliberately so: a nightly job
 * has no session but still acts on exactly one user's behalf, and must be
 * scoped as tightly as a page render. The distinct name exists so that a
 * reader can tell which is which, and so the two can be told apart in a log.
 */
export function systemScopeFor(userId: UserId): Scope {
  return scopeFor(userId);
}

/**
 * Run a unit of work against a scope whose store is the transaction's. khipu-private#146.
 *
 * THE SUBSTITUTION IS IN ONE PLACE, WHICH IS THE WHOLE REASON THIS EXISTS.
 * `Store.transaction` hands back a store bound to the open transaction, and on
 * Postgres the OUTER store is a different pooled client — so a write issued
 * through it during the callback lands outside the transaction, commits on its
 * own, and survives the rollback. `src/domain/store.ts` § transaction carries
 * the full consequence, and the shape of the bug is that it is invisible on
 * SQLite, where one connection sees everything.
 *
 * So the callback is handed a whole `Scope` rather than a `Store`: every read
 * and write inside it goes through `scope.store` exactly as it did outside, and
 * there is no second name for a caller to reach for by mistake. A function
 * taking `(scope, tx)` is a function somebody eventually uses the wrong one in
 * — and the wrong one does not fail, it silently escapes the transaction.
 *
 * THE USER ID IS CARRIED THROUGH UNCHANGED, which is what makes the spread safe
 * despite `scopeFor` being the only place a scope is otherwise minted: the
 * identity is not being invented here, only the connection under it is being
 * narrowed to one transaction. Nothing else on `Scope` changes.
 *
 * NESTING IS A SAVEPOINT (khipu-private#179), so a helper that wraps its own writes in
 * `transact` stays correct when called from inside one, and a nested unit that
 * throws has ITS writes undone while the enclosing unit's survive. It used to
 * run inline, which let a failed inner unit's writes ride into the outer commit;
 * `src/domain/store.ts` § transaction argues why that was the unsafe direction.
 * On SQLite the outermost call is also EXCLUSIVE (khipu-private#175): every call through any
 * other store waits until it ends, so nothing slow or networked belongs inside.
 */
export function transact<T>(scope: Scope, run: (scope: Scope) => Promise<T>): Promise<T> {
  return scope.store.transaction((tx) => run({ ...scope, store: tx }));
}

/**
 * Assert that a row belongs to the scope before acting on it.
 *
 * Adding a `userId` column does NOT by itself close the hole where a server
 * action takes a row id from the client and updates `WHERE id = ?`. Every such
 * action needs a second predicate, and this is the shape of it:
 *
 *     const row = await requireOwned(scope, () =>
 *       scope.store.holdings.find(id));
 *
 * Throwing rather than returning null is deliberate. A silent no-op on someone
 * else's row looks to the user exactly like a successful edit that did not
 * stick, and looks to the logs like nothing happened at all.
 */
export function requireOwned<T>(scope: Scope, find: () => T | undefined): T {
  const row = find();
  if (!row) {
    throw new Error(
      `Not found, or not yours. Scope ${scope.userId} attempted to act on a row it does not own.`,
    );
  }
  return row;
}

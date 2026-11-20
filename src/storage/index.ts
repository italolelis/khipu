/**
 * Which adapter answers, and how a `Scope` gets hold of it.
 *
 * THE IMPORT IS DYNAMIC, AND THAT IS THE WHOLE POINT OF THIS FILE. ADR-0004:
 * "`better-sqlite3` moves to `devDependencies`, and adapter selection is a
 * dynamic `import()`. `next.config.ts` lists it in `serverExternalPackages`, so
 * it must be physically present to be used at all — which means excluding it
 * from the production image is sufficient to guarantee the SQLite adapter is
 * unreachable there. A STATIC IMPORT OF BOTH ADAPTERS WOULD DEFEAT THIS. The
 * boundary is enforced by the module graph."
 *
 * So a static `import { createStore } from "./sqlite"` alongside the Postgres
 * one would not fail, would not warn, and would not change a test result. It
 * would put a native module into the production image and make khipu-private#135's story 12
 * — "the unused adapter is not merely unselected but unreachable" — false while
 * everything still looked right. `adapter-boundaries.test.ts` walks the static
 * graph from this file and refutes it, because the build is far too slow a loop
 * for a rule this easy to break by tidying up.
 *
 * TWO LITERAL SPECIFIERS, NOT ONE COMPUTED ONE. ``await import(`./${adapter}`)``
 * is the obvious spelling and is the one that cannot work: neither Turbopack nor
 * webpack can follow a template literal to a module, so it either fails to
 * resolve at build time or resolves by bundling every file that matches the
 * pattern — which is both adapters, and therefore the driver this arrangement
 * exists to exclude. The test asserts the two literals for that reason.
 *
 * THE ASYNC PORT IS WHAT MAKES A DYNAMIC IMPORT AFFORDABLE, and the causality
 * runs that way round rather than the other. `import()` returns a promise, so
 * anything reaching an adapter has to await something — and ADR-0004 already
 * requires the port to be async-only on both adapters, "converted in one
 * sweep", because "a half-async database layer means every caller has to know
 * which half it is in". Every repository method therefore already returns a
 * promise, and the load hides inside one. That is why `scopeFor` below stays
 * SYNCHRONOUS: an `async scopeFor` would change the signature of all 212
 * functions that take a `Scope`, in the one ticket whose defining property is
 * that no existing call site changes behaviour.
 *
 * THE ADAPTER IS RESOLVED AT MODULE SCOPE, MATCHING `@/db`. AGENTS.md § Traps →
 * Persistence warns that "`@/db` opens `KHIPU_DB` at MODULE EVALUATION", which
 * is why a script repointing the database must dynamic-import anything that
 * reaches it. Resolving lazily here would give this module a different answer
 * from that one in exactly the situation that warning is about, and two modules
 * disagreeing about which database is in use is worse than one that is
 * inconvenient to repoint.
 */
import { resolveDatabaseConfig, type DatabaseAdapter } from "@/db/config";
import type {
  GlobalStore,
  GlobalStoreFactory,
  Store,
  StoreFactory,
  UserId,
} from "@/domain/store";

/**
 * Which adapter this process is using.
 *
 * Read through `resolveDatabaseConfig` rather than off `process.env`, so that a
 * half-configured environment — a DSN with no `DATABASE_ADAPTER`, or both
 * connection forms at once — is refused here as it is everywhere else. Reading
 * the variable directly would silently give such an operator SQLite while they
 * watched an untouched Postgres, which is the failure `src/db/config.ts` exists
 * to prevent.
 */
export const adapter: DatabaseAdapter = resolveDatabaseConfig().adapter;

/**
 * The loaded factory, parked across dev-server reloads.
 *
 * Same reason `src/db/pg.ts` parks its pool and `src/db/index.ts` parks its
 * connection: Next's dev server re-evaluates a module every time a file it
 * depends on is saved, so a module-level cache is discarded on every keystroke
 * and the import is redone. That costs little by itself — the module registry
 * has the module — but the STORE the factory builds would be rebuilt too, and
 * anything the adapter chooses to hold would be rebuilt with it.
 *
 * THE ADAPTER NAME IS PARKED WITH IT, which is the lesson `postgresPool`
 * learned the hard way: it cached before it refused, so once a pool existed a
 * later SQLite-configured call got a live Postgres pool instead of an error.
 * A cache that answers a question the caller was not entitled to ask is worse
 * than no cache. A dev session that changes `DATABASE_ADAPTER` on a reload, and
 * any test that flips configuration, both take this branch.
 */
const parked = globalThis as unknown as {
  __khipuStore?: { adapter: DatabaseAdapter; factory: Promise<StoreFactory> };
  __khipuGlobalStore?: { adapter: DatabaseAdapter; factory: Promise<GlobalStoreFactory> };
};

let cached: Promise<StoreFactory> | undefined;

function factory(): Promise<StoreFactory> {
  const carried = parked.__khipuStore;
  if (carried?.adapter === adapter) return (cached = carried.factory);
  if (cached) return cached;

  /* THE TWO LITERALS. See the block comment: a computed specifier is
     unbundleable, and a static import of the pair defeats the exclusion the
     production image relies on. The `.then` rather than an `await` keeps this
     function synchronous, so the promise is cached before anything can call in
     a second time and start a second load. */
  cached = adapter === "postgres"
    ? import("./postgres").then((module) => module.createStore)
    : import("./sqlite").then((module) => module.createStore);

  if (process.env.NODE_ENV !== "production") {
    parked.__khipuStore = { adapter, factory: cached };
  }
  return cached;
}

/**
 * The same arrangement for the shared tables, and it is a SEPARATE load.
 *
 * IT IMPORTS THE SAME TWO MODULES, so the second `import()` resolves off the
 * module registry rather than the disk — the specifier is what has to be
 * literal, not the number of times it is written. Sharing one promise and
 * picking a field off it would be shorter and would couple the two: a scope
 * that never touches an FX rate would load the same module either way, which is
 * fine, but a caller reaching `globalStore()` from a module the scoped store
 * cannot reach would drag `createStore` in with it.
 */
let cachedGlobal: Promise<GlobalStoreFactory> | undefined;

function globalFactory(): Promise<GlobalStoreFactory> {
  const carried = parked.__khipuGlobalStore;
  if (carried?.adapter === adapter) return (cachedGlobal = carried.factory);
  if (cachedGlobal) return cachedGlobal;

  cachedGlobal = adapter === "postgres"
    ? import("./postgres").then((module) => module.createGlobalStore)
    : import("./sqlite").then((module) => module.createGlobalStore);

  if (process.env.NODE_ENV !== "production") {
    parked.__khipuGlobalStore = { adapter, factory: cachedGlobal };
  }
  return cachedGlobal;
}

/**
 * What the facade renders as, on every path that renders a value rather than
 * using one.
 *
 * `src/db/index.ts` learned this one rung at a time and the comment there is
 * the long version: a proxy that throws — or, here, returns a function — from
 * inside `console.error` or a structured logger replaces a legible failure with
 * an illegible one. `toString`, `valueOf` and `toJSON` are looked up and CALLED
 * by `String()`, a template literal and `JSON.stringify` respectively, and a
 * logger serialising a request context that holds a scope hits all three.
 */
const RENDERED = `[khipu store: ${adapter}]`;

const RENDERERS: Record<string, () => unknown> = {
  toString: () => RENDERED,
  valueOf: () => RENDERED,
  toJSON: () => RENDERED,
};

/**
 * Forward a property to something that does not exist yet.
 *
 * A PROXY RATHER THAN A HAND-WRITTEN FORWARDING LAYER, and the surface is why:
 * four repositories today, whatever khipu-private#143 through khipu-private#148 add tomorrow, and a
 * written-out forwarder would need a line per method — which goes stale
 * silently, with the gap reading as `undefined is not a function` rather than
 * as a missing method. It is typed as `Store`, so a typo is still a compile
 * error; only the plumbing is dynamic.
 *
 * IT ALSO ENFORCES THE ASYNC-ONLY CRITERION BY CONSTRUCTION. Everything reached
 * through this returns a promise, because there is nothing else it could return
 * before the adapter has loaded. A repository that wanted to expose a
 * synchronous property could not be reached through here at all, which is the
 * right answer rather than an accident: ADR-0004 requires the surface to be
 * async on both adapters, and the compiler cannot say so.
 */
function forwarding<T extends object>(resolve: (key: string) => unknown): T {
  return new Proxy({}, {
    get: (_target, property) => {
      /* SYMBOLS AND `then` ARE GENUINELY ABSENT, and `then` is the one that
         matters. `await scope.store.accounts` asks whether `then` is a
         function; a proxy that answered with a forwarder would make the object
         look like a thenable and the await would hang on a promise resolved
         with a promise-like that never settles. `undefined` is the honest
         answer — a mistaken await resolves to the object itself.

         Symbols go the same way, so `util.inspect`, a spread and
         `Symbol.toPrimitive` all fall through to the traps this proxy does not
         define rather than to a function that means nothing. */
      if (typeof property === "symbol") return undefined;
      if (property === "then") return undefined;
      if (property in RENDERERS) return RENDERERS[property];
      return resolve(property);
    },
  }) as T;
}

/**
 * The repository set for one user, on whichever adapter is configured.
 *
 * Synchronous, and it opens nothing: the adapter loads on the first method
 * call. `src/lib/scope.ts` is the only caller, because `Scope` is the only way
 * a repository is supposed to be reached — see khipu-private#135's story 24, "every
 * repository reached through `Scope`, so that a query cannot be issued without
 * a user and an adapter".
 */
export function storeFor(userId: UserId): Store {
  if (!userId) throw new Error("storeFor called without a user id");

  /* THE STORE IS BUILT ONCE PER SCOPE AND NOT ONCE PER PROCESS, because the
     user id is captured in it — that is what makes a repository method take no
     user id and therefore makes passing the wrong one unwritable. The factory
     is shared; only this small object is per scope. */
  let built: Promise<Store> | undefined;
  const store = () => (built ??= factory().then((create) => create(userId)));

    /* BOTH khipu-private#145 AND khipu-private#146 ADDED THIS BRANCH INDEPENDENTLY, and the merge kept one.
       They hit the same defect from opposite ends — a category merge and an
       import dry run — which is the tell that the missing branch was a property
       of the proxy rather than of either caller. khipu-private#145's note added one argument
       worth keeping: a third proxy layer, or a proxy both callable and
       indexable, would cover a shape `Store` does not have, and
       `src/domain/store.ts` is explicit that it is flat. */
  return forwarding<Store>((repository) => {
    /* ======================================================================
       khipu-private#146 — `transaction` IS A METHOD ON THE STORE, NOT A REPOSITORY ON IT.

       Everything else reached through this proxy is two levels deep:
       `store.accounts.list()`. `Store.transaction` is one, so without this
       branch the proxy hands back another forwarding proxy — an object, not a
       function — and the call fails with "scope.store.transaction is not a
       function" at the first import. Found exactly that way.

       IT IS NAMED RATHER THAN DETECTED, because the alternative is a proxy that
       guesses whether a property is a namespace or a method, and a guess that is
       wrong in the namespace direction returns a function for `accounts` and
       breaks every call site instead of one.

       THE RESOLVED ADAPTER'S OWN STORE IS WHAT THE CALLBACK GETS, not this
       proxy, and that is the behaviour the port wants: the `tx` store on
       Postgres is bound to the transaction's client, and handing back a facade
       that re-resolves would send every statement inside the callback through a
       fresh checkout — outside the transaction, committed on its own, surviving
       the rollback. `src/domain/store.ts` § transaction carries the
       consequence.
    ====================================================================== */
    if (repository === "transaction") {
      return (...args: unknown[]) => store().then((resolved) => {
        const run = resolved.transaction as unknown as (...a: unknown[]) => unknown;
        return run.apply(resolved, args);
      });
    }

    return forwarding((method) => (...args: unknown[]) =>
      store().then((resolved) => {
        const target = resolved[repository as keyof Store] as unknown as
          Record<string, (...a: unknown[]) => unknown>;
        const fn = target?.[method];
        if (typeof fn !== "function") {
          /* REACHED ONLY THROUGH A CAST OR A CHANGED PORT, since `Store` is
             what this is typed as. Named anyway, because the adapter is loaded
             dynamically: a method present on one adapter and missing on the
             other typechecks against the interface and fails only on the
             adapter nobody ran, which is the exact asymmetry ADR-0004 warns
             about when it says the Postgres repositories have no automated
             coverage. */
          throw new TypeError(
            `the ${adapter} adapter has no ${String(repository)}.${String(method)}(). `
            + "Both adapters implement the same port, so a method on one is a "
            + "method on the other or on neither.",
          );
        }
        return fn.apply(target, args);
      }));
  });
}

/**
 * The repository set for the tables that belong to nobody.
 *
 * NO USER ID, AND THAT IS THE SIGNATURE DOING ITS JOB. `src/lib/scope.ts` §
 * GlobalScope makes the argument at length: a EUR/USD rate is not anybody's
 * private information, inventing a user for one invites the next reader to add
 * `WHERE user_id = ?` to a table that has no such column, and scoping the table
 * would make every user re-fetch the same history.
 *
 * Synchronous and opens nothing, exactly like `storeFor`. The adapter loads on
 * the first method call, through the same forwarding proxy.
 */
export function globalStore(): GlobalStore {
  let built: Promise<GlobalStore> | undefined;
  const store = () => (built ??= globalFactory().then((create) => create()));

  return forwarding<GlobalStore>((repository) =>
    forwarding((method) => (...args: unknown[]) =>
      store().then((resolved) => {
        const target = resolved[repository as keyof GlobalStore] as unknown as
          Record<string, (...a: unknown[]) => unknown>;
        const fn = target?.[method];
        if (typeof fn !== "function") {
          throw new TypeError(
            `the ${adapter} adapter has no global ${String(repository)}.${String(method)}(). `
            + "Both adapters implement the same port, so a method on one is a "
            + "method on the other or on neither.",
          );
        }
        return fn.apply(target, args);
      })));
}

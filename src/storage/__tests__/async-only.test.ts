import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import type { Store } from "@/domain/store";

/* ---------------------------------------------------------------------------
   THE SURFACE IS ASYNC ON BOTH ADAPTERS, AND IT IS THE SQLITE ONE THAT NEEDS
   SAYING.

   `better-sqlite3` is synchronous, so every method in `src/storage/sqlite/`
   could return a value and would be shorter for it. ADR-0004 refused: "The
   port is async-only, in one mechanical sweep. All 275 sites gain `await`, and
   the SQLite adapter becomes async too so the surface is uniform. Incremental
   migration behind a facade was rejected: a half-async database layer means
   every caller has to know which half it is in, and the compiler cannot tell
   them." khipu-private#135's story 27 is the user-facing version: "I want the whole data
   layer to be async, so that no caller has to know whether the store it is
   talking to blocks."

   THE COMPILER CANNOT ENFORCE IT, WHICH IS THE ONLY REASON THIS FILE EXISTS. A
   method declared `Promise<Account>` and implemented without `async` still
   typechecks as long as it returns a promise — and one implemented `async`
   today can lose the keyword in a refactor that looks like a simplification,
   with `tsc` silently accepting it because a non-promise return value would
   simply fail elsewhere. On SQLite that "elsewhere" is nowhere: the value is
   already there, so a caller doing `await` on a plain object gets the object
   and nothing ever complains. The asymmetry only shows up on Postgres, where
   there is no automated coverage at all.

   SO IT IS ASSERTED WITHOUT CONNECTING TO ANYTHING. Calling the methods to see
   whether they return promises would mean opening a Postgres, which this file
   must not do — `src/db/pg.ts` refuses a test run that has not opted in, and
   for good reason. `AsyncFunction` is what an `async` method's constructor is
   named, so the question "was this written `async`" can be asked of the
   function object itself. That is a stronger property than "returns a
   thenable": an async function cannot throw synchronously either, which is what
   makes a single `try` around an awaited repository call enough.

   BOTH ADAPTERS ARE IMPORTED HERE DELIBERATELY, WHICH NOTHING ELSE DOES. This
   is the one module in the repository that reaches past the dynamic-import
   boundary on purpose — the whole point is to inspect the adapter that was NOT
   selected, because that is the one nothing else will run. Building a store
   opens no connection on either side, so it costs nothing. It is a test file,
   so `adapter-boundaries.test.ts` does not walk it: that test starts at
   `src/storage/index.ts` and follows static edges, and a `__tests__` directory
   is not on any path from there.
--------------------------------------------------------------------------- */

/** A store's repositories, so a failure names the one that is wrong. */
const REPOSITORIES = ["users", "accounts", "transactions", "reports"] as const;

/** Every method on every repository, with the name it would be reported by. */
function methods(store: Store): Array<[string, unknown]> {
  const found: Array<[string, unknown]> = [];
  for (const repository of REPOSITORIES) {
    const target = store[repository] as unknown as Record<string, unknown>;
    assert.ok(target, `the store has no ${repository} repository`);
    /* `Object.keys` RATHER THAN A WRITTEN LIST, so a method added by khipu-private#143
       through khipu-private#148 is covered without this file being touched. An adapter that
       lost a method entirely is caught by the count assertion below, and by
       `tsc` against the interface. */
    for (const name of Object.keys(target)) {
      found.push([`${repository}.${name}`, target[name]]);
    }
  }
  return found;
}

/**
 * Both adapters, built for a throwaway user, connecting to nothing.
 *
 * Imported dynamically because that is how the application reaches them and
 * because a static import of the pair is exactly what
 * `adapter-boundaries.test.ts` refutes for `src/storage/index.ts` — doing it
 * differently here would leave a reader thinking the static form is fine
 * somewhere.
 */
const adapters = Object.fromEntries(await Promise.all(
  (["sqlite", "postgres"] as const).map(async (name) => {
    const module = name === "postgres"
      ? await import("@/storage/postgres")
      : await import("@/storage/sqlite");
    return [name, module.createStore(randomUUID())] as const;
  }),
));

test("both adapters implement the same method NAMES, or the port is a lie", () => {
  /* A PORT WITH TWO DIFFERENT SURFACES BEHIND IT TYPECHECKS PERFECTLY — each
     adapter satisfies the interface, and either may carry extra methods or
     reach the interface by different means. ADR-0004's consequence section is
     blunt about what that costs: "The Postgres repositories are only ever
     exercised by using the app." So a method present on one and absent on the
     other would be found by a reader of the production logs, months later. */
  const sqlite = methods(adapters.sqlite!).map(([name]) => name).sort();
  const postgres = methods(adapters.postgres!).map(([name]) => name).sort();

  assert.deepEqual(sqlite, postgres, "the two adapters expose different methods");
  assert.ok(
    sqlite.length >= 10,
    `only ${sqlite.length} methods found, which means the walk above stopped early`,
  );
});

for (const [name, store] of Object.entries(adapters)) {
  test(`EVERY METHOD ON THE ${name.toUpperCase()} ADAPTER IS WRITTEN \`async\``, () => {
    const sync: string[] = [];

    for (const [method, implementation] of methods(store!)) {
      assert.equal(typeof implementation, "function", `${method} is not a function`);
      /* `AsyncFunction` IS THE PROPERTY, not "returns a promise". An `async`
         function also cannot throw synchronously, which is what lets a caller
         put one `try` around an awaited repository call and catch everything —
         a non-async method that validates its arguments before returning a
         promise throws past that `try`, and the failure lands in whatever is
         above it rather than where it was handled. */
      if ((implementation as () => unknown).constructor.name !== "AsyncFunction") {
        sync.push(method);
      }
    }

    assert.deepEqual(
      sync,
      [],
      `written without \`async\` on the ${name} adapter:\n  ${sync.join("\n  ")}\n\n`
      + "ADR-0004 makes the surface async-only on BOTH adapters so that no caller "
      + "has to know which half it is in. On SQLite a synchronous method works "
      + "perfectly and is invisible: the value is already there, so `await` on it "
      + "returns it and nothing ever complains.",
    );
  });
}

test("and the facade on `Scope` cannot expose anything synchronous at all", async () => {
  /* THE FACADE ENFORCES THIS BY CONSTRUCTION RATHER THAN BY DISCIPLINE, which
     is worth asserting because it is the property that makes the whole
     arrangement work. `storeFor` hands back a proxy that resolves its adapter
     with a dynamic `import()` on first use, so everything reached through it
     returns a promise — there is nothing else it COULD return before the
     adapter has loaded. A repository wanting to expose a synchronous property
     is therefore not merely discouraged; it is unreachable through a `Scope`.

     `then` IS CHECKED SEPARATELY AND IS THE ONE THAT WOULD HANG. If the proxy
     answered `then` with a forwarder, `await scope.store.accounts` would see a
     thenable and await a promise-like that never settles — a test that times
     out with no error, which is the least debuggable failure available. */
  const { storeFor } = await import("@/storage");
  const store = storeFor(randomUUID());

  assert.equal((store.accounts as unknown as { then?: unknown }).then, undefined,
    "the facade answers `then`, so awaiting a repository would hang");
  assert.equal((store as unknown as { then?: unknown }).then, undefined,
    "the facade answers `then`, so awaiting the store would hang");

  // And it renders rather than throwing, which is `src/db/index.ts`'s lesson:
  // a proxy that misbehaves inside a logger replaces a legible failure with an
  // illegible one.
  assert.match(String(store), /khipu store/);
  assert.match(JSON.stringify({ store }), /khipu store/);
});

/* ---------------------------------------------------------------------------
   khipu-private#175 — A PORT TRANSACTION ON A CONNECTION THAT HAS ONLY ONE, MADE EXCLUSIVE.

   `Store.transaction` is async (ADR-0004 requires the port to be), and
   `better-sqlite3` is synchronous with ONE connection shared by every store in
   the process. `BEGIN` on that connection therefore puts EVERY later statement
   inside the transaction, whoever issued it: another request's write landing
   between two of the callback's awaits would be committed with it — or, for
   `planImport`'s dry run, which always rolls back, silently LOST. A READ would
   be as bad: it would see the dry run's uncommitted rows. `better-sqlite3`'s
   own `db.transaction()` refuses a promise-returning callback for this exact
   reason, and the first version of this adapter stepped around that guard with
   a manual `BEGIN` and a comment. A comment is what gets deleted the first
   time it is inconvenient, and no parity test can observe an interleaving, so
   the interleaving is made IMPOSSIBLE here rather than unlikely.

   THE MECHANISM IS A READERS-WRITER LOCK, APPLIED IN ONE PLACE. `gate` wraps
   the store where it is built, so no repository method carries its own check
   and a method added tomorrow is covered:

     - a port transaction takes the lock EXCLUSIVELY, and waits for in-flight
       calls to drain first, so none of THEIR later statements land inside it;
     - a call through any store OTHER than the transaction's own `tx` takes it
       SHARED, so it waits until the transaction has committed or rolled back.
       Reads included — that is what keeps a dry run invisible;
     - the `tx` store passes straight through, and is refused once its
       transaction has closed (a leaked `tx` would write outside any unit).

   THE LOCK IS FIFO, so a waiting transaction is not starved by a stream of
   calls queued behind it.

   THE SELF-DEADLOCK IS DETECTED AND THROWN, NOT HUNG. Code inside the callback
   that reaches for the OUTER store (a captured `scope.store`) would queue behind
   the very transaction it is running in, and a hung suite reads as a slow one.
   `AsyncLocalStorage` marks everything started inside the callback, so such a
   call fails at once with a message naming the fix. On Postgres the same call
   would run on another backend, outside the transaction; so this is a bug there
   too, merely a silent one.

   WHAT THIS DOES NOT COVER: code that reaches the connection around the port
   (`@/db` directly, as `scripts/storage-tools.ts` and the test fixtures do).
   `src/services/__tests__/import-graph.test.ts` keeps adapters off it; the
   lock cannot see a statement that never passes through a store.

   NESTING (khipu-private#179) is a savepoint on the open transaction and does not touch the
   lock, since its caller already holds it exclusively.
--------------------------------------------------------------------------- */
import { AsyncLocalStorage } from "node:async_hooks";
import { db } from "./client";
import type { Store } from "@/domain/store";

/** One open port transaction. Identity is all it needs. */
type Open = { readonly id: number };

/** Marks every async continuation started inside an open transaction's callback. */
const inside = new AsyncLocalStorage<Open>();

/** The transaction currently holding the connection, if any. MODULE-LEVEL because the connection is. */
let current: Open | null = null;
let opened = 0;

/* --- the lock ----------------------------------------------------------- */

type Waiter = { exclusive: boolean; grant: () => void };
const queue: Waiter[] = [];
let sharedHolders = 0;
let exclusiveHeld = false;

function drain(): void {
  while (queue.length) {
    const head = queue[0]!;
    if (head.exclusive ? sharedHolders === 0 && !exclusiveHeld : !exclusiveHeld) {
      queue.shift();
      if (head.exclusive) exclusiveHeld = true; else sharedHolders += 1;
      head.grant();
      if (head.exclusive) return;
    } else return;
  }
}

function acquire(exclusive: boolean): Promise<() => void> {
  return new Promise((resolve) => {
    queue.push({
      exclusive,
      grant: () => resolve(() => {
        if (exclusive) exclusiveHeld = false; else sharedHolders -= 1;
        drain();
      }),
    });
    drain();
  });
}

/* --- the unit of work ---------------------------------------------------- */

let savepoints = 0;

/**
 * A nested port transaction: a savepoint on the open one. khipu-private#179.
 *
 * THREE THINGS EASY TO GET WRONG, each of which is a silent loss:
 *   - `ROLLBACK TO` undoes the savepoint's work and LEAVES IT OPEN, so the
 *     `RELEASE` after it is not optional — an open savepoint swallows the
 *     enclosing unit's later writes into itself.
 *   - The NAME is unique per savepoint (a counter, not the depth), because
 *     `RELEASE name` releases the innermost savepoint of that name and every
 *     one opened after it; two units sharing a name release each other's.
 *   - A callback that ended the transaction itself leaves nothing to release,
 *     so each statement checks first.
 */
async function inSavepoint<T>(work: () => Promise<T>): Promise<T> {
  const name = `khipu_sp_${(savepoints += 1)}`;
  db.$client.exec(`SAVEPOINT ${name}`);
  try {
    const result = await work();
    if (db.$client.inTransaction) db.$client.exec(`RELEASE ${name}`);
    return result;
  } catch (error) {
    try {
      if (db.$client.inTransaction) {
        db.$client.exec(`ROLLBACK TO ${name}`);
        db.$client.exec(`RELEASE ${name}`);
      }
    } catch { /* the original error is the one worth having */ }
    throw error;
  }
}

async function topLevel<T>(run: (tx: Store) => Promise<T>, facade: (open: Open) => Store): Promise<T> {
  const release = await acquire(true);
  const open: Open = { id: (opened += 1) };
  current = open;
  try {
    db.$client.exec("BEGIN");
    try {
      const result = await inside.run(open, () => run(facade(open)));
      /* `inTransaction` IS CHECKED because the callback may have ended the
         transaction itself — a caller reaching the connection directly still
         can. `COMMIT` with nothing open is an error that would replace the
         callback's own result with a driver message. */
      if (db.$client.inTransaction) db.$client.exec("COMMIT");
      return result;
    } catch (error) {
      /* THE ROLLBACK MUST NOT REPLACE THE ERROR THAT CAUSED IT. A failing
         `ROLLBACK` is a dead connection, and reporting that instead of the
         import's own failure is how a legible error becomes an illegible one. */
      try {
        if (db.$client.inTransaction) db.$client.exec("ROLLBACK");
      } catch { /* the original error is the one worth having */ }
      throw error;
    }
  } finally {
    current = null;
    release();
  }
}

/* --- the gate ------------------------------------------------------------ */

type Repository = Record<string, unknown>;

/**
 * Wrap a built store so the lock is applied to every method, once.
 *
 * `base` is the raw repository set WITHOUT `transaction`; this adds it. Two
 * facades are made over the same `base`: the outer one, which queues, and one
 * per open transaction, which does not.
 */
export function gate(base: Omit<Store, "transaction">): Store {
  return facade(base, null);

  function facade(target: Omit<Store, "transaction">, open: Open | null): Store {
    const repositories = new Map<string, unknown>();
    const self: Store = new Proxy(target as unknown as Store, {
      get(_, key) {
        if (typeof key !== "string") return undefined;
        if (key === "transaction") return open ? nested : begin;
        const cached = repositories.get(key);
        if (cached) return cached;
        const value = (target as unknown as Repository)[key];
        if (value === null || typeof value !== "object") return value;
        const wrapped = repository(value as Repository, key, open);
        repositories.set(key, wrapped);
        return wrapped;
      },
    });

    async function begin<T>(run: (tx: Store) => Promise<T>): Promise<T> {
      refuseIfInside("transaction()");
      return topLevel(run, (o) => facade(target, o));
    }

    async function nested<T>(run: (tx: Store) => Promise<T>): Promise<T> {
      requireOpen(open!);
      return inSavepoint(() => run(self));
    }

    return self;
  }

  function refuseIfInside(what: string): void {
    const ctx = inside.getStore();
    if (ctx && ctx === current) {
      throw new Error(
        `${what} was called on the OUTER store from inside its own transaction callback. `
        + "That would wait on the transaction it is running in, and on Postgres would run "
        + "on a different connection, outside the unit. Use the `tx` the callback was handed.",
      );
    }
  }

  function requireOpen(open: Open): void {
    if (current !== open) {
      throw new Error(
        "A `tx` store was used after its transaction closed. It would write outside any unit of work.",
      );
    }
  }

  function repository(repo: Repository, name: string, open: Open | null): unknown {
    return new Proxy(repo, {
      get(_, method) {
        const value = repo[method as string];
        if (typeof method !== "string" || typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          if (open) {
            requireOpen(open);
            return Reflect.apply(value, repo, args);
          }
          refuseIfInside(`${name}.${method}()`);
          const release = await acquire(false);
          try {
            return await Reflect.apply(value, repo, args);
          } finally {
            release();
          }
        };
      },
    });
  }
}

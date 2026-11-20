/**
 * Which user is a script acting for.
 *
 * Scripts have no session, so they must be told — and being told must be the
 * easy path, not the ceremonial one. `--user <id|email>` selects explicitly;
 * with a single-user database the argument may be omitted, because that is the
 * self-hosted case and it is unambiguous.
 *
 * WITH TWO OR MORE USERS AND NO `--user`, THIS THROWS. Defaulting to "the
 * first row" would mean a nightly sync quietly operating on somebody else's
 * portfolio, which is the failure this whole migration exists to prevent.
 */
import { globalScope, systemScopeFor, type Scope } from "@/lib/scope";
import { systemContext, type Ctx } from "@/services/operation";

/* scope-audit: reaches the client directly because this is the CLI twin of
   `src/lib/auth/current.ts` — it asks "which user" to work out who a script is
   acting for, which is the question that PRODUCES a scope. Same reason, same
   shape: the repositories that need no identity, and deliberately no identity.

   khipu-private#149 MOVED WHAT IS BEHIND THIS, NOT THE EXEMPTION ITSELF. Until then `db`
   here was the SQLite query builder, which is what `scope-audit.test.ts` names
   this file as proof an exempted call site still works — the marker stays
   because the reason it was written for (no identity exists yet to build a
   `Scope` from) has not changed, only the port behind it has. */
const { shared } = globalScope();

/**
 * The Context a script calls Operations with: the scope it resolved, and the
 * SYSTEM Actor, so what a script writes audits as SYSTEM (khipu-private#258, ADR-0009). A
 * script never calls `scope.store` or a `lib/` function that writes; it calls an
 * Operation with this. `scripts/storage-tools.ts` lists the few that touch
 * storage by design and says why.
 */
export const systemCtx = (scope: Scope): Ctx => systemContext(scope);

/**
 * Make the FIRST user of a database (`npm run seed -- --create-user <email>`).
 * Lives here and not behind an Operation because a database with no user has
 * nobody to be the Actor for, nor an owner for the audit row an Operation writes.
 */
export async function createUser(email: string): Promise<{ id: string; created: boolean }> {
  const existing = await shared.identities.named(email);
  if (existing) return { id: existing.id, created: false };
  const made = await shared.identities.create({ email });
  return { id: made.id, created: true };
}

/**
 * How many users the database holds. `npm run seed:demo` loads only into an
 * EMPTY database, and asking here keeps that check beside the other identity
 * questions rather than in a script that would otherwise need the store.
 */
export async function countUsers(): Promise<number> {
  return (await shared.identities.all()).length;
}

/** Strip `--user <x>` (or `--user=x`) out of argv and return the rest. */
export function takeUserArg(argv: string[]): { user: string | null; rest: string[] } {
  const rest: string[] = [];
  let user: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--user") { user = argv[++i] ?? null; continue; }
    if (a.startsWith("--user=")) { user = a.slice(7); continue; }
    rest.push(a);
  }
  return { user, rest };
}

/**
 * Resolve a scope, or exit with an explanation. Never guesses between users.
 *
 * ASYNC SINCE khipu-private#149, AND EVERY CALLER NOW AWAITS IT. The port's repositories are
 * async on both adapters — `better-sqlite3` is synchronous underneath, but the
 * surface is not, for the reason `src/storage/sqlite/index.ts` states — so a
 * read that used to be a synchronous `.get()` on `scope.db` is now a promise,
 * and there is no way to resolve a user's identity without awaiting one.
 */
export async function scriptScope(
  argv = process.argv.slice(2),
): Promise<{ scope: Scope; rest: string[] }> {
  const { user, rest } = takeUserArg(argv);

  if (user) {
    const row = await shared.identities.named(user);
    if (!row) {
      console.error(`No such user: ${user}`);
      process.exit(1);
    }
    return { scope: systemScopeFor(row.id), rest };
  }

  const all = await shared.identities.all();
  if (all.length === 1) return { scope: systemScopeFor(all[0]!.id), rest };
  if (all.length === 0) {
    console.error("No users exist. Create one first: npm run seed -- --create-user <email>");
    process.exit(1);
  }
  console.error(
    `${all.length} users exist — say which one with --user <id|email>:\n` +
    all.map((u) => `  ${u.id}  ${u.email ?? "(no email)"}`).join("\n"),
  );
  process.exit(1);
}

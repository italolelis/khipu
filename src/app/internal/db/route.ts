import { getDatabaseStatus } from "@/services/system";

/* ---------------------------------------------------------------------------
   Which adapter is running, and which migration it has applied.

   THE POINT OF THIS ENDPOINT IS THAT THE NUMBER COMES FROM THE DATABASE. A
   deploy whose migration job did not run produces an app that serves every
   page and computes every figure against last release's schema, and nothing on
   screen says so. `schema_migrations` is the only artifact that knows, and
   until now nothing read it at runtime. khipu-private#150 built `/ready` on this read — a
   503 naming both versions, rather than the refusal-to-start that issue first
   specified, because a crash-looping container reports only that it is
   crash-looping.

   THIS ENDPOINT STAYS BECAUSE IT IS THE UNCONDITIONAL REPORT, which is a
   different job from a verdict: it answers with the version whether or not it
   matches anything, so it is what you read when `/ready` is refusing and you
   want the raw number rather than its opinion. `src/lib/health.ts` holds the
   comparison.

   IT NAMES NO HOST, NO DATABASE AND NO USER, and that is what makes it safe to
   leave without a session check of its own. An adapter name, a small integer
   and a boolean are not worth gating; a hostname would be, so it is not here.
   `describeDatabaseConfig` and `describePostgresTarget` are for logs and
   errors, not for a response body.

   AND IT IS NOT ACTUALLY UNGATED. `src/proxy.ts` matches every path but
   `/auth/*` and redirects a session-less request to sign in whenever a sign-in
   provider is configured (Auth0 or OIDC), so this is already behind the same coarse gate as every other
   route. What it deliberately does NOT do is call `currentScope()` — not
   because that would fail, but because it would answer a question this
   endpoint is not asking. `currentScope()` reads the users table to resolve a
   scope, and a status endpoint whose whole job is to report on the database
   should not need the database to be queryable first: under
   `DATABASE_ADAPTER=postgres` there is no query implementation until khipu-private#142, and
   more generally an endpoint that says "the schema is behind" is least useful
   exactly when reads are failing. The session cookie is stateless and
   `getSession` would have worked; it is the scope lookup behind it that is the
   wrong dependency for this one route.
--------------------------------------------------------------------------- */

/** Never cached: the applied version is a fact about right now. */
export const dynamic = "force-dynamic";

export async function GET() {
  const status = await getDatabaseStatus();
  return Response.json({
    adapter: status.adapter,
    /* `null` rather than an absent key or a 0. A database nothing has migrated
       is a real state with a real cause — the job was skipped, or this is a
       fresh volume — and golang-migrate writes NO ROW for it rather than
       version zero, so reporting 0 would invent a version that no migration in
       the chain has. */
    schemaVersion: status.schemaVersion,
    /* A migration that started and did not finish. Worth its own field: the
       version alone reads as "fully applied" while the schema is whatever that
       file got half way through doing. */
    dirty: status.dirty,
  }, { headers: { "cache-control": "no-store" } });
}

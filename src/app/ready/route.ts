import { getReadiness } from "@/services/system";

/* ---------------------------------------------------------------------------
   Should this container be sent traffic?

   THE QUESTION IT REALLY ANSWERS IS "DID THE MIGRATION JOB RUN". ADR-0004 puts
   migrations in a one-shot Swarm job and keeps them out of the app, which
   leaves one failure that is otherwise completely silent: a deploy where the
   job was skipped, failed or was never added serves every page and computes
   every figure against the previous release's schema. `schema_migrations` is
   the only artifact that knows, and `src/app/internal/db/route.ts` has read it
   since khipu-private#142 — what was missing was anything that ACTS on the answer.

   503 AND A SENTENCE, RATHER THAN A PROCESS THAT EXITS. khipu-private#150 specifies a
   refusal to start. A process that exits on a bad schema crash-loops, and a
   crash-looping container tells an operator only that it is crash-looping —
   the reason is in a log that has already scrolled. This keeps the loud
   failure and makes the diagnosis outlive it: Swarm holds an unhealthy task
   out of the routing mesh either way, and `curl -s localhost/ready` names both
   version numbers and which way round they are. `src/lib/health.ts` is the
   long version of that argument.

   IT REPORTS THE NUMBERS ON SUCCESS TOO. A probe that says only "ready" makes
   an operator open a second window to find out ready AGAINST WHAT, which is
   the first question after any deploy.

   WHY THIS IS SAFE WITHOUT A SESSION CHECK, in the same terms
   `src/app/internal/db/route.ts` uses: two small integers, a boolean and a sentence
   about migration files. No host, no database name, no user. It is exempted
   from the login redirect in `src/proxy.ts` BY NECESSITY rather than by
   preference — a probe that 307s to `/auth/login` reports the health of Auth0,
   and a probe that follows the redirect gets a cheerful 200 from a login page
   rendered by an app whose database is gone.
--------------------------------------------------------------------------- */

/** Never cached: readiness is a fact about right now, and it changes. */
export const dynamic = "force-dynamic";

export async function GET() {
  const readiness = await getReadiness();

  return Response.json(
    {
      status: readiness.ready ? "ready" : "not-ready",
      /* Both halves of the comparison, always, so the body is legible without
         knowing which release this image is. */
      schemaVersion: readiness.applied,
      expectedSchemaVersion: readiness.expected,
      /* Absent when ready rather than an empty string: a key whose value is ""
         reads as a reason that failed to render. */
      ...(readiness.ready ? {} : { reason: readiness.reason }),
    },
    {
      /* 503, NOT 500. The container is working exactly as designed and saying
         so; the environment around it is wrong. A 500 would say this endpoint
         broke, which is the one reading that sends an operator to the wrong
         place. */
      status: readiness.ready ? 200 : 503,
      headers: { "cache-control": "no-store" },
    },
  );
}

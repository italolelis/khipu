/**
 * Readiness: whether this container should be sent traffic.
 *
 * LIVENESS IS NOT HERE, AND THE ABSENCE IS THE DESIGN. `/live` performs no work
 * and imports nothing — not even this module — which `health.test.ts` asserts by
 * reading its source.
 *
 * TWO QUESTIONS, AND CONFLATING THEM IS THE CLASSIC MISTAKE. Liveness asks
 * "is this process wedged, should it be killed"; readiness asks "should this
 * container be sent traffic". A liveness probe that touches the database turns
 * a database outage into an endless restart loop — which fixes nothing, because
 * the database is the thing that is down, and costs something, because
 * `src/lib/jobs.ts` runs syncs as promises in a long-lived process and a
 * restart drops whatever was in flight. So `/live` answers from the process
 * alone and this module is only about readiness.
 *
 * WHY READINESS IS WHERE THE SCHEMA CHECK LANDED, rather than a refusal to
 * start. khipu-private#150 as written says the app "refuses to start" when
 * `schema_migrations` is behind the chain the image ships with. A process that
 * exits on a bad schema crash-loops, and a crash-looping container tells an
 * operator only that it is crash-looping — the reason scrolls past in a log
 * nobody has tailed yet. A container that starts, serves `/ready` with a 503
 * and says both version numbers in the body is legible from `docker service
 * ls` and from a probe, and Swarm holds it out of the routing mesh either way.
 * The loud failure is kept; what changes is that the diagnosis survives it.
 *
 * THE PURE FUNCTION IS SEPARATE FROM THE IO ON PURPOSE. Every case below is a
 * case an operator can hit in production and none of them can be reproduced
 * by pointing a test at a real database — an image one version behind its
 * schema is not a state `npm run test:unit` can construct. So the decision is
 * a total function over four inputs, and the route does nothing but fetch them.
 */

/**
 * The highest migration this BUILD ships, or `null` if it was never stamped.
 *
 * `next.config.ts` inlines `KHIPU_SCHEMA_VERSION` at build time from
 * `migrations/postgres`, and that file argues why the expected half of the
 * comparison is a property of the artifact rather than a directory read at
 * runtime.
 *
 * NULL RATHER THAN ZERO WHEN IT IS MISSING, and the difference is a wrong
 * diagnosis. Zero is a number `assessReadiness` can compare, and every real
 * database is ahead of it — so a build that lost its stamp would report a
 * perfectly current database as "rolled back, roll forward", which is both
 * false and actionable in the wrong direction. `null` routes to the one
 * refusal that names the build itself.
 */
export function expectedSchemaVersion(): number | null {
  const raw = process.env.KHIPU_SCHEMA_VERSION;
  if (raw === undefined || raw.trim() === "") return null;
  const version = Number(raw);
  return Number.isInteger(version) ? version : null;
}

/** What the database said, or why it could not be asked. */
export type ReadinessInput = {
  /**
   * The highest migration the IMAGE ships, stamped in at build time.
   *
   * `null` when the build did not stamp it, which is a refusal and not a pass
   * — see `assessReadiness`.
   */
  expected: number | null;
  /** The row in `schema_migrations`, or `undefined` when there is no row. */
  applied?: { version: number; dirty: boolean };
  /**
   * Set instead of `applied` when the database could not be reached at all.
   *
   * A BOOLEAN AND NOT THE DRIVER'S MESSAGE, deliberately. See the reason this
   * produces below, and `health.test.ts` § "AND IT CARRIES NO HOST".
   */
  unreachable?: true;
};

export type Readiness = {
  ready: boolean;
  /** The applied version, or `null` when there is no row or no answer. */
  applied: number | null;
  /** The version the image ships, or `null` when the build did not stamp it. */
  expected: number | null;
  /** Empty when ready. Otherwise names the condition AND both numbers. */
  reason: string;
};

/**
 * Should this container be sent traffic?
 *
 * NOT READY IS THE ANSWER WHENEVER THE TWO VERSIONS DISAGREE, in either
 * direction, and the two directions get different sentences because they have
 * different fixes: behind means run the migration job, ahead means the app was
 * rolled back without reversing the schema and wants rolling forward.
 */
export function assessReadiness(input: ReadinessInput): Readiness {
  const { expected } = input;

  /* FIRST, BECAUSE IT IS THE ONE CASE WITH NOTHING TO COMPARE. A readiness
     probe that cannot fail is indistinguishable from one that is passing, so an
     unstamped build is a refusal rather than a shrug. */
  if (expected === null) {
    return {
      ready: false,
      applied: input.applied?.version ?? null,
      expected: null,
      reason:
        "this build did not stamp the schema version it expects, so there is nothing "
        + "to compare the database against. KHIPU_SCHEMA_VERSION is set by "
        + "next.config.ts at build time from migrations/postgres; a build that lost it "
        + "cannot tell a current database from one the migration job never touched.",
    };
  }

  if (input.unreachable) {
    return {
      ready: false,
      applied: null,
      expected,
      /* NOT DIAGNOSED AS A SKIPPED JOB. There is no applied version here, and
         guessing which of the two problems it is sends the operator to the
         wrong place.

         AND NOT CARRYING THE DRIVER'S MESSAGE, which is the bug this sentence
         replaced. `pg.ts` builds a good error — "postgres at host:port/name as
         user could not be reached: ECONNREFUSED" — and putting it here
         published the topology from a route `src/proxy.ts` exempts from the
         login redirect. `checkReadiness` logs it instead. */
      reason:
        "the database could not be reached, so the applied schema version is unknown. "
        + `This image expects version ${expected}. The connection error is in the `
        + "server log; it is kept out of this response because nothing gates it.",
    };
  }

  const { applied } = input;

  if (applied === undefined) {
    return {
      ready: false,
      applied: null,
      expected,
      /* "NO ROW", NEVER "VERSION 0". golang-migrate writes nothing for its nil
         version and this chain starts at 1, so a 0 here would name a migration
         that does not exist. A fresh volume and a skipped job are the same
         observation, and the sentence covers both rather than picking one. */
      reason:
        `schema_migrations holds no row, so nothing has ever been migrated here. This `
        + `image expects version ${expected}. Either this is a fresh database or the `
        + `migration job did not run; run it before sending traffic.`,
    };
  }

  if (applied.dirty) {
    return {
      ready: false,
      applied: applied.version,
      expected,
      /* CHECKED BEFORE THE COMPARISON, because a dirty database at the right
         version is the case that would otherwise read as ready. The version
         says "applied"; the flag says that migration started and did not
         finish, so the schema is whatever the file got half way through. */
      reason:
        `the database is dirty at version ${applied.version}: that migration started `
        + `and did not finish, so what the schema currently is nobody can say. This `
        + `image expects version ${expected}. Restore the backup, or reverse that `
        + `version by hand and clear the flag.`,
    };
  }

  if (applied.version < expected) {
    return {
      ready: false,
      applied: applied.version,
      expected,
      reason:
        `the database is at schema version ${applied.version} and this image expects `
        + `${expected}, so the migration job has not run for this release. Serving now `
        + `would compute every figure against the previous schema.`,
    };
  }

  if (applied.version > expected) {
    return {
      ready: false,
      applied: applied.version,
      expected,
      reason:
        `the database is at schema version ${applied.version}, which is AHEAD of the `
        + `${expected} this image ships: the app was rolled back without reversing the `
        + `schema. Roll forward to an image that expects ${applied.version}, or reverse `
        + `the schema deliberately \u2014 this code does not know about anything those `
        + `migrations changed.`,
    };
  }

  return { ready: true, applied: applied.version, expected, reason: "" };
}

/**
 * Ask the database, and decide.
 *
 * THE IMPORT IS DYNAMIC FOR THE REASON `@/db` ALWAYS IS. That module resolves
 * the configuration and builds a pool at evaluation, and this one is imported
 * by a unit test whose whole subject is the pure decision above — a static
 * edge would open a connection, or a SQLite file, to run seven assertions
 * about integers. `src/db/index.ts` and `src/storage/index.ts` both make this
 * move and argue it at length.
 *
 * EVERY FAILURE BECOMES `unreachable` RATHER THAN A 500. A probe that throws
 * is a probe whose body says nothing, and an orchestrator cannot tell "the
 * database is down" from "this endpoint is broken" out of a stack trace. The
 * one thing that must not happen is a readiness check that reports ready
 * because it could not finish asking.
 */
export async function checkReadiness(): Promise<Readiness> {
  const expected = expectedSchemaVersion();
  try {
    const { schemaVersion } = await import("@/db");
    return assessReadiness({ expected, applied: await schemaVersion() });
  } catch (err) {
    /* THE DETAIL GOES TO THE LOG AND NOT TO THE RESPONSE. It names the host,
       port, database and user, which is exactly what makes it useful to an
       operator reading `docker service logs` and exactly what must not appear
       in the body of an unauthenticated probe. */
    console.error("[ready] the database could not be reached:", err);
    return assessReadiness({ expected, unreachable: true });
  }
}

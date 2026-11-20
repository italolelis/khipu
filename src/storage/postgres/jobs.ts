/**
 * The job repository on Postgres. khipu-private#147 (jobs lane).
 *
 * A FILE OF ITS OWN FOR THE REASON `../sqlite/jobs.ts` GIVES: `./index.ts` is
 * the adapter's front door and this repository belongs to no batch that edits
 * it. `../../domain/jobs.ts` argues why it is plain CRUD rather than a
 * reporting-port pair: `jobs` joins nothing.
 *
 * THE RUNNER IS PASSED IN, exactly as `./sources.ts` takes one and for the
 * same reason: `./index.ts` owns `onClient`, which binds Drizzle to the one
 * checked-out client a call — or an open `Store.transaction` — is using, and
 * which carries the test-run refusal `src/db/pg.ts` guards with. A module
 * holding its own pool would skip both.
 *
 * `rowCount`, NOT `changes`. Node-postgres reports how many rows an `UPDATE`
 * touched on the `QueryResult` itself — no `RETURNING` needed, and no `bigint`
 * to cast, because a row count is never summed or compared as data the way
 * `count(*)` is. `sweepStale` below is the one place this adapter's answer to
 * "how many rows did that touch" differs in SHAPE from SQLite's `changes`,
 * and only in shape: both are a plain JavaScript number.
 */
import { and, desc, eq, inArray, isNotNull, isNull, lt, lte } from "drizzle-orm";
import type { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import * as schema from "@/db/schema.pg";
import type { JobBeat, JobResult, JobWrites, NewJob, StoredJob, UserId } from "@/domain/store";

/** Drizzle bound to one checked-out client. Same shape `./sources.ts` takes. */
type Tx = ReturnType<typeof drizzle<typeof schema, PoolClient>>;

/** How this file reaches the database: `./index.ts`'s `onClient`, or a transaction's. */
type Runner = <T>(run: (tx: Tx) => Promise<T>) => Promise<T>;

/** Build the job repository for one user, on this adapter. */
export function jobRepository(userId: UserId, onClient: Runner): JobWrites {
  return {
    async sweepStale(cutoff: number, message: string): Promise<number> {
      return onClient(async (tx) => {
        const result = await tx.update(schema.jobs)
          .set({ status: "interrupted", message, finishedAt: Math.floor(Date.now() / 1000) })
          .where(and(
            eq(schema.jobs.userId, userId),
            eq(schema.jobs.status, "running"),
            lt(schema.jobs.beatAt, cutoff),
          ));
        /* `rowCount` IS `number | null` ON THE DRIVER'S OWN TYPE, though it is
           null only for a statement kind that never applies here — an
           `UPDATE` always reports a count, zero included. The `?? 0` is
           therefore a type conversion and not a fallback that could ever
           actually fire, matching the SQLite half's `changes ?? 0`. */
        return result.rowCount ?? 0;
      });
    },

    async findRunning(kind: string, target: string | null): Promise<StoredJob | undefined> {
      return onClient(async (tx) => {
        const [row] = await tx.select().from(schema.jobs).where(and(
          eq(schema.jobs.userId, userId),
          eq(schema.jobs.kind, kind),
          eq(schema.jobs.status, "running"),
          target === null ? isNull(schema.jobs.target) : eq(schema.jobs.target, target),
        )).limit(1);
        /* `status` IS `text` ON BOTH SCHEMAS, NOT A NARROWED UNION — the column
           holds whatever this repository itself writes, which is always one of
           `JobStatus`'s four values, so the assertion states a guarantee the
           table's own writers keep rather than converting anything. The SQLite
           half carries the same cast for the same reason. */
        return row as StoredJob | undefined;
      });
    },

    async create(job: NewJob, startedAt: number): Promise<StoredJob> {
      return onClient(async (tx) => {
        const [row] = await tx.insert(schema.jobs).values({
          userId, kind: job.kind, target: job.target, status: "running", phase: job.phase,
          startedAt, beatAt: startedAt,
        }).returning();
        /* ALWAYS EXACTLY ONE ROW: an insert with no conflict target either
           inserts or throws, the same guarantee `../postgres/sources.ts`'s
           `imports.record` asserts. */
        return row! as StoredJob;
      });
    },

    async listActive(): Promise<StoredJob[]> {
      return onClient(async (tx) => tx.select().from(schema.jobs)
        .where(and(eq(schema.jobs.userId, userId), eq(schema.jobs.status, "running")))
        .orderBy(desc(schema.jobs.startedAt))) as Promise<StoredJob[]>;
    },

    async listRecent(limit: number): Promise<StoredJob[]> {
      return onClient(async (tx) => tx.select().from(schema.jobs)
        .where(eq(schema.jobs.userId, userId))
        .orderBy(desc(schema.jobs.startedAt)).limit(limit)) as Promise<StoredJob[]>;
    },

    async beat(id: number, patch: JobBeat, beatAt: number): Promise<void> {
      await onClient(async (tx) => {
        await tx.update(schema.jobs).set({ ...patch, beatAt })
          .where(and(eq(schema.jobs.id, id), eq(schema.jobs.userId, userId)));
      });
    },

    async finish(
      id: number, status: "done" | "failed", message: string, at: number, result?: JobResult,
    ): Promise<void> {
      await onClient(async (tx) => {
        await tx.update(schema.jobs)
          .set({
            status, message, phase: null, beatAt: at, finishedAt: at,
            result: result?.payload ?? null, resultExpiresAt: result?.expiresAt ?? null,
          })
          .where(and(eq(schema.jobs.id, id), eq(schema.jobs.userId, userId)));
      });
    },

    async find(id: number): Promise<StoredJob | undefined> {
      return onClient(async (tx) => {
        const [row] = await tx.select().from(schema.jobs)
          .where(and(eq(schema.jobs.id, id), eq(schema.jobs.userId, userId))).limit(1);
        return row as StoredJob | undefined;
      });
    },

    async expireResults(now: number): Promise<number> {
      return onClient(async (tx) => {
        const res = await tx.update(schema.jobs).set({ result: null, resultExpiresAt: null })
          .where(and(
            eq(schema.jobs.userId, userId),
            isNotNull(schema.jobs.resultExpiresAt),
            lte(schema.jobs.resultExpiresAt, now),
          ));
        return res.rowCount ?? 0;
      });
    },

    async forget(ids?: number[]): Promise<void> {
      const done = inArray(schema.jobs.status, ["done", "failed", "interrupted"]);
      await onClient(async (tx) => {
        await tx.delete(schema.jobs).where(
          ids?.length
            ? and(eq(schema.jobs.userId, userId), inArray(schema.jobs.id, ids))
            : and(eq(schema.jobs.userId, userId), done),
        );
      });
    },
  };
}

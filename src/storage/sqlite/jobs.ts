/**
 * The job repository on SQLite. khipu-private#147 (jobs lane).
 *
 * A FILE OF ITS OWN RATHER THAN A BLOCK IN `./index.ts`, for the reason
 * `./sources.ts` states: that file is the adapter's front door and every batch
 * that migrates a caller edits it, so a repository that belongs to no other
 * batch is better kept where a merge never has to arbitrate it.
 *
 * ALL CRUD, NO REPORTING PORT. `../../domain/jobs.ts` argues why: `jobs` joins
 * nothing, so there is no `bigint`, no `HAVING` alias and no derived column for
 * `.sql` files to earn their keep over. `better-sqlite3` reports `changes`
 * whether an `UPDATE` matched zero rows or ten, which is exactly what
 * `sweepStale` wants back — a real count of rows touched — so the query
 * builder's own return value is the answer, not a mapped one.
 */
/* scope-audit: reaches the client directly because this is part of the SQLite
   adapter — the module whose job is to be the connection this dialect answers
   from. `./index.ts` says why the adapter reuses the connection `@/db` already
   owns rather than opening a second one. */
import { db } from "./client";
import { and, desc, eq, inArray, isNotNull, isNull, lt, lte } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { JobBeat, JobResult, JobWrites, NewJob, StoredJob, UserId } from "@/domain/store";

/** Build the job repository for one user, on this adapter. */
export function jobRepository(userId: UserId): JobWrites {
  return {
    async sweepStale(cutoff: number, message: string): Promise<number> {
      const res = db.update(schema.jobs)
        .set({ status: "interrupted", message, finishedAt: Math.floor(Date.now() / 1000) })
        .where(and(
          eq(schema.jobs.userId, userId),
          eq(schema.jobs.status, "running"),
          lt(schema.jobs.beatAt, cutoff),
        )).run();
      /* `changes` IS THE ANSWER ON THIS DRIVER, WHETHER THE UPDATE MATCHED
         ZERO ROWS OR TEN — unlike an upsert, there is no "inserted vs updated"
         ambiguity here for AGENTS.md's trap to apply to: every row this
         statement touches was already `running` and becomes `interrupted`,
         which is the one thing the caller wants counted. */
      return res.changes ?? 0;
    },

    async findRunning(kind: string, target: string | null): Promise<StoredJob | undefined> {
      return db.select().from(schema.jobs).where(and(
        eq(schema.jobs.userId, userId),
        eq(schema.jobs.kind, kind),
        eq(schema.jobs.status, "running"),
        target === null ? isNull(schema.jobs.target) : eq(schema.jobs.target, target),
      )).get() as StoredJob | undefined;
    },

    async create(job: NewJob, startedAt: number): Promise<StoredJob> {
      return db.insert(schema.jobs).values({
        userId, kind: job.kind, target: job.target, status: "running", phase: job.phase,
        startedAt, beatAt: startedAt,
      }).returning().get() as StoredJob;
    },

    async listActive(): Promise<StoredJob[]> {
      return db.select().from(schema.jobs)
        .where(and(eq(schema.jobs.userId, userId), eq(schema.jobs.status, "running")))
        .orderBy(desc(schema.jobs.startedAt)).all() as StoredJob[];
    },

    async listRecent(limit: number): Promise<StoredJob[]> {
      return db.select().from(schema.jobs)
        .where(eq(schema.jobs.userId, userId))
        .orderBy(desc(schema.jobs.startedAt)).limit(limit).all() as StoredJob[];
    },

    async beat(id: number, patch: JobBeat, beatAt: number): Promise<void> {
      db.update(schema.jobs).set({ ...patch, beatAt })
        .where(and(eq(schema.jobs.id, id), eq(schema.jobs.userId, userId))).run();
    },

    async finish(
      id: number, status: "done" | "failed", message: string, at: number, result?: JobResult,
    ): Promise<void> {
      db.update(schema.jobs)
        .set({
          status, message, phase: null, beatAt: at, finishedAt: at,
          result: result?.payload ?? null, resultExpiresAt: result?.expiresAt ?? null,
        })
        .where(and(eq(schema.jobs.id, id), eq(schema.jobs.userId, userId))).run();
    },

    async find(id: number): Promise<StoredJob | undefined> {
      return db.select().from(schema.jobs)
        .where(and(eq(schema.jobs.id, id), eq(schema.jobs.userId, userId))).get() as StoredJob | undefined;
    },

    async expireResults(now: number): Promise<number> {
      const res = db.update(schema.jobs).set({ result: null, resultExpiresAt: null })
        .where(and(
          eq(schema.jobs.userId, userId),
          isNotNull(schema.jobs.resultExpiresAt),
          lte(schema.jobs.resultExpiresAt, now),
        )).run();
      return res.changes ?? 0;
    },

    async forget(ids?: number[]): Promise<void> {
      const done = inArray(schema.jobs.status, ["done", "failed", "interrupted"]);
      db.delete(schema.jobs).where(
        ids?.length
          ? and(eq(schema.jobs.userId, userId), inArray(schema.jobs.id, ids))
          : and(eq(schema.jobs.userId, userId), done),
      ).run();
    },
  };
}

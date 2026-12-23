/* ---------------------------------------------------------------------------
   WRAPPED, AS A SERVICE (#152, ADR-0042). Two Operations: read a wrapped year,
   and wrap one. Every caller (the story's page, its server action, the API, the
   MCP tools over the API) reaches Wrapped only through these.

   A YEAR BEFORE ITS WRAPPED CUTOFF DOES NOT EXIST. Both Operations answer it with
   `WrappedNotOpen`, a not-found, so the page 404s and the API answers 404 the same
   way it would for a year that never was: Wrapped is a surprise (proposal § 2).
   "Not wrapped yet" is a different not-found and "already wrapped" a conflict, each
   its own type, so an agent can tell a reader what to do (user story 71).

   WRAPPING IS A JOB (`defineJobOperation`), answered 202, because #153 puts the last
   sync and a price refresh in front of the facts, and those are minutes, not a
   request. The job's `precheck` refuses a year not open or already wrapped BEFORE a
   job is claimed, so a refused Wrap leaves nothing in the jobs feed. The work
   computes the facts and inserts the row; the insert is the real guard, decided by
   the unique index in one statement, so two Wraps racing cannot both land.

   THE SNAPSHOT IS NEVER WRITTEN AGAIN (ADR-0042). There is no Operation that
   updates or deletes one, and the store has no method that could.
--------------------------------------------------------------------------- */
import { nowSeconds, today } from "@/lib/clock";
import type { Scope } from "@/lib/scope";
import { isWrappable, wrappedCutoff } from "@/lib/wrapped/cutoff";
import { designVersionFor } from "@/lib/wrapped/designs";
import { computeFacts, FACTS_VERSION, readFacts, type WrappedFacts } from "@/lib/wrapped/facts";
/* --- #158 --- */
import { benchmarksFor, readBenchmarks, type WrappedBenchmarks } from "@/lib/wrapped/benchmarks";
/* --- end #158 --- */
import { defineJobOperation } from "./jobs";
import { defineOperation, OperationNotFound, OperationRefused, type Ctx } from "./operation";

/** The job kind a Wrap runs as; its row is read with `khipu.wrapped.read` (`JOB_KIND_ACCESS`). */
export const WRAP_JOB_KIND = "wrap";

/** The year has not reached its Wrapped cutoff, or has no story at all (before 2026). */
export class WrappedNotOpen extends OperationNotFound {
  constructor(year: number) { super(`There is no Wrapped ${year} yet.`); }
}

/** The year is open and this reader has not wrapped it. */
export class NotWrapped extends OperationNotFound {
  constructor(year: number) { super(`You have not wrapped ${year} yet.`); }
}

/** The year is wrapped already, and a wrapped year is never wrapped again (ADR-0042). */
export class AlreadyWrapped extends OperationRefused {
  constructor(year: number) { super(`You wrapped ${year} already. A wrapped year stays as it was.`); }
}

export type WrappedSnapshot = {
  year: number;
  /** The Wrapped cutoff in force when it was wrapped, `MM-DD`. Stored, never shown in the story. */
  cutoff: string;
  /** Unix seconds: when the reader pressed Wrap. */
  wrappedAt: number;
  factsVersion: number;
  designVersion: string;
  facts: WrappedFacts;
  /** The Sources whose last sync failed, by name, for the intro caveat. Empty until #153. */
  syncFailures: string[];
  /* --- #158 --- */
  /** The population figures from the reader's pack, frozen with the year: `{}` when the pack has none. */
  benchmarks: WrappedBenchmarks;
  /* --- end #158 --- */
};

function assertOpen(year: number): void {
  if (!isWrappable(year, today(), wrappedCutoff())) throw new WrappedNotOpen(year);
}

/** The reader's wrapped year, frozen. Not open, or not wrapped, is a not-found of its own kind. */
export const getWrapped = defineOperation({
  name: "getWrapped",
  permission: "khipu.wrapped.read",
  kind: "read",
  run: async (ctx: Ctx, input: { year: number }): Promise<WrappedSnapshot> => {
    assertOpen(input.year);
    const row = await ctx.scope.store.wrapped.snapshot(input.year);
    if (!row) throw new NotWrapped(input.year);
    return {
      year: row.year, cutoff: row.cutoff, wrappedAt: row.generatedAt, factsVersion: row.factsVersion,
      designVersion: row.designVersion, facts: readFacts(row.factsVersion, row.facts),
      syncFailures: Array.isArray(row.syncFailures) ? (row.syncFailures as string[]) : [],
      /* --- #158 --- */
      benchmarks: readBenchmarks(row.benchmarks),
      /* --- end #158 --- */
    };
  },
});

/** Compute the year's facts and store them, once. The work a Wrap job runs. */
async function wrap(scope: Scope, year: number): Promise<{ message: string; result: { year: number } }> {
  const cutoff = wrappedCutoff();
  const { facts, inputsHash } = await computeFacts(scope, year, cutoff);
  /* --- #158 --- */
  const benchmarks = await benchmarksFor(scope, year);
  /* --- end #158 --- */
  const stored = await scope.store.wrapped.insert({
    year, cutoff: cutoff.text, generatedAt: nowSeconds(), factsVersion: FACTS_VERSION,
    designVersion: designVersionFor(year), benchmarks, inputsHash, facts, syncFailures: [],
  });
  /* A second Wrap that passed the precheck while the first was computing. */
  if (!stored) throw new AlreadyWrapped(year);
  return { message: `Your ${year} is wrapped.`, result: { year } };
}

/** Wrap a year: a job that computes the facts and stores the snapshot. 202 with the job. */
export const wrapYear = defineJobOperation<{ year: number }>({
  name: "wrapYear",
  permission: "khipu.wrapped.write",
  jobKind: WRAP_JOB_KIND,
  jobTarget: (input) => String(input.year),
  phase: (input) => `Wrapping ${input.year}…`,
  precheck: async (scope, input) => {
    assertOpen(input.year);
    if (await scope.store.wrapped.snapshot(input.year)) throw new AlreadyWrapped(input.year);
  },
  work: (scope, _beat, input) => wrap(scope, input.year),
});

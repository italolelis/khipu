/* ---------------------------------------------------------------------------
   THE APP'S OWN HEALTH, AS A SERVICE (khipu-private#258). `GET /internal/db` and `GET /ready`
   are probes: they answer for the PROCESS, not for a reader, and they must work
   when the database is the thing that is wrong.

   SO THESE ARE NOT OPERATIONS, AND TAKE NO CONTEXT. An Operation carries a
   `Scope`, and resolving one reads the users table: a status endpoint whose job
   is to report on the database should not need the database to be queryable
   first (src/app/internal/db/route.ts argues it at length). They are the
   GLOBAL half of the Service layer: no user, no audit row, no Permission,
   because there is no data of a reader's in the answer. What they return names
   no host, database or user; that is what makes an adapter able to leave them
   without a session check of its own.
--------------------------------------------------------------------------- */
import { adapter, schemaVersion } from "@/db";
import { checkReadiness, type Readiness } from "@/lib/health";

export type DatabaseStatus = {
  adapter: string;
  /** `null` for a database nothing has migrated: golang-migrate writes NO ROW rather than version 0. */
  schemaVersion: number | null;
  /** A migration that started and did not finish. */
  dirty: boolean;
};

/** Which adapter is running and which migration it has applied, unconditionally. */
export async function getDatabaseStatus(): Promise<DatabaseStatus> {
  const at = await schemaVersion();
  return { adapter, schemaVersion: at?.version ?? null, dirty: at?.dirty ?? false };
}

/** The verdict: does the applied schema match what this image expects. Never throws. */
export async function getReadiness(): Promise<Readiness> {
  return checkReadiness();
}

export type { Readiness };

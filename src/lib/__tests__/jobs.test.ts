import assert from "node:assert/strict";
import { test } from "node:test";
import { scopeFor, type Scope } from "@/lib/scope";
import { activeJobs, beat, finish, forget, JobBusy, recentJobs, start, sweepStale } from "@/lib/jobs";

/* ---------------------------------------------------------------------------
   Work that outlives the request that started it.

   Three things have to hold or this is worse than the blocking version it
   replaces: two clicks must not start two pulls, a killed process must not
   leave a spinner running for ever, and one user's activity must not appear
   in another's.

   khipu-private#147 (jobs lane): EVERY FIXTURE GOES THROUGH `Scope`, WHICH IS WHAT LETS
   THIS FILE RUN ON BOTH ADAPTERS. It used to build its rows with the SQLite
   query builder off `@/db` directly — `db.insert(s.users)`, and a hand-wound
   `db.update(s.jobs).set({ beatAt: … })` to simulate a dead heartbeat — so
   `npm run test:pg` could not get past the first line, and
   `scripts/pg-pending.txt` listed it for that reason. Not one assertion below
   is changed; only where the rows come from. Backdating the heartbeat now goes
   through `sc.store.jobs.beat`, reached directly rather than through the
   `lib/jobs.ts` wrapper: the wrapper always stamps "now", and only the STORE
   method takes an arbitrary timestamp — which is exactly the primitive a test
   simulating a stalled process needs and no production caller does.
--------------------------------------------------------------------------- */

let n = 0;
async function freshUser(): Promise<Scope> {
  const id = `10b510b5-0000-4000-8000-${String(n++).padStart(12, "0")}`;
  const sc = scopeFor(id);
  await sc.store.users.ensure({ email: `job${n}@example.invalid` });
  return sc;
}

/** Wind a job's heartbeat back past the staleness window, as a dead process would. */
async function goStale(sc: Scope, jobId: number): Promise<void> {
  await sc.store.jobs.beat(jobId, {}, Math.floor(Date.now() / 1000) - 600);
}

async function row(sc: Scope, jobId: number) {
  return (await sc.store.jobs.listRecent(50)).find((r) => r.id === jobId)!;
}

test("a second sync of the same source is refused, not queued behind the first", async () => {
  /* The guard the blocking version could not have. Two clicks on Sync started
     two concurrent pulls against a rate-limited API, and the second made the
     first slower. */
  const sc = await freshUser();
  await start(sc, "sync", "bunq", "Contacting bunq…");
  await assert.rejects(() => start(sc, "sync", "bunq", "again"), JobBusy);

  // A DIFFERENT source is unaffected — they are independent pulls.
  assert.ok(await start(sc, "sync", "trading212", "Contacting Trading 212…"));
  assert.equal((await activeJobs(sc)).length, 2);
});

test("a finished source can be synced again", async () => {
  const sc = await freshUser();
  const j = await start(sc, "sync", "ing", "…");
  await finish(sc, j.id, "done", "12 new rows.");
  assert.ok(await start(sc, "sync", "ing", "…"), "the guard outlived the job it was guarding");
});

test("A KILLED PROCESS DOES NOT LEAVE A SPINNER RUNNING FOR EVER", async () => {
  /* Without the heartbeat this row says "running" until someone edits the
     database by hand, and every page load shows a sync that is not happening.
     "interrupted" says what actually occurred — neither failed nor finished. */
  const sc = await freshUser();
  const j = await start(sc, "sync", "bunq", "Fetching…");

  await goStale(sc, j.id);

  assert.equal(await sweepStale(sc), 1);
  assert.equal((await activeJobs(sc)).length, 0, "a dead job was still reported as live");

  const swept = await row(sc, j.id);
  assert.equal(swept.status, "interrupted");
  assert.match(swept.message ?? "", /safe to run again/i);

  // And the source is startable again, which is the point of sweeping.
  assert.ok(await start(sc, "sync", "bunq", "…"));
});

test("a beating job is NOT swept, however long it takes", async () => {
  // The failure this guards against is the opposite one: a slow-but-alive pull
  // being declared dead mid-flight and restarted underneath itself.
  const sc = await freshUser();
  const j = await start(sc, "sync", "bunq", "Fetching…");
  await goStale(sc, j.id);

  await beat(sc, j.id, { phase: "still going" });   // what runSync does as it works

  assert.equal(await sweepStale(sc), 0);
  assert.equal((await activeJobs(sc)).length, 1);
});

test("finished jobs stay until they are read, then clear", async () => {
  /* The whole point is that work outlives the page — a result that vanished on
     completion would leave someone who closed their laptop mid-sync exactly as
     uninformed as before. */
  const sc = await freshUser();
  const j = await start(sc, "sync", "bunq", "…");
  await finish(sc, j.id, "done", "646 new rows.");

  assert.equal((await recentJobs(sc)).length, 1);
  assert.equal((await activeJobs(sc)).length, 0, "a finished job was still counted as running");

  await forget(sc);
  assert.equal((await recentJobs(sc)).length, 0);
});

test("clearing finished jobs never removes a running one", async () => {
  const sc = await freshUser();
  const done = await start(sc, "sync", "ing", "…");
  await finish(sc, done.id, "done", "ok");
  await start(sc, "sync", "bunq", "…");

  await forget(sc);
  const left = await recentJobs(sc);
  assert.equal(left.length, 1);
  assert.equal(left[0]!.status, "running", "a running job was cleared away");
});

test("one user's jobs are invisible to another", async () => {
  const a = await freshUser();
  const b = await freshUser();
  await start(a, "sync", "bunq", "…");

  assert.equal((await activeJobs(a)).length, 1);
  assert.equal((await activeJobs(b)).length, 0, "one user could see another user's sync");
  // And B is not blocked by A's job on the same source.
  assert.ok(await start(b, "sync", "bunq", "…"));
});

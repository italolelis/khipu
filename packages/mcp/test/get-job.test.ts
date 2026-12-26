import assert from "node:assert/strict";
import { test } from "node:test";
import { startMcp, textOf, unfilteredTools } from "./harness";

/* ---------------------------------------------------------------------------
   `get_job` (khipu-private#272). What is proved: a running job reports its phase and no result link
   (an absent field, never a null); a finished one reports its message and the link to
   its result; an unknown id and a missing id are isError results; a missing Permission
   is named.
--------------------------------------------------------------------------- */

type Job = { id: string; status: string; phase?: string; message?: string; result_href?: string };

test("A RUNNING JOB REPORTS ITS PHASE AND NO RESULT LINK, A FINISHED ONE ITS MESSAGE AND LINK", async () => {
  /* `portfolio.read` because a job's message is the data of what it worked on: the status is
     what `jobs.read` alone shows, the message needs the kind's own read (JOB_KIND_ACCESS). */
  const mcp = await startMcp({ permissions: ["khipu.jobs.read", "khipu.portfolio.read"] });
  try {
    // A heartbeat older than the stale cutoff is swept to `interrupted` on read, and a loaded
    // machine can take minutes to reach that read (the full suite did), so the heartbeat is a
    // day ahead of the clock rather than at it.
    const now = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
    const job = await mcp.scope.store.jobs.create({ kind: "prices", target: null, phase: "fetching prices" }, now);

    const running = await mcp.callTool("get_job", { id: String(job.id) });
    assert.notEqual(running.isError, true, textOf(running));
    const a = running.structuredContent as Job;
    assert.equal(a.status, "running");
    assert.equal(a.phase, "fetching prices");
    assert.ok(!("result_href" in a));
    assert.match(textOf(running), /running/);
    assert.match(textOf(running), /fetching prices/);

    await mcp.scope.store.jobs.finish(job.id, "done", "5 positions revalued", now + 5,
      { payload: JSON.stringify({ positions_revalued: 5 }), expiresAt: 4_000_000_000 });
    const done = await mcp.callTool("get_job", { id: String(job.id) });
    const b = done.structuredContent as Job;
    assert.equal(b.status, "done");
    assert.equal(b.message, "5 positions revalued");
    assert.equal(b.result_href, `/api/jobs/${job.id}/result`);
    assert.match(textOf(done), /5 positions revalued/);
    assert.match(textOf(done), new RegExp(`/api/jobs/${job.id}/result`));
    assert.ok(!textOf(done).includes("\n"));
  } finally { await mcp.close(); }
});

test("AN UNKNOWN ID AND A MISSING ID ARE ERROR RESULTS", async () => {
  const mcp = await startMcp({ permissions: ["khipu.jobs.read"] });
  try {
    const unknown = await mcp.callTool("get_job", { id: "999999" });
    assert.equal(unknown.isError, true);
    assert.match(textOf(unknown), /404|not found/i);
    const missing = await mcp.callTool("get_job", {});
    assert.equal(missing.isError, true);
  } finally { await mcp.close(); }
});

test("A TOKEN WITHOUT THE PERMISSION GETS AN ERROR NAMING IT", async () => {
  const mcp = await startMcp({ permissions: ["khipu.subscriptions.read"], tools: unfilteredTools() });
  try {
    const r = await mcp.callTool("get_job", { id: "1" });
    assert.equal(r.isError, true);
    assert.match(textOf(r), /khipu\.jobs\.read/);
  } finally { await mcp.close(); }
});

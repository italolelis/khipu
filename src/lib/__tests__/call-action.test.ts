import assert from "node:assert/strict";
import { test } from "node:test";
import { callAction } from "@/lib/call-action";

/* ---------------------------------------------------------------------------
   Telling "it failed" apart from "we stopped listening".

   A full sync took 2.2 minutes and SUCCEEDED — the server logged a 200. The
   browser had given up on the request long before, so the await rejected with
   `TypeError: Failed to fetch`, nothing caught it, and the reader got a red
   runtime-error overlay for work that had completed.

   Getting this backwards in either direction is harmful: reporting a real
   failure as "still running" hides it, and reporting a dropped connection as a
   failure invites a retry — which here means a second multi-minute pull on top
   of one already running.
--------------------------------------------------------------------------- */

test("a completed action returns its value", async () => {
  const r = await callAction(async () => ({ ok: true, message: "Synced 646 rows." }));
  assert.equal(r.kind, "done");
  assert.equal(r.kind === "done" && r.value.message, "Synced 646 rows.");
});

test("a dropped connection is NOT reported as a failure", async () => {
  // Exactly what a browser throws when a request never completes.
  const r = await callAction(async () => { throw new TypeError("Failed to fetch"); });
  assert.equal(r.kind, "disconnected");
  assert.match(r.kind === "disconnected" ? r.message : "", /still running/i);
  // And it must not invite the one action that could do harm.
  assert.match(r.kind === "disconnected" ? r.message : "", /not start another/i);
});

test("the other shapes browsers use for the same thing are caught too", async () => {
  for (const msg of ["Load failed", "NetworkError when attempting to fetch resource", "The network connection was lost"]) {
    const r = await callAction(async () => { throw new TypeError(msg); });
    assert.equal(r.kind, "disconnected", `${msg} was treated as a real failure`);
  }
});

test("a real error still reports as a failure, with its own message", async () => {
  /* The dangerous inversion: if everything became "still running", a genuine
     credential or parsing error would be silently reassuring. */
  const r = await callAction(async () => { throw new Error("bunq rejected the API key."); });
  assert.equal(r.kind, "failed");
  assert.equal(r.kind === "failed" && r.message, "bunq rejected the API key.");
});

test("a non-Error throw does not crash the handler", async () => {
  const r = await callAction(async () => { throw "something odd"; });
  assert.equal(r.kind, "failed");
});

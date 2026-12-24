import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createApiClient } from "../src/api.js";

/* ---------------------------------------------------------------------------
   A TOOL RESULT GOES BACK TO WHOEVER CALLED THE TOOL, over HTTP a remote client.
   When Khipu cannot be reached, the text used to carry the KHIPU_URL value and the
   raw network error ("connect ECONNREFUSED 10.1.2.3:3000"), which maps the owner's
   network for a caller that only holds a token (F-018af2b30f). The detail is
   logged on the server's own stderr instead.
--------------------------------------------------------------------------- */

test("AN UNREACHABLE KHIPU IS REPORTED WITHOUT ITS ADDRESS OR THE NETWORK ERROR", async () => {
  const log = mock.method(console, "error", () => {});
  const api = createApiClient({
    url: "http://khipu.internal.example:3000",
    token: "tok",
    fetch: async () => { throw new TypeError("fetch failed: connect ECONNREFUSED 10.1.2.3:3000"); },
  });
  const r = await api.request((c) => c.GET("/token"));
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.result.isError, true);
  const text = JSON.stringify(r.result.content);
  for (const leak of ["khipu.internal.example", "10.1.2.3", "ECONNREFUSED", "3000"]) {
    assert.ok(!text.includes(leak), `${leak} leaked: ${text}`);
  }
  assert.match(text, /Could not reach Khipu/);
  const logged = log.mock.calls.map((c) => c.arguments.join(" ")).join("\n");
  assert.match(logged, /ECONNREFUSED/, "the operator still gets the detail");
  log.mock.restore();
});

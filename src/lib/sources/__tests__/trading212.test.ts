import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { trading212Adapter } from "../adapters/trading212";
import { requestTimeout } from "../timeout";

/* ---------------------------------------------------------------------------
   Trading 212's connect, with the network stubbed to never answer.

   WHAT IS AT STAKE IS THE HANG. connect() tries each auth style in turn, and
   a 429 or a dropped answer is retried. A request with no deadline holds the
   whole sync open. So this test stubs fetch to answer nothing, and rejects only
   when its signal aborts, as the real one does.

   And the attempts. A server that did not answer is not evidence the key is
   wrong, so connect must not go on to the second auth style: that doubles the
   wait and tells the reader nothing new.
--------------------------------------------------------------------------- */

const CREDS = { apiKey: "test-key", apiSecret: "" };

afterEach(() => {
  mock.restoreAll();
});

test("A REQUEST THAT NEVER ANSWERS IS NAMED AS UNREACHABLE, once, and the sync does not hang", { timeout: 5_000 }, async () => {
  const savedTimeout = requestTimeout.ms;
  requestTimeout.ms = 0;
  let attempts = 0;
  try {
    mock.method(globalThis, "fetch", (_input: string | URL, init?: RequestInit) => {
      attempts++;
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      });
    });

    const t = await trading212Adapter.test!(CREDS);
    assert.equal(t.ok, false);
    assert.match(t.ok ? "" : t.error, /^Could not reach Trading 212: no answer within/);
    assert.equal(attempts, 1, "a server that never answered was asked again under the other auth style");

    await assert.rejects(trading212Adapter.fetch!(CREDS, {}), (e: unknown) => {
      assert.ok(e instanceof Error);
      assert.match(e.message, /^Could not reach Trading 212: no answer within/);
      assert.notEqual(e.name, "TimeoutError", "a raw abort reached the reader");
      return true;
    });
  } finally {
    requestTimeout.ms = savedTimeout;
  }
});

/* A STALL PARTWAY THROUGH IS NOT A MISSING SCOPE. Each history walk caught every error
   as a warning, so a stall on page 3 of the orders imported a truncated trade history,
   and returns and lots were computed from it; a stalled dividend walk was blamed on the
   key's scope. Each call below stalls alone, the rest answering, and the sync must fail. */
for (const stalled of ["/equity/account/cash", "/equity/history/dividends", "/equity/history/orders"]) {
  test(`A STALL ON ${stalled} FAILS THE SYNC, not a warning beside a partial history`, { timeout: 5_000 }, async () => {
    const savedTimeout = requestTimeout.ms;
    requestTimeout.ms = 0;
    /* The adapter's pacing sleeps are real seconds; the deadline is AbortSignal's own timer, untouched. */
    const realSetTimeout = globalThis.setTimeout;
    mock.method(globalThis, "setTimeout", ((fn: () => void) => realSetTimeout(fn, 0)) as unknown as typeof setTimeout);
    try {
      mock.method(globalThis, "fetch", (input: string | URL, init?: RequestInit) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith(stalled)) {
          return new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
          });
        }
        const body = path.endsWith("/equity/positions") ? [] : path.endsWith("/cash") ? { free: 0 } : { items: [], nextPagePath: null };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      });
      await assert.rejects(trading212Adapter.fetch!(CREDS, {}), /^Error: Could not reach Trading 212: no answer within/);
    } finally {
      requestTimeout.ms = savedTimeout;
    }
  });
}

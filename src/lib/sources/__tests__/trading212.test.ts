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

/* --- #47 Tax at source ---------------------------------------------------------
   Trading 212's API states a dividend net and no tax: no tax row is written, the
   payment is the cash received (ADR-0021's reading, unchanged), it names the
   Security it was paid on, and the adapter declares its payments net so a Tax
   pack withholds the lines that need the gross. Invented figures. */
test("A TRADING 212 DIVIDEND IS THE CASH RECEIVED, WITH NO TAX ROW, and names what it was paid on", { timeout: 5_000 }, async () => {
  const realSetTimeout = globalThis.setTimeout;
  mock.method(globalThis, "setTimeout", ((fn: () => void) => realSetTimeout(fn, 0)) as unknown as typeof setTimeout);
  mock.method(globalThis, "fetch", (input: string | URL) => {
    const path = new URL(String(input)).pathname;
    const body = path.endsWith("/equity/positions") ? []
      : path.endsWith("/cash") ? { free: 0 }
      : path.endsWith("/equity/history/dividends") ? {
        items: [{
          ticker: "EXMPL_US_EQ", instrument: { ticker: "EXMPL_US_EQ", name: "Example Corp", isin: "US0000000009" },
          reference: "div-1", quantity: 10, amount: 4.25, amountInEuro: 4.25, grossAmountPerShare: 0.5,
          paidOn: "2026-03-02T10:00:00Z",
        }],
        nextPagePath: null,
      }
      : { items: [], nextPagePath: null };
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
  });
  const result = await trading212Adapter.fetch!(CREDS, {});
  const dividends = result.transactions.filter((t) => /^Dividend/.test(t.description));
  assert.equal(dividends.length, 1);
  assert.equal(dividends[0]!.amount, 4.25, "the cash received, unchanged");
  assert.equal(dividends[0]!.paidOnIsin, "US0000000009");
  assert.equal(result.transactions.filter((t) => t.taxOf !== undefined).length, 0, "a Source reporting no tax writes no tax row");
  assert.equal(trading212Adapter.capabilities.taxAtSource?.payments, "net");
});

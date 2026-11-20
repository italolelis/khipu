import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { krakenAdapter, pacing } from "../../adapters/kraken";
import { requestTimeout } from "../../timeout";

/* ---------------------------------------------------------------------------
   The adapter's own orchestration, with the network stubbed by URL.

   WHAT IS AT STAKE IS THE WALK. The ledger arrives fifty entries at a time,
   most recent first, and a cost basis is built from the OLDEST trades. An
   off-by-one in the offset, or a stop one page early, silently drops the very
   entries every position's cost rests on — and the result still looks like a
   complete, plausible portfolio. So the test counts what came back.

   And the errors, because Kraken's are terse and one of them lies: a bad
   signature and a bad key both answer "EAPI:Invalid key". What the reader is
   told has to be something they can act on.
--------------------------------------------------------------------------- */

const CREDS = { apiKey: "test-key", apiSecret: Buffer.from("secret").toString("base64") };
const ok = (result: unknown) => new Response(JSON.stringify({ error: [], result }));
const fail = (...error: string[]) => new Response(JSON.stringify({ error }));

const ASSETS = { XXBT: { altname: "XBT" }, ZEUR: { altname: "EUR" } };

/** `n` ledger entries as one page, keyed by id, as Kraken returns them. */
const page = (from: number, n: number) => Object.fromEntries(
  Array.from({ length: n }, (_, i) => {
    const k = from + i;
    return [`L${k}`, { refid: `Q${k}`, time: 1_700_000_000 + k, type: "deposit", subtype: "",
      aclass: "currency", asset: "ZEUR", amount: "1.0000", fee: "0.0000", balance: "0" }];
  }),
);

let calls: Array<{ url: string; body?: string; headers?: Record<string, string> }> = [];
let saved: typeof pacing;

beforeEach(() => {
  calls = [];
  saved = { ...pacing };
  Object.assign(pacing, { page: 0, public: 0, retry: 0 });
});
afterEach(() => {
  Object.assign(pacing, saved);
  mock.restoreAll();
});

function stub(handler: (url: string, body: URLSearchParams) => Response) {
  mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? init.body : undefined;
    calls.push({ url, body, headers: init?.headers as Record<string, string> | undefined });
    return handler(url, new URLSearchParams(body ?? ""));
  });
}

test("THE WALK READS EVERY PAGE, and stops at the count rather than a page early", async () => {
  stub((url, body) => {
    if (url.includes("/public/Assets")) return ok(ASSETS);
    if (url.includes("/private/Balance")) return ok({ ZEUR: "110.0000" });
    if (url.includes("/private/Ledgers")) {
      const ofs = Number(body.get("ofs"));
      return ok({ ledger: page(ofs, Math.min(50, 110 - ofs)), count: 110 });
    }
    return fail("EQuery:Unknown asset pair");
  });

  const r = await krakenAdapter.fetch!(CREDS, {});

  const offsets = calls.filter((c) => c.url.includes("Ledgers"))
    .map((c) => new URLSearchParams(c.body).get("ofs"));
  assert.deepEqual(offsets, ["0", "50", "100"], "the walk skipped or repeated a page");
  assert.equal(r.transactions.length, 110,
    "entries went missing between pages — the oldest are what a cost basis is built from");
  assert.ok(!r.warnings.some((w) => /stopped after/.test(w)), "a complete walk reported itself cut short");
});

test("EVERY PRIVATE REQUEST IS SIGNED, WITH A NONCE THAT ONLY GOES UP", async () => {
  stub((url, body) => {
    if (url.includes("/public/Assets")) return ok(ASSETS);
    if (url.includes("/private/Balance")) return ok({});
    if (url.includes("/private/Ledgers")) {
      const ofs = Number(body.get("ofs"));
      return ok({ ledger: page(ofs, Math.min(50, 60 - ofs)), count: 60 });
    }
    return fail("EQuery:Unknown asset pair");
  });

  await krakenAdapter.fetch!(CREDS, {});

  const privates = calls.filter((c) => c.url.includes("/0/private/"));
  assert.ok(privates.length >= 3);
  for (const c of privates) {
    assert.equal(c.headers?.["API-Key"], "test-key");
    assert.match(c.headers?.["API-Sign"] ?? "", /^[A-Za-z0-9+/]+=*$/, "a request went out unsigned");
  }
  const nonces = privates.map((c) => BigInt(new URLSearchParams(c.body).get("nonce")!));
  for (let i = 1; i < nonces.length; i++) {
    assert.ok(nonces[i]! > nonces[i - 1]!, "a nonce repeated — Kraken bans a key for that");
  }
});

test("A RATE LIMIT IS WAITED OUT ONCE, WITH A FRESH NONCE, and the sync still completes", async () => {
  let refused = false;
  stub((url, body) => {
    if (url.includes("/public/Assets")) return ok(ASSETS);
    if (url.includes("/private/Balance")) return ok({});
    if (url.includes("/private/Ledgers")) {
      if (!refused) { refused = true; return fail("EAPI:Rate limit exceeded"); }
      return ok({ ledger: page(Number(body.get("ofs")), 3), count: 3 });
    }
    return fail("EQuery:Unknown asset pair");
  });

  const r = await krakenAdapter.fetch!(CREDS, {});
  assert.equal(r.transactions.length, 3);
  const ledgerNonces = calls.filter((c) => c.url.includes("Ledgers"))
    .map((c) => new URLSearchParams(c.body).get("nonce"));
  assert.equal(new Set(ledgerNonces).size, ledgerNonces.length,
    "the retry re-sent a nonce Kraken had already seen");
});

test("A KEY WITHOUT THE LEDGER PERMISSION FAILS THE TEST, even though balances read", async () => {
  /* The two permissions are separate. A test that only read balances would
     pass a half-configured key, and every sync after would import positions
     with no history behind them — and so with no cost. */
  stub((url) => {
    if (url.includes("/public/Assets")) return ok(ASSETS);
    if (url.includes("/private/Balance")) return ok({ XXBT: "0.1" });
    return fail("EGeneral:Permission denied");
  });

  const r = await krakenAdapter.test!(CREDS);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /Data - Query ledger entries/,
    "the reader is not told which permission to add");
});

test("AN INVALID KEY SAYS TO CHECK THE PASTE, because a bad signature says the same", async () => {
  stub((url) => url.includes("/public/Assets") ? ok(ASSETS) : fail("EAPI:Invalid key"));
  const r = await krakenAdapter.test!(CREDS);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /pasted whole/);
});

test("a working key reports what it can see", async () => {
  stub((url) => {
    if (url.includes("/public/Assets")) return ok(ASSETS);
    if (url.includes("/private/Balance")) return ok({ XXBT: "0.1", ZEUR: "10" });
    return ok({ ledger: {}, count: 42 });
  });
  const r = await krakenAdapter.test!(CREDS);
  assert.deepEqual(r, { ok: true, detail: "1 coin held · 42 ledger entries readable" });
});

test("AN ENTRY POSTED MID-WALK DOES NOT DOUBLE A ROW OR BREAK A TRADE", async () => {
  /* The ledger is paged by offset over a newest-first stream. An entry posted
     while the walk runs shifts every offset by one, so the entry at the page
     boundary comes back twice. A duplicated trade leg makes three legs under
     one refid, which the mapper rightly refuses as unpaired — dropping a real
     trade and the cost it carried. Keyed by ledger id, a repeat is one row. */
  const trade = (id: string, refid: string, asset: string, amount: string) =>
    [id, { refid, time: 1_700_000_000, type: "trade", subtype: "", aclass: "currency",
      asset, amount, fee: "0", balance: "0" }] as const;
  stub((url, body) => {
    if (url.includes("/public/Assets")) return ok(ASSETS);
    if (url.includes("/private/Balance")) return ok({ XXBT: "0.01" });
    if (url.includes("/private/Ledgers")) {
      const ofs = Number(body.get("ofs"));
      // page two repeats the last leg of page one, as an offset shift produces
      return ok(ofs === 0
        ? { ledger: Object.fromEntries([trade("LA", "T1", "ZEUR", "-100"), trade("LB", "T1", "XXBT", "0.01")]), count: 3 }
        : { ledger: Object.fromEntries([trade("LB", "T1", "XXBT", "0.01")]), count: 3 });
    }
    return ok({ XXBTZEUR: { c: ["10000", "1"] } });
  });

  const r = await krakenAdapter.fetch!(CREDS, {});
  assert.equal(r.transactions.length, 1, "the repeated leg broke the trade, or doubled it");
  assert.equal(r.transactions[0]!.quantity, 0.01);
});

test("ONLY COINS ACTUALLY HELD ARE PRICED, and counted once", async () => {
  /* Kraken's Balance lists assets at zero, and a staked balance under its own
     code. Pricing every key paid about a second per dead asset on every sync,
     and the Test said "20 coins held" for an account holding two. */
  stub((url) => {
    if (url.includes("/public/Assets")) return ok({ ...ASSETS, XETH: { altname: "ETH" }, SOL: { altname: "SOL" } });
    if (url.includes("/private/Balance")) {
      return ok({ XXBT: "0.1", XETH: "0.0000000000", SOL: "0", "ETH.F": "0", KFEE: "12.00" });
    }
    if (url.includes("/private/Ledgers")) return ok({ ledger: {}, count: 0 });
    return ok({ XXBTZEUR: { c: ["50000", "1"] } });
  });

  await krakenAdapter.fetch!(CREDS, {});
  const priced = calls.filter((c) => c.url.includes("/public/Ticker")).map((c) => new URL(c.url).searchParams.get("pair"));
  assert.deepEqual(priced, ["XBTEUR"], "a coin held at zero, or fee credit, was priced");

  const t = await krakenAdapter.test!(CREDS);
  assert.deepEqual(t, { ok: true, detail: "1 coin held · 0 ledger entries readable" });
});

test("A THROTTLE IS WAITED OUT THE SAME WAY A RATE LIMIT IS", async () => {
  /* Kraken's rate-limit page names two refusals: "EAPI:Rate limit exceeded",
     and "EService: Throttled" for concurrent requests. Retrying only the first
     let the second abort a sync that one pause would have saved. */
  let throttled = false;
  stub((url) => {
    if (url.includes("/public/Assets")) return ok(ASSETS);
    if (url.includes("/private/Balance")) {
      if (!throttled) { throttled = true; return fail("EService: Throttled: 1759300000"); }
      return ok({});
    }
    return ok({ ledger: {}, count: 0 });
  });
  const r = await krakenAdapter.fetch!(CREDS, {});
  assert.deepEqual(r.holdings, []);
});

test("A REQUEST THAT NEVER ANSWERS IS NAMED AS UNREACHABLE, and the sync does not hang", { timeout: 5_000 }, async () => {
  /* The stub answers nothing, and rejects only when its signal aborts, as fetch
     does. With no deadline on the request this test runs into its own timeout,
     which is the hang. Zeroed so the deadline arrives at once, not in thirty seconds. */
  const savedTimeout = requestTimeout.ms;
  requestTimeout.ms = 0;
  try {
    mock.method(globalThis, "fetch", (_input: string | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      }));

    const t = await krakenAdapter.test!(CREDS);
    assert.equal(t.ok, false);
    assert.match(t.ok ? "" : t.error, /^Could not reach Kraken: no answer within/);

    await assert.rejects(krakenAdapter.fetch!(CREDS, {}), (e: unknown) => {
      assert.ok(e instanceof Error);
      assert.match(e.message, /^Could not reach Kraken: no answer within/);
      assert.notEqual(e.name, "TimeoutError", "a raw abort reached the reader");
      return true;
    });
  } finally {
    requestTimeout.ms = savedTimeout;
  }
});

test("A REWARD IS COSTED AT KRAKEN'S CLOSE FOR ITS DAY, and never at a day still trading", async () => {
  /* Two rewards: one on a finished day, one on the day still trading. The
     importer never rewrites a stored price on a re-sync, so a basis read off
     the live candle would be frozen at whatever minute the sync ran. */
  const DAY1 = 1_790_726_400, DAY2 = DAY1 + 86_400; // 00:00 UTC, as Kraken's candles start
  stub((url) => {
    if (url.includes("/public/Assets")) return ok({ ...ASSETS, XETH: { altname: "ETH" } });
    if (url.includes("/private/Balance")) return ok({ XETH: "0.3" });
    if (url.includes("/private/Ledgers")) {
      return ok({ count: 2, ledger: {
        LA: { refid: "EA", time: DAY1 + 3600, type: "staking", subtype: "", aclass: "currency",
          asset: "XETH", amount: "0.1000000000", fee: "0", balance: "0" },
        LB: { refid: "EB", time: DAY2 + 3600, type: "staking", subtype: "", aclass: "currency",
          asset: "XETH", amount: "0.2000000000", fee: "0", balance: "0" },
      } });
    }
    if (url.includes("/public/OHLC")) {
      return ok({
        XETHZEUR: [[DAY1, "1", "1", "1", "2000.00", "1", "1", 1], [DAY2, "1", "1", "1", "2600.00", "1", "1", 1]],
        last: DAY1,
      });
    }
    return ok({ XETHZEUR: { c: ["2500", "1"] } });
  });

  const r = await krakenAdapter.fetch!(CREDS, {});
  const ohlc = calls.filter((c) => c.url.includes("/public/OHLC")).map((c) => new URL(c.url).searchParams);
  assert.deepEqual(ohlc.map((q) => [q.get("pair"), q.get("interval")]), [["ETHEUR", "1440"]],
    "one daily series per rewarded coin");
  assert.ok(Number(ohlc[0]!.get("since")) < DAY1, "the series started after the first reward");

  assert.deepEqual(r.transactions.map((t) => [t.externalId, t.pricePerShare]), [["LA", 2000]],
    "the reward on the day still trading was costed at a live price");
  assert.match(r.warnings.join(" | "), /1 staking reward with no ETH price for the day it arrived/);
});

test("A STALLED PRICE LOOKUP IS UNREACHABLE, never \"no price in this fiat\"", { timeout: 5_000 }, async () => {
  /* Balance and ledger answer; Ticker never does. A bare catch around the price
     lookup used to swallow the timeout, so the coin was carried at nothing
     under a false reason: "Kraken has no EUR price for it". */
  const savedTimeout = requestTimeout.ms;
  requestTimeout.ms = 0;
  try {
    mock.method(globalThis, "fetch", (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/public/Assets")) return Promise.resolve(ok(ASSETS));
      if (url.includes("/private/Balance")) return Promise.resolve(ok({ XXBT: "0.1" }));
      if (url.includes("/private/Ledgers")) return Promise.resolve(ok({ ledger: {}, count: 0 }));
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      });
    });
    await assert.rejects(krakenAdapter.fetch!(CREDS, {}), /^Error: Could not reach Kraken|Could not reach Kraken/);
  } finally {
    requestTimeout.ms = savedTimeout;
  }
});

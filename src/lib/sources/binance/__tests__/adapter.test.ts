import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { binanceAdapter, pacing } from "../../adapters/binance";
import { requestTimeout } from "../../timeout";
import { signBinance } from "../sign";

/* ---------------------------------------------------------------------------
   The key check, with the network stubbed by URL.

   WHAT IS AT STAKE IS THE REFUSAL. A key that can withdraw must never be
   stored, because a stored credential that can move money is the one mistake
   here nobody can undo. So the withdrawal case is asserted first, and asserted
   on what the reader is told, not only on `ok: false`.

   And the errors, because Binance's are terse and several of them point at the
   wrong thing. -1022 says "signature" and the reader hears "secret"; -2015 says
   "Invalid API-key, IP, or permissions" and names none of the three. What the
   reader is told has to say which one to fix.
--------------------------------------------------------------------------- */

const SECRET = "test-secret";
const CREDS = { apiKey: "test-key", apiSecret: SECRET };

/** Binance's restrictions answer for a key with reading only, as the Wallet API returns it. */
const restrictions = (over: Record<string, boolean | undefined> = {}) => ({
  ipRestrict: false,
  createTime: 1_700_000_000_000,
  enableReading: true,
  enableWithdrawals: false,
  enableInternalTransfer: false,
  enableSpotAndMarginTrading: false,
  enableFutures: false,
  enableMargin: false,
  enableVanillaOptions: false,
  enablePortfolioMarginTrading: false,
  enableFixApiTrade: false,
  ...over,
});

/** Binance's error body: HTTP 400 with a code and a message. */
const apiError = (code: number, msg: string) =>
  new Response(JSON.stringify({ code, msg }), { status: 400 });

let calls: Array<{ url: string; headers: Record<string, string> }> = [];
let savedPacing: typeof pacing;

beforeEach(() => {
  savedPacing = { ...pacing };
  Object.assign(pacing, { request: 0, weighted: 0, uid: 0, retry: 0 });
});

afterEach(() => {
  mock.restoreAll();
  Object.assign(pacing, savedPacing);
  calls = [];
});

function stub(answer: Response | Error) {
  mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> });
    if (answer instanceof Error) throw answer;
    return answer.clone();
  });
}

function routeStub(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  mock.method(globalThis, "fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    return handler(url, init);
  });
}

/* An answer that never comes: it rejects only when the request's own deadline aborts it, as a real stalled socket does.

   AND IT HOLDS THE EVENT LOOP OPEN, AS THE SOCKET WOULD. The deadline is
   `AbortSignal.timeout`, whose timer is unref'd, and a bare pending promise is no
   handle at all, so nothing kept the process alive until the abort. On a fast
   machine the 20ms fired first; on CI the loop drained, node:test reported "Promise
   resolution is still pending but the event loop has already resolved", and
   cancelled every test after this one in the file. */
const never = (init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
  const socket = setInterval(() => {}, 1_000);
  init?.signal?.addEventListener("abort", () => {
    clearInterval(socket);
    reject(init.signal!.reason);
  });
});

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

const fixedNow = Date.parse("2020-01-03T00:00:00Z");
const launch = Date.parse("2017-07-14T00:00:00Z");
const fillTime = Date.parse("2020-01-02T00:00:00Z");
function fullSyncStub(options: { fxFails?: boolean; zeroRows?: number; withReward?: boolean; exactPage?: boolean; failedFiat?: boolean;
  convertOrder?: boolean; convertSplitAbove?: number; convertAlwaysMore?: boolean;
  convertOrderTime?: number; convertEndExclusive?: boolean; convertOrderIdDigits?: string; lockedRewardWithoutPosition?: boolean; fxOnlyOn?: string;
  stall?: string; btcHeld?: string; fiatOrder?: { kind: "0" | "1"; amount: string; totalFee: string } } = {}) {
  mock.method(Date, "now", () => fixedNow);
  routeStub((url, init) => {
    const u = new URL(url);
    if (options.stall && u.pathname.endsWith(options.stall)) return never(init);
    if (u.pathname.endsWith("/api/v3/account")) return ok({ balances: options.zeroRows
      ? Array.from({ length: options.zeroRows }, (_, i) => ({ asset: `ZERO${i}`, free: "0", locked: "0" }))
      : [{ asset: "BTC", free: options.btcHeld ?? "0.1", locked: "0" }, { asset: "ADA", free: "1", locked: "0" }, { asset: "DEAD", free: "1", locked: "0" }] });
    if (u.pathname.endsWith("/get-funding-asset")) return ok([]);
    if (u.pathname.endsWith("/position")) return ok({ rows: [], total: 0 });
    if (u.pathname.endsWith("/tradeFlow")) {
      /* Binance's Convert answer for one window: the order if the window holds it, and
         moreData when the window is wider than the test allows or the test forces it. */
      const from = Number(u.searchParams.get("startTime")), to = Number(u.searchParams.get("endTime"));
      const at = options.convertOrderTime ?? fillTime;
      const holds = options.convertOrder === true && from <= at && (options.convertEndExclusive ? at < to : at <= to);
      const list = holds ? [{ orderId: "c1", orderStatus: "SUCCESS", fromAsset: "EUR", toAsset: "BTC",
        fromAmount: "100", toAmount: "0.01", createTime: at }] : [];
      const answer = JSON.stringify({ list, moreData: options.convertAlwaysMore === true || to - from > (options.convertSplitAbove ?? Infinity) });
      /* Binance writes orderId as a bare JSON number, which JSON.stringify of a string cannot produce. */
      return new Response(options.convertOrderIdDigits ? answer.replace('"orderId":"c1"', `"orderId":${options.convertOrderIdDigits}`) : answer,
        { status: 200 });
    }
    if (options.fiatOrder && u.pathname.endsWith("/fiat/orders")) {
      const mine = u.searchParams.get("transactionType") === options.fiatOrder.kind;
      return ok({ success: true, total: mine ? 1 : 0, data: mine ? [{ orderNo: "f1", status: "Successful", fiatCurrency: "EUR",
        amount: options.fiatOrder.amount, totalFee: options.fiatOrder.totalFee, createTime: fillTime }] : [] });
    }
    if (u.pathname.endsWith("/fiat/orders") || u.pathname.endsWith("/fiat/payments")) return ok({ success: true,
      data: options.failedFiat && u.pathname.endsWith("/fiat/orders") && u.searchParams.get("transactionType") === "0"
        ? [{ orderNo: "failed-order", status: "Failed", totalFee: "0", fiatCurrency: "EUR", amount: "50", createTime: fillTime }]
        : [], total: options.failedFiat && u.pathname.endsWith("/fiat/orders") && u.searchParams.get("transactionType") === "0" ? 1 : 0 });
    if (u.pathname.endsWith("/deposit/hisrec") || u.pathname.endsWith("/withdraw/history")) return ok([]);
    if (u.pathname.endsWith("/rewardsRecord")) {
      /* Found on a real account: the flexible endpoint refuses a request without type. */
      if (u.pathname.includes("flexible") && !u.searchParams.get("type")) {
        return apiError(-1102, "Mandatory parameter 'type' was not sent, was empty/null, or malformed.");
      }
      if (options.withReward && u.pathname.includes("flexible") && Number(u.searchParams.get("startTime")) <= fillTime
        && Number(u.searchParams.get("endTime")) >= fillTime && u.searchParams.get("current") === "1") {
        return ok({ rows: [{ asset: "BTC", rewards: "0.001", time: fillTime, projectId: "simple-earn", type: "REALTIME" }], total: 1 });
      }
      if (options.lockedRewardWithoutPosition && u.pathname.includes("locked") && Number(u.searchParams.get("startTime")) <= fillTime
        && Number(u.searchParams.get("endTime")) >= fillTime && u.searchParams.get("current") === "1") {
        return ok({ rows: [{ asset: "BTC", amount: "0.002", time: fillTime, lockPeriod: "30", type: "Locked Rewards" }], total: 1 });
      }
      return ok({ rows: [], total: 0 });
    }
    if (u.pathname.endsWith("/api/v3/exchangeInfo")) return ok({ symbols: [
      { symbol: "BTCUSDT", baseAsset: "BTC", quoteAsset: "USDT", status: "TRADING" },
      { symbol: "ETHADA", baseAsset: "ETH", quoteAsset: "ADA" },
    ] });
    if (u.pathname.endsWith("/api/v3/myTrades")) {
      const symbol = u.searchParams.get("symbol");
      if (options.exactPage && symbol === "BTCUSDT" && u.searchParams.get("fromId") === "0") {
        return ok(Array.from({ length: 1000 }, (_, id) => ({ id, symbol, qty: "0.001", quoteQty: "1", isBuyer: true,
          commission: "0", commissionAsset: "USDT", time: fillTime })));
      }
      if (options.exactPage && symbol === "BTCUSDT" && u.searchParams.get("fromId") === "1000") return ok([]);
      if (symbol === "BTCUSDT" && u.searchParams.get("fromId") === "0") return ok([{
        id: 7, symbol, qty: "0.1", quoteQty: "100", isBuyer: true, commission: "0", commissionAsset: "USDT", time: fillTime,
      }]);
      if (symbol === "ETHADA") return ok([]);
      return apiError(-1121, "Invalid symbol.");
    }
    if (u.hostname === "api.frankfurter.dev") {
      if (options.fxFails) return new Response("", { status: 503 });
      /* Frankfurter answers only the dates inside the range asked for; a day the ECB
         did not publish (a weekend, a holiday) is simply absent. */
      const from = /\/(\d{4}-\d{2}-\d{2})\.\./.exec(u.pathname)?.[1] ?? "";
      const published = options.fxOnlyOn ?? "2020-01-02";
      return ok({ rates: published >= from ? { [published]: { USD: 1.1 } } : {} });
    }
    if (u.pathname.endsWith("/ticker/price")) return ok({ symbol: u.searchParams.get("symbol"), price: "100" });
    /* One daily close on the reward's day: without it every reward is dropped as unpriced,
       and a test comparing reward ids compares two empty lists and passes. */
    if (u.pathname.endsWith("/klines")) return ok(Number(u.searchParams.get("startTime")) <= fillTime
      && Number(u.searchParams.get("endTime")) >= fillTime
      ? [[fillTime, "100", "100", "100", "100", "1", fillTime + 86_399_999, "100", 1, "0", "0", "0"]] : []);
    return new Response(JSON.stringify({ code: -9999, msg: `Unexpected URL ${url}` }), { status: 400 });
  });
}

test("A READ-ONLY KEY PASSES, and says that withdrawals and trading are off", async () => {
  stub(ok(restrictions()));
  const r = await binanceAdapter.test!(CREDS);
  assert.deepEqual(r, { ok: true, detail: "Read access confirmed. Withdrawals and trading are both off." });
});

test("A KEY THAT CAN WITHDRAW IS REFUSED, and the reader is told how to make one that cannot", async () => {
  stub(ok(restrictions({ enableWithdrawals: true, enableSpotAndMarginTrading: true })));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, false, "a key that can withdraw was accepted");
  assert.match(r.ok ? "" : r.error, /withdraw/i);
  assert.match(r.ok ? "" : r.error, /refus/i, "the reader is not told Khipu will not store it");
  assert.match(r.ok ? "" : r.error, /untick|create a new key/i, "the reader is not told how to fix it");
});

test("AN ANSWER THAT OMITS THE WITHDRAWAL FLAG IS REFUSED, not taken as a key that cannot withdraw", async () => {
  /* Absent is not false. A missing flag is Binance not saying, and Khipu does not
     store a credential on the strength of a field that was never sent. */
  stub(ok(restrictions({ enableWithdrawals: undefined })));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, false, "a key whose withdrawal flag was never sent was accepted");
  assert.match(r.ok ? "" : r.error, /did not show the key is read-only/i);
});

test("AN ANSWER THAT OMITS THE READ FLAG IS REFUSED, as not shown to be read-only", async () => {
  stub(ok(restrictions({ enableReading: undefined })));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, false, "a key whose read flag was never sent was accepted");
  assert.match(r.ok ? "" : r.error, /did not show the key is read-only/i);
});

test("A KEY THAT CAN TRADE PASSES WITH A WARNING, not a refusal", async () => {
  stub(ok(restrictions({ enableSpotAndMarginTrading: true })));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, true);
  assert.match(r.ok ? r.detail : "", /can also trade/i, "the trading permission went unmentioned");
  assert.match(r.ok ? r.detail : "", /untick|narrow/i, "the warning does not say how to narrow the key");
});

test("A KEY THAT CAN TRADE FUTURES ALONE IS WARNED, and trading is not called off", async () => {
  stub(ok(restrictions({ enableFutures: true })));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, true);
  assert.match(r.ok ? r.detail : "", /can also trade/i, "futures trading went unmentioned");
  assert.doesNotMatch(r.ok ? r.detail : "", /trading.*off/i, "trading is called off on a key that can trade futures");
});

test("A TRADING FLAG BINANCE LEFT OUT IS NOT CALLED OFF, since it was not shown", async () => {
  stub(ok(restrictions({ enableVanillaOptions: undefined })));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, true);
  assert.doesNotMatch(r.ok ? r.detail : "", /trading.*off/i, "trading is called off though Binance never said");
});

test("A WRONG SECRET IS NAMED AS THE SECRET, not as a missing permission", async () => {
  stub(apiError(-1022, "Signature for this request is not valid."));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /secret/i);
  assert.doesNotMatch(r.ok ? "" : r.error, /permission/i);
});

test("A KEY MISSING ITS READ PERMISSION, OR ON AN IP WHITELIST, names both", async () => {
  /* -2015 is Binance's catch-all for a rejected key: one message for a missing
     permission and an IP that is not on the whitelist. The reader gets both, so
     neither is ruled out by a message that names only one. */
  stub(apiError(-2015, "Invalid API-key, IP, or permissions for action."));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /Enable Reading/);
  assert.match(r.ok ? "" : r.error, /IP/);
});

test("CLOCK DRIFT IS SAID TO DIFFER FROM BINANCE'S, with no tolerance figure", async () => {
  /* -1021 fires for a clock a second AHEAD of Binance's too, so "more than 5 seconds"
     is wrong in one direction. Say that the clocks differ, and nothing about how far. */
  stub(apiError(-1021, "Timestamp for this request is outside of the recvWindow."));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /clock differs from Binance's/);
  assert.doesNotMatch(r.ok ? "" : r.error, /\d+ seconds/, "the reader is given a tolerance that is wrong for a clock ahead");
});

test("A REFUSED KEY IS SAID AS BINANCE'S SENTENCE, not as a check that stopped", async () => {
  /* privateGet used to wrap the refusal as a plain Error, so the reader saw
     "The check stopped before Binance answered: Binance refused the key…". */
  stub(apiError(-2015, "Invalid API-key, IP, or permissions for action."));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /^Binance refused the key/);
  assert.doesNotMatch(r.ok ? "" : r.error, /stopped before/);
});

test("A -1003 THAT IS A BAN IS SAID AS A BAN, with its time, not as a rate window", async () => {
  stub(apiError(-1003, "Way too many requests; IP banned until 1893456000000. Please use WebSocket."));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /banned this IP until 2030-01-01T00:00:00\.000Z\. Do not retry before then\./);
  assert.doesNotMatch(r.ok ? "" : r.error, /rate window/i);
  assert.equal(calls.length, 1, "a ban must not be retried");
});

test("A -1003 WITHOUT A BAN IS SAID AS A RATE LIMIT, and the reader is told to wait", async () => {
  stub(apiError(-1003, "Too many requests; current limit is 1200 request weight per minute."));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /limiting requests/i);
  assert.match(r.ok ? "" : r.error, /wait/i);
  assert.doesNotMatch(r.ok ? "" : r.error, /banned/i, "a rate limit was called a ban");
});

test("HTTP 451 SAYS BINANCE.COM DOES NOT SERVE THE REGION, and names no other platform", async () => {
  stub(new Response("", { status: 451 }));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /Binance\.com does not serve this region/);
  assert.doesNotMatch(r.ok ? "" : r.error, /Binance\.US|try again/i, "the reader is pointed elsewhere, or told to retry a legal block");
});

test("HTTP 451 STOPS A SYNC WITH THE SAME SENTENCE, after one request", async () => {
  routeStub(() => new Response("", { status: 451 }));
  await assert.rejects(binanceAdapter.fetch!(CREDS, {}), /Binance\.com does not serve this region/);
  assert.equal(calls.length, 1);
});

test("A MALFORMED KEY SAYS TO PASTE IT WHOLE", async () => {
  stub(apiError(-2014, "API-key format invalid."));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /paste/i);
});

test("AN UNMAPPED ERROR KEEPS BINANCE'S OWN CODE AND WORDS", async () => {
  stub(apiError(-9999, "Something new."));
  const r = await binanceAdapter.test!(CREDS);
  assert.deepEqual(r, { ok: false, error: "Binance answered -9999: Something new." });
});

test("AN UNREACHABLE BINANCE IS SAID TO BE UNREACHABLE, not blamed on the key", async () => {
  stub(new TypeError("fetch failed"));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /could not reach Binance/i);
});

test("A REQUEST THAT NEVER ANSWERS IS NAMED AS UNREACHABLE, and the sync does not hang", { timeout: 5_000 }, async () => {
  /* Same shape as the Kraken test: a fetch that answers nothing and rejects only
     when its signal aborts. Without a deadline on the request this runs into its
     own timeout. Zeroed so the deadline arrives at once. */
  const savedTimeout = requestTimeout.ms;
  requestTimeout.ms = 0;
  try {
    mock.method(globalThis, "fetch", (_input: string | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      }));

    const t = await binanceAdapter.test!(CREDS);
    assert.equal(t.ok, false);
    assert.match(t.ok ? "" : t.error, /^Could not reach Binance: no answer within/);

    await assert.rejects(binanceAdapter.fetch!(CREDS, {}), (e: unknown) => {
      assert.ok(e instanceof Error);
      assert.match(e.message, /^Could not reach Binance: no answer within/);
      assert.notEqual(e.name, "TimeoutError", "a raw abort reached the reader");
      return true;
    });
  } finally {
    requestTimeout.ms = savedTimeout;
  }
});

test("A RATE LIMIT WITH NO BODY IS NAMED AS A RATE LIMIT, not as an unreachable Binance", async () => {
  stub(new Response("", { status: 429 }));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /429/);
  assert.match(r.ok ? "" : r.error, /limit/i, "the reader is not told Binance is rate-limiting");
  assert.doesNotMatch(r.ok ? "" : r.error, /could not reach/i);
});

test("A 429 waits for Retry-After and retries the signed request once", async () => {
  let attempts = 0;
  routeStub(() => ++attempts === 1
    ? new Response("", { status: 429, headers: { "Retry-After": "0" } })
    : ok(restrictions()));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, true);
  assert.equal(attempts, 2);
});

test("A 418 stops and gives the ban's end from Retry-After, and says not to retry before it", async () => {
  routeStub(() => new Response("", { status: 418, headers: { "Retry-After": "60" } }));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /banned this IP until \d{4}-\d{2}-\d{2}T[\d:.]+Z\. Do not retry before then\./);
  assert.equal(calls.length, 1, "a ban must not be retried");
});

test("A BAN WITH ITS END IN THE MESSAGE GIVES THAT TIME, in the check and in a sync, and is not retried", async () => {
  const body = JSON.stringify({ code: -1003, msg: "Way too many requests; IP banned until 1893456000000. Please use WebSocket." });
  const sentence = /banned this IP until 2030-01-01T00:00:00\.000Z\. Do not retry before then\./;
  routeStub(() => new Response(body, { status: 418 }));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, sentence);
  assert.equal(calls.length, 1, "a ban must not be retried in the check");

  mock.restoreAll();
  calls = [];
  routeStub(() => new Response(body, { status: 418 }));
  await assert.rejects(binanceAdapter.fetch!(CREDS, {}), sentence);
  assert.equal(calls.length, 1, "a ban must not be retried in a sync");
});

test("THE SETUP HINT QUOTES ONLY THE LABELS BINANCE'S OWN PAGE CONFIRMS", () => {
  /* Checked against https://www.binance.com/en/support/faq/how-to-create-api-keys-on-binance-360002502072
     (fetched 2026-11-08): the menu path (Profile, Account, API Management) and 'Enable Reading'.
     The trading and withdrawal checkboxes were not confirmed as labels on the page, so the
     hint describes them instead of quoting them. */
  const hint = String(binanceAdapter.setupHint);
  assert.match(hint, /Profile → Account → API Management/);
  assert.match(hint, /'Enable Reading'/);
  assert.doesNotMatch(hint, /Enable Spot|Enable Withdrawals/, "a label was quoted that the source does not confirm");
});

test("AN ANSWER KHIPU CANNOT READ IS SAID SO, with the likely cause, not as an unreachable Binance", async () => {
  stub(new Response("<html>Access denied</html>", { status: 200, headers: { "content-type": "text/html" } }));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /not with data Khipu can read/i);
  assert.match(r.ok ? "" : r.error, /proxy|captive portal/i, "the reader is not pointed at the likely cause");
  assert.doesNotMatch(r.ok ? "" : r.error, /could not reach/i);
});

test("ONLY A FAILED CONNECTION IS SAID TO BE UNREACHABLE: another rejection of fetch is not", async () => {
  stub(new Error("The operation was aborted."));
  const r = await binanceAdapter.test!(CREDS);
  assert.equal(r.ok, false);
  assert.doesNotMatch(r.ok ? "" : r.error, /could not reach/i, "a rejection that is not a dropped connection was called one");
});

test("THE CHECK IS SIGNED BY THE KEY, and the signature covers the bytes sent", async () => {
  stub(ok(restrictions()));
  await binanceAdapter.test!(CREDS);

  assert.equal(calls.length, 1);
  const { url, headers } = calls[0]!;
  assert.equal(headers["X-MBX-APIKEY"], "test-key", "the key was not sent in the header");

  const u = new URL(url);
  assert.equal(u.origin + u.pathname, "https://api.binance.com/sapi/v1/account/apiRestrictions");
  assert.equal(u.searchParams.get("recvWindow"), "5000");
  assert.ok(u.searchParams.get("timestamp"), "the request carried no timestamp");

  const cut = u.search.lastIndexOf("&signature=");
  const signed = u.search.slice(1, cut);
  assert.equal(u.searchParams.get("signature"), signBinance(signed, SECRET),
    "the signature does not cover the query string that was sent");
});

test("FETCH REFUSES A SPOT ANSWER THAT OMITTED ITS BALANCE LIST", async () => {
  routeStub(() => ok({ accountType: "SPOT" }));
  await assert.rejects(binanceAdapter.fetch!(CREDS, {}), /Spot balances was not a list/);
  assert.equal(calls.length, 1, "the missing wallet was treated as an empty balance and sync continued");
});

test("FETCH REFUSES MALFORMED WALLET NUMBERS BEFORE THEY CAN BECOME ZERO", async () => {
  routeStub(() => ok({ balances: [{ asset: "BTC", free: "not-a-number", locked: "0" }] }));
  await assert.rejects(binanceAdapter.fetch!(CREDS, {}), /malformed number for Spot free/);
  assert.equal(calls.length, 1);
});

test("FETCH REFUSES WHEN THE FUNDING WALLET RESPONSE IS MISSING", async () => {
  routeStub((url) => url.includes("/api/v3/account")
    ? ok({ balances: [] })
    : ok({}));
  await assert.rejects(binanceAdapter.fetch!(CREDS, {}), /Funding wallet was not a list/);
  assert.equal(calls.length, 2, "the unanswered Funding wallet was silently read as zero");
});

test("full history starts at Binance launch in 90-day windows, discovers reverse pairs, and costs BTCUSDT from FX without rewards", async () => {
  fullSyncStub();
  const result = await binanceAdapter.fetch!(CREDS, {});
  const windows = calls.map(({ url }) => new URL(url)).filter((u) => u.pathname.endsWith("/deposit/hisrec"));
  const withdrawalWindows = calls.map(({ url }) => new URL(url)).filter((u) => u.pathname.endsWith("/withdraw/history"));
  const fiatWindows = calls.map(({ url }) => new URL(url)).filter((u) => u.pathname.endsWith("/fiat/orders"));
  assert.equal(Number(windows[0]!.searchParams.get("startTime")), launch);
  assert.ok(fiatWindows.every((u) => Number(u.searchParams.get("beginTime")) === launch));
  assert.ok(windows.every((u) => Number(u.searchParams.get("endTime")) - Number(u.searchParams.get("startTime")) < 90 * 86_400_000));
  assert.ok(withdrawalWindows.every((u) => Number(u.searchParams.get("endTime")) - Number(u.searchParams.get("startTime")) < 90 * 86_400_000));
  assert.ok(calls.some(({ url }) => new URL(url).pathname.endsWith("/myTrades")
    && new URL(url).searchParams.get("symbol") === "ETHADA"), "ADA was only considered as a quote asset and ETHADA was missed");
  const fxUrl = calls.map(({ url }) => new URL(url)).find((u) => u.hostname === "api.frankfurter.dev")!;
  const fxFrom = /\/(\d{4}-\d{2}-\d{2})\.\./.exec(fxUrl.pathname)?.[1] ?? "";
  assert.ok(fxFrom <= "2020-01-02" && fxFrom >= "2019-12-28", `the FX range began at ${fxFrom}, not just before the earliest dated fill`);
  const buy = result.transactions.find((t) => t.externalId === "BTCUSDT-7");
  assert.ok(buy);
  assert.ok(buy.amount < 0, "the 2020 stablecoin fill was not costed from FX");
  assert.equal(calls.filter(({ url }) => new URL(url).pathname.endsWith("/exchangeInfo")).length, 1);
  assert.equal(result.warnings.filter((w) => /DEAD: no readable spot history/.test(w)).length, 1);
});

test("A FIRST FILL ON A DAY THE ECB DID NOT PUBLISH is costed from the rate before it", async () => {
  /* The FX range used to begin ON the earliest fill. A first fill on a weekend or
     holiday then had no rate on or before its day, both legs were dropped, and the
     coin's Lots never again matched its balance. */
  fullSyncStub({ fxOnlyOn: "2019-12-31" });
  const result = await binanceAdapter.fetch!(CREDS, {});
  const buy = result.transactions.find((t) => t.externalId === "BTCUSDT-7");
  assert.ok(buy, "the first stablecoin fill was dropped for want of a rate on its day");
  assert.ok(buy.amount < 0);
});

test("a Frankfurter failure produces one explicit FX warning", async () => {
  fullSyncStub({ fxFails: true });
  const result = await binanceAdapter.fetch!(CREDS, {});
  assert.equal(result.warnings.filter((w) => /FX history could not be read/i.test(w)).length, 1);
});

test("zero balances do not trigger pair scans or per-row warnings", async () => {
  fullSyncStub({ zeroRows: 500 });
  const result = await binanceAdapter.fetch!(CREDS, {});
  assert.equal(calls.filter(({ url }) => new URL(url).pathname.endsWith("/myTrades")).length, 0);
  assert.ok(result.warnings.length <= 5, `${result.warnings.length} warnings for 500 zero balances`);
});

test("reward IDs remain stable across repeated syncs", async () => {
  fullSyncStub({ withReward: true });
  const first = await binanceAdapter.fetch!(CREDS, {});
  mock.restoreAll();
  calls = [];
  fullSyncStub({ withReward: true });
  const second = await binanceAdapter.fetch!(CREDS, {});
  assert.equal(first.transactions.filter((t) => t.description.startsWith("REWARD ")).length, 1, "the reward was not imported");
  assert.deepEqual(first.transactions.filter((t) => t.description.startsWith("REWARD ")).map((t) => t.externalId),
    second.transactions.filter((t) => t.description.startsWith("REWARD ")).map((t) => t.externalId));
});

test("AN EARN REWARD WITH NO POSITION ID IS IMPORTED, under the same id every sync", async () => {
  /* Found on a real account: a reward row carried neither projectId nor positionId,
     and the id check stopped the whole sync. The reward is real money received. */
  const sync = async () => {
    mock.restoreAll(); calls = [];
    fullSyncStub({ lockedRewardWithoutPosition: true });
    return (await binanceAdapter.fetch!(CREDS, {})).transactions.filter((t) => t.description.startsWith("REWARD "))
      .map((t) => t.externalId);
  };
  const first = await sync();
  assert.equal(first.length, 1);
  assert.deepEqual(await sync(), first);
});

test("a full 1000-trade page advances fromId and fetches the following page", async () => {
  fullSyncStub({ exactPage: true });
  await binanceAdapter.fetch!(CREDS, {});
  const pages = calls.map(({ url }) => new URL(url)).filter((u) => u.pathname.endsWith("/myTrades")
    && u.searchParams.get("symbol") === "BTCUSDT").map((u) => u.searchParams.get("fromId"));
  assert.deepEqual(pages, ["0", "1000"]);
});

test("failed fiat orders are dropped from imported transactions", async () => {
  fullSyncStub({ failedFiat: true });
  const result = await binanceAdapter.fetch!(CREDS, {});
  assert.equal(result.transactions.some((t) => t.externalId === "fiat-failed-order"), false);
});

test("A CONVERT WINDOW THAT SAYS MORE REMAINS IS SPLIT AND RE-QUERIED, and its order is kept once", async () => {
  /* The sync ends at "now", so the window holding the order is only three days long: the
     threshold has to sit below that for the split to happen at all. */
  fullSyncStub({ convertOrder: true, convertSplitAbove: 2 * 86_400_000 });
  const result = await binanceAdapter.fetch!(CREDS, {});
  const holding = calls.map(({ url }) => new URL(url)).filter((u) => u.pathname.endsWith("/tradeFlow")
    && Number(u.searchParams.get("startTime")) <= fillTime && fillTime <= Number(u.searchParams.get("endTime")));
  assert.ok(holding.length > 1, "the window was not re-queried");
  assert.equal(result.transactions.filter((t) => t.externalId === "convert-c1-coin").length, 1, "the order was kept twice, or lost");
  assert.equal(result.warnings.filter((w) => /more data|continuation/i.test(w)).length, 0, "a split window still warned");
});

test("A CONVERT WINDOW THAT NEVER STOPS SAYING MORE REMAINS FAILS THE SYNC, after a capped number of splits", async () => {
  fullSyncStub({ convertAlwaysMore: true });
  await assert.rejects(binanceAdapter.fetch!(CREDS, {}), /Convert history for 2017-07-14 still has more/);
  const requests = calls.filter(({ url }) => new URL(url).pathname.endsWith("/tradeFlow")).length;
  assert.ok(requests > 1 && requests <= 1024, `${requests} requests for one window: the splitting is not capped`);
});

test("THE SYNC TIME IS STATED AS THE SAME FOR EVERY SYNC, not only the first", () => {
  /* Asked for on khipu-private#391's review: the note must say the time recurs, not only on the first pull. */
  const note = binanceAdapter.backfill?.note ?? "";
  assert.match(note, /about ten to fifteen minutes, every time/);
  assert.doesNotMatch(note, /first (sync|import|pull|run)/i);
});

test("UID-weighted calls are paced against the account's budget, not the IP's", () => {
  /* The IP budget (6,000/min) made one withdraw-history window wait three
     minutes and a small account's sync about three hours. Against the UID
     budget (180,000/min) the same window waits six seconds. */
  assert.equal(savedPacing.uid * 18_000, 6_000);
  assert.equal(savedPacing.uid * 3_000, 1_000);
});

test("A CONVERT ORDER ON A WINDOW BOUNDARY IS KEPT ONCE, whether Binance's endTime is inclusive or not", async () => {
  /* Whether endTime is inclusive is undocumented. With windows that met at
     end + 1, an exclusive endTime silently dropped an order at the boundary's
     last millisecond. Windows now share that millisecond and dedupe by orderId. */
  for (const convertEndExclusive of [true, false]) {
    mock.restoreAll(); calls = [];
    fullSyncStub({ convertOrder: true, convertOrderTime: launch + 30 * 86_400_000 - 1, convertEndExclusive });
    const result = await binanceAdapter.fetch!(CREDS, {});
    assert.equal(result.transactions.filter((t) => t.externalId === "convert-c1-coin").length, 1,
      `endTime ${convertEndExclusive ? "exclusive" : "inclusive"}: the boundary order was lost or doubled`);
  }
});

test("A CONVERT ORDER ID PAST 2^53 IS KEPT DIGIT FOR DIGIT, not rounded and refused", async () => {
  /* Found in testing: Binance's Convert orderId is an 18-digit JSON number.
     res.json() rounded it to the nearest double, which failed the safe-integer check and
     stopped the whole sync with "Convert order id was missing or malformed". Rounded and
     accepted would have been worse: two orders could share one externalId. */
  fullSyncStub({ convertOrder: true, convertOrderIdDigits: "918273645501928374" });
  const result = await binanceAdapter.fetch!(CREDS, {});
  assert.equal(result.transactions.filter((t) => t.externalId === "convert-918273645501928374-coin").length, 1);
});

test("A 451 WHOSE BODY STALLS STILL SAYS THE REGION, not \"no answer\"", { timeout: 5_000 }, async () => {
  const saved = requestTimeout.ms;
  requestTimeout.ms = 20;
  try {
    stub(new Response(new ReadableStream({ start() { /* never closes */ } }), { status: 451 }));
    const r = await binanceAdapter.test!(CREDS);
    assert.match(r.ok ? "" : r.error, /Binance\.com does not serve this region/);
  } finally {
    requestTimeout.ms = saved;
  }
});

test("A RATE LIMIT NAMES A TIME OR A WAIT, never a header the reader cannot see", async () => {
  routeStub(() => new Response("", { status: 429, headers: { "Retry-After": "0" } }));
  const r = await binanceAdapter.test!(CREDS);
  assert.doesNotMatch(r.ok ? "" : r.error, /Retry-After/);
  assert.match(r.ok ? "" : r.error, /HTTP 429/);
});

test("A STALLED PRICE LOOKUP FAILS THE SYNC as unreachable, not a raw abort and not a coin at no value", { timeout: 5_000 }, async () => {
  /* The price provider timed out with a bare DOMException, so the reader saw "The operation
     was aborted due to timeout"; and a per-coin stall became a warning while holdings were
     still called complete, the stall-versus-missing-pair bug this PR fixes in Kraken. */
  const saved = requestTimeout.ms;
  requestTimeout.ms = 20;
  try {
    fullSyncStub({ stall: "/ticker/price" });
    await assert.rejects(binanceAdapter.fetch!(CREDS, {}), (e: unknown) => {
      assert.ok(e instanceof Error);
      assert.match(e.message, /^Could not reach Binance: no answer within/);
      assert.notEqual(e.name, "TimeoutError", "a raw abort reached the reader");
      return true;
    });
  } finally {
    requestTimeout.ms = saved;
  }
});

test("A PAIR BINANCE NO LONGER LISTS IS NAMED when the coin's trades do not explain its balance", async () => {
  /* ETH bought on ETHBUSD, a pair since delisted: the coin is still listed elsewhere, so the
     refusal was swallowed and the only trace was an unexplained gap in the trades. */
  fullSyncStub({ btcHeld: "0.3" });
  const result = await binanceAdapter.fetch!(CREDS, {});
  assert.ok(result.warnings.some((w) => /^BTC: .*BTCBUSD/.test(w)), result.warnings.join("\n"));
});

test("A COIN WHOSE TRADES EXPLAIN ITS BALANCE NAMES NO UNREADABLE PAIR", async () => {
  fullSyncStub();
  const result = await binanceAdapter.fetch!(CREDS, {});
  assert.ok(!result.warnings.some((w) => /BTCBUSD/.test(w)), "a refused pair was named for a coin nothing is missing from");
});

test("A FIAT WITHDRAWAL TAKES ITS FEE FROM THE ACCOUNT TOO: Binance's amount is net of it", async () => {
  /* Binance's docs: `amount` is the "actual amount (after fee deduction)". For a deposit
     that is what arrived; for a withdrawal the account paid that plus the fee. */
  fullSyncStub({ fiatOrder: { kind: "1", amount: "999", totalFee: "1" } });
  const out = await binanceAdapter.fetch!(CREDS, {});
  assert.equal(out.transactions.find((t) => t.externalId === "fiat-f1")?.amount, -1000);
});

test("A FIAT DEPOSIT IS BOOKED AT WHAT ARRIVED, which is Binance's amount, already net of the fee", async () => {
  fullSyncStub({ fiatOrder: { kind: "0", amount: "999", totalFee: "1" } });
  const out = await binanceAdapter.fetch!(CREDS, {});
  assert.equal(out.transactions.find((t) => t.externalId === "fiat-f1")?.amount, 999);
});

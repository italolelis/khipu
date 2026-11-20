import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { fetchFxSeries } from "../fx";
import { requestTimeout } from "@/lib/sources/timeout";

/* The Binance sync fetches its FX series after the whole trade walk. With no
   deadline here, a stalled Frankfurter held that sync open for as long as the
   socket stayed half-open, after every other request had been bounded. */

afterEach(() => mock.restoreAll());

test("A stalled FX request rejects instead of hanging", { timeout: 5_000 }, async () => {
  const saved = requestTimeout.ms;
  requestTimeout.ms = 0;
  try {
    mock.method(globalThis, "fetch", (_input: string | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      }));
    await assert.rejects(fetchFxSeries("USD", "2026-01-01", "2026-01-05"));
  } finally {
    requestTimeout.ms = saved;
  }
});

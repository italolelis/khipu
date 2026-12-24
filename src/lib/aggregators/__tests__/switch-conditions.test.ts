import assert from "node:assert/strict";
import { test } from "node:test";
import type { RouteComparison } from "@/domain/aggregator";
import { RATE_LIMIT_WINDOW_DAYS, refusalSentence, switchConditions, type SwitchFacts } from "../switch-conditions";

/* The pure conditions, with the clock a parameter. Invented figures. */
const DAY = 86_400;
const NOW = Date.UTC(2026, 11, 9) / 1000;
const iso = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

const line = (over: Partial<RouteComparison> = {}): RouteComparison => ({
  accountId: "a1", day: "2026-11-02", comparedOn: iso(NOW - 30 * DAY), apiRows: 1, apiSum: -5, aggregatorRows: 1, aggregatorSum: -5,
  apiBalance: null, aggregatorBalance: null, apiInternal: 0, aggregatorInternal: 0, ...over,
});

const facts = (over: Partial<SwitchFacts> = {}): SwitchFacts => ({
  connect: { state: "connected", consentActive: true, lastSyncedAt: NOW, reported: true, accounts: 1 },
  verdict: { passed: true, summary: "Passed." } as SwitchFacts["verdict"],
  lines: [line()], rateLimitedAt: null, now: NOW, ...over,
});

const of = (f: SwitchFacts, key: string) => switchConditions(f).find((c) => c.key === key)!;

test("CONDITION 3: NOTHING TO CHECK PASSES WHEN NEITHER ROUTE FLAGGED A TRANSFER", () => {
  const c = of(facts(), "internal");
  assert.equal(c.met, true);
  assert.match(c.detail, /^Nothing to check/);
});

test("CONDITION 3: A TRANSFER ONE ROUTE FLAGS AND THE OTHER DOES NOT FAILS, EITHER WAY ROUND", () => {
  const lost = of(facts({ lines: [line({ apiInternal: 2, aggregatorInternal: 1 })] }), "internal");
  assert.equal(lost.met, false);
  assert.match(lost.detail, /1 of 2 transfers the API flags as internal would not be flagged/);
  const extra = of(facts({ lines: [line({ apiInternal: 0, aggregatorInternal: 1 })] }), "internal");
  assert.equal(extra.met, false);
  assert.match(extra.detail, /flags 1 transfer as internal that the API does not/);
  assert.equal(of(facts({ lines: [line({ apiInternal: 3, aggregatorInternal: 3 })] }), "internal").met, true);
});

test("CONDITION 4: A REFUSAL BLOCKS ONLY WITHIN THE LAST FOURTEEN DAYS OF COMPARING", () => {
  const first = iso(NOW - 40 * DAY);
  const lines = [line({ comparedOn: first })];
  assert.equal(of(facts({ lines, rateLimitedAt: NOW - 3 * DAY }), "rateLimit").met, false, "three days ago blocks");
  assert.equal(of(facts({ lines, rateLimitedAt: NOW - (RATE_LIMIT_WINDOW_DAYS - 1) * DAY }), "rateLimit").met, false);
  const old = of(facts({ lines, rateLimitedAt: NOW - (RATE_LIMIT_WINDOW_DAYS + 2) * DAY }), "rateLimit");
  assert.equal(old.met, true, "a refusal from long ago no longer blocks");
  assert.equal(RATE_LIMIT_WINDOW_DAYS, 14);
  /* And a refusal before the first comparison is not during the trial at all. */
  assert.equal(of(facts({ lines: [line({ comparedOn: iso(NOW - 2 * DAY) })], rateLimitedAt: NOW - 5 * DAY }), "rateLimit").met, true);
});

test("CONDITION 5 HOLDS ON THE FREE TIER AND SAYS SO", () => {
  const c = of(facts(), "cost");
  assert.equal(c.met, true);
  assert.equal(c.detail, "Free (restricted) tier: no running cost.");
});

test("THE REFUSAL NAMES THE BANK IT IS ABOUT, NOT A FIXED ONE", () => {
  const failing = switchConditions(facts({ lines: [line({ apiInternal: 1, aggregatorInternal: 0 })] }));
  const s = refusalSentence(failing, "Example Bank")!;
  assert.match(s, /^Example Bank stays on its API for now\./);
  assert.doesNotMatch(s, /bunq/);
  assert.equal(refusalSentence(switchConditions(facts()), "Example Bank"), null);
});

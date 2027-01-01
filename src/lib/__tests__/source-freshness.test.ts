import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_STALE_DAYS, sourceFreshness, type FreshnessAccount,
} from "@/lib/source-freshness";

/* ---------------------------------------------------------------------------
   SOURCE STALENESS (#103, ADR-0038): a pure function of each account's latest
   day, today and a threshold, and the one thing both the Sources hero and the
   rail's count read. Asserted at its edges, because a threshold is where an
   off-by-one lives and a count that says "1 out of date" over a Source that is current
   is the kind of wrong a reader acts on.

   EVERY DATE IS INVENTED and `today` is passed in: the function reads no clock.
--------------------------------------------------------------------------- */

const TODAY = "2026-06-30";

const acct = (over: Partial<FreshnessAccount> = {}): FreshnessAccount => ({
  source: "ing", label: "ING", route: "csv", latest: "2026-06-29", ...over,
});

test("NO ACCOUNTS AT ALL: nothing is stale, and there is nothing to lead with", () => {
  const f = sourceFreshness([], TODAY);
  assert.deepEqual(f.stale, []);
  assert.deepEqual(f.sources, []);
  assert.deepEqual(f.headline, { kind: "none" });
});

test("A SOURCE WITH ACCOUNTS BUT NO ROWS HAS NO AGE, so it is not stale and is named as undated", () => {
  /* Nothing has arrived, which is a gap in the data and not a late delivery:
     counting it would put a number in the rail that importing nothing in
     particular cannot clear. It is listed instead, so it is not silent. */
  const f = sourceFreshness([acct({ latest: null })], TODAY);
  assert.deepEqual(f.stale, []);
  assert.deepEqual(f.undated, ["ING"]);
  assert.deepEqual(f.headline, { kind: "none" });
});

test("EXACTLY AT THE THRESHOLD IS STILL CURRENT; ONE DAY PAST IT IS STALE", () => {
  /* "Stale" means older than the threshold, so a threshold of 14 days tolerates a
     latest day fourteen days ago. */
  const atEdge = sourceFreshness([acct({ latest: "2026-06-16" })], TODAY, { file: 14 });
  assert.equal(atEdge.sources[0]!.ageDays, 14);
  assert.equal(atEdge.stale.length, 0);
  assert.deepEqual(atEdge.headline, { kind: "current", latest: "2026-06-16" });

  const past = sourceFreshness([acct({ latest: "2026-06-15" })], TODAY, { file: 14 });
  assert.equal(past.sources[0]!.ageDays, 15);
  assert.equal(past.stale.length, 1);
});

test("ALL CURRENT: the headline is the newest day anywhere, not an age", () => {
  const f = sourceFreshness([
    acct({ latest: "2026-06-27" }),
    acct({ source: "ibkr", label: "Interactive Brokers", route: "api", latest: "2026-06-29" }),
  ], TODAY);
  assert.deepEqual(f.stale, []);
  assert.deepEqual(f.headline, { kind: "current", latest: "2026-06-29" });
});

test("THE HEADLINE NAMES THE OLDEST SOURCE AND ITS AGE, and the count is every stale one", () => {
  const f = sourceFreshness([
    acct({ source: "a", label: "Alpha", latest: "2026-05-01" }),
    acct({ source: "b", label: "Beta", latest: "2026-06-01" }),
    acct({ source: "c", label: "Gamma", latest: "2026-06-29" }),
  ], TODAY, { file: 14 });
  assert.deepEqual(f.headline, { kind: "stale", label: "Alpha", ageDays: 60, latest: "2026-05-01" });
  assert.deepEqual(f.stale.map((s) => s.label), ["Alpha", "Beta"], "oldest first");
  assert.equal(f.stale.length, 2);
});

test("A SOURCE IS AS CURRENT AS ITS NEWEST ACCOUNT: a dormant pot does not make the bank stale", () => {
  /* One statement or one sync covers every account of an institution, so a savings
     pot that has had no movement for a year says nothing about whether the Source
     delivered. Judged per account, the pot would sit in the rail for ever. */
  const f = sourceFreshness([
    acct({ latest: "2025-06-30" }),
    acct({ latest: "2026-06-29" }),
  ], TODAY);
  assert.equal(f.sources.length, 1);
  assert.equal(f.sources[0]!.latest, "2026-06-29");
  assert.deepEqual(f.stale, []);
});

test("AN ACCOUNT ADDED BY HAND NEVER GOES STALE: no Route is late for it", () => {
  /* Nothing will ever bring it up to date, and the reader cannot "act" on a count
     about it except by inventing a row, so it would be a badge that means nothing.
     It is simply not a Source. */
  const f = sourceFreshness([
    acct({ source: "", label: "Added by hand", route: "manual", latest: "2020-01-01" }),
  ], TODAY);
  assert.deepEqual(f.stale, []);
  assert.deepEqual(f.sources, []);
  assert.deepEqual(f.undated, []);
  assert.deepEqual(f.headline, { kind: "none" });
});

test("A DAY IN THE FUTURE IS AGE ZERO, not a negative age", () => {
  const f = sourceFreshness([acct({ latest: "2026-07-02" })], TODAY);
  assert.equal(f.sources[0]!.ageDays, 0);
  assert.deepEqual(f.stale, []);
});

const daysAgo = (days: number) =>
  new Date(Date.UTC(2026, 5, 30) - days * 86_400_000).toISOString().slice(0, 10);

test("EACH ROUTE HAS ITS NAMED DEFAULT, and a nonsense threshold falls back to it", () => {
  const file = (days: number) => acct({ latest: daysAgo(days) });
  const sync = (days: number) => acct({ source: "bunq", label: "bunq", route: "api", latest: daysAgo(days) });
  assert.equal(sourceFreshness([file(DEFAULT_STALE_DAYS.file)], TODAY).stale.length, 0);
  assert.equal(sourceFreshness([file(DEFAULT_STALE_DAYS.file + 1)], TODAY).stale.length, 1);
  assert.equal(sourceFreshness([sync(DEFAULT_STALE_DAYS.sync)], TODAY).stale.length, 0);
  assert.equal(sourceFreshness([sync(DEFAULT_STALE_DAYS.sync + 1)], TODAY).stale.length, 1);
  assert.equal(sourceFreshness([file(DEFAULT_STALE_DAYS.file + 1)], TODAY, { file: Number.NaN }).stale.length, 1);
  assert.equal(sourceFreshness([sync(DEFAULT_STALE_DAYS.sync)], TODAY, { sync: -3 }).stale.length, 0);
});

test("A MONTHLY STATEMENT IS NOT STALE A FORTNIGHT ON, a quiet sync is", () => {
  /* The owner's call (#113): the first version had one threshold of fourteen days, and
     a Source read from monthly Statements was "stale" for half of every month. Twenty
     days is past a week of sync and well inside a Statement's month. */
  const f = sourceFreshness([
    acct({ source: "amex", label: "Amex", route: "csv", latest: daysAgo(20) }),
    acct({ source: "bunq", label: "bunq", route: "api", latest: daysAgo(20) }),
  ], TODAY);
  assert.deepEqual(f.stale.map((s) => [s.label, s.route]), [["bunq", "sync"]]);
});

test("A SOURCE WITH ANY ACCOUNT ON SYNC IS JUDGED AS SYNC", () => {
  /* Its newest day dates it; a file account beside a synced one must not lend the
     Connection a month of grace it has not earned. */
  const f = sourceFreshness([
    acct({ source: "bunq", label: "bunq", route: "csv", latest: daysAgo(10) }),
    acct({ source: "bunq", label: "bunq", route: "api", latest: daysAgo(12) }),
  ], TODAY);
  assert.equal(f.sources[0]!.route, "sync");
  assert.equal(f.stale.length, 1);
});

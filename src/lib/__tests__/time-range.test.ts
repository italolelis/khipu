import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDate } from "@/lib/format";
import {
  axisTick, CRYPTO_WAITING, RANGE_AXIS, RANGE_KEYS, RANGE_LABEL, RETURNS_SCOPE, TODAY_SINCE, type RangeKey,
} from "../time-range";

/* The shared range definition, apart from any chart. The date axis is the
   reader's LOCAL day, and UTC hides a UTC-slice bug, so this file pins a zone
   ahead of UTC. node:test runs each file in its own process. */
process.env.TZ = "Pacific/Auckland";

test("the test runs ahead of UTC, so a UTC slice cannot pass", () => {
  assert.equal(new Date("2026-03-01T23:30:00Z").getDate(), 2);
});

test("the keys and labels are Day, Week, Month, Year, in that order", () => {
  assert.deepEqual([...RANGE_KEYS], ["day", "week", "month", "year"]);
  assert.deepEqual(RANGE_KEYS.map((k) => RANGE_LABEL[k]), ["Day", "Week", "Month", "Year"]);
});

test("every per-key map has an entry for all four keys", () => {
  for (const map of [RANGE_LABEL, RANGE_AXIS, TODAY_SINCE] as Array<Record<RangeKey, string>>) {
    assert.deepEqual(Object.keys(map).sort(), [...RANGE_KEYS].sort());
    for (const k of RANGE_KEYS) assert.ok(map[k], `${k} has a value`);
  }
});

test("Returns' scope names each window in plain words, for all four keys", () => {
  assert.deepEqual(
    RANGE_KEYS.map((k) => RETURNS_SCOPE[k]),
    ["one day", "one week", "one month", "one year"],
  );
  assert.deepEqual(Object.keys(RETURNS_SCOPE).sort(), [...RANGE_KEYS].sort());
});

test("the axis style follows the span: clock, day and time, then dates", () => {
  assert.deepEqual(RANGE_KEYS.map((k) => RANGE_AXIS[k]), ["clock", "dayAndTime", "date", "date"]);
});

test("Today's since-wording names the previous close for Day and the range's close otherwise", () => {
  assert.equal(TODAY_SINCE.day, "the previous close");
  for (const k of ["week", "month", "year"] as const) assert.equal(TODAY_SINCE[k], "the close before the range");
});

test("Crypto's waiting phrase names the span in plain words for all four keys", () => {
  assert.deepEqual(RANGE_KEYS.map((k) => CRYPTO_WAITING[k]), ["the day", "the week", "the month", "the year"]);
  for (const k of RANGE_KEYS) assert.ok(!/last/i.test(CRYPTO_WAITING[k]), `${k}: never "the last Week"`);
});

test("a 'date' tick is the reader's LOCAL day through formatDate, never a clock", () => {
  /* 23:30Z on 1 March is already 2 March in Auckland and still 1 March in
     Lisbon. Built from local getters so the expectation holds in any zone. */
  for (const t of ["2026-03-01T23:30:00Z", "2026-07-15T00:00:00Z", "2026-12-31T12:00:00Z"]) {
    const d = new Date(t);
    const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    for (const fmt of ["iso", "dmy-dot", "mdy-slash", "long"] as const) {
      const tick = axisTick("date", t, fmt);
      assert.equal(tick, formatDate(local, fmt));
      assert.ok(!tick.includes("00:00"), `${t} in ${fmt} is a date, not a clock`);
    }
  }
});

test("two date formats give two spellings of the same day", () => {
  assert.notEqual(axisTick("date", "2026-03-01T12:00:00Z", "iso"), axisTick("date", "2026-03-01T12:00:00Z", "dmy-dot"));
});

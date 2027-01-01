import assert from "node:assert/strict";
import { test } from "node:test";
import { timeChoiceOf, timeChoices } from "@/lib/transactions/time-choice";

const span = (today: string, key: string) => {
  const c = timeChoices(today).find((x) => x.key === key)!;
  return [c.from, c.to];
};

test("each span is whole calendar months, across a year's end and in February", () => {
  assert.deepEqual(span("2026-12-31", "month"), ["2026-12-01", "2026-12-31"]);
  assert.deepEqual(span("2026-01-15", "last-month"), ["2025-12-01", "2025-12-31"]);
  assert.deepEqual(span("2026-01-15", "3-months"), ["2025-10-01", "2025-12-31"]);
  assert.deepEqual(span("2028-03-31", "last-month"), ["2028-02-01", "2028-02-29"]);
  assert.deepEqual(span("2026-06-10", "last-year"), ["2025-01-01", "2025-12-31"]);
});

test("a span the reader did not pick from the list is not given one of its names", () => {
  const choices = timeChoices("2026-12-31");
  assert.equal(timeChoiceOf(choices)?.key, "any");
  assert.equal(timeChoiceOf(choices, "2026-11-01", "2026-11-30")?.key, "last-month");
  assert.equal(timeChoiceOf(choices, "2026-03-02", "2026-03-09"), undefined);
  assert.equal(timeChoiceOf(choices, "2026-11-01"), undefined, "one end alone is another set");
});

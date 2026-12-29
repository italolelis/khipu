import assert from "node:assert/strict";
import { test } from "node:test";
import { InvalidMonthRange, MAX_RANGE_MONTHS, monthRange } from "@/lib/month-range";

test("A RANGE IS BOTH MONTHS OR NEITHER, IN ORDER, AND NO LONGER THAN THE CAP", () => {
  assert.equal(monthRange(undefined, undefined), undefined);
  assert.deepEqual(monthRange("2026-01", "2026-01"), { from: "2026-01", to: "2026-01" });
  assert.equal(MAX_RANGE_MONTHS, 36);
  assert.deepEqual(monthRange("2023-02", "2026-01"), { from: "2023-02", to: "2026-01" }, "36 months, both included");
  for (const [from, to] of [
    ["2026-01", undefined], [undefined, "2026-01"], ["2026-02", "2026-01"], ["2026-13", "2027-01"],
    ["2026-1", "2026-02"], ["2023-01", "2026-01"],
  ] as const) {
    assert.throws(() => monthRange(from, to), InvalidMonthRange, `${from}..${to}`);
  }
});

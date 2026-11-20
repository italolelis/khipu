import assert from "node:assert/strict";
import { test } from "node:test";

/* ---------------------------------------------------------------------------
   `splitMoment` MUST NOT DEPEND ON THE PROCESS'S TIME ZONE.

   Its callers are client components that are also rendered on the server, so a
   local-zone reading gave the server's day and clock in the HTML and the browser's on
   hydration: a mismatch, and a different calendar day within hours of midnight. The
   reading is UTC, stable on both sides. The zone is changed at run time here, which
   is what makes the test fail under the old implementation.
--------------------------------------------------------------------------- */
const { splitMoment, formatMoment } = await import("@/lib/format");

/* 2026-03-01 23:30 UTC: already the 2nd in Berlin-and-east, still the 1st in New York. */
const MOMENT = Date.UTC(2026, 2, 1, 23, 30) / 1000;

test("THE DAY AND CLOCK ARE THE SAME IN EVERY TIME ZONE", () => {
  const was = process.env.TZ;
  try {
    const seen = ["UTC", "Asia/Tokyo", "America/New_York"].map((tz) => {
      process.env.TZ = tz;
      return splitMoment(MOMENT);
    });
    for (const s of seen) assert.deepEqual(s, { day: "2026-03-01", time: "23:30" });
    process.env.TZ = "Asia/Tokyo";
    assert.equal(formatMoment(MOMENT, "iso", true), "2026-03-01 23:30");
  } finally {
    if (was === undefined) delete process.env.TZ; else process.env.TZ = was;
  }
});

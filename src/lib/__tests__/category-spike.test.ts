import assert from "node:assert/strict";
import { test } from "node:test";
import { categorySpikes } from "@/lib/category-spike";
import type { CategoryMonth } from "@/domain/reporting";

/* ---------------------------------------------------------------------------
   The spike detector, against literal months.

   PURE OVER ROWS, so every case here is written out rather than arranged in a
   database — the same reason `verdict.test.ts` can exist. What is being
   guarded is a set of judgements that all look like tuning and are not:

     the baseline excludes the month under test   or the figure is circular
     the current month is never a candidate       or three days beats a month
     a category that has been this high before    or lumpy reads as spiking
       is not spiking
--------------------------------------------------------------------------- */

const rows = (
  name: string, months: Record<string, number>, categoryId = name.toLowerCase(),
): CategoryMonth[] =>
  Object.entries(months).map(([month, spent]) => ({
    categoryId, name, bucket: "variable", month, spent,
  }));

const THIS_MONTH = { thisMonth: "2026-09" };

test("A MONTH WELL OVER THE CATEGORY'S OWN BASELINE IS A SPIKE", () => {
  const [s] = categorySpikes(rows("Groceries", {
    "2026-03": 290, "2026-04": 300, "2026-05": 280, "2026-06": 295, "2026-07": 285,
    "2026-08": 497,
  }), THIS_MONTH);

  assert.ok(s, "no spike found");
  assert.equal(s.month, "2026-08");
  assert.equal(s.spent, 497);
  assert.equal(s.months, 5, "the baseline must not count the month under test");
  assert.ok(s.pct > 60 && s.pct < 80, `expected roughly 70% over, got ${s.pct}%`);
});

test("THE BASELINE EXCLUDES THE SPIKE, which is the arithmetic every app gets wrong", () => {
  /* Five months at 100 and one at 400. Including the spike, the mean is 150 and
     the month reads as 167% over. Excluding it, the baseline is 100 and the
     month is 300% over — which is what actually happened. The inflated baseline
     is not merely less precise; it is partly made of the thing being measured. */
  const [s] = categorySpikes(rows("Dining", {
    "2026-03": 100, "2026-04": 100, "2026-05": 100, "2026-06": 100, "2026-07": 100,
    "2026-08": 400,
  }), THIS_MONTH);

  assert.ok(s);
  assert.equal(s.typical, 100, "the candidate month leaked into its own baseline");
  assert.equal(s.overBy, 300);
  assert.equal(s.pct, 300);
});

test("THE CURRENT MONTH IS NEVER THE CANDIDATE, because it is three days long", () => {
  /* September is partial. Left in, a category with one large charge on the 1st
     would be reported as a spike against a full month's baseline — and the real
     August, which is complete and ordinary, would never be looked at. */
  const spikes = categorySpikes(rows("Travel", {
    "2026-03": 100, "2026-04": 110, "2026-05": 90, "2026-06": 105, "2026-07": 95,
    "2026-08": 100,
    "2026-09": 900,
  }), THIS_MONTH);

  assert.deepEqual(spikes, [], "the incomplete current month was treated as a finished one");
});

test("A LUMPY CATEGORY THAT HAS BEEN THIS HIGH BEFORE IS NOT SPIKING", () => {
  /* Insurance at 400 twice a year and 20 the rest of the time is not news when
     it hits 400 again. Firing every time is how a list becomes twelve amber
     badges — and the claim "the most this has ever cost in a month" is one the
     reader can check, which a volatility threshold is not. */
  const spikes = categorySpikes(rows("Insurance", {
    "2026-02": 20, "2026-03": 400, "2026-04": 20, "2026-05": 20, "2026-06": 20,
    "2026-07": 20, "2026-08": 400,
  }), THIS_MONTH);

  assert.deepEqual(spikes, []);
});

test("and one point higher than it has ever been IS news", () => {
  const [s] = categorySpikes(rows("Insurance", {
    "2026-02": 20, "2026-03": 400, "2026-04": 20, "2026-05": 20, "2026-06": 20,
    "2026-07": 20, "2026-08": 460,
  }), THIS_MONTH);

  assert.ok(s, "a genuine new high was suppressed along with the lumpiness");
  assert.equal(s.spent, 460);
});

test("TOO LITTLE HISTORY IS NOT A BASELINE", () => {
  const spikes = categorySpikes(rows("New thing", {
    "2026-06": 10, "2026-07": 12, "2026-08": 400,
  }), THIS_MONTH);

  assert.deepEqual(spikes, [], "three months of history was treated as a baseline");
});

test("A BIG PERCENTAGE OF A TINY CATEGORY IS NOT WORTH A ROW", () => {
  /* 2 to 12 is 500% over and is six euros. A findings list that says so has
     spent the reader's attention on nothing. */
  const spikes = categorySpikes(rows("Stamps", {
    "2026-03": 2, "2026-04": 2, "2026-05": 2, "2026-06": 2, "2026-07": 2,
    "2026-08": 12,
  }), THIS_MONTH);

  assert.deepEqual(spikes, []);
});

test("and a big amount that is barely over its own normal is not either", () => {
  /* Rent going from 2,000 to 2,100 is 100 euros and entirely unremarkable. */
  const spikes = categorySpikes(rows("Rent", {
    "2026-03": 2_000, "2026-04": 2_000, "2026-05": 2_000, "2026-06": 2_000,
    "2026-07": 2_000, "2026-08": 2_100,
  }), THIS_MONTH);

  assert.deepEqual(spikes, []);
});

test("SEVERAL SPIKES ARE RANKED BY MONEY, not by percentage", () => {
  /* Between two equally unusual months the larger one is read first. A list
     ordered by percentage puts a 500%-of-nothing above a real four-figure
     overspend. */
  const spikes = categorySpikes([
    ...rows("Small", {
      "2026-03": 60, "2026-04": 60, "2026-05": 60, "2026-06": 60, "2026-07": 60,
      "2026-08": 200,
    }),
    ...rows("Large", {
      "2026-03": 400, "2026-04": 400, "2026-05": 400, "2026-06": 400, "2026-07": 400,
      "2026-08": 900,
    }),
  ], THIS_MONTH);

  assert.deepEqual(spikes.map((s) => s.name), ["Large", "Small"]);
  assert.ok(spikes[0]!.pct < spikes[1]!.pct, "the fixture no longer tests the ordering it claims to");
});

test("SPEND FILED TWICE IN ONE MONTH IS ONE MONTH", () => {
  /* The query returns a row per category per month, but a caller merging two
     reads would hand over duplicates. Summing rather than overwriting is the
     difference between a spike and a silently halved month. */
  const [s] = categorySpikes([
    ...rows("Groceries", {
      "2026-03": 290, "2026-04": 300, "2026-05": 280, "2026-06": 295, "2026-07": 285,
    }),
    { categoryId: "groceries", name: "Groceries", bucket: "variable", month: "2026-08", spent: 250 },
    { categoryId: "groceries", name: "Groceries", bucket: "variable", month: "2026-08", spent: 247 },
  ], THIS_MONTH);

  assert.ok(s);
  assert.equal(s.spent, 497);
});

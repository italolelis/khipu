import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSankey, EXPANDED_CATEGORY_CAP, type SankeyGroup } from "../sankey-model";

/* ---------------------------------------------------------------------------
   What the cashflow Sankey shows, without a layout engine.

   Recharts decides where every node is drawn; this decides which nodes exist
   and what flows into what — the part that was ever wrong in a way a reader
   would act on. Literal months in, nodes and links out.
--------------------------------------------------------------------------- */

const fixed: SankeyGroup = {
  key: "fixed", label: "Fixed", total: 1_800, color: "var(--chart-1)",
  leaves: [{ name: "Rent", amount: 1_800 }],
};
const variable: SankeyGroup = {
  key: "variable", label: "Variable", total: 420, color: "var(--chart-3)",
  leaves: [
    { name: "Food & drinks › Coffee", amount: 90, family: "c4", familyLabel: "Food & drinks" },
    { name: "Food & drinks › Dining out", amount: 210, family: "c4", familyLabel: "Food & drinks" },
    { name: "Food & drinks (direct)", amount: 120, family: "c4", familyLabel: "Food & drinks" },
  ],
};
const base = { sourceLabel: "Net income", sourceTotal: 2_220, groups: [fixed, variable] };
const by = (m: ReturnType<typeof buildSankey>, kind: string) =>
  m.kinds.flatMap((k, i) => (k === kind ? [m.labels[i]!] : []));

test("A FAMILY THAT SPLITS GETS A NODE, and its parts flow out of it, named for that column", () => {
  const m = buildSankey(base, { expanded: "variable" });
  assert.deepEqual(by(m, "family"), ["Food & drinks"]);
  const family = m.kinds.indexOf("family");
  assert.equal(m.families[family], "c4");
  const out = m.links.filter((l) => l.source === family).map((l) => m.labels[l.target]);
  assert.deepEqual(out, ["Coffee", "Dining out", "directly filed"], // the fold's order, not the ranking's
    "a part repeated its parent's name under a node that already says it");
});

test("A CATEGORY WITH NO CHILDREN RUNS FROM ITS BUCKET, with no node of its own", () => {
  const m = buildSankey(base, { expanded: "fixed" });
  const rent = m.labels.indexOf("Rent");
  const from = m.links.find((l) => l.target === rent)!.source;
  assert.equal(m.kinds[from], "bucket", "a childless category grew a stub node");
  // and a family of one is a category, not a family
  const one = buildSankey({ ...base, groups: [{ ...variable, total: 90, leaves: [variable.leaves[0]!] }] }, { expanded: "variable" });
  assert.deepEqual(by(one, "family"), []);
});

test("PAYERS ARE A COLUMN ONLY WHEN THERE ARE SEVERAL", () => {
  assert.deepEqual(by(buildSankey({ ...base, sources: [{ source: "Salary", amount: 2_220 }] }), "payer"), []);
  const two = buildSankey({ ...base, sources: [{ source: "Salary", amount: 2_000 }, { source: "Rent in", amount: 220 }] });
  assert.deepEqual(by(two, "payer"), ["Salary", "Rent in"]);
});

test("EVERY EURO THAT ENTERS A NODE LEAVES IT — nothing is dropped between columns", () => {
  /* The opened group's nodes pass everything on; the others are ends, which is
     what two levels means. Each group is opened in turn. */
  for (const expanded of ["fixed", "variable"]) {
    const m = buildSankey(base, { expanded });
    m.nodes.forEach((_, i) => {
      if (m.kinds[i] === "leaf" || m.kinds[i] === "source") return;
      if (m.kinds[i] === "bucket" && !m.links.some((l) => l.source === i)) return;
      const into = m.links.filter((l) => l.target === i).reduce((n, l) => n + l.value, 0);
      const out = m.links.filter((l) => l.source === i).reduce((n, l) => n + l.value, 0);
      assert.equal(into, out, `${m.labels[i]} takes in ${into} and passes on ${out}`);
    });
    assert.equal(m.values[m.kinds.indexOf("source")], 2_220);
  }
});

test("NODES ARE NAMED BY ID, because names collide and are not CSS identifiers", () => {
  /* EvilCharts derives `--color-<name>-0` from a node's name, and Recharts keys
     nodes by it: "Food & drinks" is no identifier, and a category sharing a
     family's name would merge the two. */
  const m = buildSankey({ ...base, groups: [fixed, { ...variable, leaves: [...variable.leaves, { name: "Food & drinks", amount: 1 }] }] }, { expanded: "variable" });
  assert.ok(m.nodes.every((n) => /^n\d+$/.test(n.name)));
  assert.equal(new Set(m.nodes.map((n) => n.name)).size, m.nodes.length);
});

/* ---------------------------------------------------------------------------
   THE CAP (ADR-0039, #117). Two levels by default, one group opened at a time,
   at most six categories plus Other in it. The cap is the MODEL's, so what is
   asserted here is what the drawing is handed, never what it chose to omit.
--------------------------------------------------------------------------- */

/** A group of nine categories, amounts descending by 10 so the ranking is unambiguous. */
const crowded: SankeyGroup = {
  key: "variable", label: "Day-to-day", total: 450, color: "var(--chart-3)",
  leaves: Array.from({ length: 9 }, (_, i) => ({ name: `Cat ${i + 1}`, amount: 90 - i * 10 })),
};
const left: SankeyGroup = {
  key: "surplus", label: "Left over", total: 704, color: "var(--chart-4)", leaves: [],
};
const leafCount = (m: ReturnType<typeof buildSankey>) => m.kinds.filter((k) => k === "leaf").length;

test("TWO LEVELS BY DEFAULT: income to groups, and no category until a group is opened", () => {
  const m = buildSankey({ ...base, groups: [fixed, crowded, left] });
  assert.equal(leafCount(m), 0, "a category was drawn before anyone asked for one");
  assert.deepEqual(by(m, "bucket"), ["Fixed", "Day-to-day", "Left over"]);
  assert.equal(m.links.filter((l) => m.kinds[l.target] === "bucket").length, 3);
});

test("AN OPENED GROUP NEVER SHOWS MORE THAN SIX CATEGORIES PLUS OTHER", () => {
  const m = buildSankey({ ...base, groups: [fixed, crowded] }, { expanded: "variable" });
  assert.equal(EXPANDED_CATEGORY_CAP, 6);
  assert.equal(leafCount(m), 7, "the cap is seven leaves: six categories and Other");
  assert.deepEqual(by(m, "leaf").slice(0, 6), ["Cat 1", "Cat 2", "Cat 3", "Cat 4", "Cat 5", "Cat 6"],
    "the six kept are the largest, in order");
  assert.match(by(m, "leaf")[6]!, /^Other/);
});

test("OTHER IS THE SUM OF WHAT IT ABSORBED, so the group still adds up", () => {
  const m = buildSankey({ ...base, groups: [crowded] }, { expanded: "variable" });
  const other = m.links.find((l) => /^Other/.test(m.labels[l.target]!))!;
  assert.equal(other.value, 30 + 20 + 10, "Cat 7 + Cat 8 + Cat 9");
  const out = m.links.filter((l) => m.kinds[l.source] === "bucket").reduce((n, l) => n + l.value, 0);
  assert.equal(out, 450, "money entering the group leaves it, Other included");
});

test("THE CAP IS A PARAMETER, and a group within it has no Other", () => {
  const few = buildSankey({ ...base, groups: [fixed] }, { expanded: "fixed" });
  assert.deepEqual(by(few, "leaf"), ["Rent"]);
  const two = buildSankey({ ...base, groups: [crowded] }, { expanded: "variable", cap: 2 });
  assert.equal(leafCount(two), 3);
});

test("ONLY THE OPENED GROUP SHOWS ITS CATEGORIES, and Left over has none to show", () => {
  const m = buildSankey({ ...base, groups: [fixed, crowded, left] }, { expanded: "fixed" });
  assert.deepEqual(by(m, "leaf"), ["Rent"], "a second group was opened too");
  const open = buildSankey({ ...base, groups: [fixed, crowded, left] }, { expanded: "surplus" });
  assert.equal(leafCount(open), 0, "Left over is one figure, not a list");
});

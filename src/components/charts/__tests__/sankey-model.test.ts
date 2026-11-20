import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSankey, type SankeyGroup } from "../sankey-model";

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
  const m = buildSankey(base);
  assert.deepEqual(by(m, "family"), ["Food & drinks"]);
  const family = m.kinds.indexOf("family");
  assert.equal(m.families[family], "c4");
  const out = m.links.filter((l) => l.source === family).map((l) => m.labels[l.target]);
  assert.deepEqual(out, ["Coffee", "Dining out", "directly filed"],
    "a part repeated its parent's name under a node that already says it");
});

test("A CATEGORY WITH NO CHILDREN RUNS FROM ITS BUCKET, with no node of its own", () => {
  const m = buildSankey(base);
  const rent = m.labels.indexOf("Rent");
  const from = m.links.find((l) => l.target === rent)!.source;
  assert.equal(m.kinds[from], "bucket", "a childless category grew a stub node");
  // and a family of one is a category, not a family
  const one = buildSankey({ ...base, groups: [{ ...variable, total: 90, leaves: [variable.leaves[0]!] }] });
  assert.deepEqual(by(one, "family"), []);
});

test("PAYERS ARE A COLUMN ONLY WHEN THERE ARE SEVERAL", () => {
  assert.deepEqual(by(buildSankey({ ...base, sources: [{ source: "Salary", amount: 2_220 }] }), "payer"), []);
  const two = buildSankey({ ...base, sources: [{ source: "Salary", amount: 2_000 }, { source: "Rent in", amount: 220 }] });
  assert.deepEqual(by(two, "payer"), ["Salary", "Rent in"]);
});

test("EVERY EURO THAT ENTERS A NODE LEAVES IT — nothing is dropped between columns", () => {
  const m = buildSankey(base);
  m.nodes.forEach((_, i) => {
    if (m.kinds[i] === "leaf" || m.kinds[i] === "source") return;
    const into = m.links.filter((l) => l.target === i).reduce((n, l) => n + l.value, 0);
    const out = m.links.filter((l) => l.source === i).reduce((n, l) => n + l.value, 0);
    assert.equal(into, out, `${m.labels[i]} takes in ${into} and passes on ${out}`);
  });
  assert.equal(m.values[m.kinds.indexOf("source")], 2_220);
});

test("NODES ARE NAMED BY ID, because names collide and are not CSS identifiers", () => {
  /* EvilCharts derives `--color-<name>-0` from a node's name, and Recharts keys
     nodes by it: "Food & drinks" is no identifier, and a category sharing a
     family's name would merge the two. */
  const m = buildSankey({ ...base, groups: [fixed, { ...variable, leaves: [...variable.leaves, { name: "Food & drinks", amount: 1 }] }] });
  assert.ok(m.nodes.every((n) => /^n\d+$/.test(n.name)));
  assert.equal(new Set(m.nodes.map((n) => n.name)).size, m.nodes.length);
});

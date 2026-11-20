import assert from "node:assert/strict";
import { test } from "node:test";
import { linkLabel } from "../ui/recharts-tooltip";

/* A Sankey ribbon's tooltip printed "n0 - n20": Recharts names a link
   "<source> - <target>" from the node names, and the cashflow Sankey names its
   nodes by id so they are valid CSS identifiers. The label is resolved from
   both ends instead. */

const config = { n0: { label: "Net income" }, n20: { label: "Variable" } };

test("A LINK READS AS ITS TWO ENDS, by their labels", () => {
  assert.equal(linkLabel("n0 - n20", config), "Net income → Variable");
});

test("anything else is left alone", () => {
  assert.equal(linkLabel("n0", config), undefined, "a node is the caller's lookup, not this one");
  assert.equal(linkLabel("Rent - Car lease", config), undefined, "a name that merely contains a dash");
  assert.equal(linkLabel("n0 - n99", config), undefined, "one end unknown: no half-invented label");
});

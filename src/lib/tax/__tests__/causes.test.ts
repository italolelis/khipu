import assert from "node:assert/strict";
import { test } from "node:test";
import { causeGroups, causeSummary, firstFix } from "@/lib/tax/causes";
import type { WithheldCause } from "@/lib/tax/types";

/* ---------------------------------------------------------------------------
   WITHHELD CAUSES, AS A READER SEES THEM. Pure: causes in, groups and one-line
   summaries out. The case that made this exist: one line withheld by seventeen
   securities with no type, read as seventeen clauses and then the same fix
   again. Invented names.
--------------------------------------------------------------------------- */

const classify = { kind: "need", need: "tax-classification", label: "Choose what each security is" } as const;
const unclassified = (name: string): WithheldCause => ({
  about: { kind: "security", id: name.toLowerCase(), name },
  text: `${name} has no confirmed type, so the line its income belongs on is not known.`,
  group: "No confirmed type",
  fix: classify,
});

test("CAUSES THAT SHARE A FIX ARE ONE ENTRY, naming every subject once, with the fix once", () => {
  const causes = [unclassified("Acme"), unclassified("Globex"), unclassified("Initech"), unclassified("Acme")];
  const groups = causeGroups(causes);
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.headline, "No confirmed type");
  assert.deepEqual(groups[0]!.subjects, ["Acme", "Globex", "Initech"]);
  assert.deepEqual(groups[0]!.fix, classify);
  assert.equal(causeSummary(causes), "3 securities: no confirmed type.");
});

test("A CAUSE ALONE READS AS ITS OWN SENTENCE, and two different causes are two entries", () => {
  const alone: WithheldCause = { about: null, text: "The broker reports no tax." };
  const other: WithheldCause = {
    about: { kind: "property", id: "1", name: "Flat A" }, text: "Flat A needs its land share.",
    fix: { kind: "link", href: "/property/1", label: "Enter the land share" },
  };
  assert.equal(causeSummary([alone]), "The broker reports no tax.");
  const groups = causeGroups([alone, other, alone]);
  assert.deepEqual(groups.map((g) => g.headline), ["The broker reports no tax.", "Flat A needs its land share."]);
  assert.equal(causeSummary([alone, other]), "The broker reports no tax. And 1 more cause.");
  assert.deepEqual(firstFix([alone, other]), other.fix);
});

test("A SUMMARY NEVER DOUBLES ITS FULL STOP, and a group of one is its sentence, not its headline", () => {
  const one = [unclassified("Acme")];
  assert.equal(causeSummary(one), "Acme has no confirmed type, so the line its income belongs on is not known.");
  assert.ok(!/\.\./.test(causeSummary([{ about: null, text: "Ends with a stop." }, unclassified("Acme")])));
});

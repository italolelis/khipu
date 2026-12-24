import assert from "node:assert/strict";
import { test } from "node:test";
import { GERMANY } from "../jurisdictions";
import {
  GERMAN_WORK_EXPENSE_RULES, WORK_ITEM_LIMIT_KEY, workItemLimitFor,
} from "../germany/work-expenses";

/* ---------------------------------------------------------------------------
   THE WORK EXPENSE RULES ARE DATA, AND EVERY ROW MUST SAY WHERE IT CAME FROM (#56).

   They were recalled before they were read, and a recalled rule looks the same as a
   read one. So the shape is what is asserted: a rule has a source and a reading
   date, and a rule that was NOT confirmed has no value for arithmetic to pick up.
--------------------------------------------------------------------------- */

test("EVERY RULE NAMES ITS SOURCE AND THE DAY IT WAS READ", () => {
  assert.ok(GERMAN_WORK_EXPENSE_RULES.length > 0, "the test reaches nothing");
  const keys = new Set<string>();
  for (const r of GERMAN_WORK_EXPENSE_RULES) {
    assert.ok(!keys.has(r.key), `${r.key} is declared twice`);
    keys.add(r.key);
    assert.match(r.url, /^https:\/\//, `${r.key} cites no page`);
    assert.match(r.checked, /^\d{4}-\d{2}-\d{2}$/, `${r.key} has no reading date`);
    assert.ok(r.authority.length > 0 && r.note.length > 0, `${r.key} has no authority or note`);
  }
});

test("A RULE THAT COULD NOT BE CONFIRMED CARRIES NO VALUE, AND A CONFIRMED ONE ALWAYS DOES", () => {
  for (const r of GERMAN_WORK_EXPENSE_RULES) {
    if (r.status === "unverified") assert.equal(r.value, undefined, `${r.key} is unverified and still has a value`);
    else assert.notEqual(r.value, undefined, `${r.key} is verified and has no value`);
  }
  // The rules the spec could not settle stay on the list until a source does.
  const unverified = GERMAN_WORK_EXPENSE_RULES.filter((r) => r.status === "unverified").map((r) => r.key);
  assert.ok(unverified.includes("minor-private-use-counts-as-full-work-use"));
  assert.ok(unverified.includes("other-item-kind-useful-lives"));
});

test("THE LOW-VALUE LIMIT TURNS ON THE YEAR OF PURCHASE: 410 BEFORE 2018, 800 FROM IT, NONE WHERE NOTHING WAS READ", () => {
  assert.equal(workItemLimitFor(2017)?.amount, 410);
  assert.equal(workItemLimitFor(2018)?.amount, 800);
  assert.equal(workItemLimitFor(2026)?.amount, 800);
  // Nothing read says when 410 began, and nothing past 2026 was read.
  assert.equal(workItemLimitFor(2016), null);
  assert.equal(workItemLimitFor(2027), null);
});

test("THE GERMAN PACK DECLARES THE LIMIT AND THE RULES, AND KEEPS ITS EARLIER LIMITS", () => {
  const limits = GERMANY.forms?.limits ?? [];
  assert.ok(limits.some((l) => l.key === WORK_ITEM_LIMIT_KEY && l.year === 2026));
  assert.ok(limits.some((l) => l.key === "private-sales-freigrenze"), "the crypto limits were dropped");
  assert.equal(GERMANY.forms?.workExpenseRules, GERMAN_WORK_EXPENSE_RULES);
  const life = GERMAN_WORK_EXPENSE_RULES.find((r) => r.key === "computer-useful-life-years");
  assert.equal(life?.value, 1);
  assert.equal(life?.effectiveFrom, "2021");
});

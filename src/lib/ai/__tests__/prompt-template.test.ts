import assert from "node:assert/strict";
import { test } from "node:test";
import { definePromptTemplate, startPromptRun } from "../prompt-template";

/* ---------------------------------------------------------------------------
   The seam is the rendered text: what a model is sent, in two halves. These
   tests never look at how a template is stored, only at what comes out.
--------------------------------------------------------------------------- */

const template = definePromptTemplate({
  name: "demo",
  prefix: [
    "You classify purchases for {{country}}, tax year {{year}}.",
    "Item kinds:\n{{kinds}}",
    "The reader works as: {{occupation}}.",
  ],
  tail: "Transactions:\n{{batch}}",
});

const facts = { country: "DE", year: "2025", kinds: "- laptop\n- desk", occupation: "nurse" };

test("the same facts give a byte-identical prefix whatever the batch", () => {
  const a = template.render(facts, { batch: "t1 Amazon 19.99" });
  const b = template.render({ ...facts }, { batch: "t9 IKEA 249.00\nt10 Apple 1299.00" });
  assert.equal(a.prefix, b.prefix);
  assert.notEqual(a.tail, b.tail);
});

test("the prefix runs in the order declared, rules first and reader facts last", () => {
  const { prefix, tail } = template.render(facts, { batch: "t1" });
  assert.equal(prefix, [
    "You classify purchases for DE, tax year 2025.",
    "Item kinds:\n- laptop\n- desk",
    "The reader works as: nurse.",
  ].join("\n\n"));
  assert.equal(tail, "Transactions:\nt1");
});

test("a different fact changes the prefix, so a cache hit can never carry another reader's facts", () => {
  const a = template.render(facts, { batch: "t1" });
  const b = template.render({ ...facts, occupation: "teacher" }, { batch: "t1" });
  assert.notEqual(a.prefix, b.prefix);
});

test("a variable nobody supplied is refused by name, never printed as a placeholder", () => {
  assert.throws(
    () => template.render({ country: "DE", year: "2025", kinds: "x" }, { batch: "t1" }),
    /occupation/,
  );
  assert.throws(() => template.render(facts, {}), /batch/);
});

test("a batch value cannot reach the prefix", () => {
  assert.throws(
    () => definePromptTemplate({ name: "bad", prefix: ["{{x}}"], tail: "{{x}}" }).render({}, { x: "1" }),
    /x/,
  );
});

test("a value that looks like a placeholder is inserted as text, not expanded", () => {
  const out = template.render({ ...facts, occupation: "{{country}}" }, { batch: "{{year}}" });
  assert.match(out.prefix, /The reader works as: \{\{country\}\}\./);
  assert.equal(out.tail, "Transactions:\n{{year}}");
});

test("a run keeps one session id and one prefix across every batch", () => {
  const run = startPromptRun(template, facts);
  const one = run.batch({ batch: "t1" });
  const two = run.batch({ batch: "t2" });
  assert.equal(one.sessionId, two.sessionId);
  assert.equal(one.system, two.system);
  assert.equal(one.cachePrefix, true);
  assert.equal(two.cachePrefix, true);
  assert.equal(one.user, "Transactions:\nt1");
  assert.notEqual(startPromptRun(template, facts).batch({ batch: "t1" }).sessionId, one.sessionId);
});

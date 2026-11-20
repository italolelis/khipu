import assert from "node:assert/strict";
import { test } from "node:test";
import { applyRules, type RuleGuard } from "@/lib/rules";

/* ---------------------------------------------------------------------------
   Which field a rule looks at.

   This was the single largest source of uncategorised spending in the real
   database, and it failed silently in the worst way: the rule existed, named
   the merchant correctly, and matched nothing.
--------------------------------------------------------------------------- */

type R = Parameters<typeof applyRules>[0][number];
const rule = (over: Partial<R>): R => ({
  id: 1, userId: "u", pattern: "x", matchField: "description",
  categoryId: "cat", marksInternal: false, accountId: null, priority: 50, note: null,
  ...over,
} as R);

/** A guard that knows no category, so it guards nothing. */
const open: RuleGuard = { bucketOf: new Map() };

/** Category buckets by id, for the guard tests below. */
const guard: RuleGuard = {
  bucketOf: new Map([["rent", "fixed"], ["groceries", "variable"], ["divs", "invest"], ["salary", "income"]]),
};

/** The real shape of a bunq row: merchant in counterparty, reference in description. */
const pension = {
  description: "000000000001 BLV LEBENSVERS. / 01.07.2026 100,00",
  counterparty: "Beispiel Lebensversicherung AG",
  accountId: "a",
};

test("a rule naming the merchant matches, even when the merchant is in counterparty", () => {
  /* Months of a €100 pension contribution sat in Uncategorised behind a
     rule that correctly named it, because `matchField` said "description" and
     the description is a reference string. */
  const hit = applyRules([rule({ pattern: "/Beispiel Lebensversicherung/i" })], pension, open);
  assert.ok(hit, "a rule for the payee did not match the payee");
  assert.equal(hit!.categoryId, "cat");
});

test("a plain substring works across both fields too", () => {
  assert.ok(applyRules([rule({ pattern: "Beispiel" })], pension, open));
  assert.ok(applyRules([rule({ pattern: "BLV LEBENSVERS" })], pension, open), "the description still matches");
});

test("an explicitly narrowed rule stays narrow", () => {
  // The escape hatch has to keep working, or a rule cannot be made precise.
  assert.equal(
    applyRules([rule({ pattern: "Beispiel", matchField: "description only" })], pension, open),
    null,
  );
  assert.ok(applyRules([rule({ pattern: "BLV", matchField: "description only" })], pension, open));
  assert.equal(
    applyRules([rule({ pattern: "BLV", matchField: "counterparty only" })], pension, open),
    null,
  );
});

test("a rule scoped to another account never fires", () => {
  assert.equal(
    applyRules([rule({ pattern: "Beispiel", accountId: "different" })], pension, open),
    null,
  );
});

test("priority decides, and a malformed pattern cannot break the rest", () => {
  const hit = applyRules([
    rule({ id: 1, pattern: "/[unclosed/i", categoryId: "broken", priority: 1 }),
    rule({ id: 2, pattern: "Beispiel", categoryId: "right", priority: 10 }),
    rule({ id: 3, pattern: "Beispiel", categoryId: "later", priority: 20 }),
  ], pension, open);
  assert.equal(hit!.categoryId, "right", "a bad regex swallowed the rules after it");
});

test("a rule matching neither field returns nothing", () => {
  assert.equal(applyRules([rule({ pattern: "Allianz" })], pension, open), null);
});

test("the starter trade rule claims a Trade Republic savings-plan execution, spelled as the adapter writes it", async () => {
  /* The adapter labels the row `${type} ${name}` with TR's own type, `SAVINGS_PLAN`,
     and its BUY pattern allows the underscore (`savings_?plan`). The starter rule
     allowed only a space, so every plan execution reached Uncategorised as an
     outflow rather than a transfer into the depot. Found loading the demo fixture. */
  const { SEED_RULES } = await import("@/lib/rules");
  const stored = SEED_RULES.map((r, i) => rule({
    id: i + 1, pattern: r.pattern, categoryId: null, marksInternal: r.marksInternal ?? false, priority: r.priority ?? 100,
  }));
  for (const description of ["SAVINGS_PLAN Vanguard FTSE All-World UCITS ETF (Acc)", "Savings plan Example ETF", "SPARPLAN Example ETF"]) {
    const hit = applyRules(stored, { description, counterparty: null, accountId: "a" }, open);
    assert.equal(hit?.marksInternal, true, description);
  }
});

/* ---------------------------------------------------------------------------
   A spending rule must not reach a broker's own rows (P11).

   THE DEFECT: a global rule for a spending Category is a pattern over words, and
   a depot's rows are full of words. "Real Estate Income Fund" matched a rent
   rule; a trade or a fee line was filed as spending. The rules that DO belong to
   broker rows — the global `/Dividend/i` and `/BUY/i` ones — file into `invest` or
   `income` and must keep applying, which is what makes this a guard on the
   spending buckets and not a ban on rules touching broker rows. Invented names.
--------------------------------------------------------------------------- */

const fundRow = { description: "Buy Real Estate Income Fund", counterparty: null, accountId: "bank" };

test("A FIXED OR VARIABLE GLOBAL RULE DOES NOT APPLY TO A ROW WITH A SECURITY", () => {
  for (const categoryId of ["rent", "groceries"]) {
    const rules = [rule({ pattern: "/real estate/i", categoryId })];
    assert.equal(applyRules(rules, { ...fundRow, securityId: "sec-1" }, guard), null, categoryId);
    // The same row without a security is an ordinary bank line, and the rule fires.
    assert.equal(applyRules(rules, fundRow, guard)?.categoryId, categoryId);
  }
});

test("…NOR TO A ROW WITH A SHARE MOVEMENT, security id or not", () => {
  const rules = [rule({ pattern: "/real estate/i", categoryId: "rent" })];
  assert.equal(applyRules(rules, { ...fundRow, movement: "trade" }, guard), null);
  assert.equal(applyRules(rules, { ...fundRow, movement: "transfer" }, guard), null);
});

test("…NOR TO A BROKER BOOKING IN ANY ACCOUNT", () => {
  const rules = [rule({ pattern: "/fee/i", categoryId: "groceries" })];
  const fee = { description: "Transaction fee", counterparty: null, accountId: "brk" };
  assert.equal(applyRules(rules, fee, guard), null);
  assert.equal(applyRules(rules, { ...fee, accountId: "bank" }, guard), null);
});

test("AN INVEST OR INCOME RULE STILL APPLIES TO THE SAME ROWS (the global /Dividend/ and /BUY/ rules)", () => {
  /* MUTATION GUARD: guarding every categorised rule rather than the spending
     buckets stops the dividend rule filing a broker dividend as income. */
  const divs = rule({ id: 20, pattern: "/dividend/i", categoryId: "divs", priority: 20 });
  const pay = rule({ id: 21, pattern: "/buy/i", categoryId: "salary", priority: 21 });
  const row = { description: "Dividend Example Fund", counterparty: null, accountId: "brk", securityId: "sec-1" };
  assert.equal(applyRules([divs], row, guard)?.categoryId, "divs");
  assert.equal(applyRules([pay], { ...row, description: "Buy Example Fund", movement: "trade" }, guard)?.categoryId, "salary");
});

test("A GUARDED RULE IS SKIPPED, NOT FINAL: a later invest rule still gets its turn", () => {
  const rules = [
    rule({ id: 1, pattern: "/income/i", categoryId: "rent", priority: 1 }),
    rule({ id: 2, pattern: "/income/i", categoryId: "divs", priority: 2 }),
  ];
  const hit = applyRules(rules, { description: "Dividend Real Estate Income Fund", counterparty: null, accountId: "brk" }, guard);
  assert.equal(hit?.categoryId, "divs");
});

test("AN ACCOUNT-SCOPED SPENDING RULE IS EXEMPT: the reader pointed it there on purpose", () => {
  const rules = [rule({ pattern: "/fee/i", categoryId: "groceries", accountId: "brk" })];
  const fee = { description: "Transaction fee", counterparty: null, accountId: "brk" };
  assert.equal(applyRules(rules, fee, guard)?.categoryId, "groceries");
});

test("A MARK-INTERNAL RULE (no category) IS NOT GUARDED", () => {
  const rules = [rule({ pattern: "/buy/i", categoryId: null, marksInternal: true })];
  const row = { description: "Buy Example Fund", counterparty: null, accountId: "brk", securityId: "sec-1" };
  assert.equal(applyRules(rules, row, guard)?.marksInternal, true);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { amountOf, parseAmount } from "../parse";

/* ---------------------------------------------------------------------------
   Reading a number a person typed.

   THE BUG THIS EXISTS FOR WAS FOUND IN TESTING. A property was recorded with a
   purchase price of 287.351 because the reader typed the figure off a German
   contract — where the dot groups thousands — and `Number()` read it as the
   English decimal. A flat that cost two hundred and eighty-seven thousand euros
   was stored as costing two hundred and eighty-seven.

   The same form takes an AREA of 64.3 m², where the dot genuinely is a decimal
   point. So the rule cannot be "strip the dots"; it has to count the digits
   after the separator. That is the case these tests are really about.
--------------------------------------------------------------------------- */

test("THE REAL BUG: a German purchase price is not two hundred and eighty-seven euros", () => {
  assert.equal(amountOf("287.351"), 287_351);
  assert.equal(amountOf("287,351"), 287_351, "and the comma spelling means the same");
});

test("and the area on the same form is still a decimal", () => {
  /* One digit after the separator, so it is a decimal point. If the rule were
     "a dot groups", every area in the app would be multiplied by ten. */
  assert.equal(amountOf("64.3"), 64.3);
  assert.equal(amountOf("64,3"), 64.3);
  assert.equal(amountOf("64.35"), 64.35);
});

test("both separators: the rightmost one is the decimal point", () => {
  assert.equal(amountOf("1.234.567,89"), 1_234_567.89, "German");
  assert.equal(amountOf("1,234,567.89"), 1_234_567.89, "English");
  assert.equal(amountOf("1.234,50"), 1_234.5);
  assert.equal(amountOf("1,234.50"), 1_234.5);
});

test("a separator that repeats is grouping, because nothing has two decimal points", () => {
  assert.equal(amountOf("1.000.000"), 1_000_000);
  assert.equal(amountOf("1,000,000"), 1_000_000);
});

test("two decimals is money, and is never grouping", () => {
  assert.equal(amountOf("12,50"), 12.5);
  assert.equal(amountOf("12.50"), 12.5);
  assert.equal(amountOf("0,99"), 0.99);
});

test("THE AMBIGUOUS CASE IS DECIDED, AND IT SAYS SO", () => {
  /* "1.500" is fifteen hundred to a German and one and a half to an American,
     and the string cannot settle it. It is read as grouping — which is right for
     the reader this app is for — and the caller is told, so the screen can show
     what was understood before anything is saved. */
  const a = parseAmount("1.500");
  assert.equal(a.value, 1_500);
  assert.equal(a.ambiguous, true, "the reader has to be able to see this decision");

  const plain = parseAmount("1500");
  assert.equal(plain.value, 1_500);
  assert.equal(plain.ambiguous, false, "with no separator there is nothing to decide");

  assert.equal(parseAmount("12,50").ambiguous, false, "two decimals is not ambiguous");
  assert.equal(parseAmount("1.234.567,89").ambiguous, false, "nor is a full grouping");
});

test("currency symbols and spaces are noise", () => {
  assert.equal(amountOf("€ 287.351"), 287_351);
  assert.equal(amountOf("R$ 1.899,06"), 1_899.06);
  assert.equal(amountOf("287 351"), 287_351, "a space groups too");
  assert.equal(amountOf("  500  "), 500);
});

test("negatives survive", () => {
  assert.equal(amountOf("-1.234,50"), -1_234.5);
  assert.equal(amountOf("-500"), -500);
});

test("nothing typed is null, not zero", () => {
  /* Null and zero are different answers. An empty amount field means "I have
     not told you"; zero means "it cost nothing", and a form that turns the first
     into the second records a fact nobody stated. */
  for (const empty of ["", "   ", "abc", "€", "-", ".", ","]) {
    assert.equal(amountOf(empty), null, `"${empty}" should be null`);
  }
});

test("a bare integer is unchanged, which is most of what people type", () => {
  assert.equal(amountOf("287351"), 287_351);
  assert.equal(amountOf("0"), 0);
  assert.equal(amountOf("7"), 7);
});

test("four or more digits after a separator is a decimal, not grouping", () => {
  /* Grouping runs in threes. Four digits cannot be a group, so it is a decimal
     however odd it looks — and an exchange rate really does have four. */
  assert.equal(amountOf("1.2345"), 1.2345);
  assert.equal(parseAmount("1.2345").ambiguous, false);
});

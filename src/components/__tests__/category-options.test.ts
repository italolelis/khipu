import assert from "node:assert/strict";
import { test } from "node:test";
import { categoryOptions } from "@/components/category-picker";

/* ---------------------------------------------------------------------------
   Which options a category picker shows.

   THE PART WORTH ASSERTING WITHOUT MARKUP IN THE WAY: ordering and the escape
   hatch, the two things that were about to be reimplemented six times. What
   each of the six surfaces ENDS UP RENDERING is a separate question and has
   its own file, `components/__tests__/category-picker.test.tsx`.

   THE FAILURE THAT MATTERS IS `stray`. The transactions table narrows the list
   by the sign of the amount, so a row filed against a Category that does not
   match its sign — a refund against a spending Category — would find its own
   value absent from the control. A `<select>` whose value is not among its
   options renders as blank and writes an empty value the next time anybody
   touches it, silently unfiling the row. It is the same class of defect as a
   confident zero: nothing errors, and the screen looks fine.
--------------------------------------------------------------------------- */

const cat = (id: string, name: string, bucket = "variable") => ({ id, name, bucket });

const GROCERIES = cat("c1", "Groceries");
const RENT = cat("c2", "Rent", "fixed");
const SALARY = cat("c3", "Salary", "income");

const NONE = { value: "", label: "— uncategorised —" };

test("the leading options come first, in the order given", () => {
  /* The filter needs two and everything else needs one, which is why this is a
     list rather than a flag. */
  const out = categoryOptions({
    categories: [GROCERIES],
    leading: [{ value: "", label: "Any category" }, { value: "none", label: "Uncategorised" }],
  });

  assert.deepEqual(out.map((o) => o.label), ["Any category", "Uncategorised", "Groceries"]);
});

test("categories keep the order they were handed in", () => {
  /* The reader controls it on the settings screen, and re-sorting here would
     quietly override a choice they made somewhere else. */
  const out = categoryOptions({ categories: [RENT, GROCERIES, SALARY], leading: [NONE] });

  assert.deepEqual(out.map((o) => o.label), ["— uncategorised —", "Rent", "Groceries", "Salary"]);
});

test("nothing is grouped unless asked", () => {
  const out = categoryOptions({ categories: [RENT, GROCERIES], leading: [NONE] });

  assert.deepEqual(out.map((o) => o.group), [undefined, undefined, undefined]);
});

test("GROUPED BY BUCKET puts fixed and variable first and everything else last", () => {
  /* The subscriptions form's shape, preserved exactly — including that its
     trailing group is called "Already set", which reads oddly and is not this
     ticket's to rename. */
  const out = categoryOptions({
    categories: [GROCERIES, RENT, SALARY], leading: [NONE], groupByBucket: true,
  });

  assert.deepEqual(out.map((o) => [o.label, o.group]), [
    ["— uncategorised —", undefined],
    ["Rent", "Fixed"],
    ["Groceries", "Variable"],
    ["Salary", "Already set"],
  ]);
});

test("A STRAY CURRENT VALUE IS KEPT, so the control cannot blank the row it belongs to", () => {
  const out = categoryOptions({
    categories: [SALARY],
    leading: [NONE],
    stray: { value: "c1", label: "Groceries (unusual for this sign)" },
  });

  assert.deepEqual(out.map((o) => o.value), ["", "c3", "c1"]);
  assert.equal(out.at(-1)!.label, "Groceries (unusual for this sign)");
});

test("a stray that IS in the list is not repeated", () => {
  /* Otherwise the same Category appears twice, once with a parenthetical that
     contradicts the copy beside it. */
  const out = categoryOptions({
    categories: [GROCERIES],
    leading: [NONE],
    stray: { value: "c1", label: "Groceries (unusual for this sign)" },
  });

  assert.deepEqual(out.map((o) => o.value), ["", "c1"]);
});

test("a stray matching a leading value is not repeated either", () => {
  /* An uncategorised row has value "", which the leading option already covers. */
  const out = categoryOptions({
    categories: [GROCERIES],
    leading: [NONE],
    stray: { value: "", label: "should not appear" },
  });

  assert.deepEqual(out.map((o) => o.value), ["", "c1"]);
});

test("a stray survives grouping", () => {
  const out = categoryOptions({
    categories: [RENT], leading: [NONE], groupByBucket: true,
    stray: { value: "c9", label: "Gone (unusual for this sign)" },
  });

  assert.equal(out.at(-1)!.value, "c9");
});

test("no categories still yields the leading options", () => {
  /* A fresh install has none, and a control with nothing in it at all cannot
     even say "uncategorised". */
  const out = categoryOptions({ categories: [], leading: [NONE] });

  assert.deepEqual(out.map((o) => o.value), [""]);
});

test("no leading options is legitimate — the list is just the categories", () => {
  const out = categoryOptions({ categories: [GROCERIES] });

  assert.deepEqual(out.map((o) => o.value), ["c1"]);
});

/* ---------------------------------------------------------------------------
   ONCE A CATEGORY HAS A PARENT.

   THE LIST STAYS FLAT AND ONE CLICK LONG. A cascade — choose the Parent
   category, then choose the Subcategory — doubles the clicks on the control the
   transactions table puts on every single row, and asks the reader to already
   know where a Category lives before they can file anything into it. So a
   Subcategory is an ordinary option in the same list, reading
   `Food & drinks › Coffee`.

   A PARENT IS STILL AN OPTION. "Food, and I have not said which kind" is a
   first-class answer — GLOSSARY.md § How spending is filed: "Being a parent adds
   children; it does not stop it being a place money goes." Dropping the parent
   would also make every Transaction already filed on it a value the control
   cannot show, which is the `stray` failure again by another route.

   AND THE ORDER IS STILL THE CALLER'S. `flatten()` in `lib/category-tree` sorts
   by `sortOrder` and falls back to the name, which is right for the settings
   screen and wrong here: three of the six callers hand over a `Cat` with no
   `sortOrder` at all, so sorting would alphabetise a list the reader arranged
   on a screen they are not looking at. The nesting asserted below preserves the
   order it was handed and only pulls each parent's children up behind it.
--------------------------------------------------------------------------- */

const FOOD = cat("food", "Food & drinks");
const COFFEE = { ...cat("coffee", "Coffee"), parentId: "food" };
const TEA = { ...cat("tea", "Tea"), parentId: "food" };

test("A CHILD CARRIES ITS PARENT'S NAME, so the same name under two parents stays apart", () => {
  /* "Coffee" under Food & drinks and "Coffee" under Office are two different
     answers, and a list offering both as the bare word makes the reader guess
     which is which — then file half their coffees in each. */
  const office = cat("office", "Office", "fixed");
  const officeCoffee = { ...cat("oc", "Coffee", "fixed"), parentId: "office" };

  const out = categoryOptions({ categories: [FOOD, COFFEE, office, officeCoffee] });

  /* SINCE khipu-private#86 THE PARENT NAMES IT FROM ABOVE rather than in front, so the two
     are told apart by their heading. The reason is unchanged and so is the
     requirement — what moved is where the parent's name sits, so that typing
     "Coffee" can reach the option at all. */
  assert.deepEqual(out.map((o) => [o.label, o.group]), [
    ["Food & drinks", "Food & drinks"], ["Coffee", "Food & drinks"],
    ["Office", "Office"], ["Coffee", "Office"],
  ]);

  const coffees = out.filter((o) => o.label === "Coffee");
  assert.equal(new Set(coffees.map((o) => o.group)).size, 2, "still two distinct answers");
});

test("a parent is still an option of its own, and keeps its plain name", () => {
  const out = categoryOptions({ categories: [FOOD, COFFEE] });

  assert.deepEqual(out.map((o) => o.value), ["food", "coffee"]);
  assert.equal(out[0]!.label, "Food & drinks");
});

test("CHILDREN FOLLOW THEIR OWN PARENT, in the order they were handed", () => {
  /* Two claims in one list: a Subcategory is never separated from its parent by
     whatever sat between them in the caller's array, and the siblings keep the
     order the reader gave them rather than an alphabetical one. */
  const out = categoryOptions({ categories: [RENT, TEA, FOOD, COFFEE, GROCERIES] });

  assert.deepEqual(out.map((o) => [o.label, o.group]), [
    ["Rent", undefined],
    ["Food & drinks", "Food & drinks"],
    ["Tea", "Food & drinks"],
    ["Coffee", "Food & drinks"],
    ["Groceries", undefined],
  ]);
});

test("A FLAT LIST IS BUILT EXACTLY AS IT WAS — no parent, nothing changes", () => {
  /* The state every existing database is in, and most Categories will never
     leave it. Asserted whole rather than left as an inference from the tests
     above, because "nothing changes" is the claim most easily lost. */
  const out = categoryOptions({ categories: [RENT, GROCERIES, SALARY], leading: [NONE] });

  assert.deepEqual(out, [
    { value: "", label: "— uncategorised —" },
    { value: "c2", label: "Rent" },
    { value: "c1", label: "Groceries" },
    { value: "c3", label: "Salary" },
  ]);
});

test("A CHILD WHOSE PARENT WAS NARROWED OUT IS STILL CHOOSABLE, under its own name", () => {
  /* Callers narrow the list — the row picker by the sign of the amount, the
     merge dialog by what is being merged away — so a parent can be absent while
     its child is not. Dropping the child would take a Category out of the
     control; prefixing it anyway would name something the reader cannot see.
     The same rule `parentIn` states in `lib/category-tree`. */
  const out = categoryOptions({ categories: [RENT, COFFEE] });

  assert.deepEqual(out.map((o) => o.label), ["Rent", "Coffee"]);
});

test("a subcategory sits under its parent's bucket heading, beside its parent", () => {
  /* A Subcategory inherits its parent's Bucket and cannot override it, so the
     grouping can never separate the two — and a child that landed under a
     different heading from its parent would read as a category of its own. */
  const out = categoryOptions({
    categories: [FOOD, COFFEE, RENT], leading: [NONE], groupByBucket: true,
  });

  assert.deepEqual(out.map((o) => [o.label, o.group]), [
    ["— uncategorised —", undefined],
    ["Rent", "Fixed"],
    ["Food & drinks", "Variable"],
    ["Food & drinks › Coffee", "Variable"],
  ]);
});

test("a stray subcategory is kept, with whatever label the caller gave it", () => {
  /* The stray's wording is the caller's sentence and not this function's — the
     row picker appends "(unusual for this sign)", and that has to survive. */
  const out = categoryOptions({
    categories: [RENT],
    leading: [NONE],
    stray: { value: "coffee", label: "Food & drinks › Coffee (unusual for this sign)" },
  });

  assert.deepEqual(out.map((o) => o.value), ["", "c2", "coffee"]);
});

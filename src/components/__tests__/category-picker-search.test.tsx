import assert from "node:assert/strict";
import { test } from "node:test";
import { categoryOptions } from "@/components/category-picker";

/* ---------------------------------------------------------------------------
   Finding a Subcategory by typing its own name.

   khipu-private#72 SHIPPED THIS CRITERION UNMET AND SAID SO. A child was labelled
   `Food & drinks › Coffee`, and a native `<select>`'s typeahead matches an
   option's LEADING text — so typing "Coffee" found nothing, and reversing the
   label to `Coffee — Food & drinks` broke the other half instead. Only one of
   the two names can lead.

   THE ANSWER IS THAT ONE OF THEM DOES NOT HAVE TO BE IN THE LABEL. An
   `<optgroup>` names the parent once, as a heading, and each child is listed
   under its own name inside it. Typing "Coffee" matches the option; the parent
   is named above it rather than in front of it; and the whole thing is still a
   native control, so the keyboard model, the mobile picker and the
   accessibility surface are the platform's rather than ours. khipu-private#86 assumed a
   combobox and this is cheaper in every direction that matters.

   WHAT IT COSTS IS ONE SURFACE. `<optgroup>` cannot nest, and the subscriptions
   dialog already groups by Bucket — so that picker cannot also group by parent
   and keeps the `Parent › Child` label. Asserted below rather than left to be
   discovered, because "all six behave identically" is a claim khipu-private#72 made and this
   is the exception to it.
--------------------------------------------------------------------------- */

const cat = (id: string, name: string, bucket = "variable", parentId: string | null = null) =>
  ({ id, name, bucket, parentId });

const FOOD = cat("food", "Food & drinks");
const COFFEE = cat("coffee", "Coffee", "variable", "food");
const GROCERIES = cat("groc", "Groceries", "variable", "food");
const OFFICE = cat("office", "Office");
const OFFICE_COFFEE = cat("ocoffee", "Coffee", "variable", "office");
const RENT = cat("rent", "Rent", "fixed");

const TREE = [FOOD, COFFEE, GROCERIES, OFFICE, OFFICE_COFFEE, RENT];

/* ------------------------- the criterion that failed ---------------------- */

test("A CHILD IS OFFERED UNDER ITS OWN NAME, so typing it finds it", () => {
  /* The whole ticket. `Food & drinks › Coffee` could never be reached by typing
     "Coffee" into a native select, because typeahead matches from the start. */
  const out = categoryOptions({ categories: TREE });
  const coffees = out.filter((o) => o.label === "Coffee");

  assert.equal(coffees.length, 2, "both, each under its own parent's heading");
  assert.deepEqual(coffees.map((o) => o.value).sort(), ["coffee", "ocoffee"].sort());
});

test("and its parent names it once, as a heading rather than a prefix", () => {
  const out = categoryOptions({ categories: TREE });

  assert.equal(out.find((o) => o.value === "coffee")?.group, "Food & drinks");
  assert.equal(out.find((o) => o.value === "ocoffee")?.group, "Office");
});

test("THE PARENT IS STILL AN OPTION, inside its own heading", () => {
  /* "Food, and I have not said which kind" stays a first-class answer, and
     typing "Food" still lands on it. */
  const out = categoryOptions({ categories: TREE });
  const parent = out.find((o) => o.value === "food");

  assert.equal(parent?.label, "Food & drinks");
  assert.equal(parent?.group, "Food & drinks", "grouped with its children, listed first");
  assert.ok(
    out.findIndex((o) => o.value === "food") < out.findIndex((o) => o.value === "coffee"),
    "the parent comes before the children it heads",
  );
});

test("children keep the reader's order inside their parent", () => {
  const reversed = [FOOD, GROCERIES, COFFEE, OFFICE, OFFICE_COFFEE, RENT];
  const out = categoryOptions({ categories: reversed });
  const inFood = out.filter((o) => o.group === "Food & drinks").map((o) => o.label);

  assert.deepEqual(inFood, ["Food & drinks", "Groceries", "Coffee"]);
});

/* ------------------------------- the no-op -------------------------------- */

test("A CATEGORY WITH NO CHILDREN IS UNGROUPED AND UNCHANGED", () => {
  /* Most categories, and every database that has not used the feature. A
     heading over a single option is furniture. */
  const out = categoryOptions({ categories: [RENT, OFFICE] });

  assert.deepEqual(out, [
    { value: "rent", label: "Rent" },
    { value: "office", label: "Office" },
  ]);
});

test("a flat list is byte-identical to what it was before the tree existed", () => {
  const flat = [cat("a", "Alpha"), cat("b", "Beta"), cat("c", "Gamma")];
  const out = categoryOptions({ categories: flat, leading: [{ value: "", label: "— none —" }] });

  assert.deepEqual(out.map((o) => [o.label, o.group]), [
    ["— none —", undefined], ["Alpha", undefined], ["Beta", undefined], ["Gamma", undefined],
  ]);
});

test("leading options are never swept into a group", () => {
  /* They belong to nobody, and an `<optgroup>` around "Uncategorised" would say
     it was a kind of Food. */
  const out = categoryOptions({
    categories: TREE, leading: [{ value: "", label: "Uncategorised" }],
  });

  assert.equal(out[0]!.label, "Uncategorised");
  assert.equal(out[0]!.group, undefined);
});

test("a stray keeps its own label and no group", () => {
  const out = categoryOptions({
    categories: [OFFICE], stray: { value: "coffee", label: "Coffee (unusual for this sign)" },
  });

  assert.equal(out.at(-1)!.label, "Coffee (unusual for this sign)");
  assert.equal(out.at(-1)!.group, undefined);
});

/* ---------------------- the one surface that cannot ----------------------- */

test("GROUPING BY BUCKET KEEPS THE PATH LABEL, because optgroups do not nest", () => {
  /* The subscriptions dialog groups by Bucket and cannot also group by parent —
     so its children are named `Parent › Child` as they were. This is the
     exception to "all six behave identically", and it is here so that it is a
     decision rather than a surprise. */
  const out = categoryOptions({ categories: TREE, groupByBucket: true });

  assert.equal(out.find((o) => o.value === "coffee")?.label, "Food & drinks › Coffee");
  assert.equal(out.find((o) => o.value === "coffee")?.group, "Variable");
  assert.equal(out.find((o) => o.value === "ocoffee")?.label, "Office › Coffee",
    "and two same-named children stay distinguishable there too");
});

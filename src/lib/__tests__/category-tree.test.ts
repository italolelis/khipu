import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bucketsAgree, canReparent, canTakeChildren, childrenOf, descendantIds, findByName,
  flatten, isLeaf, leavesFor, pathLabel,
} from "@/lib/category-tree";

/* ---------------------------------------------------------------------------
   What a Category tree is allowed to be, in one place.

   khipu-private#71's last acceptance criterion is why this module exists: "The tree's rules
   live in one module, so no surface can invent its own idea of what is legal."
   Eight surfaces are about to ask questions of the same shape — what are this
   parent's leaves, does this filter include a subtree, may this move here — and
   eight answers is how a savings rate ends up disagreeing with the chart above
   it.

   PURE, AND IT HAS TO BE. The picker is a client component (khipu-private#72), so a tree
   helper that reached for a `Scope` would be usable from every surface except
   the one the prefactor was built for.

   ONE LEVEL, AND THE REFUSALS ARE THE INTERESTING PART. Bucket → Parent →
   Subcategory and no deeper. Two ways to break that: giving a parent to a
   category that already has children, and giving a child to a category that is
   already a child. Both are refused with a sentence rather than a constraint
   error, because the reader can act on "move its subcategories out first" and
   cannot act on FOREIGN KEY constraint failed.
--------------------------------------------------------------------------- */

type Row = { id: string; name: string; bucket: string; parentId: string | null; sortOrder: number };

const cat = (
  id: string, name: string, bucket: string, parentId: string | null = null, sortOrder = 0,
): Row => ({ id, name, bucket, parentId, sortOrder });

/* Food & drinks has two children; Rent and Salary are childless. */
const FOOD = cat("food", "Food & drinks", "variable", null, 2);
const COFFEE = cat("coffee", "Coffee", "variable", "food", 1);
const GROCERIES = cat("groc", "Groceries", "variable", "food", 2);
const RENT = cat("rent", "Rent", "fixed", null, 1);
const SALARY = cat("pay", "Salary", "income", null, 3);

const TREE = [RENT, FOOD, COFFEE, GROCERIES, SALARY];
const FLAT = [RENT, SALARY];

/* ------------------------------- shape ---------------------------------- */

test("A TREE IS PARENTS IN ORDER, EACH WITH ITS OWN CHILDREN IN ORDER", () => {
  /* Both orders are the reader's, set on the settings screen, and neither is
     alphabetical — re-sorting here would override a choice made elsewhere.
     Read back through `flatten`, which is what the surfaces actually call. */
  assert.deepEqual(
    flatten(TREE).map((f) => f.category.id),
    ["rent", "food", "coffee", "groc", "pay"],
  );
});

test("a child whose parent is not in the list is treated as top level", () => {
  /* Not a crash and not a dropped row. Callers narrow the list — the
     transactions table narrows by the sign of the amount — and a child whose
     parent was filtered out still has to be choosable. */
  assert.deepEqual(
    flatten([COFFEE, RENT]).map((f) => [f.category.id, f.depth]),
    [["coffee", 0], ["rent", 0]],
  );
});

test("children are a question of their own", () => {
  assert.deepEqual(childrenOf(TREE, "food").map((c) => c.id), ["coffee", "groc"]);
  assert.deepEqual(childrenOf(TREE, "rent").map((c) => c.id), []);
});



test("FLATTENED, A TREE IS THE SAME ROWS WITH A DEPTH", () => {
  /* The settings table and the picker both render one list. Depth is what they
     indent by; nesting the arrays would make each of them unpick it again. */
  assert.deepEqual(
    flatten(TREE).map((r) => [r.category.id, r.depth]),
    [["rent", 0], ["food", 0], ["coffee", 1], ["groc", 1], ["pay", 0]],
  );
});

test("a list with no subcategories flattens to exactly itself, all at depth 0", () => {
  /* The regression that matters most, since most Categories never will have a
     child. Every surface runs this path. */
  assert.deepEqual(flatten(FLAT).map((r) => [r.category.id, r.depth]), [["rent", 0], ["pay", 0]]);
});

/* ------------------------------ questions -------------------------------- */






/* ------------------------------- refusals -------------------------------- */

test("a category may be given a parent, and promoted back to top level", () => {
  assert.deepEqual(canReparent(TREE, "rent", "food"), { ok: true });
  assert.deepEqual(canReparent(TREE, "coffee", null), { ok: true }, "promotion is always legal");
});

test("NESTING TWO DEEP IS REFUSED FROM BOTH ENDS", () => {
  /* The same illegal shape reached two ways, and a reader hitting either one
     needs to be told which of their categories is in the way. */
  const underAChild = canReparent(TREE, "rent", "coffee");
  assert.equal(underAChild.ok, false);
  assert.match(underAChild.ok === false ? underAChild.reason : "", /Coffee/);
  assert.match(underAChild.ok === false ? underAChild.reason : "", /Food & drinks/,
    "it should name the parent the target already has");

  const aParentMoving = canReparent(TREE, "food", "rent");
  assert.equal(aParentMoving.ok, false);
  assert.match(aParentMoving.ok === false ? aParentMoving.reason : "", /2 subcategories|two subcategories/);
});

test("a category cannot be its own parent", () => {
  const r = canReparent(TREE, "food", "food");
  assert.equal(r.ok, false);
  assert.match(r.ok === false ? r.reason : "", /itself|its own/i);
});

test("EVERY REFUSAL IS A SENTENCE, not a constraint error", () => {
  /* khipu-private#71: "refused with a sentence a reader can act on, not a constraint error".
     A message that does not end in a full stop is a fragment from a validator;
     one that names no category cannot be acted on. */
  for (const [id, parentId] of [["rent", "coffee"], ["food", "rent"], ["food", "food"]]) {
    const r = canReparent(TREE, id!, parentId!);
    assert.equal(r.ok, false);
    const reason = r.ok === false ? r.reason : "";
    assert.match(reason, /\.$/, `not a sentence: ${reason}`);
    assert.ok(reason.length > 30, `too terse to act on: ${reason}`);
    assert.ok(!/constraint|FOREIGN KEY|SQLITE/i.test(reason), `leaked the database: ${reason}`);
  }
});

test("an unknown id is refused rather than silently accepted", () => {
  assert.equal(canReparent(TREE, "nope", "food").ok, false);
  assert.equal(canReparent(TREE, "food", "nope").ok, false);
});

test("WHO MAY TAKE A CHILD IS ITS OWN QUESTION, and has to be asked by name", () => {
  /* The add form has no id to ask about — the category does not exist yet — so
     it asked `canReparent(rows, "", candidate)`. An empty id is not in `rows`,
     so every candidate came back refused and the parent dropdown was silently
     empty: a control that offers nothing looks like a feature that does not
     work. */
  assert.equal(canTakeChildren(TREE, "food"), true, "already a parent");
  assert.equal(canTakeChildren(TREE, "rent"), true, "top level and childless");
  assert.equal(canTakeChildren(TREE, "coffee"), false, "already a subcategory");
  assert.equal(canTakeChildren(TREE, "nope"), false, "and an unknown id is not a parent");

  assert.deepEqual(
    TREE.filter((c) => canTakeChildren(TREE, c.id)).map((c) => c.id),
    ["rent", "food", "pay"],
  );
});

/* ------------------- what the reading surfaces ask for -------------------- */

test("children, descendants and leaves are three different questions", () => {
  /* `descendantIds` INCLUDES THE CATEGORY ITSELF and `leavesFor` labels rows on
     a screen. Naming them apart is cheaper than a comment at each call site
     explaining which was meant. */
  assert.deepEqual(descendantIds(TREE, "food"), ["food", "coffee", "groc"]);
  assert.deepEqual(descendantIds(TREE, "rent"), ["rent"]);
  assert.equal(isLeaf(TREE, "coffee"), true);
  assert.equal(isLeaf(TREE, "rent"), true, "top level and childless is still a leaf");
  assert.equal(isLeaf(TREE, "food"), false);
});

test("A PARENT'S OWN SPEND IS A LEAF OF ITS OWN, or it leaves the chart entirely", () => {
  /* The bug this function shipped with once: returning only the children means
     spend filed directly on `Food & drinks` rather than on `Coffee` belongs to
     no leaf and drops out of the total with nothing to notice it. */
  const leaves = leavesFor(TREE, "food");

  assert.deepEqual(leaves, [
    { id: "coffee", label: "Food & drinks › Coffee", direct: false },
    { id: "groc", label: "Food & drinks › Groceries", direct: false },
    { id: "food", label: "Food & drinks (direct)", direct: true },
  ]);
  assert.deepEqual(
    [...leaves.map((l) => l.id)].sort(), [...descendantIds(TREE, "food")].sort(),
    "the same set as the subtree, or a total computed either way disagrees",
  );
  assert.deepEqual(leavesFor(TREE, "rent"), [{ id: "rent", label: "Rent", direct: true }]);
});

test("A CHILD IS NAMED BY ITS PATH, so two Coffees under two parents stay apart", () => {
  assert.equal(pathLabel(TREE, "coffee"), "Food & drinks › Coffee");
  assert.equal(pathLabel(TREE, "food"), "Food & drinks", "a parent is just its own name");
});

test("a literal separator in a top-level name is not a Subcategory path", () => {
  const literal = cat("literal", "Food & drinks › Coffee", "variable");
  const rows = [...TREE, literal];

  const top = pathLabel(rows, literal.id);
  const nested = pathLabel(rows, "coffee");
  assert.notEqual(top, nested, "the picker must not display identical options");
  assert.ok(top.includes(literal.name), "the reader's name is still intact");
  assert.equal(leavesFor(rows, literal.id)[0]?.label, top, "cashflow uses the same label");
  assert.equal(leavesFor(rows, "food")[0]?.label, nested);
});

test("A HAND-TYPED NAME IS MATCHED ON ITS SLUG, months after it was typed", () => {
  /* Reconstructed months carry a Category as free text off a paper statement.
     "Food & Drinks" and "food and drinks" are the same answer; a byte
     comparison says they are not. */
  assert.equal(findByName(TREE, "food & drinks")?.id, "food");
  assert.equal(findByName(TREE, "FOOD & DRINKS")?.id, "food");
  assert.equal(findByName(TREE, "  Food & drinks  ")?.id, "food");
  assert.equal(findByName(TREE, "Coffee")?.id, "coffee", "a subcategory matches by its own name");

  /* TYPOGRAPHY, NOT VOCABULARY. `&` is a separator in the slug rule, so this is
     a different name — and expanding it to "and" would be guessing at what
     somebody meant. Asserted so the boundary is deliberate rather than noticed
     later as a bug. */
  assert.equal(findByName(TREE, "Food and drinks"), null);
});

test("AN UNMATCHED OR AMBIGUOUS NAME RETURNS NOTHING, rather than guessing", () => {
  /* A line landing under the wrong parent moves a figure and says nothing,
     which is worse than one that stays where it was. Both answers mean the same
     thing to the caller — leave it top level — and neither creates anything. */
  assert.equal(findByName(TREE, "Nothing like this"), null);
  assert.equal(findByName(TREE, ""), null);

  const twoCoffees = [...TREE, cat("c2", "Coffee", "fixed", "rent", 9)];
  assert.equal(findByName(twoCoffees, "Coffee"), null, "two parents, so the bare name is unanswerable");
});

test("A PROPOSED PARENT'S CHILDREN MUST ALREADY AGREE ON A BUCKET", () => {
  /* Structural, not editorial: a Subcategory inherits its parent's Bucket, so a
     proposal that straddled Buckets would restate every past month. */
  assert.equal(bucketsAgree(["variable", "variable"]), true);
  assert.equal(bucketsAgree(["variable", "fixed"]), false);
  assert.equal(bucketsAgree(["variable"]), true);
  assert.equal(bucketsAgree([]), false, "nothing to group is not agreement");
});

/* ------------------------------ ordering --------------------------------- */

test("A LIST WITH NO sortOrder KEEPS THE ORDER IT WAS HANDED IN", () => {
  /* THE TIEBREAK USED TO BE THE NAME, which quietly alphabetised any caller
     that had no `sortOrder` to give — and three of them have none, because the
     transactions table, the split dialog and the subscription dialog each pass
     their own narrowed `Cat` shape. The picker's own pinned contract is that it
     "keeps the order they were handed in", so flattening there would have
     re-sorted Rent, Groceries, Salary into Groceries, Rent, Salary and the
     reader's chosen order would have been overridden by a helper.

     Input position is the tiebreak instead. For rows out of `listCategories`
     that is identical to the old behaviour — the query already orders by
     sort_order then name, so position IS (sortOrder, name). */
  const bare = [
    { id: "r", name: "Rent", bucket: "fixed", parentId: null },
    { id: "g", name: "Groceries", bucket: "variable", parentId: null },
    { id: "s", name: "Salary", bucket: "income", parentId: null },
  ];

  assert.deepEqual(flatten(bare).map((f) => f.category.name), ["Rent", "Groceries", "Salary"]);
});

test("children with no sortOrder keep their given order under their parent too", () => {
  const bare = [
    { id: "food", name: "Food & drinks", bucket: "variable", parentId: null },
    { id: "z", name: "Zebra", bucket: "variable", parentId: "food" },
    { id: "a", name: "Apple", bucket: "variable", parentId: "food" },
  ];

  assert.deepEqual(
    flatten(bare).map((f) => f.category.id), ["food", "z", "a"],
    "alphabetising children would override the reader's order just as surely",
  );
});

test("sortOrder still wins wherever it is given", () => {
  /* The settings screen writes it, and it is the reader's own arrangement. */
  const rows = [
    { id: "b", name: "Bbb", bucket: "fixed", parentId: null, sortOrder: 2 },
    { id: "a", name: "Aaa", bucket: "fixed", parentId: null, sortOrder: 1 },
  ];

  assert.deepEqual(flatten(rows).map((f) => f.category.id), ["a", "b"]);
});

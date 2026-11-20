import assert from "node:assert/strict";
import { test } from "node:test";
import { all, mockNavigation, render } from "@/views/__tests__/render";
import type { Subscription } from "@/lib/subscriptions";

mockNavigation("/transactions");

const { CategoryPicker } = await import("@/components/category-picker");
const { TransactionTable } = await import("@/components/transactions/TransactionTable");
const { TransactionDrawer } = await import("@/components/transactions/TransactionDrawer");
const { NewTransactionDialog } = await import("@/components/transactions/NewTransactionDialog");
const { SubscriptionDialog } = await import("@/components/subscriptions/SubscriptionDialog");

/* ---------------------------------------------------------------------------
   The tree, in every control that chooses a Category.

   THE SIBLING FILE IS FROZEN. `category-picker.test.tsx` pins each surface's
   options and its rendered `class` string as they were BEFORE khipu-private#70's prefactor,
   which is what makes "a Category with no children looks exactly as it does
   today" a claim rather than a hope. A diff there is this ticket failing, so
   what a tree renders as is asserted here instead — and the two markup readers
   below are copied rather than imported for exactly that reason. Twenty lines
   of duplication is the cheaper half of the trade.

   ONE FLAT LIST, NOT A CASCADE. A Subcategory is an ordinary option reading
   its parent's heading. Choosing one is the same single interaction that
   choosing a top-level Category has always been: the transactions table renders
   this control once per visible row, and a parent-then-child pair would double
   every filing action on the screen this app is used from most.

   WHAT A NATIVE `<select>` CAN AND CANNOT SEARCH, written down because half of
   it is a gap this ticket does not close. Typeahead in a `<select>` matches the
   LEADING text of an option and nothing else. So `Food & drinks › Coffee` is
   found by typing the parent's name — which is the acceptance criterion "typing
   a parent's name finds the parent and its children", and the test below pins
   the prefix that makes it work. It is NOT found by typing "Coffee". Satisfying
   both at once needs a filtering combobox, and a combobox cannot keep the
   frozen class and option assertions next door green. See the component header.
--------------------------------------------------------------------------- */

/** Every `<option>` a select ends up with, in document order, with its group. */
function optionsOf(select: string): Array<{ value: string; label: string; group?: string }> {
  const out: Array<{ value: string; label: string; group?: string }> = [];
  let group: string | undefined;
  const tokens = select.matchAll(
    /<optgroup label="([^"]*)"|<\/optgroup>|<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g,
  );
  for (const [, opened, value, label] of tokens) {
    if (opened !== undefined) { group = decode(opened); continue; }
    if (value === undefined) { group = undefined; continue; }
    out.push({ value, label: decode(label ?? ""), ...(group ? { group } : {}) });
  }
  return out;
}

const decode = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");

/** Every `<select>` in the markup, outermost first. */
const selects = (html: string) =>
  [...html.matchAll(/<select\b[\s\S]*?<\/select>/g)].map((m) => m[0]!);

/** The one whose options include `label` — the row picker has no name to ask for. */
function selectOffering(html: string, label: string): string {
  const hit = selects(html).find((s) => optionsOf(s).some((o) => o.label === label));
  assert.ok(hit, `no select offers "${label}"`);
  return hit;
}

const labelsOf = (select: string) => optionsOf(select).map((o) => o.label);

/** The `<optgroup>` headings, which is where a parent's name lives since khipu-private#86. */
const groupsOf = (select: string) =>
  optionsOf(select).map((o) => o.group).filter((g): g is string => Boolean(g));

/** The value the browser would show as chosen. */
const selectedIn = (select: string) =>
  /<option value="([^"]*)"[^>]*\sselected/.exec(select)?.[1] ?? null;

/* ---------------------------------------------------------------------------
   One reader's categories, with one Parent category among them.

   FOOD & DRINKS IS THE PARENT and it keeps a budget and a history of its own,
   which is why it stays choosable. `sortOrder` is deliberately absent: three of
   the six callers hand over a shape that has no such field, and the picker has
   to nest a list that carries only `parentId`.
--------------------------------------------------------------------------- */

const TREE = [
  { id: "rent", name: "Rent", bucket: "fixed", parentId: null },
  { id: "food", name: "Food & drinks", bucket: "variable", parentId: null },
  { id: "coffee", name: "Coffee", bucket: "variable", parentId: "food" },
  { id: "groc", name: "Groceries", bucket: "variable", parentId: "food" },
  { id: "pay", name: "Salary", bucket: "income", parentId: null },
];

/** The same list with nobody's parent set — every database in existence today. */
const FLAT = TREE.filter((c) => c.parentId === null);

const row = (over: Partial<Parameters<typeof TransactionTable>[0]["rows"][number]> = {}) => ({
  id: 1, date: "2026-01-05", amount: -12.5, currency: "EUR",
  description: "Market", counterparty: "Market", categoryId: null,
  isInternal: false, manual: false, account: "Giro", ...over,
});

const table = (over: Partial<Parameters<typeof TransactionTable>[0]> = {}) =>
  render(
    <TransactionTable
      rows={[row()]} categories={TREE} counts={{ all: 1, uncategorised: 1, internal: 0 }}
      accounts={[]} view="all" total={1} totals={[{ currency: "EUR", amount: -12.5 }]}
      page={0} pageCount={1} pageSize={50}
      accountList={[{ id: "giro", name: "Giro" }]} query={{}} {...over}
    />,
  );

/* THE ROW'S PICKER LIVES IN THE TRANSACTION DRAWER NOW (khipu-private#419): a row's Category is
   chosen there, with how far the change reaches. Same component, same options. */
const drawer = (over: Partial<Parameters<typeof TransactionTable>[0]> = {}) =>
  render(
    <TransactionDrawer
      row={(over.rows ?? [row()])[0]!} categories={over.categories ?? TREE}
      onClose={() => {}} onSaved={() => {}} onSplit={() => {}}
    />,
  );

const newTxDialog = (categories = TREE) =>
  render(
    <NewTransactionDialog
      accounts={[{ id: "giro", name: "Giro", currency: "EUR", kind: "cash",
        institution: "Bank", synced: false }]}
      categories={categories} onClose={() => {}} onSaved={() => {}}
    />,
  );

const sub = (over: Partial<Subscription> = {}): Subscription => ({
  id: 1, userId: "u1", name: "Netflix", matchKey: "netflix|EUR",
  kind: "subscription", status: "active",
  categoryId: null, accountId: null,
  amount: 17.99, currency: "EUR", cycle: "monthly",
  anchorOn: "2026-08-04", startedOn: "2024-02-04", endedOn: null,
  noticeDays: 0, minTermMonths: null, cancelAtTermOnly: false, rollover: "monthly",
  trialEndsOn: null, trialAmount: null,
  annualPrice: null, cancelUrl: null, reference: null, providerContact: null,
  domain: "netflix.com", termsSource: "you", termsNote: null, note: null,
  createdAt: 1_760_000_000, updatedAt: 1_760_000_000,
  observed: { charges: 30, first: "2024-02-04", last: "2026-08-04",
    lifetimePaid: 512, priceRose: null, overdueDays: 0 },
  effectiveAmount: 17.99, decision: null, committedUntil: null,
  perYear: 215.88, perMonth: 17.99,
  ...over,
});

const subDialog = (categories = TREE, existing: Subscription | null = null) =>
  render(
    <SubscriptionDialog
      existing={existing} categories={categories} accounts={[]} currencies={[]}
      onClose={() => {}} onSaved={() => {}}
    />,
  );

/* ----------------------- the child, and its parent ----------------------- */

test("A SUBCATEGORY RENDERS WITH ITS PARENT'S NAME BESIDE IT", () => {
  /* The whole point of the label. Two readers' trees will eventually hold
     "Coffee" under Food & drinks and "Coffee" under Office, and a list that
     offers the bare word twice is one where half the coffees go to the wrong
     place and the ranked list quietly disagrees with the Sankey. */
  const picker = selectOffering(drawer(), "— uncategorised —");

  assert.deepEqual(labelsOf(picker), [
    "— uncategorised —", "Rent", "Food & drinks",
    "Coffee", "Groceries",
  ]);
});

test("THE PARENT IS STILL AN OPTION, and it is not the last resort", () => {
  /* "Food, and I have not said which kind" is a first-class answer — GLOSSARY.md
     § How spending is filed: being a parent does not stop a Category being a
     place money goes. It sits at the head of its own children rather than after
     them, because that is the order a reader reads a tree in. */
  const values = optionsOf(selectOffering(drawer(), "— uncategorised —")).map((o) => o.value);

  assert.deepEqual(values, ["", "rent", "food", "coffee", "groc"]);
});

test("TYPING A CHILD'S OWN NAME FINDS IT, which is what khipu-private#86 was for", () => {
  /* THIS TEST USED TO ASSERT THE OPPOSITE. It pinned "every child's label
     begins with its parent's name, which is what finds it" — the LIMITATION
     written down as the contract, because a native `<select>` matches an
     option's leading text and `Food & drinks › Coffee` therefore could not be
     reached by typing "Coffee".

     The parent's name is a heading now rather than a prefix, so the option text
     is the child's own name and typeahead reaches it. Asserted as the option
     text, because pressing a key is a browser's business and what the option
     SAYS is what the browser matches against. */
  const picker = selectOffering(drawer(), "— uncategorised —");

  assert.ok(labelsOf(picker).includes("Coffee"), "the child, as itself");
  assert.ok(!labelsOf(picker).some((l) => l.startsWith("Food & drinks ›")),
    "and not hidden behind its parent any more");

  /* AND THE PARENT IS STILL FOUND BY ITS OWN NAME, which is the half that
     already worked and had to survive. It is both a heading and an option. */
  assert.ok(labelsOf(picker).includes("Food & drinks"));
  assert.ok(groupsOf(picker).includes("Food & drinks"));
});

test("children follow their own parent, in the order the reader arranged them", () => {
  /* Re-sorting here would override a choice made on the settings screen from a
     screen the reader is not looking at. Handed in reversed, the siblings come
     back reversed — under the same parent, and the parent still first. */
  const reversed = [...TREE].reverse();
  const picker = selectOffering(drawer({ categories: reversed }), "— uncategorised —");

  assert.deepEqual(labelsOf(picker), [
    "— uncategorised —", "Food & drinks",
    "Groceries", "Coffee", "Rent",
  ]);
});

/* ------------------- the same tree, in all six places -------------------- */

test("THE FILTER, THE ROW, THE NEW PAYMENT AND THE SUBSCRIPTION ALL SHOW THE SAME TREE", () => {
  /* One component, so this is nearly a tautology — and it is asserted anyway,
     because six hand-rolled flattenings subtly different in one place is the
     exact failure khipu-private#70 existed to prevent and khipu-private#72 is the first to be able to
     cause. The subscription form groups by Bucket and still nests. */
  const filter = selects(table()).find((s) => s.includes('aria-label="Category"'))!;
  assert.ok(groupsOf(filter).includes("Food & drinks"), "the filter heads the family");

  assert.ok(labelsOf(selectOffering(drawer(), "— uncategorised —"))
    .includes("Coffee"));

  assert.ok(labelsOf(selectOffering(newTxDialog(), "— uncategorised —"))
    .includes("Coffee"));

  assert.deepEqual(optionsOf(selectOffering(subDialog(), "Uncategorised")), [
    { value: "", label: "Uncategorised" },
    { value: "rent", label: "Rent", group: "Fixed" },
    { value: "food", label: "Food & drinks", group: "Variable" },
    { value: "coffee", label: "Food & drinks › Coffee", group: "Variable" },
    { value: "groc", label: "Food & drinks › Groceries", group: "Variable" },
  ]);
});

test("the split dialog's part picker and the merge dialog's destination nest too", () => {
  /* Neither is reachable through a server render — one opens on "Loading…" and
     the other only after an impact query — so their props are handed over
     directly, the way the frozen file does it. */
  const part = render(
    <CategoryPicker
      value="" onChange={() => {}} categories={TREE}
      leading={[{ value: "", label: "Uncategorised" }]} label="Category for part 1"
    />,
  );
  assert.deepEqual(labelsOf(part), [
    "Uncategorised", "Rent", "Food & drinks",
    "Coffee", "Groceries", "Salary",
  ]);

  /* Merging Food & drinks away: the parent is gone from the list and its
     children are not, which is the narrowing case below. */
  const destination = render(
    <CategoryPicker
      value="" onChange={() => {}} categories={TREE.filter((c) => c.id !== "food")}
      leading={[{ value: "", label: "Leave uncategorised" }]}
    />,
  );
  assert.deepEqual(labelsOf(destination), [
    "Leave uncategorised", "Rent", "Coffee", "Groceries", "Salary",
  ]);
});

test("a subscription already filed on a subcategory keeps it, and keeps it chosen", () => {
  /* The subscription form offers only fixed and variable, plus whatever was
     already saved — so a subscription filed on an investment Subcategory has
     the child in the list and its parent out of it. Both halves matter: the
     option has to exist, or the dialog blanks the reader's own choice the next
     time they open it, and it has to be named as itself rather than after a
     parent nothing on this screen mentions. */
  const withPlan = [
    ...TREE,
    { id: "plan", name: "Savings plan", bucket: "invest", parentId: null },
    { id: "etf", name: "World ETF", bucket: "invest", parentId: "plan" },
  ];
  const picker = selectOffering(subDialog(withPlan, sub({ categoryId: "etf" })), "Uncategorised");

  assert.deepEqual(optionsOf(picker).at(-1), {
    value: "etf", label: "World ETF", group: "Already set",
  });
  assert.equal(selectedIn(picker), "etf");
});

test("A CHILD SURVIVES ITS PARENT BEING NARROWED OUT, under its own name", () => {
  /* Money coming in is offered only the income categories, so a subcategory of
     a spending parent must not appear — but the mirror case is the one that
     loses data: narrow to spending and a child whose parent is income still has
     to be choosable, named as itself rather than after a parent that is not on
     the screen. */
  const bonus = [
    { id: "pay", name: "Salary", bucket: "income", parentId: null },
    { id: "bonus", name: "Bonus", bucket: "income", parentId: "pay" },
    { id: "rent", name: "Rent", bucket: "fixed", parentId: null },
  ];
  const income = selectOffering(
    drawer({ categories: bonus, rows: [row({ amount: 2400 })] }), "— uncategorised —",
  );
  assert.deepEqual(labelsOf(income), ["— uncategorised —", "Salary", "Bonus"]);

  /* The child alone, with the parent filtered away by the sign. */
  const orphan = render(
    <CategoryPicker value="" onChange={() => {}} categories={[bonus[1]!]}
      leading={[{ value: "", label: "Uncategorised" }]} />,
  );
  assert.deepEqual(labelsOf(orphan), ["Uncategorised", "Bonus"]);
});

/* ------------------------ and nothing else moved ------------------------- */

test("A DATABASE WITH NO SUBCATEGORIES RENDERS THE BARE NAMES IT ALWAYS DID", () => {
  /* Most Categories will never have a child, so this is the state the app is
     overwhelmingly in. No separator reaches the markup at all. */
  const picker = selectOffering(drawer({ categories: FLAT }), "— uncategorised —");

  assert.deepEqual(labelsOf(picker), ["— uncategorised —", "Rent", "Food & drinks"]);
  assert.ok(!picker.includes("›"), "a flat list rendered a path separator");
});

test("and an explicit null parent is the same thing as no parent at all", () => {
  /* `CategoryRow` says `parentId: string | null` and the three local `Cat`
     types say nothing; both reach this component. Byte-identical markup is the
     only way to be sure the two never diverge. */
  const bare = render(
    <CategoryPicker value="" onChange={() => {}}
      categories={FLAT.map(({ id, name, bucket }) => ({ id, name, bucket }))} />,
  );
  const nulled = render(<CategoryPicker value="" onChange={() => {}} categories={FLAT} />);

  assert.equal(bare, nulled);
});

test("CHOOSING IS STILL ONE INTERACTION — a tree added no second control", () => {
  /* The refusal at the heart of the ticket. A cascade would put a parent select
     beside every child select, which on the transactions table is two controls
     per visible row and two clicks per filing. The count is what a cascade
     could not leave alone. */
  assert.equal(all(table(), "category-picker").length, 1, "the filter; the row picker is in the drawer");
  assert.equal(all(drawer(), "category-picker").length, 1, "the drawer's one picker");
  assert.equal(all(newTxDialog(), "category-picker").length, 1);
  assert.equal(all(subDialog(), "category-picker").length, 1);

  /* And the tree changed neither count, which a flat render proves is not an
     accident of the fixture. */
  assert.equal(all(table({ categories: FLAT }), "category-picker").length, 1);
  assert.equal(all(drawer({ categories: FLAT }), "category-picker").length, 1);
});

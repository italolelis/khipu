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
   Every surface that chooses a Category, asserted as markup.

   THESE ARE CHARACTERISATION TESTS AND THEY WERE WRITTEN GREEN. khipu-private#70 promises a
   prefactor: six hand-rolled `<select>`s become one component and NOTHING a
   reader can see changes. A promise of no change is only worth what can detect
   one, so the option lists were pinned here against the hand-rolled code first
   and the migration was made under them. A diff in this file that is not
   `data-slot` is the ticket failing.

   READ BACK FROM THE MARKUP, NOT FROM A PURE FUNCTION. `categoryOptions` is
   tested on its own beside the component, and it cannot answer the question
   these surfaces actually raise: which options a `<select>` ENDS UP WITH, in
   which `optgroup`, and — the one that silently loses data — whether the
   chosen value is among them. A select whose value is absent renders blank and
   writes an empty value the next time anyone touches it.

   THE ROW PICKER IS FOUND BY ITS OPTIONS rather than by an accessible name,
   because it has none. That is a real gap and it is NOT this ticket's to
   close: adding one is a change a screen reader would hear, under a ticket
   that promises none.
--------------------------------------------------------------------------- */

type Opt = { value: string; label: string; group?: string };

/** Every `<option>` a select ends up with, in document order, with its group. */
function optionsOf(select: string): Opt[] {
  const out: Opt[] = [];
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

/** The classes the browser would apply. Ordered, because twMerge decides it. */
function classOf(select: string): string {
  return /\sclass="([^"]*)"/.exec(select)?.[1] ?? "";
}

/** The value the browser would show as chosen. */
function selectedIn(select: string): string | null {
  return /<option value="([^"]*)"[^>]*\sselected/.exec(select)?.[1] ?? null;
}

/** Every `<select>` in the markup, outermost first. */
function selects(html: string): string[] {
  return [...html.matchAll(/<select\b[\s\S]*?<\/select>/g)].map((m) => m[0]);
}

/** The one whose options include `label` — the row picker has no name to ask for. */
function selectOffering(html: string, label: string): string {
  const hit = selects(html).find((s) => optionsOf(s).some((o) => o.label === label));
  assert.ok(hit, `no select offers "${label}"`);
  return hit;
}

const CATS = [
  { id: "rent", name: "Rent", bucket: "fixed" },
  { id: "food", name: "Groceries", bucket: "variable" },
  { id: "plan", name: "Savings plan", bucket: "invest" },
  { id: "pay", name: "Salary", bucket: "income" },
];

const row = (over: Partial<Parameters<typeof TransactionTable>[0]["rows"][number]> = {}) => ({
  id: 1, date: "2026-01-05", amount: -12.5, currency: "EUR",
  description: "Market", counterparty: "Market", categoryId: null,
  isInternal: false, manual: false, account: "Giro", ...over,
});

const table = (over: Partial<Parameters<typeof TransactionTable>[0]> = {}) =>
  render(
    <TransactionTable
      rows={[row()]} categories={CATS} counts={{ all: 1, uncategorised: 1, internal: 0 }}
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
      row={(over.rows ?? [row()])[0]!} categories={over.categories ?? CATS}
      onClose={() => {}} onSaved={() => {}} onSplit={() => {}}
    />,
  );

/* --------------------------- the transactions filter --------------------- */

test("THE FILTER OFFERS THREE ANSWERS BEFORE ANY CATEGORY, and they are different ones", () => {
  /* They are the reason the leading options are a list rather than a flag: everywhere else
     there is exactly one. The last two are what a row says INSTEAD of a Category, in the
     row's own words, and were three view buttons above the table (ADR-0048). */
  const picker = selects(table()).find((s) => s.includes('aria-label="Category"'))!;

  assert.deepEqual(optionsOf(picker), [
    { value: "", label: "Any category" },
    { value: "view:uncategorised", label: "Not categorised yet" },
    { value: "view:internal", label: "Between your accounts" },
    { value: "rent", label: "Rent" },
    { value: "food", label: "Groceries" },
    { value: "plan", label: "Savings plan" },
    { value: "pay", label: "Salary" },
  ]);
});

test("the filter shows every category, income included, and in the order it was handed", () => {
  /* Filtering is not filing: the reader may want to look at Salary. Ordering is
     the reader's own, set on the settings screen. */
  const picker = selects(table({ categories: [...CATS].reverse() }))
    .find((s) => s.includes('aria-label="Category"'))!;

  assert.deepEqual(
    optionsOf(picker).slice(3).map((o) => o.label),
    ["Salary", "Savings plan", "Groceries", "Rent"],
  );
});

/* ----------------------------- the row picker ---------------------------- */

test("A PAYMENT CANNOT BE FILED AS SALARY — the row picker narrows by the sign", () => {
  const picker = selectOffering(drawer(), "— uncategorised —");

  assert.deepEqual(optionsOf(picker).map((o) => o.label), [
    "— uncategorised —", "Rent", "Groceries", "Savings plan",
  ]);
});

test("money coming in is offered only the income categories", () => {
  const picker = selectOffering(drawer({ rows: [row({ amount: 2400 })] }), "— uncategorised —");

  assert.deepEqual(optionsOf(picker).map((o) => o.label), ["— uncategorised —", "Salary"]);
});

test("THE ROW'S OWN CATEGORY SURVIVES A SIGN IT DOES NOT MATCH, and stays chosen", () => {
  /* A refund filed against a spending Category. Drop the option and the select
     renders blank, then writes that blank back the next time anybody touches
     it — the row unfiles itself and nothing errors. */
  const picker = selectOffering(
    drawer({ rows: [row({ amount: 12.5, categoryId: "food" })] }), "— uncategorised —",
  );

  assert.deepEqual(optionsOf(picker), [
    { value: "", label: "— uncategorised —" },
    { value: "pay", label: "Salary" },
    { value: "food", label: "Groceries (unusual for this sign)" },
  ]);
  assert.equal(selectedIn(picker), "food");
});

test("a category that matches the sign is not repeated as a stray", () => {
  const picker = selectOffering(
    drawer({ rows: [row({ categoryId: "food" })] }), "— uncategorised —",
  );

  assert.deepEqual(optionsOf(picker).map((o) => o.value), ["", "rent", "food", "plan"]);
  assert.equal(selectedIn(picker), "food");
});

/* ---------------------------- the split dialog --------------------------- */

/* NOT REACHABLE THROUGH THE DIALOG. `SplitDialog` opens on "Loading…" and
   fetches the existing split in an effect, so its parts — and their pickers —
   do not exist in server-rendered markup at all.

   SO THE PROPS IT PASSES ARE ASSERTED DIRECTLY, because it is the one call site
   whose class string was RESTRUCTURED rather than moved: the radius, border and
   background it used to spell out now come from the component's own base. That
   is the largest appearance change in the ticket sitting on the only surface
   the other tests cannot see, which is exactly the combination worth closing by
   hand rather than noting as a gap. */

test("THE SPLIT DIALOG'S PART PICKER STILL RESOLVES TO THE CLASSES IT SPELLED OUT", () => {
  /* Copied from the markup before the migration. Order is not asserted — these
     are non-conflicting utilities and twMerge emits base-then-caller — but the
     set has to be identical or a part is drawn differently from every other
     control in the dialog. */
  const before =
    "min-w-0 flex-1 rounded-lg border border-border bg-background px-2 py-1.5 text-base";

  const html = render(
    <CategoryPicker
      value="" onChange={() => {}} categories={CATS}
      leading={[{ value: "", label: "Uncategorised" }]}
      label="Category for part 1"
      className="min-w-0 flex-1 px-2 py-1.5 text-base"
    />,
  );

  assert.deepEqual(
    classOf(html).split(" ").sort(),
    before.split(" ").sort(),
  );
});

test("and each part is offered every category, narrowed by nothing", () => {
  /* A split is how one payment covers two purposes, so narrowing by the sign of
     the payment would be narrowing by the wrong thing. */
  const html = render(
    <CategoryPicker
      value="" onChange={() => {}} categories={CATS}
      leading={[{ value: "", label: "Uncategorised" }]} label="Category for part 1"
    />,
  );

  assert.deepEqual(optionsOf(html).map((o) => o.label), [
    "Uncategorised", "Rent", "Groceries", "Savings plan", "Salary",
  ]);
  assert.match(html, /aria-label="Category for part 1"/);
});

/* ---------------------------- the merge dialog --------------------------- */

/* THE SIXTH PICKER, and the second one no server render can reach: it appears
   only after a click on delete-or-merge and the impact query that follows. Its
   props are asserted directly, for the same reason the split dialog's are. */

test("THE MERGE DIALOG OFFERS EVERY CATEGORY BUT THE ONES BEING MERGED AWAY", () => {
  /* Offering a category as its own destination is an operation with no meaning,
     and the narrowing is the caller's — the picker renders what it is handed. */
  const html = render(
    <CategoryPicker
      value="" onChange={() => {}}
      categories={CATS.filter((c) => c.id !== "food")}
      leading={[{ value: "", label: "Leave uncategorised" }]}
      className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-base"
    />,
  );

  assert.deepEqual(optionsOf(html).map((o) => o.label), [
    "Leave uncategorised", "Rent", "Savings plan", "Salary",
  ]);
});

test("and its empty choice still means uncategorised, in its own words", () => {
  /* "Leave uncategorised" rather than "Uncategorised", because here it is the
     consequence of an action rather than a state. Preserved verbatim — and it
     is the wording that slipped past the first version of the grep guarding
     this, which anchored the word to the start of the option's text. */
  const html = render(
    <CategoryPicker
      value="" onChange={() => {}} categories={[]}
      leading={[{ value: "", label: "Leave uncategorised" }]}
    />,
  );

  assert.deepEqual(optionsOf(html), [{ value: "", label: "Leave uncategorised" }]);
});

/* ------------------------ the new-transaction dialog --------------------- */

const newTxDialog = () =>
  render(
    <NewTransactionDialog
      accounts={[{ id: "giro", name: "Giro", currency: "EUR", kind: "cash",
        institution: "Bank", synced: false }]}
      categories={CATS} onClose={() => {}} onSaved={() => {}}
    />,
  );

test("a hand-entered payment is offered the spending categories", () => {
  const picker = selectOffering(newTxDialog(), "— uncategorised —");

  assert.deepEqual(optionsOf(picker).map((o) => o.label), [
    "— uncategorised —", "Rent", "Groceries", "Savings plan",
  ]);
});

/* ------------------------- the subscription dialog ----------------------- */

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

const subDialog = (existing: Subscription | null, categories = CATS) =>
  render(
    <SubscriptionDialog
      existing={existing} categories={categories} accounts={[]} currencies={[]}
      onClose={() => {}} onSaved={() => {}}
    />,
  );

const subPicker = (existing: Subscription | null, categories = CATS) =>
  selectOffering(subDialog(existing, categories), "Uncategorised");

test("A SUBSCRIPTION IS GROUPED BY BUCKET, and cannot be filed as income or investment", () => {
  /* Twenty in one flat list is a list nobody reads to the bottom of. Salary and
     the savings plan are absent because neither is a charge that can land. */
  assert.deepEqual(optionsOf(subPicker(null)), [
    { value: "", label: "Uncategorised" },
    { value: "rent", label: "Rent", group: "Fixed" },
    { value: "food", label: "Groceries", group: "Variable" },
  ]);
});

test("a category already saved is kept whatever its bucket, under its own group", () => {
  /* Silently dropping the reader's own choice on edit is worse than showing an
     odd option. "Already set" reads oddly and is preserved verbatim — renaming
     it would be a visible change smuggled in under a ticket promising none. */
  const picker = subPicker(sub({ categoryId: "plan" }));

  assert.deepEqual(optionsOf(picker).at(-1), {
    value: "plan", label: "Savings plan", group: "Already set",
  });
  assert.equal(selectedIn(picker), "plan");
});

test("an empty bucket opens no group", () => {
  /* An `<optgroup>` with nothing in it is a heading over an empty space. */
  assert.deepEqual(optionsOf(subPicker(null, [CATS[1]!])), [
    { value: "", label: "Uncategorised" },
    { value: "food", label: "Groceries", group: "Variable" },
  ]);
});

/* ------------------- one component, and the same appearance -------------- */

test("EVERY ONE OF THEM IS THE SAME COMPONENT, so the next change reaches all six", () => {
  /* The point of the ticket. Six hand-rolled selects were about to become six
     hand-rolled tree flattenings, subtly different in at least one. */
  assert.equal(all(table(), "category-picker").length, 1, "the filter; the row picker is in the drawer");
  assert.equal(all(drawer(), "category-picker").length, 1, "the drawer's one picker");
  assert.equal(all(newTxDialog(), "category-picker").length, 1);
  assert.equal(all(subDialog(null), "category-picker").length, 1);
});

test("EACH RESOLVES TO THE CLASSES IT ASKS FOR — pinned, twMerge included", () => {
  /* The component carries a base of its own, so the caller's `rounded` has to beat its
     `rounded-lg` and the row picker's warning border has to beat `border-border`
     — which is a merge, not a concatenation, and worth an assertion rather than
     a reading of the class list. */
  const filter = selects(table()).find((s) => s.includes('aria-label="Category"'))!;
  assert.equal(
    classOf(filter),
    /* The filter is touched on a phone, so it is 44px tall and two of them share a row. */
    "min-h-11 rounded-lg border border-border bg-background px-3 py-2 text-base " +
    "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none " +
    "sm:max-w-[13rem] max-sm:min-w-0 max-sm:basis-[calc(50%-0.25rem)]",
  );

  assert.equal(
    classOf(selectOffering(newTxDialog(), "— uncategorised —")),
    "w-full rounded-lg border border-border bg-background px-2 py-1.5 text-base",
  );

  assert.equal(
    classOf(subPicker(null)),
    "w-full rounded-lg border border-border bg-background px-2.5 py-2 text-base " +
    "focus:border-[var(--brand)] focus:outline-none",
  );
});

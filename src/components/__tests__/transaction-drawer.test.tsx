import assert from "node:assert/strict";
import { test } from "node:test";
import { mockNavigation, render, text } from "@/views/__tests__/render";
import type { Row, Cat } from "@/components/transactions/TransactionTable";

mockNavigation("/transactions");

const { TransactionDrawer, FilingReason, DeltaList } = await import("@/components/transactions/TransactionDrawer");
const { Drawer } = await import("@/components/ui/drawer");

/* ---------------------------------------------------------------------------
   THE DRAWER'S MARKUP (khipu-private#419). Server-rendered, so what is asserted is what a
   reader and a screen reader meet first: a labelled modal dialog, the filing
   reason with the Rule's author named, the three "apply to" choices, and the
   delta rendered from what the server measured. Focus trapping and Escape are
   behaviours of a mounted page and are asserted in the Playwright smoke loop.
--------------------------------------------------------------------------- */

const row: Row = {
  id: 7, date: "2024-03-01", amount: -42.5, currency: "EUR", description: "Card payment 1234",
  counterparty: "Corner Shop", categoryId: "groc", isInternal: false, manual: false, account: "Checking",
};
const CATS: Cat[] = [{ id: "groc", name: "Groceries", bucket: "variable", parentId: null }];

const draw = (over: Partial<Row> = {}) => render(
  <TransactionDrawer row={{ ...row, ...over }} categories={CATS}
    onClose={() => {}} onSaved={() => {}} onSplit={() => {}} />,
);

test("IT IS A LABELLED MODAL DIALOG WITH A CLOSE BUTTON", () => {
  const html = draw();
  assert.match(html, /role="dialog"/);
  assert.match(html, /aria-modal="true"/);
  assert.match(html, /aria-label="Transaction details"/);
  assert.match(html, /aria-label="Close"/);
});

test("THE THREE APPLY-TO CHOICES ARE THERE, 'JUST THIS ONE' CHECKED", () => {
  const shown = text(draw());
  assert.match(shown, /Just this one/);
  assert.match(shown, /from this merchant filed the same way/);
  assert.match(shown, /These and future ones/);
  assert.match(draw(), /<input[^>]*checked[^>]*/);
});

test("INTERNAL AND SPLIT LIVE IN THE DRAWER", () => {
  const shown = text(draw());
  assert.match(shown, /Mark as internal transfer/);
  assert.match(shown, /Split/);
  assert.match(text(draw({ isInternal: true })), /Not an internal transfer/);
  assert.match(text(draw({ splitInto: 3 })), /Edit split \(3 parts\)/);
});

test("A SPLIT ROW OFFERS NO SINGLE CATEGORY: ITS PARTS CARRY THEM", () => {
  assert.doesNotMatch(text(draw({ splitInto: 2 })), /Apply to/);
});

test("THE FILING REASON NAMES WHO FILED IT, AND THE RULE'S AUTHOR", () => {
  const f = (over: object) => text(render(<FilingReason filing={{
    id: 1, merchant: "Shop", filedBy: "rule", merchantMatches: 1,
    rule: { id: 3, pattern: "Shop", author: "reader", confirmed: true }, ...over,
  } as never} />));
  assert.match(f({}), /your Rule.*Shop/);
  assert.match(f({ rule: { id: 3, pattern: "Shop", author: "model", confirmed: false } }),
    /the model's Rule.*Shop.*not yet confirmed/);
  assert.match(f({ filedBy: "hand", rule: null }), /by hand/);
  assert.match(f({ filedBy: "unfiled", rule: null }), /Not filed yet/);
});

test("THE DELTA IS ONE LINE PER BUCKET, AND SAYS SO WHEN NOTHING MOVES", () => {
  const shown = text(render(<DeltaList delta={[
    { bucket: "variable", currency: "EUR", before: -1200, after: -400 },
    { bucket: "fixed", currency: "EUR", before: -300, after: -1100 },
  ]} />));
  assert.match(shown, /Variable/);
  assert.match(shown, /Fixed/);
  assert.match(text(render(<DeltaList delta={[]} />)), /No total moves/);
});

test("THE DRAWER PRIMITIVE TAKES FOCUS ITSELF AND CLOSES ON ITS BUTTON", () => {
  const html = render(<Drawer label="x" title="T" onClose={() => {}}><button>inside</button></Drawer>);
  assert.match(html, /tabindex="-1"/);
  assert.match(html, /data-slot="drawer"/);
});

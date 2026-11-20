import assert from "node:assert/strict";
import { test } from "node:test";
import { all, mockNavigation, text, render } from "@/views/__tests__/render";
import { PrivacyProvider } from "@/components/ui/money";

/* ---------------------------------------------------------------------------
   Descriptions from the bank contain amounts: €50.00, USD 300, etc.
   Every dialog that quotes one must route it through <WithAmounts verbatim>
   so privacy mode blurs it alongside the figures the app formatted itself.

   EACH TEST IS THE SAME SHAPE:
     1. render the component with privacy ON and a description that carries an amount;
     2. find the amount inside a [data-slot="money"] marker;
     3. assert it is there — a failure means the description renders its amount raw.

   THE MARKER IS THE GUARD. The browser sweep and privacyContract both check for
   unmarked amounts in rendered HTML; these check the description path specifically,
   because a description-containing amount is not reachable from the view fixtures
   (they use short strings without amounts, by convention).
--------------------------------------------------------------------------- */

const on = (node: React.ReactNode) =>
  render(<PrivacyProvider value>{node}</PrivacyProvider>);

mockNavigation("/transactions");

const { SplitDialog } = await import("@/components/transactions/SplitDialog");
const { TransactionDrawer } = await import("@/components/transactions/TransactionDrawer");
const { CostProposals } = await import("@/components/property/CostProposals");

const descWithAmount = "PAYMENT €150.00 SHOP BERLIN";

test("SplitDialog: an amount inside the bank description is blurred", () => {
  const html = on(
    <SplitDialog
      row={{ id: 1, amount: -150, description: descWithAmount, currency: "EUR" }}
      categories={[]}
      onClose={() => {}}
      onSaved={() => {}}
    />,
  );
  /* The description is rendered unconditionally before the split-parts section. */
  const markers = all(html, "money");
  const inDescription = markers.some((m) => text(m) === "€150.00");
  assert.ok(inDescription,
    "€150.00 in the bank description is not inside a <Money> marker — "
    + "use <WithAmounts text={row.description} verbatim />");
});

test("TransactionDrawer: an amount inside the bank description is blurred", () => {
  const html = on(
    <TransactionDrawer
      row={{
        id: 1, amount: -150, currency: "EUR",
        description: descWithAmount,
        counterparty: null, categoryId: null,
        date: "2026-01-15",
        isInternal: false, manual: false, account: "Checking",
      }}
      categories={[]}
      onClose={() => {}}
      onSaved={() => {}}
      onSplit={() => {}}
    />,
  );
  const markers = all(html, "money");
  const inDescription = markers.some((m) => text(m) === "€150.00");
  assert.ok(inDescription,
    "€150.00 in the bank description is not inside a <Money> marker — "
    + "use <WithAmounts text={row.description} verbatim />");
});

test("CostProposals: an amount inside the cost description is blurred", () => {
  const html = on(
    <CostProposals
      propertyId={1}
      currency="EUR"
      proposals={[{
        key: "k1",
        transactionId: 1, splitId: null,
        date: "2026-03-10",
        amount: 3500,
        currency: "EUR",
        description: "GRUNDERWERBSTEUER €3.500,00",
        best: { matched: "grunderwerbsteuer", matchedIn: "description", label: "Transfer tax", localName: "Grunderwerbsteuer", kind: "tax" },
        alternatives: [],
      }]}
      dismissed={[]}
      onDone={() => {}}
    />,
  );
  const markers = all(html, "money");
  /* The description is in the first <p> of each proposal row. */
  const inDescription = markers.some((m) => text(m).includes("3.500,00") || text(m).includes("€3.500"));
  assert.ok(inDescription,
    "an amount inside the cost description is not inside a <Money> marker — "
    + "use <WithAmounts text={p.description || '...'} verbatim />");
});

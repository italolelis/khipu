import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { mockNavigation, privacyContract, render } from "@/views/__tests__/render";
import type { CategoryImpact, CategoryRow } from "@/lib/categories";

mockNavigation("/settings");

const { ConfirmMerge } = await import("@/components/settings/CategoriesTable");
const { SourceCard } = await import("@/components/settings/SourceCard");
const { OpenRouterCard } = await import("@/components/settings/OpenRouterCard");

/* ---------------------------------------------------------------------------
   Settings' amounts, under privacy mode (khipu-private#369).

   THERE IS NO VIEW TO DRAW. `/settings` is a route handler that composes panels
   from one read (`getSettings`), and the panels that quote an amount mostly
   draw them from state — a merge preview after a click, a connection's last
   sentence, a table fetched on mount. So the check is made on the panels, each
   rendered from a fixture that puts an amount where the real one would be, and
   the browser sweep reads the rest as a reader would meet it.

   THE AI CARD'S SPEND IS RENDERED, NOT LEFT OUT. It is the app's API bill, so it
   carries `data-privacy-exempt="ai-spend"` (`lib/privacy-exempt.ts`) and the
   check skips that one element; drawing the card without it would have the check
   guarding a page nobody sees.
--------------------------------------------------------------------------- */

const cat = (over: Partial<CategoryRow> = {}): CategoryRow => ({
  id: "c1", slug: "c1", name: "C1", bucket: "variable",
  parentId: null, sortOrder: 1, transactions: 0, rules: 0, budget: null, ...over,
});

const impact: CategoryImpact = {
  from: [{ id: "food", name: "Food & drinks" }], into: null, transactions: 4, rules: 2,
  children: [], childrenInto: null, childTransactions: 0,
  budgetsRemoved: [{ name: "Food & drinks", monthly: 450 }],
  budgetConflict: false, blocked: false, warnings: [],
};

test("PRIVACY: the category merge preview blurs the budget it would remove, beside the AI card's readable spend", (t) => {
  privacyContract(t, "/settings", () => render(
    <>
      <ConfirmMerge
        state={{ fromIds: ["food"], intoId: null, impact }}
        rows={[cat({ id: "food", slug: "food", name: "Food & drinks" })]} pending={false}
        onCancel={() => {}} onConfirm={() => {}} onChangeTarget={() => {}}
      />
      <OpenRouterCard
        connection={{ fingerprint: "sk-…a1b2", status: "connected", statusDetail: null, lastTestedAt: 1_700_000_000, lastSyncedAt: null }}
        categoriseModels="m/a" adviseModels="m/b" spend={{ calls: 12, totalUsd: 0.0421 }}
      />
    </>,
  ));
});

test("PRIVACY: a connection's status sentence blurs the amounts an adapter quoted in it", (t) => {
  /* Trading 212's connection test says "N positions · €X" — the account's value,
     in a sentence the adapter wrote. */
  privacyContract(t, "/settings", () => render(
    <SourceCard
      id="trading212" name="Trading 212" description="Positions and cash." setupHint="Create a key."
      fields={[]} capabilities={{}}
      connection={{
        fingerprint: "…9f2c", status: "connected", lastTestedAt: 1_700_000_000, lastSyncedAt: 1_700_000_000,
        statusDetail: "12 positions · €31,475 · cash €980.25",
      }}
    />,
  ));
});

test("the market-data table and the AI snapshot preview draw their amounts through WithAmounts, since a static render cannot reach them", () => {
  /* The table is fetched on mount and the snapshot after a click, so neither is
     in any server render. The last close is "12.34 EUR", the shape `WithAmounts`
     reads, which keeps the text as the provider quoted it. */
  const market = readFileSync(join(process.cwd(), "src/components/settings/MarketDataCard.tsx"), "utf8");
  assert.match(market, /<WithAmounts text=\{`\$\{sec\.lastPrice\.toFixed\(2\)\} \$\{sec\.currency\}`\} \/>/);
  const ai = readFileSync(join(process.cwd(), "src/components/settings/OpenRouterCard.tsx"), "utf8");
  assert.match(ai, /<WithAmounts text=\{preview\.value\.snapshot\} \/>/);
});
